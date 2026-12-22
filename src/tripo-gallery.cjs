'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {StudioClient}=require('./tripo-studio.cjs');
const {downloadThumbnail,imageExtension}=require('./public-images.cjs');
const {exportFbx}=require('./tripo-export.cjs');

const digest=(...parts)=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const rows=(entry,mode)=>mode==='studio'?entry?.studio?.jobs || []:entry?.jobs || [];
const binding=(entry,mode)=>mode==='studio'?entry?.studio?.id:entry?.secret;
const rowKey=row=>row.key || row.taskId;
const identity=(office,entry,mode,row)=>digest(office.id,entry.project,mode,rowKey(row));
const validId=value=>typeof value==='string' && /^[\w.-]{1,160}$/.test(value);
const credit=value=>Number.isFinite(value) && value>=0;
const isExport=row=>row.name==='tripo_export_model';

function validGlb(bytes) {
  return Buffer.isBuffer(bytes) && bytes.length>=20 && bytes.length<=256*1024*1024 &&
    bytes.toString('ascii',0,4)==='glTF' && bytes.readUInt32LE(4)===2 &&
    bytes.readUInt32LE(8)===bytes.length && bytes.toString('ascii',16,20)==='JSON';
}

// Older journals only contain an unordered list of IDs. A matching source model
// within the same card context is evidence of a shared asset. Date proximity isn't.
function galleryItems(office,entry) {
  if (!entry) return [];
  const cards=new Map(office.tasks.map(t=>[t.cardId,t]));
  const items=[];
  for (const mode of ['studio','api']) {
    const all=rows(entry,mode).slice().sort((a,b)=>a.created.localeCompare(b.created));
    const groups=new Map();
    const byModel=new Map();
    const step=row=>({
      id:identity(office,entry,mode,row),name:row.name || 'generation',status:row.status,created:row.created,
      cost:credit(row.cost)?row.cost:credit(row.manualCost)?row.manualCost:null,
      manual:!credit(row.cost) && credit(row.manualCost),version:row.version
    });
    function group(row) {
      const card=cards.get(row.cardId);
      const item={...step(row),mode,cardId:row.cardId,taskId:card?.id,title:card?.title || row.title || row.cardId,
        steps:[step(row)]};
      groups.set(row,item);
      items.push(item);
      return item;
    }
    for (const row of all.filter(r=>!isExport(r))) {
      group(row);
      for (const model of row.modelIds || row.ids || []) byModel.set(row.context+':'+model,row);
    }
    for (const row of all.filter(isExport)) {
      const matches=new Set((row.sourceModelId?[row.sourceModelId]:row.ids || []).map(id=>byModel.get(row.context+':'+id)).filter(Boolean));
      const parent=matches.size===1 && groups.get([...matches][0]);
      if (parent) parent.steps.push(step(row));
      else group(row);
    }
  }
  return items.sort((a,b)=>b.created.localeCompare(a.created));
}

class TripoGallery {
  constructor(bridge,api,preview=downloadThumbnail) {
    this.bridge=bridge;
    this.api=api;
    this.preview=preview;
    this.pending=new Map();
    this.root=path.join(bridge.store.localRoot,'tripo-gallery');
  }
  locate(office,id) {
    const entry=this.bridge.entry(office);
    if (entry && this.bridge.store.state.offices.includes(office)) {
      for (const mode of ['studio','api']) {
        const row=rows(entry,mode).find(r=>identity(office,entry,mode,r)===id);
        if (row && binding(entry,mode)) return {entry,mode,row};
      }
    }
    throw Error('Запись Tripo не найдена в этом проекте.');
  }
  update(office,id,patch) {
    const {entry,mode,row}=this.locate(office,id);
    if (Object.entries(patch).every(([k,v])=>row[k]===v)) return;
    const jobs=rows(entry,mode).map(r=>r===row?{...row,...patch}:r);
    const change=mode==='studio'?{studio:{...entry.studio,jobs}}:{jobs};
    this.bridge.save(office,{...entry,...change});
  }
  setCost(office,id,value) {
    const {row}=this.locate(office,id);
    if (credit(row.cost)) throw Error('Стоимость уже подтверждена Tripo.');
    if (value!==null && (!credit(value) || value>1e8)) throw Error('Укажите расход в кредитах.');
    this.update(office,id,{manualCost:value ?? undefined});
  }
  file(id,ext) {
    if (!/^[0-9a-f]{64}$/.test(id)) throw Error('Некорректная запись галереи.');
    fs.mkdirSync(this.root,{recursive:true,mode:0o700});
    if (!fs.lstatSync(this.root).isDirectory()) throw Error('Недоступен каталог галереи.');
    const file=path.join(this.root,id+ext);
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if (stat && (!stat.isFile() || stat.nlink!==1 || stat.size>(ext==='.img'?5:256)*1024*1024))
      throw Error('Некорректный файл в галерее.');
    return file;
  }
  cache(id,ext,bytes) {
    const target=this.file(id,ext);
    const temp=target+'.'+randomUUID();
    try {
      fs.writeFileSync(temp,bytes,{flag:'wx',mode:0o600});
      fs.renameSync(temp,target);
    } finally { fs.rmSync(temp,{force:true}); }
  }
  remember(office,mode,key,bytes) {
    const entry=this.bridge.entry(office);
    const row=rows(entry,mode).find(r=>rowKey(r)===key);
    if (!row || !validGlb(bytes)) return;
    // A full cache must never break an agent's own delivery.
    try { this.cache(identity(office,entry,mode,row),'.glb',bytes); }
    catch { console.warn('Не удалось сохранить копию GLB в галерее Tripo.'); }
  }
  clear(office,entry,mode) {
    if (!fs.existsSync(this.root)) return;
    for (const provider of mode?[mode]:['studio','api']) for (const row of rows(entry,provider)) {
      for (const ext of ['.img','.glb']) fs.rmSync(this.file(identity(office,entry,provider,row),ext),{force:true});
    }
  }
  async originalModels(office,base,client,check) {
    const matches=new Map();
    const entry=this.bridge.entry(office);
    for(const row of rows(entry,'studio')) {
      if(row.cardId!==base.cardId || !isExport(row) || row.status!=='success') continue;
      const file=this.file(identity(office,entry,'studio',row),'.glb');
      if(!fs.existsSync(file)) continue;
      const sha=createHash('sha256').update(await fs.promises.readFile(file)).digest('hex');
      if(!base.models.some(m=>m.sha256===sha)) continue;
      check();
      let model=row.sourceModelId;
      if(!model) {
        const task=(await client.call('tripo_get_model_task_by_idempotency_key',
          {creation_tool:row.name,idempotency_key:row.key})).task;
        if(!validId(task?.export_id) || !row.ids.includes(task.export_id)) continue;
        const data=(await client.call('tripo_get_model_export',{export_id:task.export_id})).export;
        if(data?.export_id!==task.export_id || !row.ids.includes(data.source_model_id)) continue;
        model=data.source_model_id;
      }
      if(validId(model)) matches.set(sha,model);
    }
    check();
    return matches;
  }
  async load(office,id,kind) {
    if (!['image','model','refresh'].includes(kind)) throw Error('Недопустимый запрос Tripo.');
    const {entry,mode}=this.locate(office,id);
    const key=digest(id,kind,binding(entry,mode));
    if (!this.pending.has(key)) {
      const work=this.read(office,id,kind).finally(()=>this.pending.delete(key));
      this.pending.set(key,work);
    }
    return this.pending.get(key);
  }
  async read(office,id,kind) {
    const {entry,mode,row}=this.locate(office,id);
    const signal=AbortSignal.timeout(kind==='model'?150000:35000);
    const check=()=>{
      signal.throwIfAborted();
      const fresh=this.locate(office,id);
      if (this.bridge.signIns.has(office.id) || binding(fresh.entry,mode)!==binding(entry,mode))
        throw Error('Подключение Tripo изменилось.');
    };
    const image=kind==='image',ext=image?'.img':'.glb';
    if (kind!=='refresh') {
      const cached=this.file(id,ext);
      if (fs.existsSync(cached)) {
        const bytes=await fs.promises.readFile(cached);
        check();
        if (image?imageExtension(bytes):validGlb(bytes)) return bytes;
      }
    }
    check();
    let url,task;
    if (mode==='api') {
      if (!/^[\w-]{1,128}$/.test(row.taskId)) throw Error('Нет номера задания Tripo API.');
      const secret=await this.bridge.key(entry);
      check();
      task=await this.api(this.bridge.fetcher,secret,'/tasks/'+row.taskId,signal);
      if (task.task_id!==row.taskId) throw Error('Tripo вернул другое задание.');
      url=image?task.output?.rendered_image_url:task.output?.model_url;
    } else {
      const credentials=await this.bridge.studioCredentials(office,entry.studio);
      check();
      const client=await new StudioClient(this.bridge.fetcher,credentials.access,signal,check).discover();
      // Read operations only. Never submit an export, conversion or generation.
      if (kind==='refresh' || (!row.exportId && !row.modelIds?.length)) {
        const result=await client.call('tripo_get_model_task_by_idempotency_key',{creation_tool:row.name,idempotency_key:row.key});
        task=result.task;
        if (!task || (row.taskId && task.task_id!==row.taskId)) throw Error('В Studio не найдено исходное задание. Новое задание не создавалось.');
      }
      const exportId=task?.export_id || row.exportId;
      let modelId=task?.model_ids?.[0] || row.modelIds?.[0] || row.sourceModelId;
      if (kind!=='refresh' && validId(exportId) && (!image || !modelId)) {
        const data=(await client.call('tripo_get_model_export',{export_id:exportId})).export;
        if (data?.export_id!==exportId || (modelId && data.source_model_id!==modelId)) throw Error('Неверный экспорт Tripo Studio.');
        url=data.download_url;
        modelId=data.source_model_id;
      }
      if (kind!=='refresh' && validId(modelId) && (image || !url)) {
        const data=(await client.call('tripo_get_model_asset',{model_id:modelId})).model;
        if (data?.model_id!==modelId) throw Error('Неверная модель Tripo Studio.');
        url=image?data.image_url:data.download_url || data.model_url;
      }
    }
    check();
    if (task) {
      const patch={};
      if (['success','queued','running','failed','cancelled','expired','banned'].includes(task.status)) patch.status=task.status;
      if (credit(task.credits_consumed)) patch.cost=task.credits_consumed;
      if (validId(task.model_version)) patch.version=task.model_version;
      if (validId(task.export_id)) patch.exportId=task.export_id;
      if (validId(task.task_id)) patch.taskId=task.task_id;
      if (Array.isArray(task.model_ids) && task.model_ids.length && task.model_ids.every(validId)) patch.modelIds=task.model_ids;
      this.update(office,id,patch);
    }
    if (kind==='refresh') return;
    if (typeof url!=='string' || !url.startsWith('https://'))
      throw Error(image?'Превью недоступно.':'Нет готовой ссылки GLB. Галерея не запускает платный экспорт или генерацию.');
    let bytes;
    try {
      bytes=image?(await this.preview(url,signal))?.bytes:await this.bridge.download(url,signal);
    } catch { throw Error('Не удалось скачать файл Tripo. Повторите получение существующего файла.'); }
    check();
    if (image?!bytes || !imageExtension(bytes):!validGlb(bytes)) throw Error('Tripo не вернул корректный файл.');
    this.cache(id,ext,bytes);
    return bytes;
  }
  async thumbnail(office,id) {
    const bytes=await this.load(office,id,'image');
    const type=imageExtension(bytes).slice(1).replace('jpg','jpeg');
    return 'data:image/'+type+';base64,'+bytes.toString('base64');
  }
  async save(office,id,format,destination) {
    if (!['glb','fbx'].includes(format) || path.extname(destination).toLowerCase()!=='.'+format)
      throw Error('Проверьте расширение файла модели.');
    const bytes=await this.load(office,id,'model');
    const dir=await fs.promises.mkdtemp(path.join(this.root,'save-'));
    try {
      const glb=path.join(dir,'source.glb'),fbx=path.join(dir,'model.fbx');
      await fs.promises.writeFile(glb,bytes,{flag:'wx'});
      if (format==='fbx') await exportFbx(glb,fbx,AbortSignal.timeout(310000));
      this.locate(office,id);
      await fs.promises.copyFile(format==='glb'?glb:fbx,destination);
    } finally { await fs.promises.rm(dir,{recursive:true,force:true}); }
  }
}

module.exports={TripoGallery,galleryItems,validGlb};
