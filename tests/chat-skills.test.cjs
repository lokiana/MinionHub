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
  const session=chat();
  const receipt=JSON.parse(await session.call('office_install_skill',{markdown}));
  assert.equal(receipt.created,true);
  assert.equal(receipt.agentId,admin.id);
  assert.equal(receipt.name,'plan');
  assert.equal(JSON.parse(await session.call('office_install_skill',{markdown})).alreadyActive,true);
  const library=JSON.parse(await session.call('office_list_skills'));
  assert.equal(library.skills.length,1);
  assert.equal(library.skills[0].enabled,true);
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
  assert.ok(store.state.skills[0].body.endsWith('end'));
  await chat({latest:'@Админ, назначь навык plan редактору'}).call('office_install_skill',{skillId,agentId:worker.id});
  const workerChat=chat({admin:false,agentId:worker.id});
  const page=JSON.parse(await workerChat.call('office_read_skill',{skillId}));
  assert.ok(page.nextOffset);
  assert.ok(JSON.parse(await workerChat.call('office_read_skill',{skillId,offset:page.nextOffset})).instructions.endsWith('end'));
  assert.equal(store.state.skills.length,1);
  assert.deepEqual(worker.skillIds,[skillId]);
  await assert.rejects(chat().call('office_install_skill',{attachmentId:id}),/не прикреплён/);
  await assert.rejects(chat({chatId:randomUUID(),fileIds:[id]}).call('office_install_skill',{attachmentId:id}));
});

test('only direct requests from a live admin may install, and shared definitions cannot be replaced',async t=>{
  const {store,office,admin,worker,chat,project}=fixture(t);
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
  assert.deepEqual(store.state.skills,[]);
  assert.deepEqual(office.enabledSkillIds,[]);
  assert.deepEqual(admin.skillIds,[]);
  const session=chat();
  const pending=session.call('office_install_skill',{path:'SKILL.md'});
  admin.enabled=false;
  await assert.rejects(pending,/Админа/);
  admin.enabled=true;
  assert.deepEqual(store.state.skills,[]);
  await session.call('office_install_skill',{path:'SKILL.md'});
  await assert.rejects(session.call('office_install_skill',{markdown:markdown+' другой текст'}),/другой навык/);
  assert.equal(store.state.skills[0].body,instruction);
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
  assert.equal(store.state.skills[0].body,instruction);
  await assert.rejects(chat().call('office_install_skill',{url:source+'redirect.md'}),/HTTPS/);
  assert.equal(requests.length,2);
  assert.equal(store.state.skills.length,1);
});
