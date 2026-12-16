'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {Store}=require('../src/store.cjs');
const {Scheduler}=require('../src/scheduler.cjs');
const {base,profile,resolveExecution}=require('../src/execution.cjs');

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-sessions-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  fs.mkdirSync(path.join(dir,'project'));
  const reopen=()=>new Store(path.join(dir,'board'),path.join(dir,'local'));
  const store=reopen(),office=store.state.offices[0];
  store.bind(office.id,path.join(dir,'project'));
  const create=()=>store.task(office.id,store.saveTask(office.id,{kind:'text',tags:['Текст'],title:'Работа',description:'Текущее задание',execution:{mode:'base'}}).id);
  return {store,office,create,reopen};
}

test('worker, clarification and independent review survive restart, reset starts an empty thread for only one agent', async t=>{
  const {store,office,create,reopen}=fixture(t);
  const task=create(),other=create(),calls=[];
  const bridge={async run(opts) {
    const id=opts.session.threadId || 'new-'+calls.length;
    calls.push({id,opts});
    opts.session.opened(id,{resumed:!!opts.session.threadId,effort:opts.effort,serviceTier:opts.serviceTier});
    opts.onUsage({total:{totalTokens:101,cachedInputTokens:52}});
    const question=calls.length===1;
    return {text:JSON.stringify({outcome:question?'needs_input':'complete',summary:question?'Выберите цвет':'Итог '+calls.length,
      questions:question?[{text:'Какой цвет?',options:['Алый','Синий']}]:[],files:[]}),images:[]};
  }};
  const first=new Scheduler({store,bridge});
  task.status='To Do';
  store.addComment(task,'Вы','SECRET_PREVIOUS_CHAT');
  await first.tick();
  assert.equal(task.status,'Clarification',task.blocked);
  const who=task.workerId;
  store.answerClarification(task,task.comments.find(c=>c.questions?.length).questions[0].id,'Нужен алый насыщенный цвет');
  await first.stop();
  const second=reopen(),board=second.office(office.id),card=second.task(board.id,task.id);
  const runner=new Scheduler({store:second,bridge});
  await runner.tick();
  await runner.tick();
  assert.equal(card.status,'Awaiting Approval',card.blocked);
  assert.deepEqual(calls.map(c=>c.id),['new-0','new-0','new-0','new-3']);
  assert.deepEqual(card.modelRuns.map(run=>run.resumed),[false,true,true,false]);
  assert.equal(card.modelRuns[0].usage.totalTokens,101);
  assert.ok(calls.every(({opts})=>opts.effort===base.effort && opts.model===base.model));
  const worker=board.agents.find(a=>a.id===who);
  assert.ok(runner.workerContext(board,card,worker));
  assert.equal(runner.session(board,other,worker,'work').threadId,undefined);
  const old=runner.session(board,card,worker,'work');
  card.activeAgentId=who;
  assert.throws(()=>runner.resetContext(board,card,who),/Сначала/);
  delete card.activeAgentId;
  runner.resetContext(board,card,who);
  assert.throws(()=>old.opened('new-0',{}),/изменился/);
  assert.equal(runner.workerContext(board,card,worker),null);
  assert.ok(card.comments.some(c=>c.text==='SECRET_PREVIOUS_CHAT'));
  const third=reopen(),work=third.task(board.id,card.id);
  third.requestRevision(board.id,work,'Новая инструкция');
  const last=new Scheduler({store:third,bridge});
  await last.tick();
  await last.tick();
  assert.deepEqual(calls.slice(4).map(c=>c.id),['new-4','new-3']);
  assert.doesNotMatch(calls[4].opts.prompt,/SECRET_PREVIOUS_CHAT|Какой цвет/);
  assert.match(calls[4].opts.prompt,/Новая инструкция/);
  assert.doesNotMatch(fs.readFileSync(third.stateFile,'utf8'),/new-[034]/);
  const fresh=new Scheduler({store:third,bridge,getAccount:()=>['different']});
  assert.equal(fresh.session(board,work,worker,'work').threadId,undefined);
});

test('model settings preserve agent defaults, apply per-card choices and validate speeds',t=>{
  const {store,office,create,reopen}=fixture(t);
  const card=create(),agent=office.agents[0];
  const models=[{id:'test',efforts:['medium','high'],serviceTiers:[{id:'priority'}]}];
  store.saveAgent(office.id,{...agent,model:'test',effort:'adaptive',serviceTier:'priority'});
  assert.deepEqual(resolveExecution(card,agent,models),base);
  assert.deepEqual(resolveExecution({},agent,models,'discussion'),{model:'test',effort:'medium',serviceTier:'priority'});
  const execution={mode:'custom',model:'test',effort:'adaptive',serviceTier:'priority',workspace:'project'};
  store.saveTask(office.id,{...card,execution});
  const saved=reopen().task(office.id,card.id);
  assert.deepEqual(saved.execution,execution);
  assert.equal(resolveExecution(saved,agent,models,'worker').effort,'high');
  assert.equal(resolveExecution(saved,agent,models,'clarification').effort,'medium');
  assert.throws(()=>resolveExecution(saved,agent,[]),/скорость/);
  assert.throws(()=>profile({workspace:'full'}),/среда/);
  assert.throws(()=>profile({mode:'other'}),/профиль/);
});

test('large image folders are available on demand with exact paths and an explicit send-all override',async t=>{
  const {store,office,create}=fixture(t);
  const project=store.project(office.id);
  fs.mkdirSync(path.join(project,'textures'));
  for(let i=0;i<12;i++) fs.writeFileSync(path.join(project,'textures',i+'.png'),Buffer.alloc(i===0?9*1024*1024:42));
  const seen=[];
  const runner=new Scheduler({store,readResultFile:async file=>fs.statSync(file).size,
    bridge:{async run(options){
      const info=JSON.parse(options.prompt.split('\n\n').at(-1));
      const deferred=info.materials.find(name=>name.endsWith(path.sep+'0.png'));
      const bytes=await options.onTool('office_view_material',{path:deferred});
      await assert.rejects(options.onTool('office_view_material',{path:'../unrelated.png'}),/текущего запуска/);
      seen.push([info.materials.length,info.attachedImages.length,options.images.length,bytes]);
      return {text:JSON.stringify({outcome:'complete',summary:'Готово',files:[]}),images:[]};
    }}});
  for(const images of ['auto','all']){
    const task=create();
    store.saveTask(office.id,{...task,refs:['textures'],execution:{mode:'base',images}});
    task.status='To Do';
    await runner.tick();
    assert.equal(task.status,'Review / Testing',task.blocked);
    task.status='Created';
  }
  await runner.stop();
  assert.deepEqual(seen,[[12,8,8,9*1024*1024],[12,12,12,9*1024*1024]]);
});

test('only a change to effective skills rotates the owner’s thread, including edits to the instructions',t=>{
  const {store,office,create}=fixture(t);
  const task=create(),[worker,reviewer]=office.agents;
  const scheduler=new Scheduler({store});
  const session=(agent=worker)=>scheduler.session(office,task,agent,'work');
  const [unity,figma]=store.state.skills;
  session().opened('empty',{});
  session(reviewer).opened('independent',{});
  store.setSkillEnabled(office.id,unity.id,true);
  assert.equal(session().threadId,'empty');
  store.saveAgent(office.id,{...worker,skillIds:[unity.id]});
  assert.equal(session().threadId,undefined);
  session().opened('assigned',{});
  store.saveSkill({...figma,body:'Unrelated edit'});
  assert.equal(session().threadId,'assigned');
  store.saveSkill({...unity,body:'Edited instruction'});
  assert.equal(session().threadId,undefined);
  session().opened('edited',{});
  store.saveAgent(office.id,{...worker,skillIds:[]});
  assert.equal(session().threadId,undefined);
  assert.equal(session(reviewer).threadId,'independent');
});

test('clarification sees current instructions, the next work turn rechecks the office switch',async t=>{
  const {store,office,create}=fixture(t);
  const task=create(),worker=office.agents[0];
  const {id}=store.saveSkill({name:'test-skill',body:'PROFILE_MARKER'});
  store.setSkillEnabled(office.id,id,true);
  store.saveAgent(office.id,{...worker,skillIds:[id]});
  const calls=[];
  const scheduler=new Scheduler({store,bridge:{async run(options){
    calls.push(options);
    options.session.opened(options.session.threadId || 'run-'+calls.length,{});
    if(calls.length===2) store.setSkillEnabled(office.id,id,false);
    const clarify=calls.length===1;
    return {text:JSON.stringify({outcome:clarify?'needs_input':'complete',summary:'Проверка',
      questions:clarify?[{text:'Какой цвет?',options:['Алый','Синий']}]:[],files:[]}),images:[]};
  }}});
  task.status='To Do';
  await scheduler.tick();
  store.answerClarification(task,task.comments.find(c=>c.questions?.length).questions[0].id,'Нужен алый насыщенный цвет');
  await scheduler.tick();
  assert.deepEqual(calls.map(o=>o.prompt.includes('PROFILE_MARKER')),[true,true,false]);
  assert.deepEqual(calls.map(o=>o.session.threadId),[undefined,'run-1',undefined]);
  assert.deepEqual(task.modelRuns.map(r=>r.skillNames),[['test-skill'],['test-skill'],[]]);
  assert.equal(task.status,'Review / Testing',task.blocked);
});

test('card advice uses live read-only skills even before work and ignores stale worker snapshots',async t=>{
  const {startTaskAdvice}=require('../src/task-advice.cjs');
  const {store,office,create}=fixture(t);
  const task=create(),worker=office.agents[0],scheduler=new Scheduler({store});
  task.assignedAgentId=worker.id;
  const skill=store.saveSkill({name:'guide',body:'x'.repeat(24000)+'last page'});
  store.setSkillEnabled(office.id,skill.id,true);
  store.saveAgent(office.id,{...worker,skillIds:[skill.id]});
  let options;
  const ask=()=>startTaskAdvice({store,office,task,scheduler,runs:new Map(),changed(){},
    bridge:{async run(input){options=input; input.session.opened('chat',{}); return {text:'Ответ'};}}},{text:'Вопрос'});
  await ask();
  assert.equal(options.writable,false);
  assert.deepEqual(options.dynamicTools.filter(t=>t.name.includes('skill')).map(t=>t.name),['office_read_skill']);
  assert.equal(JSON.parse(options.prompt).skills[0].skillId,skill.id);
  const read=options.onTool;
  assert.equal(JSON.parse(await read('office_read_skill',{skillId:skill.id,offset:24000})).instructions,'last page');
  const cached={agentId:worker.id,boundRoot:store.materialProject(office.id),branch:'',cardContext:{title:'Saved'},skills:'REVOKED'};
  fs.writeFileSync(path.join(store.workDir(office.id,task.id),'worker-context.json'),JSON.stringify(cached));
  store.setSkillEnabled(office.id,skill.id,false);
  await assert.rejects(read('office_read_skill',{skillId:skill.id}),/не активен/);
  await ask();
  assert.equal(options.session.threadId,undefined);
  assert.deepEqual(JSON.parse(options.prompt).skills,[]);
  assert.equal(JSON.parse(options.prompt).workerContext.card.title,'Saved');
  assert.doesNotMatch(options.prompt,/REVOKED/);
  assert.ok(!options.dynamicTools.some(t=>t.name.includes('skill')));
});
