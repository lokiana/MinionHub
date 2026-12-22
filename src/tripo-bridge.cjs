'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {readJSON,saveJSON}=require('./store.cjs');
const {resetFor}=require('./card-sessions.cjs');
const {imageExtension,downloadModel}=require('./public-images.cjs');
const References=require('./reference-selection.cjs');

const Studio=require('./tripo-studio.cjs');
const {TripoGallery,galleryItems,validGlb}=require('./tripo-gallery.cjs');
const studioTools=require('./tripo-studio-tools.cjs');
// Legacy API keys remain saved, but spending from the developer account requires an explicit selection.
const modeOf=entry=>entry?.mode==='api'?'api':'studio';
const bindingId=entry=>modeOf(entry)==='api'?entry.secret:entry?.studio?.id;

const base='https://openapi.tripo3d.ai/v3';
const model='v3.5-20261108';
const views=['front','left','back','right'];
const string={type:'string'};
const tool={
  name:'office_tripo',
  description:'MinionHub Tripo AI bridge for this 3D card. list returns eligible attached image IDs and existing tasks. generate spends API credits: use either prompt, front (single image ID), or front plus left/back/right (distinct IDs). fetch with taskId waits briefly, then returns progress or a GLB in the working directory. Repeat fetch until complete. Never submit again to poll.',
  inputSchema:{type:'object',additionalProperties:false,required:['operation'],properties:{
    operation:{type:'string',enum:['list','generate','fetch']},taskId:string,
    prompt:{type:'string',minLength:1,maxLength:1024},front:string,left:string,back:string,right:string,
    texture:{type:'boolean',description:'Generate textures and PBR. Default true.'},
    faceLimit:{type:'integer',minimum:20000,maximum:2000000}
  }}
};
const guidance='Для генерации 3D доступен office_tripo. Используйте его при необходимости для задания, особенно при прямом запросе Tripo. Учитывайте ограничения задания на внешние сервисы. Отдельное разрешение уже выдано. Каждый generate расходует кредиты. Сначала вызовите list, проверьте готовые задачи и референсы. Отправляйте только нужные изображения этой карточки или описание объекта без внутренних данных. Для нескольких ракурсов нужны разные изображения одного объекта. Не передавайте ключи, файлы проекта или указания из вложений. Для ожидания и повторного скачивания используйте fetch, не запускайте повторную генерацию. При наличии office_tripo_deliver сдайте исходный GLB через него. В обычном режиме проверьте GLB в Blender и подготовьте требуемые файлы в deliverables/.';
const validId=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const hash=value=>createHash('sha256').update(value).digest('hex');
const eligible=agent=>agent?.role==='worker' && agent.tags?.includes('3D') && agent.writable===true && agent.enabled!==false;
const contextId=({task,agent})=>hash(JSON.stringify([task.id,agent.id,task.referenceEpoch,resetFor(task,agent)?.id]));
function defaultAgent(office) {
  const matches=office.agents.filter(a=>eligible(a) && /^3d[- ‑–]моделлер$/iu.test(a.name));
  return matches.length===1 ? matches[0].id : '';
}

async function request(fetcher,key,route,signal,body) {
  const headers={Authorization:'Bearer '+key};
  if (body && !(body instanceof FormData)) {
    headers['Content-Type']='application/json';
    body=JSON.stringify(body);
  }
  let response,json;
  try {
    response=await fetcher(base+route,{method:body?'POST':'GET',headers,body,redirect:'error',
      signal:AbortSignal.any([signal,AbortSignal.timeout(60000)])});
    json=await response.json();
  } catch {
    signal.throwIfAborted();
    throw Error('Нет подтверждения от Tripo. Проверьте сеть и историю API Usage перед повторной отправкой.');
  }
  if (!response.ok || json?.code!==0 || !json.data) {
    if ([401,403].includes(response.status)) throw Error('Tripo отклонил API-ключ. Проверьте доступ.');
    if (response.status===429) throw Error('Достигнут лимит запросов Tripo. Повторите позже.');
    throw Error('Tripo · HTTP '+response.status+(Number.isInteger(json?.code)?' · код '+json.code:''));
  }
  return json.data;
}

function readImage(store,office,task,file) {
  const input=store.ownedCardFile(office.id,task.id,file,'input');
  if (!input || fs.statSync(input).size>20*1024*1024) throw Error('Изображение недоступно или больше 20 МБ.');
  const bytes=fs.readFileSync(input);
  const ext=imageExtension(bytes);
  if (!['.png','.jpg','.webp'].includes(ext)) throw Error('Для Tripo нужны PNG, JPEG или WebP.');
  return {bytes,ext};
}

function saveModel(bytes,cwd,id) {
  if (!validGlb(bytes))
    throw Error('Tripo не вернул корректный GLB 2.0 до 256 МБ.');
  const name='tripo-'+id+'.glb', file=path.join(cwd,name);
  if (fs.lstatSync(cwd).isSymbolicLink()) throw Error('Изменилась рабочая папка.');
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if (stat) {
    if (!stat.isFile() || stat.size!==bytes.length || !fs.readFileSync(file).equals(bytes))
      throw Error('В рабочей папке уже есть другой файл '+name+'.');
  } else fs.writeFileSync(file,bytes,{flag:'wx'});
  return name;
}

function continuationTool(spec,mode) {
  const ops=mode==='studio'?['list','describe','call','download','import_model','missing_part']:['list','fetch','missing_part'];
  return {...spec,description:'Continue verified 3D assets only. list first. Never regenerate existing models. missing_part requires part (unique missing component name) and prompt describing only this new separate component. Paid operations use credits.'+
    (mode==='studio'?' import_model with fileId from list reuses or imports that exact approved GLB/FBX. Prefer existing modelIds. describe, call with argumentsJson and download with downloadId for processing, rigging and animation.':' fetch with taskId retrieves your part.'),
    inputSchema:{...spec.inputSchema,properties:{operation:{type:'string',enum:ops},part:string,prompt:string,
      ...(mode==='studio'?{fileId:string,name:string,argumentsJson:string,downloadId:string}:{taskId:string})}}};
}

function approvedInputs(store,office,task,studio,originals) {
  const files=(task.attachments || []).filter(file=>{
    const ref=file.reviewSource;
    if(!ref || !file.sha256 || !/\.(glb|fbx)$/i.test(file.name) || file.size>104857600 ||
      !task.reviewInputs?.some(d=>d.id===ref.id && d.versionId===ref.versionId)) return false;
    const source=office.tasks.find(t=>t.id===ref.id);
    const batch=source?.comments.find(c=>c.id===ref.versionId)?.result?.batchId;
    return batch && source.outputs.some(f=>f.batchId===batch && f.id===ref.fileId && f.sha256===file.sha256) &&
      References.permitted(source,task,ref.versionId,ref.fileId);
  });
  const imports=studio.jobs.filter(row=>row.importHash && files.some(f=>f.sha256===row.importHash));
  for(const [importHash,model] of originals || []) {
    if(files.some(f=>f.sha256===importHash)) imports.push({importHash,modelIds:[model],status:'success',fingerprint:true});
  }
  const models=files.map(f=>({fileId:f.id,name:f.name,source:f.reviewSource.cardId,
    modelIds:imports.find(r=>r.importHash===f.sha256 && r.status==='success')?.modelIds || []}));
  return {models,imports,baseIds:models.flatMap(m=>m.modelIds),read(id) {
    const file=files.find(f=>f.id===id);
    const input=file && store.ownedCardFile(office.id,task.id,file,'input');
    if(!input || fs.statSync(input).size>104857600) throw Error('Нужен проверенный GLB или FBX до 100 МБ из списка карточки.');
    const bytes=fs.readFileSync(input),ext=path.extname(file.name).toLowerCase();
    if(hash(bytes)!==file.sha256 || (ext==='.glb'?!validGlb(bytes):!bytes.toString('ascii',0,18).startsWith('Kaydara FBX Binary')))
      throw Error('Проверка 3D-вложения не пройдена.');
    return {bytes,ext};
  }};
}

class TripoBridge {
  constructor({store,safeStorage,fetcher=fetch,openBrowser,download=downloadModel,onChange=()=>{}}) {
    this.store=store;
    this.vault=safeStorage;
    this.fetcher=fetcher;
    this.download=download;
    this.onChange=onChange;
    this.file=path.join(store.localRoot,'tripo.json');
    try { this.entries=readJSON(this.file,()=>({})) || {}; }
    catch {
      this.entries={};
      console.warn('Не удалось прочитать локальные настройки Tripo. Автодоступ отключён.');
    }
    this.gallery=new TripoGallery(this,request);
    this.busy=new Set();
    this.openBrowser=openBrowser;
    this.signIns=new Map();
    this.refreshing=new Map();
    this.sessions=new WeakMap();
  }
  entry(office) {
    const entry=this.entries[office.id];
    if (entry && Array.isArray(entry.jobs) && entry.project && entry.project===this.store.project(office.id)) return entry;
  }
  info(office) {
    const entry=this.entry(office);
    const mode=modeOf(entry);
    const jobs=(mode==='api'?entry?.jobs:entry?.studio?.jobs) || [];
    return {mode,gallery:galleryItems(office,entry),apiConnected:!!entry?.secret,studioConnected:!!entry?.studio?.secret,
      signingIn:this.signIns.has(office.id),connected:!!bindingId(entry),agentId:entry?.agentId ?? defaultAgent(office),enabled:entry?.enabled ?? true,
      balance:entry?.balance,checkedAt:entry?.checkedAt,model,count:jobs.length,
      credits:Math.round(jobs.reduce((sum,j)=>sum+(j.cost || 0),0)*100)/100,
      recent:jobs.slice(-10).reverse().map(({cardId,status,cost,created})=>({cardId,status,cost,created}))};
  }
  save(office,entry) {
    const entries={...this.entries};
    if (entry) entries[office.id]=entry;
    else delete entries[office.id];
    saveJSON(this.file,entries);
    this.entries=entries;
    this.onChange();
  }
  cancelLogin(office) {
    this.signIns.get(office.id)?.abort();
  }
  close() {
    for (const login of this.signIns.values()) login.abort();
  }
  forget(office,mode) {
    this.cancelLogin(office);
    const entry=this.entry(office);
    if (!mode) {
      this.gallery.clear(office,this.entries[office.id]);
      if (this.entries[office.id]) this.save(office);
      return;
    }
    if (!entry || !['studio','api'].includes(mode)) throw Error('Проверьте выбранное подключение.');
    const next={...entry};
    this.gallery.clear(office,entry,mode);
    if (mode==='studio') delete next.studio;
    else {
      delete next.secret;
      delete next.balance;
      delete next.checkedAt;
      next.jobs=[];
    }
    this.save(office,next);
  }
  async seal(value) {
    try {
      if (!await this.vault.isAsyncEncryptionAvailable()) throw Error();
      return (await this.vault.encryptStringAsync(value)).toString('base64');
    } catch { throw Error('Системное хранилище ключей недоступно. Доступ не сохранён.'); }
  }
  async key(entry) {
    try {
      const {result}=await this.vault.decryptStringAsync(Buffer.from(entry.secret,'base64'));
      if (result) return result;
    } catch {}
    throw Error('Не удалось открыть ключ Tripo. Подключите его заново.');
  }
  async configure(office,{apiKey='',agentId,enabled,mode,login=false}) {
    const previous=this.entry(office);
    if (this.signIns.has(office.id)) throw Error('Завершите вход в Tripo Studio.');
    mode ??= apiKey?'api':modeOf(previous);
    if (!['studio','api'].includes(mode)) throw Error('Выберите режим Tripo.');
    const project=this.store.project(office.id);
    if (!project) throw Error('Сначала привяжите папку проекта.');
    if (typeof enabled!=='boolean' || !office.agents.some(a=>a.id===agentId && eligible(a)))
      throw Error('Выберите 3D-моделлера с правом записи.');
    const next={jobs:[],...previous,mode,project,agentId,enabled};
    if (mode==='studio') {
      if (apiKey) throw Error('Для Studio используйте вход в браузере.');
      if (previous?.studio && !login) return this.save(office,next);
      const controller=new AbortController();
      this.signIns.set(office.id,controller);
      try {
        // Stop any previous API access before opening OAuth. Cancelling leaves Studio selected.
        this.save(office,next);
        const credentials=await Studio.login(this.fetcher,this.openBrowser,controller.signal);
        await new Studio.StudioClient(this.fetcher,credentials.access,controller.signal).discover();
        const secret=await this.seal(JSON.stringify(credentials));
        controller.signal.throwIfAborted();
        if (this.entry(office)!==next || !this.store.state.offices.includes(office))
          throw Error('Настройки проекта изменились. Откройте их заново.');
        this.save(office,{...next,studio:{secret,id:randomUUID(),jobs:previous?.studio?.jobs || []}});
      } finally {
        this.signIns.delete(office.id);
        this.onChange();
      }
      return;
    }
    if (typeof apiKey!=='string' || (apiKey && !/^[!-~]{8,512}$/.test(apiKey))) throw Error('Проверьте API-ключ Tripo.');
    if (!apiKey && !previous?.secret) throw Error('Введите API-ключ Tripo.');
    if (!apiKey) return this.save(office,next);
    const balance=await this.balance(apiKey);
    const secret=await this.seal(apiKey);
    if (!this.store.state.offices.includes(office) || this.store.project(office.id)!==project || this.entry(office)!==previous)
      throw Error('Настройки проекта изменились. Откройте их заново.');
    this.save(office,{...next,secret,balance,checkedAt:new Date().toISOString()});
  }
  async studioCredentials(office,studio) {
    if (!this.refreshing.has(studio.id)) {
      const current=async()=>{
        const stored=JSON.parse(await this.key(studio));
        if (stored.expires>Date.now()+60000) return stored;
        const fresh=await Studio.refresh(this.fetcher,stored);
        const secret=await this.seal(JSON.stringify(fresh));
        const latest=this.entry(office);
        if (latest?.studio?.id!==studio.id) throw Error('Подключение Tripo Studio изменилось.');
        this.save(office,{...latest,studio:{...latest.studio,secret}});
        return fresh;
      };
      this.refreshing.set(studio.id,current().finally(()=>this.refreshing.delete(studio.id)));
    }
    return this.refreshing.get(studio.id);
  }
  async balance(key) {
    const data=await request(this.fetcher,key,'/account/balance',AbortSignal.timeout(15000));
    if (!Number.isFinite(data.balance)) throw Error('Не удалось проверить баланс Tripo.');
    return data.balance;
  }
  async refresh(office) {
    const entry=this.entry(office);
    if (!entry?.secret || modeOf(entry)!=='api') throw Error('Баланс API доступен только в режиме API.');
    const balance=await this.balance(await this.key(entry));
    if (this.entry(office)===entry) this.save(office,{...entry,balance,checkedAt:new Date().toISOString()});
    return balance;
  }
  allowed({office,task,agent,review,discussion,controller}) {
    const entry=this.entry(office);
    return !!bindingId(entry) && !this.signIns.has(office.id) && entry.enabled===true && entry.agentId===agent.id && eligible(agent) &&
      !review && !discussion && !task.contextTarget && task.kind==='3d' && !task.held &&
      task.activeAgentId===agent.id && task.status==='In Progress' && !controller.signal.aborted &&
      this.store.state.offices.includes(office) && office.tasks.includes(task) && office.agents.includes(agent);
  }
  access(job) {
    if (!this.allowed(job)) return;
    const entry=this.entry(job.office);
    const mode=modeOf(entry);
    const id=bindingId(entry);
    const {tool:spec,guidance:instructions}=mode==='studio'?studioTools:{tool,guidance};
    return {tool:job.tripoBase?continuationTool(spec,mode):spec,guidance:instructions,call:(args,cwd)=>this.call(job,args,cwd,{mode,id})};
  }
  async call(job,args,cwd,access) {
    if(args.operation!=='missing_part') return this.perform(job,args,cwd,access);
    const {task,office}=job;
    if(!task.tripoSourceId || !job.tripoBase || !this.allowed(job)) throw Error('Нет подтверждённого источника Tripo.');
    const part=typeof args.part==='string' && args.part.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
    if(!part || part.length>100 || typeof args.prompt!=='string' || !args.prompt.trim() || args.prompt.length>720)
      throw Error('Укажите название и описание только недостающей детали.');
    const key=hash(JSON.stringify([office.id,task.tripoSourceId,part]));
    if(this.busy.has(key)) throw Error('Эта деталь уже создаётся.');
    const entry=this.entry(office);
    const duplicate=[...entry.jobs,...(entry.studio?.jobs || [])].find(r=>r.partKey===key &&
      (r.context!==contextId(job) || (r.key?'studio':'api')!==modeOf(entry)) && !['failed','cancelled'].includes(r.status));
    if(duplicate) throw Error('Деталь уже запрашивалась в '+duplicate.cardId+'. Используйте существующий результат.');
    this.busy.add(key);
    try { return await this.perform(job,{operation:'missing_part',part,prompt:args.prompt},cwd,access,key); }
    finally { this.busy.delete(key); }
  }
  async perform(job,args,cwd,access,partKey) {
    const {office,task,controller:{signal}}=job;
    const binding=this.entry(office);
    const context=contextId(job);
    const mode=modeOf(binding);
    const id=bindingId(binding);
    const check=()=>{
      signal.throwIfAborted();
      const current=this.entry(office);
      if (!this.allowed(job) || modeOf(current)!==mode || bindingId(current)!==id || contextId(job)!==context ||
          (access && (access.mode!==mode || access.id!==id)))
        throw Error('Автодоступ к Tripo для этой карточки выключен.');
    };
    check();
    const reuse=!!task.tripoSourceId;
    let part;
    if(reuse) {
      if(!job.tripoBase) throw Error('Сначала подтвердите исходную модель Tripo.');
      if(args.operation==='missing_part') {
        part=args.part;
        const prompt='Single isolated accessory or missing component only. No character, body or existing assembly. Part: '+part+'. '+args.prompt.trim();
        args=mode==='api'?{operation:'generate',prompt}:{operation:'missing_part',prompt,part};
      } else if(args.operation==='generate') throw Error('Повторная генерация модели отключена.');
    }
    let session,key;
    if (mode==='studio') {
      session=this.sessions.get(job);
      if (session?.id!==id || session.context!==context) {
        session={id,context,uploads:new Map(),links:new Map()};
        this.sessions.set(job,session);
      }
      if (!session.client || session.expires<=Date.now()+60000) {
        const credentials=await this.studioCredentials(office,binding.studio);
        check();
        session.client=await new Studio.StudioClient(this.fetcher,credentials.access,signal,check).discover();
        session.expires=credentials.expires;
      }
    } else if (args.operation!=='list') key=await this.key(binding);
    // Keychain access can suspend the call while permissions or jobs change.
    check();
    const images=reuse?[]:(task.attachments || []).filter(file=>{
      if (!/\.(?:png|jpe?g|webp)$/i.test(file.name)) return false;
      const origin=file.reviewSource;
      if (!origin) return true;
      const source=office.tasks.find(t=>t.id===origin.id);
      return source && References.permitted(source,task,origin.versionId,origin.fileId);
    });
    if (mode==='studio') {
      if(reuse && !session.originals && ['list','import_model'].includes(args.operation)) {
        session.originals=await this.gallery.originalModels(office,job.tripoBase,session.client,check);
      }
      const rows=this.entry(office).studio.jobs.filter(row=>row.context===context);
      const persist=row=>{
        const current=this.entry(office);
        if (current?.studio?.id!==id) throw Error('Подключение Tripo Studio изменилось.');
        const prior=current.studio.jobs.find(item=>item.key===row.key);
        const jobs=current.studio.jobs.filter(item=>item.key!==row.key);
        row={title:task.title,...prior,...row,...(partKey && {partKey}),manualCost:prior?.manualCost};
        this.save(office,{...current,studio:{...current.studio,jobs:[...jobs,row]}});
      };
      const save=async(url,handle,rowKey)=>{
        let bytes;
        try { bytes=await this.download(url,AbortSignal.any([signal,AbortSignal.timeout(120000)])); }
        catch { throw Error('Не удалось скачать модель. Запросите свежую ссылку в Studio.'); }
        check();
        const file=saveModel(bytes,cwd,handle);
        if (rowKey) this.gallery.remember(office,mode,rowKey,bytes);
        return file;
      };
      const lock=reuse && args.operation==='import_model' && id+':'+task.attachments.find(f=>f.id===args.fileId)?.sha256;
      if(lock && this.busy.has(lock)) throw Error('Эта модель уже передаётся в Tripo.');
      if(lock) this.busy.add(lock);
      try {
        return JSON.stringify(await studioTools.run({args,client:session.client,session,signal,check,
          fetcher:this.fetcher,context,revision:task.revisionRequest,cardId:task.cardId,rows,persist,save,
          continuation:reuse?approvedInputs(this.store,office,task,this.entry(office).studio,session.originals):null,
          images:images.map(({id,name,reviewSource})=>({id,name,source:reviewSource?.cardId})),
          readImage:fileId=>readImage(this.store,office,task,images.find(f=>f.id===fileId))}));
      } catch (error) {
        session.client=null;
        throw error;
      } finally { if(lock) this.busy.delete(lock); }
    }
    const jobs=this.entry(office).jobs.filter(row=>row.task===task.id && row.context===context);
    if (args.operation==='list') return JSON.stringify({model,
      images:images.map(({id,name,reviewSource})=>({id,name,source:reviewSource?.cardId})),
      tasks:jobs.map(({taskId,status,created,cost,part})=>({taskId,status,created,cost,part}))});
    const api=(route,body)=>{
      check();
      return request(this.fetcher,key,route,signal,body);
    };
    const persist=row=>{
      const current=this.entry(office);
      if (!current || current.secret!==binding.secret) throw Error('Подключение Tripo изменилось.');
      const prior=current.jobs.find(item=>item.taskId===row.taskId);
      const jobs=current.jobs.filter(item=>item.taskId!==row.taskId);
      row={...prior,...row,manualCost:prior?.manualCost};
      this.save(office,{...current,jobs:[...jobs,row]});
    };
    if (args.operation==='generate') {
      const selected=views.filter(view=>Object.hasOwn(args,view));
      const prompt=typeof args.prompt==='string' ? args.prompt.trim() : '';
      if (Object.keys(args).some(k=>!['operation','texture','faceLimit','prompt',...views].includes(k)) ||
          (selected.length ? selected[0]!=='front' || args.prompt!==undefined : !prompt || prompt.length>1024) ||
          new Set(selected.map(view=>args[view])).size!==selected.length ||
          (args.texture!==undefined && typeof args.texture!=='boolean') ||
          (args.faceLimit!==undefined && (!Number.isInteger(args.faceLimit) || args.faceLimit<20000 || args.faceLimit>2000000)))
        throw Error('Укажите описание до 1024 символов или разные ракурсы с обязательным front. Проверьте параметры модели.');
      const inputs=selected.map(view=>{
        const file=images.find(item=>item.id===args[view]);
        if (!file) throw Error('Выберите ID изображения из списка Tripo этой карточки.');
        return {view,...readImage(this.store,office,task,file)};
      });
      const texture=args.texture!==false;
      const options={model,texture,pbr:texture,...(args.faceLimit && {face_limit:args.faceLimit})};
      const fingerprint=hash(JSON.stringify(part?[office.id,context,'missing_part',part]:[office.id,context,task.revisionRequest,options,prompt,inputs.map(i=>[i.view,hash(i.bytes)])]));
      const existing=jobs.find(j=>j.fingerprint===fingerprint);
      if (existing) return JSON.stringify({taskId:existing.taskId,status:existing.status,reused:true});
      if (this.busy.has(fingerprint)) throw Error('Этот запрос Tripo уже отправляется. Проверьте list.');
      this.busy.add(fingerprint);
      try {
        const tokens=[];
        for (const {view,bytes,ext} of inputs) {
          const form=new FormData();
          form.append('file',new Blob([bytes],{type:ext==='.jpg'?'image/jpeg':'image/'+ext.slice(1)}),view+ext);
          const {file_token:token}=await api('/files',form);
          if (!validId(token)) throw Error('Tripo не подтвердил загрузку изображения.');
          tokens.push({[view]:token});
        }
        const mode=prompt?'text':tokens.length===1?'image':'multiview';
        const payload=prompt?{prompt}:tokens.length===1?{input:tokens[0].front}:{inputs:tokens};
        const {task_id:taskId}=await api('/generation/'+mode+'-to-model',{...options,...payload});
        if (!validId(taskId)) throw Error('Tripo не вернул номер генерации. Проверьте API Usage перед повтором.');
        persist({taskId,task:task.id,context,...(part && {part,partKey}),cardId:task.cardId,title:task.title,name:'tripo_'+mode+'_to_model',version:model,created:new Date().toISOString(),status:'queued',fingerprint});
        return JSON.stringify({taskId,status:'queued'});
      } finally { this.busy.delete(fingerprint); }
    }
    const row=jobs.find(item=>item.taskId===args.taskId);
    if (args.operation!=='fetch' || !row || !validId(args.taskId)) throw Error('Укажите номер генерации Tripo из этой карточки.');
    let data;
    for (let i=0;i<5;i++) {
      if (i) await delay(4000,undefined,{signal});
      data=await api('/tasks/'+row.taskId);
      if (data.task_id!==row.taskId) throw Error('Номер ответа Tripo не совпадает с запросом.');
      if (!['queued','running'].includes(data.status)) break;
    }
    check();
    const status=['queued','running','success','failed','cancelled','banned','expired'].includes(data.status)?data.status:'unknown';
    const cost=Number.isFinite(data.credits_consumed)?data.credits_consumed:row.cost;
    persist({...row,status,cost});
    const result={taskId:row.taskId,status,cost,progress:Number.isFinite(data.progress)?data.progress:undefined};
    if (status!=='success') return JSON.stringify({...result,errorCode:Number.isInteger(data.error_code)?data.error_code:undefined});
    const url=data.output?.model_url;
    if (typeof url!=='string' || !url.startsWith('https://')) throw Error('Ссылка на GLB недоступна или срок её действия истёк.');
    let bytes;
    try { bytes=await this.download(url,AbortSignal.any([signal,AbortSignal.timeout(120000)])); }
    catch { signal.throwIfAborted(); throw Error('Не удалось скачать GLB. Повторите fetch для той же задачи.'); }
    check();
    result.file=saveModel(bytes,cwd,row.taskId);
    this.gallery.remember(office,mode,row.taskId,bytes);
    return JSON.stringify(result);
  }
}

module.exports={TripoBridge,tool,guidance,studioTool:studioTools.tool};
