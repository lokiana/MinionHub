'use strict';

const {cardsPerMessage}=require('./admin-limits.cjs');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {required}=require('./store.cjs');
const ReviewQueue=require('./review-queue.cjs');
const ProjectGit=require('./project-git.cjs');
const Requirements=require('./ui/task-requirements.js');

const string={type:'string'};
const criteria={type:['array','null'],items:string};
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const kinds=['text','image','3d','code','fx'];
const cardSchema=object({
  title:string,description:string,kind:{type:'string',enum:kinds},criteria,
  afterReview:{type:'array',items:string,description:'Wait until each predecessor has a successful review or user acceptance of its current version. Use existing card IDs or exact titles of cards in this batch. Empty for independent cards.'},
  requireAcceptance:{type:'array',items:string,description:'Subset of afterReview requiring personal acceptance of the latest version by the user. Use [] for normal review or acceptance.'},
  assignedAgentId:{type:'string',description:'Exact executor ID or empty for automatic routing.'},
  gitBranch:{type:'string',description:'Explicit local branch name or empty.'},createIfMissing:{type:'boolean'},
  references:{type:'array',description:'Image inputs. Use a project-relative path OR boardId and layerId. Empty strings for unused fields.',
    items:object({path:string,boardId:string,layerId:string})}
});
const adminChatSchema=object({
  action:{type:'string',enum:['reply','draft','queue','queue_existing','edit_draft','append_draft','delete_drafts','delete_all_drafts']},
  reply:string,cardId:string,cardIds:{type:'array',items:string},
  requestedCount:{type:'integer',description:'Total requested cards to create or edit, counting the entire list before generation. Zero for other actions.'},
  edits:{type:'array',description:'One entry per draft in cardIds, in order. Empty for non-edits.',
    items:object({cardId:string,title:string,description:string,criteria,
      gitBranch:{type:'string',description:'New local branch when explicitly requested, empty for unchanged.'},
      replacements:{type:'array',description:'Exact substitutions in this description. Empty replacement removes the matched text.',
        items:object({find:string,replace:string})}})},
  cards:{type:'array',maxItems:cardsPerMessage,items:cardSchema}
});

const key=value=>value.trim().normalize('NFKC').replace(/\s+/g,' ').toLowerCase();
const picture=/\.(png|jpe?g|webp|gif|bmp|avif)$/i;
function requestedImages(latest) {
  // Only count a filename list when the user explicitly wants one card per item.
  if (!/(?:на|для|по)\s+(?:кажд\p{L}*|1|один|одну)\s+(?:референс|файл|картин|изображен)|(?:1|один|одна)\s+референс\s*[-—–=]\s*(?:1|одна)\s+задач|one\s+(?:card|task)\s+per/iu.test(latest)) return [];
  const names=latest.split(/\r?\n/).map(line=>line.replace(/^\s*(?:\d+[.)]|[-*•])\s*/,'').trim())
    .filter(line=>picture.test(line)).map(line=>key(path.basename(line)));
  return names.length>1 ? names : [];
}

async function referenceFile(ref,{office,projectTools,referenceEditor,chatOptions}) {
  if (ref.path && !ref.boardId && !ref.layerId) {
    const source=projectTools.resolvePath(ref.path);
    if (!picture.test(source) || !fs.lstatSync(source).isFile()) throw new Error('Нужен файл изображения из проекта.');
    return {source,name:path.basename(source)};
  }
  if (!ref.path && ref.boardId && ref.layerId) {
    return referenceEditor.attachImage(office,ref.boardId,ref.layerId,async(file,name)=>{
      const source=path.join(chatOptions.cwd,randomUUID()+'.png');
      await fs.promises.copyFile(file,source,fs.constants.COPYFILE_EXCL);
      return {source,name:path.basename(name)};
    });
  }
  throw new Error('Укажите один источник изображения из проекта или с доски.');
}

async function prepareCards(plan,context) {
  const {latest,office,store,chatOptions}=context;
  const images=requestedImages(latest);
  const count=images.length || Number(latest.match(/(?:создай(?:те)?|создать|заведи|сделай|create)\s+(\d+)\s+(?:задач|карточ|черновик|tasks?|cards?)/iu)?.[1]) || plan.requestedCount;
  if (!Number.isInteger(count) || count<1 || count>cardsPerMessage) throw new Error('За одно сообщение можно создать от 1 до '+cardsPerMessage+' карточек.');
  if (plan.cards.length!==count) throw new Error('Запрошено карточек — '+count+', подготовлено — '+plan.cards.length+'.');
  const executors=store.discussionExecutors(office);
  const titles=new Set(), inputs=[];
  for (const card of plan.cards) {
    chatOptions.signal.throwIfAborted();
    const title=required(card.title,'Название задачи').slice(0,180);
    if (titles.has(key(title))) throw new Error('Повторяется название карточки «'+title+'».');
    titles.add(key(title));
    if (!kinds.includes(card.kind)) throw new Error('Неизвестный тип карточки.');
    const compatible=executors.filter(a=>a.kinds.includes(card.kind));
    const workers=compatible.filter(a=>a.role==='worker');
    const assignedAgentId=card.assignedAgentId.trim() || (count>1 && workers.length===1 ? workers[0].id : '');
    if (assignedAgentId && !compatible.some(a=>a.id===assignedAgentId)) {
      throw new Error('Для «'+title+'» нужен доступный исполнитель выбранного типа.');
    }
    const {description,gitBranch}=ProjectGit.draftFields(required(card.description,'Описание задачи'),card.gitBranch,latest);
    const attachments=[];
    for (const ref of card.references) attachments.push(await referenceFile(ref,context));
    inputs.push({title,afterReview:card.afterReview,requireAcceptance:card.requireAcceptance,description:description.slice(0,5000),execution:{mode:'base'},
      kind:card.kind,criteria:[...new Set((card.criteria||[]).flatMap(Requirements.criterionLines))].join('\n'),
      tags:[Requirements.definition(card.kind).tag],contextDisabled:true,assignedAgentId,gitBranch,
      gitCreate:!!gitBranch && card.createIfMissing,attachments});
  }
  if (images.length) {
    const expected=new Set(images), seen=new Set();
    for (const input of inputs) {
      const matches=input.attachments.map(file=>key(file.name)).filter(name=>expected.has(name));
      if (matches.length!==1 || seen.has(matches[0])) throw new Error('Для каждой карточки нужен свой референс из списка. Проверьте «'+input.title+'».');
      input.referenceKey=matches[0];
      seen.add(input.referenceKey);
    }
  }
  return inputs;
}

async function prepareBatch(context,prepare) {
  const {office,projectTools,bridge,chatOptions,plan}=context;
  projectTools.checkAdmin(office);
  try { return await prepare(plan,context); }
  catch (error) {
    // Re-plan once before any write. Never replay side effects or escalate a draft into a queued job.
    projectTools.checkAdmin(office);
    const retry=await bridge.run({...chatOptions,adminPlanRepair:true,
      dynamicTools:chatOptions.dynamicTools.filter(tool=>/^office_(list|find|read|inspect)_/.test(tool.name)),
      prompt:chatOptions.prompt+'\nNo cards were saved. Correct the entire '+plan.action+' batch. Validation error: '+
        JSON.stringify(error.message)+'\nPrevious proposal (reference only): '+JSON.stringify(plan)});
    projectTools.checkAdmin(office);
    const corrected=JSON.parse(retry.text);
    if (corrected.action!==plan.action) throw error;
    return prepare(corrected,context);
  }
}

async function createChatCards(context) {
  const {store,office,projectTools,chatId,plan}=context;
  if (!['draft','queue'].includes(plan.action)) throw new Error('Админ вернул неизвестное действие для карточки.');
  const inputs=await prepareBatch(context,prepareCards);
  const admin=projectTools.checkAdmin(office);
  const queueAuthor=plan.action==='queue'?admin.name:undefined;
  const results=store.createChatCards(office,inputs,{chatId,queueAuthor});
  const created=results.filter(row=>row.created).length;
  const lines=results.map(({task,created})=>{
    const executor=office.agents.find(a=>a.id===task.assignedAgentId);
    return '- '+[task.cardId,task.title,executor?.name,task.gitBranch,task.afterReview?.length && ReviewQueue.describe(task.afterReview), !created && 'уже существовала, без изменений'].filter(Boolean).join(' · ');
  });
  return (queueAuthor?'Создано и поставлено в очередь':'Создано черновиков')+' — '+created+
    (created<results.length?'. Уже существовало — '+(results.length-created):'')+'.\n\n'+lines.join('\n');
}

function draftChanges(before,edit,append,visible) {
  const title=edit.title.trim(), description=edit.description.trim();
  const replacements=edit.replacements;
  if (append && (title || replacements.length)) throw new Error('Дополнение не должно менять название или заменять текст.');
  if (description && replacements.length) throw new Error('Используйте либо замену фрагментов, либо новое описание.');
  if (!append && !visible && (description || replacements.length || edit.criteria!==null)) {
    throw new Error('Сначала прочитайте описание и критерии '+before.cardId+' через office_read_card overview.');
  }
  const changes={};
  if (title && title!==before.title) {
    if (title.length>180) throw new Error('Название длиннее 180 символов.');
    changes.title=title;
  }
  const original=before.description||'';
  let value=original;
  if (description && !append) value=description;
  if (description && append && !original.split('\n\n').includes(description)) {
    value=[original,description].filter(Boolean).join('\n\n');
  }
  for (const {find,replace} of replacements) {
    if (!find.trim() || !value.includes(find)) throw new Error('Не найден точный фрагмент в '+before.cardId+'.');
    value=value.replaceAll(find,()=>replace);
  }
  const branch=edit.gitBranch?.trim();
  if (branch && branch!==before.gitBranch) {
    changes.gitBranch=ProjectGit.checkName(branch);
    changes.gitCreate=false;
    changes.gitCreateIfMissing=false;
  }
  if (branch) value=ProjectGit.draftFields(value,branch).description;
  if (value!==original) {
    if (!value.trim()) throw new Error('Замена очистила бы всё описание '+before.cardId+'.');
    if (value.length>Math.max(5000,original.length)) throw new Error('Слишком длинное описание '+before.cardId+'.');
    changes.description=value;
  }
  if (edit.criteria!==null) {
    const lines=append?[before.criteria,...edit.criteria]:edit.criteria;
    const criteria=[...new Set(lines.flatMap(Requirements.criterionLines))].join('\n');
    if (criteria!==(before.criteria||'')) changes.criteria=criteria;
  }
  return changes;
}

// Check the model's selection without ever expanding it to unrequested cards.
function checkDraftSelection(latest,targets,edits) {
  const command=key(latest);
  const count=command.match(/(?<![\p{L}\p{N}-])(\d+)\s+(?:карточ(?:ек|ки|ку)|черновик(?:а|ов)?|задач(?:и|у)?|drafts?|cards?)(?!\p{L})/u);
  if (count && Number(count[1])!==edits.size) throw new Error('Ожидается правок — '+count[1]+'.');
  const prefixes=new Set([...targets.keys()].map(id=>id.slice(0,id.lastIndexOf('-')+1)));
  const explicit=new Set();
  for (const prefix of prefixes) {
    const stem=RegExp.escape(prefix);
    const pattern=new RegExp('(?<![\\p{L}\\p{N}])'+stem+'(\\d+)(?:\\s*(?:[-–—]|по|до)\\s*(?:'+stem+')?(\\d+))?(?!\\d)','gu');
    for (const [,start,end=start] of command.matchAll(pattern)) {
      const first=Number(start), last=Number(end);
      if (!Number.isSafeInteger(last) || first>last || last-first>=targets.size) {
        throw new Error('Проверьте диапазон черновиков '+prefix+start+'–'+end+'.');
      }
      for (let n=first;n<=last;n++) explicit.add(prefix+n);
    }
  }
  if (explicit.size && !/(?:кроме|за исключением|по образцу|как в |except|like )/u.test(command)) {
    for (const id of explicit) if (!edits.has(id)) throw new Error('В списке пропущена карточка '+id+'.');
    if (edits.size!==explicit.size) throw new Error('Список правок выходит за пределы указанных номеров.');
  }
  if (explicit.size===0 && edits.size===1 && targets.size>1 &&
      /по одн(?:ому|ой)|одн[ау]\s+за\s+другой|one (?:by one|at a time)|вс(?:е|ех|ем)\s+(?:эти\s+)?(?:карточ|черновик|задач)/u.test(command)) {
    throw new Error('Обработайте весь запрошенный список. Верните все номера и правки в одном ответе.');
  }
}

function prepareEdits(plan,{drafts,visibleDrafts,projectTools,office,latest,plan:first}) {
  const targets=new Map(drafts.map(draft=>[key(draft.cardId),draft]));
  const ids=plan.cardIds.map(key);
  const edits=new Map(plan.edits.map(edit=>[key(edit.cardId),edit]));
  if (!ids.length || ids.length!==plan.requestedCount || new Set(ids).size!==ids.length ||
      edits.size!==ids.length || plan.edits.length!==ids.length || ids.some(id=>!edits.has(id))) {
    throw new Error('Укажите полный список cardIds и отдельную правку для каждого черновика. Заявлено '+plan.requestedCount+', правок '+plan.edits.length+'.');
  }
  // The retry may fill gaps, but cannot silently drop a previously identified target.
  if (first.requestedCount>ids.length || first.cardIds.some(id=>targets.has(key(id)) && !edits.has(key(id)))) {
    throw new Error('Пропущены карточки исходной серии.');
  }
  checkDraftSelection(latest,targets,edits);
  return ids.map(id=>{
    const before=targets.get(id);
    if (!before) throw new Error('Черновик «'+id+'» не найден в текущем офисе.');
    const visible=visibleDrafts.has(before.id) || projectTools.hasReadCard(office.tasks.find(task=>task.id===before.id));
    return {before,changes:draftChanges(before,edits.get(id),plan.action==='append_draft',visible)};
  });
}

async function editChatDrafts(context) {
  const {store,office,plan,projectTools}=context;
  if (!['edit_draft','append_draft'].includes(plan.action)) throw new Error('Неизвестная правка черновиков.');
  const edits=await prepareBatch(context,prepareEdits);
  projectTools.checkAdmin(office);
  store.editDrafts(office.id,edits);
  const changed=[],unchanged=[];
  for (const {before,changes} of edits) (Object.keys(changes).length ? changed : unchanged).push(before.cardId);
  return ['Обновлено черновиков — '+changed.length+' из '+edits.length+'.',
    changed.length && 'Обновлены — '+changed.join(', ')+'.',
    unchanged.length && 'Без изменений — '+unchanged.join(', ')+'.'].filter(Boolean).join('\n');
}

module.exports={adminChatSchema,createChatCards,editChatDrafts};
