'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {Store}=require('../src/store.cjs');
const {Scheduler}=require('../src/scheduler.cjs');
const {TripoBridge}=require('../src/tripo-bridge.cjs');

const key='dummy-secret-tripo-key';
const vault={
  isAsyncEncryptionAvailable:async()=>true,
  encryptStringAsync:async value=>{assert.equal(value,key);return Buffer.from('sealed');},
  decryptStringAsync:async bytes=>{assert.equal(bytes.toString(),'sealed');return {result:key};}
};
const glb=Buffer.alloc(24);
glb.write('glTF');glb.writeUInt32LE(2,4);glb.writeUInt32LE(glb.length,8);
glb.writeUInt32LE(4,12);glb.write('JSON{}  ',16);
const ok=data=>({ok:true,status:200,json:async()=>({code:0,data})});

function fixture(t) {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'tripo-test-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new Store(path.join(root,'data'),path.join(root,'local'));
  const office=store.state.offices[0];
  const project=path.join(root,'project');
  fs.mkdirSync(project);
  store.bind(office.id,project);
  const agent=office.agents.find(a=>a.name==='3D-моделлер');
  const config={agentId:agent.id,enabled:true};
  const {id}=store.saveTask(office.id,{title:'Модель',description:'Сделать модель.',kind:'3d',tags:['3D'],assignedAgentId:agent.id});
  const task=store.task(office.id,id);
  const job={office,task,agent,controller:new AbortController()};
  const activate=()=>Object.assign(task,{status:'In Progress',activeAgentId:agent.id});
  const calls=[];
  let uploads=0,generations=0;
  const fetcher=async(url,params)=>{
    const route=url.slice('https://openapi.tripo3d.ai/v3'.length);
    calls.push({route,...params,url});
    if (route==='/account/balance') return ok({balance:75});
    if (route==='/files') return ok({file_token:'file_'+(++uploads)});
    if (route.startsWith('/generation/')) return ok({task_id:'model-'+(++generations)});
    if (route.startsWith('/tasks/')) return ok({task_id:route.slice(7),status:'success',credits_consumed:12,progress:100,
      output:{model_url:'https://cdn.tripo3d.ai/asset.glb?signature=private'}});
    throw Error('unexpected route');
  };
  const options={store,safeStorage:vault,fetcher,download:async()=>glb};
  const bridge=new TripoBridge(options);
  const call=async args=>JSON.parse(await bridge.call(job,args,root));
  const connect=()=>bridge.configure(office,{...config,apiKey:key});
  return {root,store,office,agent,config,task,job,activate,calls,options,bridge,call,connect};
}

test('Tripo access is local, sealed and revocable and limited to the configured active 3D worker',async t=>{
  const {bridge,office,agent,task,store,connect,config,call,activate,job,options,calls}=fixture(t);
  assert.equal(bridge.info(office).agentId,agent.id);
  assert.equal(bridge.info(office).enabled,true);
  activate();
  assert.equal(bridge.allowed(job),false);
  await connect();
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'https://openapi.tripo3d.ai/v3/account/balance');
  assert.equal(calls[0].method,'GET');
  assert.equal(calls[0].headers.Authorization,'Bearer '+key);
  assert.equal(bridge.info(office).balance,75);
  assert.ok(!fs.readFileSync(bridge.file,'utf8').includes(key));
  assert.ok(!JSON.stringify([bridge.info(office),store.state]).includes(key));
  assert.equal(new TripoBridge(options).allowed(job),true);
  for(const extra of [{review:true},{discussion:true},{agent:office.agents[0]}])
    assert.equal(bridge.allowed({...job,...extra}),false);
  for(const changes of [{held:true},{contextTarget:{}},{kind:'text'},{status:'To Do'},{activeAgentId:''}]) {
    const saved={...task};
    Object.assign(task,changes);
    assert.equal(bridge.allowed(job),false);
    for(const k of Object.keys(changes)) task[k]=saved[k];
  }
  await assert.rejects(bridge.configure(office,{...config,agentId:office.agents[0].id}),/3D/);
  await bridge.configure(office,{...config,enabled:false});
  await assert.rejects(call({operation:'generate',prompt:'chair'}),/выключен/);
  assert.equal(calls.length,1);
  await bridge.configure(office,config);
  await bridge.refresh(office);
  assert.equal(calls.length,2);
  assert.equal(bridge.allowed(job),true);
  bridge.forget(office);
  assert.equal(bridge.info(office).connected,false);
  assert.equal(new TripoBridge(options).allowed(job),false);
});

test('Tripo checks the account and fails closed on API and key storage errors',async t=>{
  const {bridge,office,connect}=fixture(t);
  bridge.vault={isAsyncEncryptionAvailable:async()=>false};
  await assert.rejects(connect(),/хранилище/);
  bridge.fetcher=async()=>({ok:false,status:401,json:async()=>({code:401,message:key})});
  await assert.rejects(connect(),e=>e.message.includes('отклонил') && !e.message.includes(key));
  bridge.fetcher=async()=>{throw Error(key);};
  await assert.rejects(connect(),e=>!e.message.includes(key));
  assert.equal(bridge.info(office).connected,false);
  assert.ok(!fs.existsSync(bridge.file));
});

test('Tripo accepts only attached approved inputs, using file tokens for one and multiple views',async t=>{
  const {store,office,task,root,call,connect,activate,calls}=fixture(t);
  const img=path.join(root,'ref.png');
  fs.writeFileSync(img,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmWQAAAAASUVORK5CYII=','base64'));
  const add=name=>store.addFile(office.id,task.id,img,name,false);
  const front=add('a.png').id, left=add('b.png').id;
  const old=add('old.png');
  const source={id:'source',comments:[{id:'v',result:{referenceFileIds:['chosen']}}]};
  office.tasks.push(source);
  old.reviewSource={id:source.id,versionId:'v',fileId:'rejected'};
  activate();
  await connect();
  assert.deepEqual((await call({operation:'list'})).images.map(i=>i.id),[front,left]);
  for(const input of [{front:img},{front:old.id},{left},{front,left:front},{front,prompt:'mixed'},{front,url:'https://example.com'},{prompt:'x',faceLimit:1}])
    await assert.rejects(call({operation:'generate',...input}));
  assert.equal(calls.length,1);
  await call({operation:'generate',front,texture:false,faceLimit:30000});
  assert.equal(calls[1].route,'/files');
  assert.equal(calls[1].body.get('file').name,'front.png');
  assert.equal(calls[2].route,'/generation/image-to-model');
  assert.deepEqual(JSON.parse(calls[2].body),{input:'file_1',model:'v3.5-20261108',face_limit:30000,pbr:false,texture:false});
  await call({operation:'generate',front,left});
  assert.equal(calls[5].route,'/generation/multiview-to-model');
  assert.deepEqual(JSON.parse(calls[5].body).inputs,[{front:'file_2'},{left:'file_3'}]);
});

test('Tripo deduplicates paid generation, scopes polling and downloads GLB without disclosing CDN URLs',async t=>{
  const {office,root,activate,connect,bridge,call,calls,job,options}=fixture(t);
  activate();
  await connect();
  const args={operation:'generate',prompt:'chair'};
  const {taskId}=await call(args);
  assert.equal(calls[1].route,'/generation/text-to-model');
  assert.equal(JSON.parse(calls[1].body).prompt,args.prompt);
  assert.equal((await call(args)).reused,true);
  assert.equal(JSON.parse(await new TripoBridge(options).call(job,args,root)).taskId,taskId);
  await assert.rejects(call({operation:'fetch',taskId:'other'}),/этой карточки/);
  assert.equal(calls.length,2);
  const fetch={operation:'fetch',taskId};
  const output=await call(fetch);
  assert.deepEqual(output,{taskId,status:'success',progress:100,cost:12,file:'tripo-model-1.glb'});
  const file=path.join(root,output.file);
  assert.deepEqual(fs.readFileSync(file),glb);
  await call(fetch);
  assert.equal(bridge.info(office).credits,12);
  assert.equal(bridge.info(office).count,1);
  fs.writeFileSync(file,'existing');
  await assert.rejects(call(fetch),/другой файл/);
  assert.equal(fs.readFileSync(file,'utf8'),'existing');
  bridge.download=async()=>Buffer.from('invalid');
  await assert.rejects(call(fetch),/GLB/);
  job.controller.abort();
  await assert.rejects(call(args),{name:'AbortError'});
});

test('Scheduler grants office_tripo at work start without broadening command permissions',async t=>{
  const {store,agent,task,bridge,connect,calls}=fixture(t);
  await connect();
  agent.approvalMode='ask';
  task.status='To Do';
  const runs=[];
  const scheduler=new Scheduler({store,tripo:bridge,bridge:{run:async opts=>{
    runs.push(opts);
    const listed=JSON.parse(await opts.onTool('office_tripo',{operation:'list'}));
    assert.deepEqual(listed.tasks,[]);
    fs.writeFileSync(path.join(opts.cwd,'deliverables','model.obj'),'v 0 0 0\n');
    return {text:JSON.stringify({outcome:'complete',summary:'Готово',files:[]}),images:[]};
  }}});
  try { await scheduler.tick(); } finally { await scheduler.stop(); }
  assert.equal(task.status,'Review / Testing',task.blocked);
  assert.equal(runs.length,1);
  assert.equal(runs[0].approvalMode,'ask');
  assert.ok(runs[0].dynamicTools.some(tool=>tool.name==='office_tripo'));
  assert.ok(runs[0].prompt.includes('office_tripo') && !runs[0].prompt.includes(key));
  assert.equal(calls.length,1);
});

test('Tripo rechecks grants after a keychain delay and isolates generations across context resets',async t=>{
  const {activate,connect,office,task,bridge,config,calls,call}=fixture(t);
  activate();
  await connect();
  const generate={operation:'generate',prompt:'chair'};
  let unlock;
  bridge.vault={decryptStringAsync:()=>new Promise(resolve=>{unlock=()=>resolve({result:key});})};
  const pending=call(generate);
  await bridge.configure(office,{...config,enabled:false});
  unlock();
  await assert.rejects(pending,/выключен/);
  assert.equal(calls.length,1);
  await bridge.configure(office,config);
  const delayed=call(generate);
  bridge.vault=vault;
  const {taskId}=await call(generate);
  unlock();
  assert.equal((await delayed).reused,true);
  assert.equal(calls.length,2);
  task.referenceEpoch='new-reference-set';
  assert.deepEqual((await call({operation:'list'})).tasks,[]);
  await assert.rejects(call({operation:'fetch',taskId}),/этой карточки/);
  assert.equal(calls.length,2);
});

function studioFixture(t) {
  const f=fixture(t);
  const logs=[],secrets=new Map(),api=f.bridge.fetcher;
  let registration,challenge;
  const service={};
  f.bridge.vault={
    isAsyncEncryptionAvailable:async()=>true,
    encryptStringAsync:async value=>{
      const sealed=Buffer.from('sealed-'+secrets.size);
      secrets.set(sealed.toString(),value);
      return sealed;
    },
    decryptStringAsync:async bytes=>({result:secrets.get(bytes.toString())})
  };
  f.bridge.openBrowser=async href=>{
    const auth=new URL(href);
    assert.equal(auth.origin,'https://oauth.tripo3d.ai');
    const query=auth.searchParams;
    assert.equal(query.get('resource'),'https://msapi.tripo3d.ai/mcp');
    assert.equal(query.get('code_challenge_method'),'S256');
    challenge=query.get('code_challenge');
    const url=new URL(query.get('redirect_uri'));
    assert.equal(url.href,registration.redirect_uris[0]);
    assert.equal(url.hostname,'127.0.0.1');
    url.searchParams.set('code','login-code');
    assert.equal((await fetch(url)).status,400);
    url.searchParams.set('state',query.get('state'));
    if (service.deny) url.searchParams.set('error','access_denied');
    assert.equal((await fetch(url)).status,200);
  };
  const names=['tripo_text_to_model','tripo_image_to_model','tripo_create_image_upload_grant','tripo_get_model_task',
    'tripo_export_model','tripo_list_model_assets','tripo_get_model_task_by_idempotency_key'];
  f.bridge.fetcher=async(url,params)=>{
    logs.push(url);
    if (url.startsWith('https://openapi.')) return api(url,params);
    if (url==='https://oauth.tripo3d.ai/oauth2/register') {
      registration=JSON.parse(params.body);
      assert.equal(registration.token_endpoint_auth_method,'none');
      return Response.json({client_id:'test-client'});
    }
    if (url==='https://oauth.tripo3d.ai/oauth2/token') {
      if (params.body.get('grant_type')==='refresh_token') {
        assert.equal(params.body.get('refresh_token'),'secret-refresh');
        service.refreshes=(service.refreshes || 0)+1;
      } else {
        const actual=require('node:crypto').createHash('sha256').update(params.body.get('code_verifier')).digest('base64url');
        assert.equal(actual,challenge);
        assert.equal(params.body.get('code'),'login-code');
      }
      return Response.json({access_token:'access-secret',refresh_token:'secret-refresh',expires_in:service.refreshes?3600:30});
    }
    if (url.startsWith('https://bucket.s3.amazonaws.com/')) {
      assert.equal(params.method,'PUT');
      assert.equal(params.headers.Authorization,undefined);
      assert.equal(params.headers['content-type'],'image/png');
      assert.equal(params.body.length,service.uploadSize);
      assert.equal(params.headers['if-none-match'],'*');
      assert.equal(params.headers['content-length'],String(service.uploadSize));
      assert.equal(params.headers['x-amz-meta-owner-user-id'],'fixture');
      if (service.rejectUpload) return new Response(null,{status:403});
      return new Response(null,{status:200});
    }
    assert.equal(url,'https://msapi.tripo3d.ai/mcp');
    assert.equal(params.headers.Authorization,'Bearer access-secret');
    const {id,method,params:args}=JSON.parse(params.body);
    const reply=result=>Response.json({jsonrpc:'2.0',id,result},{headers:{'Mcp-Session-Id':'session'}});
    if (method==='initialize') return reply({protocolVersion:'2025-11-25',capabilities:{tools:{}}});
    assert.equal(params.headers['Mcp-Session-Id'],'session');
    if (method==='notifications/initialized') return new Response(null,{status:202});
    if (method==='tools/list') {
      const result={tools:names.map(name=>({name,inputSchema:{type:'object'}}))};
      return new Response('event: message\r\ndata: '+JSON.stringify({jsonrpc:'2.0',id,result})+'\r\n\r\n',
        {headers:{'content-type':'text/event-stream'}});
    }
    assert.equal(method,'tools/call');
    if (service.status) return new Response(null,{status:service.status});
    if (service.insufficient) return reply({isError:true,content:[{type:'text',text:'There are not enough credits for this operation.'}]});
    if (args.name==='tripo_create_image_upload_grant') {
      service.uploadSize=args.arguments.size_bytes;
      return reply({structuredContent:{upload_grant:{required_headers:{'Content-Length':String(service.uploadSize),'Content-Type':'image/png',
        'If-None-Match':'*','X-Amz-Meta-Owner-User-Id':'fixture'},upload_url:'https://bucket.s3.amazonaws.com/test?signature=secret',object_key:'uploads/test.png'}}});
    }
    if (args.name==='tripo_get_model_task')
      return reply({content:[{type:'text',text:JSON.stringify({task_id:'task-1',model_ids:['model-1'],status:'success'})}]});
    if (args.name==='tripo_export_model')
      return reply({structuredContent:{export_id:'export-1',download_url:'https://cdn.tripo3d.ai/file.glb?signature=secret'}});
    assert.ok(args.arguments.idempotency_key);
    service.generations=(service.generations || 0)+1;
    return reply({structuredContent:{task_id:'task-1',status:'queued'}});
  };
  return {...f,logs,service,studio:()=>f.bridge.configure(f.office,{...f.config,mode:'studio'})};
}
const mcp=(name,params)=>({operation:'call',name,argumentsJson:JSON.stringify(params)});

test('Studio OAuth, token rotation, live schemas, scoped image PUT and GLB download stay off the developer API',async t=>{
  const {office,store,task,root,bridge,studio,activate,service,logs,call}=studioFixture(t);
  const img=path.join(root,'ref.png');
  fs.writeFileSync(img,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmWQAAAAASUVORK5CYII=','base64'));
  const input=store.addFile(office.id,task.id,img,'reference.png',false);
  activate();
  await studio();
  assert.equal(bridge.info(office).mode,'studio');
  const list=await call({operation:'list'});
  assert.equal(service.refreshes,1);
  assert.ok(!list.tools.includes('tripo_list_model_assets'));
  assert.ok((await call({operation:'describe',name:'tripo_image_to_model'})).inputSchema);
  await assert.rejects(call(mcp('tripo_get_model_task',{task_id:'other'})),/текущей карточки/);
  await assert.rejects(call({operation:'upload',imageId:img}),/ID/);
  await assert.rejects(call(mcp('tripo_image_to_model',{object_key:'unknown'})),/upload/);
  service.rejectUpload=true;
  await assert.rejects(call({operation:'upload',imageId:input.id}),error=>{
    assert.match(error.message,/HTTP 403/);
    const issue=require('../src/card-control.cjs').toolFailure('office_tripo_studio',error.message);
    assert.equal(issue.label,'Tripo · загрузка изображения · HTTP 403');
    assert.doesNotMatch(error.message,/signature|amazonaws|fixture/);
    return true;
  });
  assert.equal(service.generations,undefined);
  service.rejectUpload=false;
  const ref=await call({operation:'upload',imageId:input.id});
  assert.deepEqual(ref,{object_key:'uploads/test.png'});
  const request=mcp('tripo_image_to_model',{image_key:ref.object_key});
  assert.equal((await call(request)).result.task_id,'task-1');
  assert.equal((await call(request)).reused,true);
  assert.equal(service.generations,1);
  await call(mcp('tripo_get_model_task',{task_id:'task-1'}));
  const result=await call(mcp('tripo_export_model',{source_model_id:'model-1',format:'glb'}));
  assert.ok(!JSON.stringify(result).includes('signature'));
  const downloadId=result.result.download_url.split('=')[1];
  const {file}=await call({operation:'download',downloadId});
  assert.deepEqual(fs.readFileSync(path.join(root,file)),glb);
  assert.ok(!logs.some(url=>url.includes('openapi.')));
  assert.doesNotMatch(fs.readFileSync(bridge.file,'utf8')+JSON.stringify(bridge.info(office)),/secret-refresh|access-secret|signature=|uploads\/test/);
});

test('legacy API keys, cancelled OAuth, revoked login, exhausted Studio credits and disconnect never select the API',async t=>{
  const {office,bridge,connect,config,studio,activate,service,call,job,calls}=studioFixture(t);
  activate();
  await connect();
  const paid=bridge.access(job);
  delete bridge.entry(office).mode;
  assert.equal(bridge.info(office).apiConnected,true);
  assert.equal(bridge.info(office).mode,'studio');
  assert.equal(bridge.allowed(job),false);
  await bridge.configure(office,{...config,mode:'api'});
  service.deny=true;
  await assert.rejects(studio(),/отменён/);
  assert.equal(bridge.allowed(job),false);
  service.deny=false;
  await studio();
  await assert.rejects(paid.call({operation:'generate',prompt:'chair'}),/выключен/);
  const access=bridge.access(job);
  service.insufficient=true;
  await assert.rejects(call(mcp('tripo_text_to_model',{prompt:'chair'})),/Недостаточно кредитов/);
  service.insufficient=false;
  await assert.rejects(call(mcp('tripo_text_to_model',{prompt:'table'})),/Недостаточно кредитов/);
  assert.equal(service.generations,undefined);
  service.status=401;
  await assert.rejects(bridge.call({...job},mcp('tripo_text_to_model',{prompt:'bench'})),/заново/);
  await assert.rejects(bridge.refresh(office),/только/);
  bridge.forget(office,'studio');
  assert.equal(bridge.allowed(job),false);
  assert.equal(bridge.info(office).apiConnected,true);
  await bridge.configure(office,{...config,mode:'api'});
  assert.equal(bridge.allowed(job),true);
  await assert.rejects(access.call({operation:'list'}),/выключен/);
  assert.equal(calls.length,1);
});

for (const mode of ['unavailable','forged','studio','api']) test('Tripo-only agent · '+mode,async t=>{
  const {store,office,agent,task,bridge,studio,connect}=studioFixture(t);
  store.saveAgent(office.id,{...agent,tripoOnly:true,tripoFormat:'glb',tripoBlender:false,tripoUnity:false,fullAccess:true,allowSubagents:true,subagentModel:'child'});
  assert.equal(agent.tripoOnly,true);
  if (mode==='api') await connect();
  else if (mode!=='unavailable') await studio();
  task.status='To Do';
  let invoked=false;
  const scheduler=new Scheduler({store,tripo:bridge,bridge:{run:async opts=>{
    invoked=true;
    assert.equal(opts.tripoOnly,true);
    assert.equal(opts.fullAccess,false);
    assert.equal(opts.allowSubagents,false);
    assert.equal(opts.session,undefined);
    assert.ok(!opts.dynamicTools.some(t=>['office_computer','office_command','office_unity_check'].includes(t.name)));
    const tool=mode==='api'?'office_tripo':'office_tripo_studio';
    const invoke=async args=>JSON.parse(await opts.onTool(tool,args));
    let file;
    if (mode==='forged') fs.writeFileSync(path.join(opts.cwd,'deliverables','chair.glb'),glb);
    else {
      if (mode==='api') {
        const {taskId}=await invoke({operation:'generate',prompt:'chair'});
        file=(await invoke({operation:'fetch',taskId})).file;
      } else {
        await invoke(mcp('tripo_text_to_model',{prompt:'chair'}));
        await invoke(mcp('tripo_get_model_task',{task_id:'task-1'}));
        const result=await invoke(mcp('tripo_export_model',{source_model_id:'model-1',format:'glb'}));
        file=(await invoke({operation:'download',downloadId:result.result.download_url.split('=')[1]})).file;
      }
      await assert.rejects(opts.onTool('office_tripo_deliver',{file,path:'../bad.glb'}));
      await opts.onTool('office_tripo_deliver',{file,path:'chair.glb'});
    }
    return {text:JSON.stringify({outcome:'complete',summary:'Готово',files:['deliverables/chair.glb']}),images:[]};
  }}});
  try { await scheduler.tick(); } finally { await scheduler.stop(); }
  assert.equal(invoked,mode!=='unavailable',task.blocked);
  if (['studio','api'].includes(mode)) {
    assert.equal(task.status,'Review / Testing',task.blocked);
    assert.equal(task.outputs[0].name,'chair.glb');
  } else {
    assert.ok(task.held,task.blocked);
    assert.match(task.blocked,/Tripo/);
    assert.equal(task.outputs.length,0);
  }
});

for (const mode of ['studio','api','unity-only','blender-only','export-failure','tampered','missing-fbx','blocked']) {
  test('Tripo verified generation, host FBX export and scoped post-processing · '+mode,async t=>{
    const {store,office,agent,task,bridge,studio,connect,root,calls,service}=studioFixture(t);
    const unity=['darwin','win32'].includes(process.platform) && mode!=='blender-only';
    const blender=mode!=='unity-only';
    const settings=path.join(root,'project','ProjectSettings');
    fs.mkdirSync(settings);
    fs.writeFileSync(path.join(settings,'ProjectVersion.txt'),'m_EditorVersion: 6000.3.30f1\n');
    fs.mkdirSync(path.join(root,'project','Assets'));
    if (mode==='studio') agent.tripoOnly=true; // existing profile before upgrade
    else store.saveAgent(office.id,{...agent,tripoOnly:true,tripoBlender:blender,tripoUnity:mode!=='blender-only'});
    if (mode==='api') await connect();
    else await studio();
    task.status='To Do';
    const events=[];
    const done={text:JSON.stringify({outcome:'complete',summary:'Готово',files:[]}),images:[]};
    const convertTripo=async (source,target,signal)=>{
      events.push('export');
      assert.deepEqual(fs.readFileSync(source),glb);
      signal.throwIfAborted();
      if (mode==='export-failure') throw Error('FBX failed');
      fs.mkdirSync(path.dirname(target),{recursive:true});
      fs.writeFileSync(target,'Kaydara FBX Binary  fixture');
    };
    const scheduler=new Scheduler({store,tripo:bridge,convertTripo,bridge:{run:async opts=>{
      assert.equal(opts.allowSubagents,false);
      assert.equal(opts.session,undefined);
      assert.equal(opts.fullAccess,false);
      const names=opts.dynamicTools.map(tool=>tool.name);
      const tool=mode==='api'?'office_tripo':'office_tripo_studio';
      if (opts.tripoOnly) {
        events.push('generate');
        assert.ok(names.includes(tool));
        assert.ok(!names.some(n=>n.startsWith('office_unity')));
        assert.throws(()=>opts.onTool('office_unity_check',{}),/недоступен/);
        if (mode==='blocked') return {text:JSON.stringify({outcome:'blocked',summary:'Недостаточно кредитов'})};
        const invoke=async args=>JSON.parse(await opts.onTool(tool,args));
        let file;
        if (mode==='api') {
          const {taskId}=await invoke({operation:'generate',prompt:'chair'});
          file=(await invoke({operation:'fetch',taskId})).file;
        } else {
          await invoke(mcp('tripo_text_to_model',{prompt:'chair'}));
          await invoke(mcp('tripo_get_model_task',{task_id:'task-1'}));
          const result=await invoke(mcp('tripo_export_model',{source_model_id:'model-1',format:'glb'}));
          file=(await invoke({operation:'download',downloadId:result.result.download_url.split('=')[1]})).file;
        }
        const args={file,path:'ArtSource/model.glb'};
        await assert.rejects(opts.onTool('office_tripo_deliver',{...args,fbxPath:'../bad.fbx'}));
        await opts.onTool('office_tripo_deliver',args);
        return done;
      }
      events.push('post');
      assert.equal(opts.tripoPost,true);
      assert.equal(opts.writable,blender);
      assert.equal(opts.tripoUnityOnly,!blender);
      assert.equal(names.some(n=>n.startsWith('office_unity')),unity);
      assert.ok(!names.some(n=>n.startsWith('office_tripo')));
      assert.throws(()=>opts.onTool(tool,{operation:'list'}),/недоступен/);
      assert.match(opts.prompt,/Assets\/model.fbx/);
      const dir=path.join(opts.cwd,'deliverables');
      const fbx=path.join(dir,'Assets/model.fbx');
      assert.ok(fs.existsSync(fbx));
      if (mode==='tampered') fs.appendFileSync(path.join(dir,'ArtSource/model.glb'),'changed');
      if (mode==='missing-fbx') fs.unlinkSync(fbx);
      if (blender) fs.writeFileSync(path.join(dir,'ArtSource/model.blend'),'BLENDER');
      return done;
    }}});
    try { await scheduler.tick(); } finally { await scheduler.stop(); }
    const blocked=['export-failure','tampered','missing-fbx','blocked'].includes(mode);
    const post=mode!=='blocked' && mode!=='export-failure' && (blender || unity);
    assert.deepEqual(events,['generate',...(mode==='blocked'?[]:['export']),...(post?['post']:[])],task.blocked);
    if (blocked) {
      assert.ok(task.held,task.blocked);
      assert.equal(task.outputs.length,0);
    } else {
      assert.equal(task.status,'Review / Testing',task.blocked);
      const [{glb:original,fbx,sha256}]=task.comments.find(c=>c.result).result.tripoModels;
      assert.equal(original,'ArtSource/model.glb');
      assert.equal(fbx,'Assets/model.fbx');
      assert.equal(sha256,require('node:crypto').createHash('sha256').update(glb).digest('hex'));
      assert.equal(task.outputs.length,blender?3:2);
    }
    if (mode==='api') assert.equal(calls.filter(c=>c.route.startsWith('/generation/')).length,1);
    else {
      assert.equal(calls.length,0);
      assert.equal(service.generations || 0,mode==='blocked'?0:1);
    }
  });
}
