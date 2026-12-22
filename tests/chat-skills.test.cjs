const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Store}=require('../src/store.cjs');
const {Scheduler}=require('../src/scheduler.cjs');
const {chatProjectTools}=require('../src/chat-project-tools.cjs');
const {attachChatFile,chatFileContext}=require('../src/chat-files.cjs');
const {skillUrl}=require('../src/chat-skills.cjs');

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'minion-skill-chat-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new Store(path.join(root,'data'),path.join(root,'local'));
  const office=store.state.offices[0];
  const project=path.join(root,'project');
  fs.mkdirSync(project);
  store.bind(office.id,project);
  const admin=office.agents.find(a=>a.role==='admin');
  const worker=office.agents.find(a=>a.role==='worker');
  const chatId=randomUUID();
  function chat(options={}) {
    const session=options.store||store;
    return chatProjectTools({store:session,officeId:office.id,chatId,scheduler:new Scheduler({store:session}),
      admin:true,adminId:admin.id,latest:'@Админ, установи себе навык /plan',...options});
  }
  return {store,office,admin,worker,chat,project,chatId,root};
}
const instruction='Предложи варианты и дождись решения.';
const markdown='---\nname: plan\ndescription: Планирование\n---\n'+instruction;

test('permanent install enables and assigns the skill once, including in new chats, task runs and discussions',async t=>{
  const {store,office,admin,worker,chat,root}=fixture(t);
  const initialCount=store.state.skills.length;
  const session=chat();
  const receipt=JSON.parse(await session.call('office_install_skill',{markdown}));
  assert.equal(receipt.created,true);
  assert.equal(receipt.agentId,admin.id);
  assert.equal(receipt.name,'plan');
  assert.equal(JSON.parse(await session.call('office_install_skill',{markdown})).alreadyActive,true);
  const library=JSON.parse(await session.call('office_list_skills'));
  assert.equal(library.skills.length,initialCount+1);
  assert.deepEqual(library.skills.filter(s=>s.enabled).map(s=>s.id),[receipt.skillId]);
  assert.deepEqual(library.agents.find(a=>a.id===admin.id).skillIds,[receipt.skillId]);
  const fresh=new Store(store.dataRoot,store.localRoot);
  const context=chat({store:fresh,chatId:randomUUID(),latest:'@Админ /plan'}).skills;
  assert.equal(context[0].instructions,instruction);
  assert.deepEqual(chat({store:fresh,admin:false,agentId:worker.id}).skills,[]);
  assert.equal(fresh.stageSkills(office.id,admin.id,path.join(root,'staged'))[0].instructions,instruction);
  const {id}=fresh.saveTask(office.id,{title:'Документ',kind:'text',tags:['Текст']});
  fresh.sendComment(fresh.task(office.id,id),{text:'@Админ /plan',discuss:true});
  let prompt;
  const scheduler=new Scheduler({store:fresh,bridge:{run:async opts=>{
    prompt=opts.prompt;
    return {text:JSON.stringify({reply:'План',drafts:[]})};
  }}});
  await scheduler.tick();
  assert.ok(prompt.includes(instruction));
  fresh.setSkillEnabled(office.id,receipt.skillId,false);
  assert.deepEqual(chat({store:fresh}).skills,[]);
  assert.deepEqual(fresh.office(office.id).agents.find(a=>a.id===admin.id).skillIds,[receipt.skillId]);
});

test('admin can install exact attached instructions beyond preview and assign an existing skill to an office colleague',async t=>{
  const {store,office,worker,chat,chatId,root}=fixture(t);
  const source=path.join(root,'SKILL.md');
  fs.writeFileSync(source,markdown+'x'.repeat(25000)+'end');
  const {id}=await attachChatFile(store.localRoot,office.id,chatId,source);
  const [preview]=await chatFileContext(store.localRoot,office.id,chatId,[id]);
  assert.equal(preview.id,id);
  assert.equal(preview.text.length,18000);
  const session=chat({fileIds:[id]});
  const {skillId}=JSON.parse(await session.call('office_install_skill',{attachmentId:id}));
  assert.ok(store.state.skills.find(s=>s.id===skillId).body.endsWith('end'));
  await chat({latest:'@Админ, назначь навык plan редактору'}).call('office_install_skill',{skillId,agentId:worker.id});
  const workerChat=chat({admin:false,agentId:worker.id});
  const page=JSON.parse(await workerChat.call('office_read_skill',{skillId}));
  assert.ok(page.nextOffset);
  assert.ok(JSON.parse(await workerChat.call('office_read_skill',{skillId,offset:page.nextOffset})).instructions.endsWith('end'));
  assert.equal(store.state.skills.filter(s=>s.source!=='builtin').length,1);
  assert.deepEqual(worker.skillIds,[skillId]);
  await assert.rejects(chat().call('office_install_skill',{attachmentId:id}),/не прикреплён/);
  await assert.rejects(chat({chatId:randomUUID(),fileIds:[id]}).call('office_install_skill',{attachmentId:id}));
});

test('only direct requests from a live admin may install, and shared definitions cannot be replaced',async t=>{
  const {store,office,admin,worker,chat,project}=fixture(t);
  const originalLibrary=structuredClone(store.state.skills);
  const other=store.office(store.createOffice('Другой').id);
  fs.writeFileSync(path.join(project,'SKILL.md'),markdown);
  for (const options of [{admin:false,agentId:worker.id},{consultation:{project,task:{}}},{adminId:worker.id},
      {latest:'@Админ как установить /plan?'},{latest:'@Админ не устанавливай /plan'},{latest:'@Админ /plan'},
      {signal:AbortSignal.abort()}]) {
    await assert.rejects(chat(options).call('office_install_skill',{markdown}));
  }
  await assert.rejects(chat().call('office_install_skill',{markdown,agentId:other.agents[0].id}),/текущего офиса/);
  await assert.rejects(chat().call('office_install_skill',{path:'../SKILL.md'}));
  await assert.rejects(chat().call('office_install_skill',{path:'SKILL.md',markdown}));
  await assert.rejects(chat().call('office_install_skill',{url:'https://127.0.0.1/file.md'}));
  const original=store.save;
  store.save=()=>{throw Error('disk full')};
  await assert.rejects(chat().call('office_install_skill',{markdown}),/disk full/);
  store.save=original;
  assert.deepEqual(store.state.skills,originalLibrary);
  assert.deepEqual(office.enabledSkillIds,[]);
  assert.deepEqual(admin.skillIds,[]);
  const session=chat();
  const pending=session.call('office_install_skill',{path:'SKILL.md'});
  admin.enabled=false;
  await assert.rejects(pending,/Админа/);
  admin.enabled=true;
  assert.deepEqual(store.state.skills,originalLibrary);
  await session.call('office_install_skill',{path:'SKILL.md'});
  await assert.rejects(session.call('office_install_skill',{markdown:markdown+' другой текст'}),/другой навык/);
  assert.equal(store.state.skills.find(s=>s.name==='plan').body,instruction);
  assert.deepEqual(other.enabledSkillIds,[]);
  assert.deepEqual(other.agents[0].skillIds,[]);
});

test('GitHub Markdown files and skill directories resolve to raw source, excluding credentials',()=>{
  assert.equal(skillUrl('https://github.com/team/project/blob/main/commands/plan.md?plain=1').href,
    'https://raw.githubusercontent.com/team/project/main/commands/plan.md');
  assert.equal(skillUrl('https://github.com/team/project/tree/main/skills/plan/').href,
    'https://raw.githubusercontent.com/team/project/main/skills/plan/SKILL.md');
  assert.throws(()=>skillUrl('https://user:password@example.org/skill.md'));
  assert.throws(()=>skillUrl('file:///tmp/secret.md'));
});

test('admin downloads the actual Markdown from a GitHub link and rejects a redirect to a local service',async t=>{
  const {chat,store}=fixture(t);
  const {Readable}=require('node:stream');
  const dns=require('node:dns').promises;
  const https=require('node:https');
  t.mock.method(dns,'lookup',async host=>[{address:host==='raw.githubusercontent.com'?'185.199.108.133':'127.0.0.1'}]);
  const requests=[];
  t.mock.method(https,'get',(url,opts,respond)=>{
    requests.push(url.href);
    const stream=Readable.from([Buffer.from(markdown)]);
    const redirect=url.pathname.endsWith('/redirect.md');
    stream.statusCode=redirect?302:200;
    stream.headers=redirect?{location:'https://localhost/private.md'}:{'content-type':'text/plain; charset=utf-8'};
    queueMicrotask(()=>respond(stream));
    return stream;
  });
  const source='https://github.com/team/repo/blob/main/skills/';
  const result=JSON.parse(await chat().call('office_install_skill',{url:source+'plan/SKILL.md'}));
  assert.equal(requests[0],'https://raw.githubusercontent.com/team/repo/main/skills/plan/SKILL.md');
  assert.equal(result.name,'plan');
  assert.equal(store.state.skills.find(s=>s.name==='plan').body,instruction);
  await assert.rejects(chat().call('office_install_skill',{url:source+'redirect.md'}),/HTTPS/);
  assert.equal(requests.length,2);
  assert.equal(store.state.skills.filter(s=>s.source!=='builtin').length,1);
});

test('CLI presets are opt-in, scoped by both switches, and can be installed from the catalog by ID',async t=>{
  const {store,office,admin,worker,chat,root}=fixture(t);
  const names=['unity-cli-minionhub','blender-cli','notion-cli','figma-cli'];
  const library=JSON.parse(await chat().call('office_list_skills'));
  assert.deepEqual(library.skills.map(s=>s.name),names);
  assert.ok(library.skills.every(s=>!s.enabled));
  assert.ok(library.agents.every(a=>!a.skillIds.length));
  const other=store.office(store.createOffice('Второй').id);
  const [unity,blender,notion,figma]=library.skills;
  store.setSkillEnabled(office.id,unity.id,true);
  assert.deepEqual(chat({admin:false,agentId:worker.id}).skills,[]);
  await chat({latest:'Подключи навык blender-cli редактору'}).call('office_install_skill',{skillId:blender.id,agentId:worker.id});
  store.setSkillEnabled(office.id,notion.id,true);
  store.saveAgent(office.id,{...admin,skillIds:[notion.id,figma.id]});
  assert.deepEqual(chat().skills.map(s=>s.name),['notion-cli']);
  const workerChat=chat({admin:false,agentId:worker.id});
  assert.deepEqual(workerChat.skills.map(s=>s.name),['blender-cli']);
  assert.deepEqual(other.enabledSkillIds,[]);
  assert.deepEqual(store.activeSkills(other.id,other.agents[0].id),[]);
  await assert.rejects(workerChat.call('office_read_skill',{skillId:notion.id}),/не активен/);
  store.setSkillEnabled(office.id,blender.id,false);
  await assert.rejects(workerChat.call('office_read_skill',{skillId:blender.id}),/не активен/);
  for (const skill of library.skills) store.setSkillEnabled(office.id,skill.id,true);
  store.saveAgent(office.id,{...worker,skillIds:library.skills.map(s=>s.id)});
  const fresh=new Store(store.dataRoot,store.localRoot);
  const files=fresh.stageSkills(office.id,worker.id,path.join(root,'cli'));
  assert.deepEqual(files.map(s=>s.name),names);
  const {readDefinition}=require('../src/skills.cjs');
  for (const entry of files) {
    assert.deepEqual(readDefinition(path.join(entry.path,'SKILL.md')),
      readDefinition(path.join(__dirname,'../src/skills',entry.name,'SKILL.md')));
  }
});

test('Unity approval guidance updates only untouched presets and preserves assignments',t=>{
  const {store,office,worker}=fixture(t);
  const guide=store.state.skills.find(s=>s.name==='unity-cli-minionhub');
  const current=guide.body;
  const previous=current.replace(/На macOS для проверки состояния[^\n]*\n\n/,'');
  assert.notEqual(previous,current);
  const old=previous.replace('MinionHub сам запросит подтверждение, если оно нужно по настройкам агента.',
    'Каждый запуск требует подтверждения.');
  assert.notEqual(old,previous);
  office.enabledSkillIds=worker.skillIds=[guide.id];
  for (const body of [previous,old,old.replace(/На macOS для измерения производительности[^\n]*\n\n/,''),old+'\nМои указания']) {
    guide.body=body;
    store.save();
    const fresh=new Store(store.dataRoot,store.localRoot);
    const [active]=fresh.activeSkills(office.id,worker.id);
    assert.equal(active.id,guide.id);
    assert.equal(active.body,body.endsWith('Мои указания')?body:current);
  }
});

test('upgrading a library preserves colliding user skills, edits, deletions and IDs across restarts',t=>{
  const {store,office,worker}=fixture(t);
  const existing={id:'user',source:'inline',name:'unity-cli',body:'Свой сценарий'};
  store.state.skills=[existing];
  delete store.state.seededSkills;
  office.enabledSkillIds=[existing.id];
  worker.skillIds=[existing.id];
  store.save();
  const upgraded=new Store(store.dataRoot,store.localRoot);
  assert.deepEqual(upgraded.activeSkills(office.id,worker.id),[existing]);
  assert.equal(upgraded.state.skills.length,5);
  const preset=upgraded.state.skills.find(s=>s.name==='unity-cli-minionhub');
  assert.equal(preset.source,'builtin');
  assert.notEqual(preset.body,existing.body);
  assert.equal(upgraded.state.skills.filter(s=>s.name.toLowerCase()==='unity-cli').length,1);
  const blender=upgraded.state.skills.find(s=>s.name==='blender-cli');
  upgraded.saveSkill({...blender,name:'Своя версия',body:'Другая инструкция'});
  upgraded.removeSkill(upgraded.state.skills.find(s=>s.name==='notion-cli').id);
  const fresh=new Store(store.dataRoot,store.localRoot);
  assert.deepEqual(fresh.state.skills,upgraded.state.skills);
  assert.equal(fresh.state.skills.length,4);
  assert.equal(fresh.state.skills.find(s=>s.id===blender.id).body,'Другая инструкция');
});
