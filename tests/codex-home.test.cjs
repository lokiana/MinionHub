'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {CodexBridge} = require('../src/codex.cjs');
const {sessionFor,resetContext} = require('../src/card-sessions.cjs');

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'hub-history-'));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const legacyHome=path.join(root,'desktop'), home=path.join(root,'local','codex');
  const account={id:'default',email:'worker@example.test',home,legacyHome};
  const dir=path.join(legacyHome,'sessions','2026','12','16');
  fs.mkdirSync(dir,{recursive:true});
  const id=randomUUID();
  const file=path.join(dir,'rollout-2026-12-16T13-14-15-'+id+'.jsonl');
  const target=path.join(home,path.relative(legacyHome,file));
  fs.writeFileSync(file,'history');
  fs.writeFileSync(path.join(legacyHome,'auth.json'),'Desktop only');
  const db=new DatabaseSync(path.join(legacyHome,'state_5.sqlite'));
  t.after(()=>db.close());
  db.exec('CREATE TABLE threads(id,thread_source,rollout_path,first_user_message)');
  db.prepare('INSERT INTO threads VALUES (?,?,?,?)').run(id,'minion_hub',file,'task');
  const agent={id:'agent',role:'worker'},office={id:'office',agents:[agent]},task={id:'task',comments:[]};
  const store={workDir:()=>root,project:()=>root,activeSkills:()=>[],saveFields:Object.assign};
  const session=(profile=account)=>sessionFor(store,office,task,agent,'work',profile);
  const old=[account.id,account.email,legacyHome];
  session(old).opened(id,{});
  return {root,account,db,session,id,old,agent,office,task,store,file,target};
}

test('direct runs isolate both home and SQLite even with inherited Codex paths',async t=>{
  const {root,account:{home,legacyHome}}=fixture(t);
  const env={MINION_HUB_LOCAL:path.dirname(home),CODEX_HOME:legacyHome,CODEX_SQLITE_HOME:legacyHome,MINION_HUB_CODEX_HOME:legacyHome};
  for (const [key,value] of Object.entries(env)) {
    const previous=process.env[key];
    t.after(()=>{ if(previous===undefined) delete process.env[key]; else process.env[key]=previous; });
    process.env[key]=value;
  }
  const bridge=new CodexBridge({monoProvider:()=>null,spawnProcess(binary,args,opts){
    assert.equal(opts.env.CODEX_HOME,home);
    assert.equal(opts.env.CODEX_SQLITE_HOME,home);
    assert.equal(opts.cwd,home);
    assert.ok(args.includes('sqlite_home='+JSON.stringify(home)));
    throw new Error('test spawn');
  }});
  await assert.rejects(bridge.connect(),/test spawn/);
  assert.equal(process.env.CODEX_HOME,legacyHome);
  const isolated=path.join(root,'override');
  process.env.MINION_HUB_CODEX_HOME=isolated;
  assert.equal(new CodexBridge().home,isolated);
  assert.equal(new CodexBridge({home:path.join(root,'other')}).home,path.join(root,'other'));
  const alias=path.join(root,'alias');
  fs.symlinkSync(legacyHome,alias,'junction');
  assert.equal(new CodexBridge({home:alias}).home,home);
});

test('copy a matching card only, preserve the original and rekey after a successful resume',async t=>{
  const {account,session,id,file,target,store,agent,office,task}=fixture(t);
  assert.equal(session({...account,email:'different@example.test'}).threadId,undefined);
  assert.equal(session({...account,legacyHome:undefined}).threadId,undefined);
  const current=session();
  assert.equal(current.threadId,id);
  await assert.rejects(current.prepare(account.legacyHome),/профиль/);
  await current.prepare(account.home);
  assert.deepEqual(fs.readdirSync(account.home),['sessions']);
  assert.equal(fs.readFileSync(target,'utf8'),'history');
  fs.appendFileSync(target,' continued');
  await session().prepare(account.home);
  assert.equal(fs.readFileSync(target,'utf8'),'history continued');
  assert.equal(fs.readFileSync(file,'utf8'),'history');
  current.opened(id,{resumed:true});
  assert.equal(session({...account,legacyHome:undefined}).threadId,id);
  assert.equal(session().prepare,undefined);
  resetContext(store,office,task,agent.id);
  assert.equal(session().threadId,undefined);
});

test('never import ordinary Codex chats or paths outside the old home',async t=>{
  const {db,session,account,root,target}=fixture(t);
  db.exec("UPDATE threads SET thread_source='other'");
  assert.throws(()=>session(),/отсутствует/);
  const external=path.join(root,path.basename(target));
  fs.writeFileSync(external,'private');
  db.prepare("UPDATE threads SET thread_source='minion_hub',rollout_path=?").run(external);
  await assert.rejects(session().prepare(account.home),/путь/);
  assert.equal(fs.existsSync(target),false);
});

test('older card keys without a skills digest only recover matching instructions',t=>{
  const {root,db,session,id,old,store}=fixture(t);
  const key=createHash('sha256').update(JSON.stringify(['office','task','agent','worker','work',old,root,null])).digest('hex');
  fs.writeFileSync(path.join(root,'codex-threads.json'),JSON.stringify({[key]:{threadId:id,agentId:'agent',channel:'work'}}));
  store.activeSkills=()=>[{id:'guide',name:'Guide',description:'Details',body:'Original'}];
  const prompt='Для вас в Minion hub включены следующие навыки.\n'+JSON.stringify([{name:'Guide',description:'Details',instructions:'Original'}]);
  db.prepare('UPDATE threads SET first_user_message=?').run(prompt);
  assert.equal(session().threadId,id);
  store.activeSkills=()=>[];
  assert.equal(session().threadId,undefined);
});
