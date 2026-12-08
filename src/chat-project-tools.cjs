const fs = require('node:fs/promises');
const { realpathSync } = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { projectTools, referenceBoardTools, readProject, resolveProjectPath } = require('./scheduler.cjs');
const ProjectGit = require('./project-git.cjs');
const { resultVersions } = require('./results.cjs');
const { inspectBlend } = require('./blend-inspection.cjs');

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

function chatProjectTools({store, officeId, referenceEditor, referenceLibrary, nativeImage, signal, excluded = [], consultation}) {
  store.office(officeId);
  const boundProject = store.project(officeId);
  const folder = consultation ? consultation.project : boundProject;
  const project = folder && realpathSync.native(folder);
  const protectedRoots = excluded.map(root=>{
    try { return realpathSync.native(root); }
    catch { return root; }
  });
  const available = tools.filter(item=>{
    if (item===listProject || item.name===readProjectFile.name) return Boolean(project);
    return !consultation || boardNames.has(item.name) || ['office_read_card','office_read_card_file'].includes(item.name);
  });
  function card(office, id) {
    const key = String(id || '').trim().toLowerCase();
    const task = office.tasks.find(item=>item.cardId.toLowerCase()===key);
    if (!task) throw new Error('Карточка не найдена в текущем проекте.');
    return task;
  }
  return {
    tools:available,
    async call(name,args={}) {
      signal?.throwIfAborted();
      if (!available.some(tool=>tool.name===name)) throw new Error('Инструмент недоступен в чате.');
      const current = store.office(officeId);
      if (consultation && !current.tasks.includes(consultation.task)) throw new Error('Карточка больше недоступна.');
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
        if (consultation?.branch && await ProjectGit.current(project,signal)!==consultation.branch) throw new Error('Ветка карточки изменилась.');
        const allowed=consultation?.allowedRoots;
        if (name===listProject.name) return readProject(name,args,project,protectedRoots,undefined,undefined,allowed);
        const source=resolveProjectPath(args,project,protectedRoots,allowed);
        const options={path:args.path,offset:args.offset,page:args.page};
        return readMaterial(source,path.basename(source),options,nativeImage,signal,
          ()=>readProject(name,options,project,protectedRoots,undefined,undefined,allowed));
      }
      if (name==='office_find_cards') {
        const terms = brief(args.query,200).toLowerCase().trim().split(/\s+/);
        const matches = current.tasks.filter(task=>terms.every(term=>
          [task.cardId,task.title,task.description].join(' ').toLowerCase().includes(term)));
        const start = Number.isSafeInteger(args.offset) && args.offset>=0 ? args.offset : 0;
        return JSON.stringify({cards:matches.slice(start,start+40).map(({cardId,title,status,kind})=>({cardId,title,status,kind})),
          nextOffset:start+40<matches.length?start+40:null});
      }
      const task = card(current,args.cardId);
      if (consultation && consultation.task!==task) throw new Error('Откройте материалы текущей карточки.');
      if (name==='office_read_card') {
        const latest=resultVersions(task).at(-1);
        return JSON.stringify({cardId:task.cardId,title:task.title,status:task.status,kind:task.kind,
          description:brief(task.description,12000),criteria:brief(task.criteria,4000),refs:task.refs,
          discussion:(task.comments||[]).slice(-16).map(({author,text})=>({author,text:brief(text,1000)})),
          files:[...(task.attachments||[]).map(file=>fileInfo(file,'input')),
            ...(latest?.files||[]).map(file=>fileInfo(file,'output'))].slice(0,120),
          result:brief(latest?.body,8000)});
      }
      if (!['input','output'].includes(args.kind)) throw new Error('Укажите вид вложения.');
      const records=args.kind==='input'?task.attachments:task.outputs;
      const record=records?.find(file=>file.id===args.id);
      if (!record) throw new Error('Файл не найден в этой карточке.');
      return readMaterial(store.file(officeId,task.id,record.id,args.kind),record.name,args,nativeImage,signal);
    }
  };
}

module.exports = { chatProjectTools };
