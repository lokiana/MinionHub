'use strict';

const {canReadCard}=require('./card-context.cjs');
const {sinceReset}=require('./card-sessions.cjs');
const {resultVersions}=require('./results.cjs');
const ReviewQueue=require('./review-queue.cjs');

const clarification='Файлы не прикреплены. Уточните исходную карточку и выбранные варианты.';

const tool={
  name:'office_attach_references',
  description:'For a direct user attachment request only. List approved files from sourceCardId first. Then stage the exact requested fileIds and versionId from that list. MinionHub copies them into the CURRENT card at the end of this reply, including on manual pause. No project edits or status changes.',
  inputSchema:{type:'object',additionalProperties:false,required:['operation','sourceCardId'],properties:{
    operation:{type:'string',enum:['list','attach']},sourceCardId:{type:'string'},versionId:{type:'string'},
    fileIds:{type:'array',items:{type:'string'},minItems:1,uniqueItems:true}
  }}
};

function requested(message) {
  if (message.author!=='Вы' || message.agentId || message.source) return false;
  const text=message.text.replace(/^@\S+[\s,:!]*/u,'').trim();
  if (/[?]|(?:^|\s)не\s+(?:нужно|надо|прикреп|прилож|переда|повтор|добав|влож)/iu.test(text)) return false;
  return /^(?:(?:пожалуйста|да|ещё раз|снова|повторно)[,\s]+)*(?:повтори(?:те)?\s+(?:прикрепление|добавление вложений|перенос референсов)|(?:прикрепи(?:те|ть)?|приложи(?:те|ть)?|вложи(?:те|ть)?|передай(?:те)?|добавь(?:те)?)(?!\p{L}).*(?:реф(?:ы|еренс)|вложени|файл|изображени|вариант|материал|картинк|концепт|лист|фото|к самой карточке|сюда|\.png|\.jpe?g|\.webp))/iu.test(text);
}

function directRequest(task,message) {
  if (!requested(message)) return false;
  const target=/(?:к (?:самой )?карточке|в (?:саму )?карточку)\s+([\p{L}\d_-]+-\d+)/iu.exec(message.text)?.[1];
  return (!target || target.toLowerCase()===task.cardId.toLowerCase()) &&
    (task.held || /реф(?:ы|еренс)|прикрепление|вариант|из (?:карточки )?[\p{L}\d_-]+-\d+/iu.test(message.text));
}

// Only a reply to this Admin's unanswered attachment request can supply a source.
function resolveRequest({office,task,agent},message) {
  if (agent.role!=='admin' || message.author!=='Вы' || message.agentId || message.source) return;
  if (directRequest(task,message)) return {request:message};
  if (message.questionId) return;
  const text=message.text.trim().replace(/^@\S+[\s,:!]*/u,'').replace(/\s+/gu,' ');
  const label=text.replace(/^(?:из (?:карточки )?|карточка )/iu,'')
    .replace(/(?:,? последн(?:яя версия|юю версию))?[.!]?$/iu,'').trim().toLowerCase();
  if (!/-\d+$/u.test(label)) return;
  const source=office.tasks.find(t=>t.cardId.toLowerCase()===label);
  if (!source || source===task || !canReadCard(task,agent,source)) return;

  const comments=sinceReset(task,agent);
  const index=comments.findIndex(c=>c.id===message.id);
  if (index<2 || comments.slice(index+1).some(c=>c.author==='Вы')) return;
  const earlier=comments.slice(0,index);
  const request=earlier.findLast(c=>c.author==='Вы');
  const reply=earlier.findLast(c=>c.source==='discussion' && c.agentId===agent.id);
  // Older builds only stored the standard clarification text.
  if (!reply || (!reply.attachmentClarification && reply.text!==clarification) ||
      reply.failed || reply.adminAction || (message.replyToId && message.replyToId!==reply.id) ||
      !request || reply.replyToId!==request.id || !requested(request)) return;
  return {request,source};
}

function checkIdle(scheduler,office,task) {
  if (!office.tasks.includes(task) || task.activeAgentId || task.pendingFeedback ||
      scheduler?.running.has(office.id+'/'+task.id) || scheduler?.moving.has(task) ||
      scheduler?.accepting.has(task) || scheduler?.deleting.has(office.id))
    throw Error('Карточка занята. Дождитесь остановки исполнителя и повторите прикрепление.');
}

// No path, URL, destination card, draft creation or scheduling capability in this tool.
function discussion(scheduler,job,message) {
  const {office,task,agent,controller}=job;
  const context=resolveRequest(job,message);
  if (!context) return null;
  const {source:clarifiedSource}=context;
  const {id:requestId,text:instruction}=context.request;
  const originalText=message.text;
  const held=!!task.held,status=task.status;
  const seen=new Map(),selected=new Map();
  function inspect(cardId) {
    controller.signal.throwIfAborted();
    const current=task.comments.find(c=>c.id===message.id);
    const live=current && resolveRequest(job,current);
    if (!office.agents.includes(agent) || agent.role!=='admin' || agent.enabled===false ||
        !current?.discussionPending?.includes(agent.id) || current.text!==originalText ||
        !live || live.request.id!==requestId || live.request.text!==instruction || live.source!==clarifiedSource ||
        !!task.held!==held || task.status!==status)
      throw Error('Поручение или состояние карточки изменилось.');
    checkIdle(scheduler,office,task);
    const source=office.tasks.find(t=>t.cardId.toLowerCase()===String(cardId).trim().toLowerCase());
    if (!source || source===task || !canReadCard(task,agent,source)) throw Error('Исходная карточка недоступна.');
    if (clarifiedSource && source!==clarifiedSource) throw Error('Используйте указанный пользователем источник.');
    const versions=resultVersions(source),version=versions.at(-1);
    const files=version?.files.filter(file=>ReviewQueue.canTransfer(source,file,task)) || [];
    if (!files.length) throw Error('Нет доступных файлов. Проверьте выбор референсов, ревью и личную приёмку актуальной версии.');
    return {source,version,number:versions.length,files};
  }
  return {
    tool,requestId,instruction,
    call({operation,sourceCardId,versionId,fileIds}) {
      const {source,version,number,files}=inspect(sourceCardId);
      if (operation==='list') {
        seen.set(source.id,version.id);
        const pictures=version.files.filter(file=>/\.(png|jpe?g|webp|gif|bmp|avif|svg|tiff?)$/i.test(file.name));
        return JSON.stringify({sourceCardId:source.cardId,versionId:version.id,version:number,
          files:files.map(file=>({id:file.id,name:file.name,galleryNumber:pictures.indexOf(file)+1 || undefined}))});
      }
      if (operation!=='attach' || seen.get(source.id)!==version.id || versionId!==version.id ||
          !Array.isArray(fileIds) || !fileIds.length || fileIds.some(id=>!files.some(f=>f.id===id)))
        throw Error('Сначала получите list и укажите точные ID разрешённых файлов этой версии.');
      const prior=selected.get(source.cardId);
      const ids=new Set(prior?.versionId===versionId?prior.ids:[]);
      for (const id of fileIds) ids.add(id);
      selected.set(source.cardId,{versionId,ids});
      return JSON.stringify({target:task.cardId,staged:selected.get(source.cardId).ids.size});
    },
    attachment() {
      if (!selected.size) return null;
      const materials=[];
      for (const [cardId,{versionId,ids}] of selected) {
        const {source,version,files}=inspect(cardId);
        if (version.id!==versionId || [...ids].some(id=>!files.some(f=>f.id===id)))
          throw Error('Изменилась принятая версия или выбор референсов. Повторите прикрепление.');
        for (const file of files) if (ids.has(file.id)) materials.push({origin:source,file,versionId});
      }
      return {target:task,materials};
    }
  };
}

module.exports={requested,discussion,checkIdle,clarification};
