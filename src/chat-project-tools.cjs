const fs = require('node:fs/promises');
const { realpathSync } = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { downloadDroppedImage } = require('./dropped-image.cjs');
const { projectTools, referenceBoardTools, readProject, resolveProjectPath } = require('./scheduler.cjs');
const ProjectGit = require('./project-git.cjs');
const ReviewQueue=require('./review-queue.cjs');
const AdminAttachments=require('./admin-attachments.cjs');
const { resultVersions } = require('./results.cjs');
const { inspectBlend } = require('./blend-inspection.cjs');
const { adminGit } = require('./admin-git.cjs');
const { sinceReset } = require('./card-sessions.cjs');
const { adminCardTools } = require('./admin-card-tools.cjs');
const { chatSkills } = require('./chat-skills.cjs');

const tool = (name, description, properties, required = []) => ({
  name, description, inputSchema: { type:'object', properties, required, additionalProperties:false }
});
const string = {type:'string'};
const offset = {type:'integer', minimum:0};
const page = {type:'integer', minimum:1, description:'PDF page number, starting at 1. Follow nextPage and reset offset on each new page.'};
const [listProject, readProjectFile] = projectTools;
const moveReferences = tool('office_move_reference_layers',
  'Move existing layers on a reference board in the current project by dx and dy in canvas units. Inspect the board first for IDs, positions and sizes. Use separate calls for layers that need different offsets.',
  {boardId:string,layerIds:{type:'array',items:string,minItems:1},dx:{type:'number'},dy:{type:'number'}},
  ['boardId','layerIds','dx','dy']);
const tools = [
  listProject,
  tool(readProjectFile.name, 'Read a file in the current project. Returns text (including PDF by page), an image preview, or Blender geometry when supported.', {path:string,offset,page}, ['path']),
  ...referenceBoardTools,
  moveReferences,
  tool('office_find_cards','List or search task cards in the current project by number, title or description.',{query:string,offset}),
  tool('office_read_card','Read a task card, recent discussion, and its input and result file IDs.',{cardId:string},['cardId']),
  tool('office_read_card_file','View or read a file attached to a task card. Use the ID and kind returned by office_read_card.',{
    cardId:string,id:string,kind:{type:'string',enum:['input','output']},offset,page
  },['cardId','id','kind'])
];

const sourceProperties={
  sourceCardId:string,fileId:string,kind:{type:'string',enum:['input','output']},
  path:{type:'string',description:'Source path relative to this project.'},
  url:{type:'string',description:'Direct HTTP(S) image URL.'}
};
const adminTools=[
  tool('office_attach_file','Attach one existing card file, project file or downloaded image to a draft, clarification or idle paused card in this project. Preserves pause and status. Supply exactly one source: sourceCardId+fileId+kind, path, or url.',
    {...sourceProperties,cardId:string},['cardId']),
  tool('office_add_reference_image','Add an image from an existing card file, project file or direct image URL to a reference board in this project. SVG is converted to PNG.',
    {...sourceProperties,boardId:string},['boardId']),
  tool('office_copy_file_to_project','Copy a card or project file to a relative project destination, for example Инструкции/Live2D.md. Supply exactly one source. Set overwrite only for an explicit replacement request.',
    {...sourceProperties,destination:string,overwrite:{type:'boolean'}},['destination'])
];
const boardNames = new Set(referenceBoardTools.map(item=>item.name));
const picture = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;
const readable = /\.(txt|md|markdown|csv|tsv|json|xml|yaml|yml|rtf|log|ini|toml|cs|js|ts|py|html|css|shader|glsl|hlsl|gltf|obj|mtl|usda|svg)$/i;
const brief = (value, limit) => String(value || '').slice(0,limit);
const fileInfo = ({id,name,size}, kind) => ({id,name,size,kind});

async function readPdf(filename, args, signal) {
  signal = AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]);
  signal.throwIfAborted();
  const worker = new Worker(path.join(__dirname, 'pdf-text-worker.mjs'), {
    resourceLimits: {maxOldGenerationSizeMb: 256},
    workerData: {
      filename,
      page: Number.isSafeInteger(args.page) && args.page > 0 ? args.page : 1,
      offset: Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0
    }
  });
  const {promise, resolve, reject} = Promise.withResolvers();
  const abort = () => reject(signal.reason);
  signal.addEventListener('abort', abort, {once:true});
  worker.once('message', resolve);
  worker.once('error', reject);
  worker.once('exit', () => reject(new Error('Чтение PDF прервалось.')));
  try { return await promise; }
  finally {
    signal.removeEventListener('abort', abort);
    await worker.terminate();
  }
}

async function readMaterial(filename, name, args, nativeImage, signal, readText) {
  const stat = await fs.stat(filename);
  if (!stat.isFile()) throw new Error('Выберите обычный файл.');
  if (/\.pdf$/i.test(name)) {
    if (stat.size > 64 * 1024 * 1024) throw new Error('PDF превышает лимит чтения 64 МБ.');
    return JSON.stringify({name, ...await readPdf(filename, args, signal)});
  }
  if (picture.test(name) && stat.size <= 24*1024*1024) {
    const image = nativeImage.createFromPath(filename);
    if (!image.isEmpty()) {
      const {width,height} = image.getSize();
      const preview = Math.max(width,height)>1200 ? image.resize(width>=height?{width:1200}:{height:1200}) : image;
      return {text:name,image:preview.toDataURL()};
    }
  }
  if (/\.blend$/i.test(name)) return JSON.stringify({name,...await inspectBlend(filename,signal)});
  if (!readable.test(name)) return JSON.stringify({name,size:stat.size,binary:true});
  if (readText) return readText();
  const start = Number.isSafeInteger(args.offset) && args.offset>=0 ? args.offset : 0;
  const handle = await fs.open(filename,'r');
  try {
    const chunk = Buffer.alloc(Math.min(32768,Math.max(0,stat.size-start)));
    const {bytesRead} = await handle.read(chunk,0,chunk.length,start);
    return JSON.stringify({name,text:chunk.subarray(0,bytesRead).toString('utf8'),
      nextOffset:start+bytesRead<stat.size?start+bytesRead:null});
  } finally { await handle.close(); }
}

// An excluded directory may exist only on another Git branch. Resolve its
// existing ancestors so the exclusion uses the same root as the checkout.
function protectedPath(root) {
  const absolute = path.resolve(root);
  let current = absolute;
  for (;;) {
    try { return path.join(realpathSync.native(current), path.relative(current, absolute)); }
    catch (error) {
      const parent = path.dirname(current);
      if (parent === current || error.code !== 'ENOENT') return absolute;
      current = parent;
    }
  }
}

function chatProjectTools({store, officeId, referenceEditor, referenceLibrary, nativeImage, signal, excluded = [], admin=false,
  adminId,agentId=adminId,chatId,fileIds=[],scheduler,latest,renderImage,consultation,otherChatBusy,confirmGit,confirmCleanup}) {
  store.office(officeId);
  const boundProject = store.project(officeId);
  const folder = consultation ? consultation.project : boundProject;
  const project = folder && realpathSync.native(folder);
  const protectedRoots = excluded.map(protectedPath);
  const available = tools.filter(item=>{
    if (item===listProject || item.name===readProjectFile.name) return Boolean(project);
    return !consultation || boardNames.has(item.name) || ['office_read_card','office_read_card_file'].includes(item.name);
  });
  const writableTools=admin && !consultation ? adminTools.filter(item=>project || item.name!=='office_copy_file_to_project') : [];
  const controls=admin && adminId && scheduler && !consultation &&
    adminCardTools({store,officeId,adminId,scheduler,latest,signal,confirmGit,confirmCleanup});
  function resolvePath(relative) {
    if (!project || store.project(officeId)!==boundProject) throw new Error('Рабочая папка проекта недоступна.');
    return resolveProjectPath({path:relative},project,protectedRoots);
  }
  const skills=agentId ? chatSkills({store,officeId,agentId,chatId,fileIds,latest,signal,
    admin:controls,resolvePath}) : null;
  const git=controls && project ? adminGit({root:project,store,officeId,scheduler,signal,latest,protectedRoots,
    check:controls.check,otherChatBusy,confirmGit}) : null;
  const enabledTools=[...available.map(item=>controls && item.name===controls.readTool.name?controls.readTool:item),
    ...writableTools,...(controls?[controls.manageTool,controls.clearTool,controls.replanTool]:[]),...(git?.tools||[]),...(skills?.tools||[])];
  const enabledNames=new Set(enabledTools.map(tool=>tool.name));
  function card(office, id) {
    const key = String(id || '').trim().toLowerCase();
    const task = office.tasks.find(item=>item.cardId.toLowerCase()===key);
    if (!task) throw new Error('Карточка не найдена в текущем проекте.');
    return task;
  }
  return {
    tools:enabledTools,
    checkAdmin:controls?.check, hasReadCard:controls?.hasRead, resolvePath,
    skills:skills?.context || [],
    async call(name,args={}) {
      signal?.throwIfAborted();
      if (!enabledNames.has(name)) throw new Error('Инструмент недоступен в чате.');
      const current = store.office(officeId);
      if (controls) controls.check(current);
      if (git?.tools.some(tool=>tool.name===name)) return git.call(name,args);
      if (consultation && !current.tasks.includes(consultation.task)) throw new Error('Карточка больше недоступна.');
      if (skills?.tools.some(tool=>tool.name===name)) return skills.call(current,name,args);
      if(writableTools.some(tool=>tool.name===name)) {
        const folder=await fs.mkdtemp(path.join(os.tmpdir(),'minion-chat-file-'));
        try {
          if(store.project(officeId)!==boundProject) throw new Error('Рабочая папка проекта изменилась.');
          if([Boolean(args.sourceCardId || args.fileId),Boolean(args.path),Boolean(args.url)].filter(Boolean).length!==1) throw new Error('Укажите один источник файла.');
          let source,displayName,origin;
          let verifyTransfer=()=>{};
          if(args.sourceCardId || args.fileId) {
            const task=card(current,args.sourceCardId);
            if(!['input','output'].includes(args.kind)) throw new Error('Укажите вид файла.');
            const record=(args.kind==='input'?task.attachments:task.outputs)?.find(file=>file.id===args.fileId);
            if(!record) throw new Error('Файл отсутствует в карточке текущего проекта.');
            if (args.kind==='output') {
              origin={origin:task,file:record,versionId:resultVersions(task).at(-1)?.id};
              verifyTransfer=()=>{
                const target=name==='office_attach_file' && card(current,args.cardId);
                if (target && target.afterReview?.some(d=>d.id===task.id && d.requireAcceptance) && !ReviewQueue.canTransfer(task,record,target))
                  throw Error('Для этой зависимости нужна личная приёмка текущей версии '+task.cardId+'.');
                if (!current.tasks.includes(task) || !ReviewQueue.canTransfer(task,record))
                  throw Error('Передача результата доступна только после успешного ревью или вашей приёмки текущей версии '+task.cardId+'. Используйте schedule с afterReview для следующего этапа.');
              };
              verifyTransfer();
            }
            source=store.file(officeId,task.id,record.id,args.kind);
            displayName=path.basename(record.name);
          } else if(args.path) {
            if(!project) throw new Error('Привяжите папку проекта.');
            source=resolveProjectPath({path:args.path},project,protectedRoots);
            displayName=path.basename(source);
          } else {
            const image=await downloadDroppedImage(args.url);
            signal?.throwIfAborted();
            source=path.join(folder,image.name);displayName=image.name;
            await fs.writeFile(source,image.bytes);
          }
          if(!(await fs.stat(source)).isFile()) throw new Error('Нужен обычный файл.');
          signal?.throwIfAborted();
          verifyTransfer();
          if(name==='office_attach_file') {
            const target=card(current,args.cardId);
            controls?.check(current);
            AdminAttachments.checkIdle(scheduler,current,target);
            const [file]=store.attachAdminInputs(current,target,[origin || {source,name:displayName}]);
            return JSON.stringify({cardId:target.cardId,held:!!target.held,status:target.status,
              ...(file?{file:fileInfo(file,'input')}:{alreadyAttached:true})});
          }
          if(name==='office_add_reference_image') {
            referenceLibrary.board(current,args.boardId);
            if(/\.svg$/i.test(displayName) && renderImage) {
              const svg=path.join(folder,'source.svg');
              await fs.copyFile(source,svg);
              const result=await renderImage(folder,{source:'source.svg',output:'preview.png',width:1600,height:1200},signal);
              source=result.file;displayName=displayName.replace(/\.svg$/i,'.png');
            }
            await referenceEditor.exportImage(current,args.boardId,source,displayName);
            return JSON.stringify({boardId:args.boardId,name:displayName,added:true});
          }
          if(!project || typeof args.destination!=='string' || !args.destination) throw new Error('Укажите путь назначения в проекте.');
          if(path.isAbsolute(args.destination) || /[:\x00-\x1f]/.test(args.destination) || args.destination.split(/[\\/]/).some(part=>part.toLowerCase()==='.git' || /[. ]$/.test(part))) throw new Error('Укажите относительный путь внутри проекта.');
          const destination=path.resolve(project,args.destination);
          let parent=path.dirname(destination);
          while(!require('node:fs').existsSync(parent)) {
            const next=path.dirname(parent);
            if(next===parent) throw new Error('Папка назначения недоступна.');
            parent=next;
          }
          resolveProjectPath({path:path.relative(project,parent)||'.'},project,protectedRoots);
          const relative=path.relative(project,destination);
          if(!relative || relative==='..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative) ||
              protectedRoots.some(root=>destination===root || destination.startsWith(root+path.sep))) throw new Error('Путь назначения вне доступной папки проекта.');
          await fs.mkdir(path.dirname(destination),{recursive:true});
          if(require('node:fs').existsSync(destination)) {
            resolveProjectPath({path:path.relative(project,destination)},project,protectedRoots);
            if(!args.overwrite) {
              if((await fs.readFile(source)).equals(await fs.readFile(destination))) return JSON.stringify({path:relative,copied:true,unchanged:true});
              throw new Error('Файл уже существует. Для запрошенной замены укажите overwrite.');
            }
          }
          const temporary=destination+'.'+randomUUID()+'.tmp';
          try {
            await fs.copyFile(source,temporary);
            signal?.throwIfAborted();
            if(args.overwrite) await fs.rename(temporary,destination);
            else { await fs.copyFile(temporary,destination,require('node:fs').constants.COPYFILE_EXCL); }
          } finally { await fs.unlink(temporary).catch(()=>{}); }
          return JSON.stringify({path:relative,copied:true});
        } finally { await fs.rm(folder,{recursive:true,force:true}); }
      }
      if (name===moveReferences.name) {
        const {boardId,layerIds,dx,dy}=args;
        if (typeof boardId!=='string' || !boardId || !Array.isArray(layerIds) ||
            !layerIds.length || !layerIds.every(id=>typeof id==='string' && id) ||
            !Number.isFinite(dx) || !Number.isFinite(dy)) {
          throw new Error('Укажите доску, слои и смещение по двум осям.');
        }
        return referenceEditor.agentTool(current,'office_manage_reference_board',
          {operation:'move-layers',boardId,layerIds,dx,dy},undefined,signal);
      }
      if (boardNames.has(name)) {
        if (name==='office_find_references' && !args.boardId && !args.query) {
          return JSON.stringify(referenceLibrary.info(current));
        }
        return referenceEditor.agentTool(current,name,args,undefined,signal);
      }
      if (name===listProject.name || name===readProjectFile.name) {
        if (!project || store.project(officeId)!==boundProject) throw new Error('Рабочая папка проекта изменилась или недоступна.');
        if (consultation?.branch) {
          const branch=await ProjectGit.current(project,signal) || ProjectGit.parkedBranch(store.localRoot,project);
          if (branch!==consultation.branch) throw new Error('Ветка карточки изменилась.');
        }
        const allowed=consultation?.allowedRoots;
        if (name===listProject.name) return readProject(name,args,project,protectedRoots,undefined,undefined,allowed);
        const source=resolveProjectPath(args,project,protectedRoots,allowed);
        const options={path:args.path,offset:args.offset,page:args.page};
        return readMaterial(source,path.basename(source),options,nativeImage,signal,
          ()=>readProject(name,options,project,protectedRoots,undefined,undefined,allowed));
      }
      if (name==='office_find_cards') {
        const terms = brief(args.query,200).toLowerCase().trim().split(/\s+/);
        const agents=controls && new Map(current.agents.map(agent=>[agent.id,agent.name]));
        const matches = current.tasks.filter(task=>{
          const fields=[task.cardId,task.title,task.description];
          if (agents) fields.push(task.status,task.blocked,agents.get(task.activeAgentId),
            agents.get(task.assignedAgentId),agents.get(task.workerId),agents.get(task.reviewerId));
          const content=fields.join(' ').toLowerCase();
          return terms.every(term=>content.includes(term));
        });
        const start = Number.isSafeInteger(args.offset) && args.offset>=0 ? args.offset : 0;
        return JSON.stringify({cards:matches.slice(start,start+40).map(task=>({cardId:task.cardId,title:task.title,status:task.status,kind:task.kind,
          ...(controls && controls.summary(task,current))})),
          nextOffset:start+40<matches.length?start+40:null});
      }
      if (controls && name===controls.replanTool.name) {
        if (!Array.isArray(args.cards) || !args.cards.length || Object.keys(args).some(k=>k!=='cards'))
          throw Error('Укажите список карточек с новыми зависимостями.');
        return controls.replan(current,args.cards.map(row=>{
          if (typeof row?.cardId!=='string' || Object.keys(row).some(k=>!['cardId','afterReview','requireAcceptance','resume'].includes(k)) ||
              (row.resume!==undefined && typeof row.resume!=='boolean') ||
              (row.afterReview===undefined && row.requireAcceptance===undefined && !row.resume))
            throw Error('Для перепланирования укажите только cardId и условия afterReview, requireAcceptance или resume.');
          return {...row,task:card(current,row.cardId)};
        }));
      }
      if (controls && name===controls.clearTool.name) {
        if (!Array.isArray(args.cardIds) || Object.keys(args).some(k=>k!=='cardIds')) throw Error('Укажите список карточек.');
        return controls.clear(current,args.cardIds.map(id=>card(current,id)));
      }
      const task = card(current,args.cardId);
      if (consultation && consultation.task!==task) throw new Error('Откройте материалы текущей карточки.');
      if (controls && name===controls.manageTool.name) return controls.manage(current,task,args);
      if (name==='office_read_card') {
        const latest=resultVersions(task).at(-1);
        let variant=0;
        const overview={cardId:task.cardId,title:task.title,status:task.status,kind:task.kind,
          description:brief(task.description,12000),criteria:brief(task.criteria,4000),refs:task.refs,
          discussion:sinceReset(task).slice(-16).map(({author,text})=>({author,text:brief(text,1000)})),
          files:[...(task.attachments||[]).map(file=>fileInfo(file,'input')),
            ...(latest?.files||[]).map(file=>({...fileInfo(file,'output'),relativePath:file.relativePath,
              ...(/\.(png|jpe?g|webp|gif|bmp|avif|svg|tiff?)$/i.test(file.relativePath||file.name) && {variant:++variant})}))].slice(0,120),
          result:brief(latest?.body,8000)};
        return controls?controls.read(current,task,args,overview):JSON.stringify(overview);
      }
      if (!['input','output'].includes(args.kind)) throw new Error('Укажите вид вложения.');
      const records=args.kind==='input'?task.attachments:task.outputs;
      const record=records?.find(file=>file.id===args.id);
      if (!record) throw new Error('Файл не найден в этой карточке.');
      return readMaterial(store.file(officeId,task.id,record.id,args.kind),record.name,args,nativeImage,signal);
    }
  };
}

module.exports = { chatProjectTools, readMaterial };
