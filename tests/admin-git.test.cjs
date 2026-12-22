const test=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Store}=require('../src/store.cjs');
const {Scheduler}=require('../src/scheduler.cjs');
const {chatProjectTools}=require('../src/chat-project-tools.cjs');

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'minion-admin-git-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new Store(path.join(root,'data'),path.join(root,'local'));
  const office=store.state.offices[0];
  const project=path.join(root,'project');
  fs.mkdirSync(project);
  store.bind(office.id,project);
  const scheduler=new Scheduler({store});
  const admin=office.agents.find(a=>a.role==='admin');
  const git=(...args)=>execFileSync('git',args,{cwd:project,encoding:'utf8'}).trim();
  const put=(file,text)=>{
    const target=path.join(project,file);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,text);
    return target;
  };
  git('init','-qb','main');
  git('config','user.name','Test');
  git('config','user.email','test@example.invalid');
  put('base','base\n');
  git('add','.');
  git('commit','-qm','Initial');
  git('switch','-qc','Mobs3DArt');
  put('Assets/Art/Mobs/Scout/model.fbx',Buffer.from([0,1,2]));
  put('Assets/Art/Mobs/Scout/info.txt','описание');
  put('private/other.txt','hidden');
  git('add','.');
  git('commit','-qm','Model');
  git('switch','-q','main');
  const chat=(options={})=>{
    const tools=chatProjectTools({store,officeId:office.id,scheduler,admin:true,adminId:admin.id,
      latest:'Смени ветку и посмотри файлы',excluded:[path.join(project,'private')],...options});
    const invoke=async (name,operation,args)=>JSON.parse(await tools.call(name,{operation,...args}));
    return {tools:tools.tools,read:(op,args)=>invoke('office_read_git',op,args),write:(op,args)=>invoke('office_manage_git',op,args)};
  };
  return {root,project,store,office,admin,git,put,scheduler,chat,...chat()};
}

test('Admin can inspect a different branch and switch safely with untracked references',async t=>{
  const {git,put,read,write}=fixture(t);
  const ref='Mobs3DArt';
  const original=git('rev-parse','HEAD');
  assert.equal((await read('tree',{ref:'main',path:'Assets/Art/Mobs'})).exists,false);
  assert.equal((await read('status')).branch,'main');
  assert.ok((await read('branches')).items.some(item=>item.name===ref));
  assert.equal((await read('history',{ref})).items.length,2);
  assert.equal((await read('history',{ref,path:'Assets/Art/Mobs'})).items.length,1);
  const tree=await read('tree',{ref,path:'Assets/Art/Mobs/',recursive:true});
  assert.equal(tree.items.length,2);
  assert.equal((await read('show',{ref,path:tree.items[0].path})).items,'описание');
  assert.equal((await read('show',{ref,path:tree.items[1].path})).binary,true);
  assert.equal(git('rev-parse','HEAD'),original);
  const reference=put('reference.png','untouched');
  assert.equal((await write('switch',{branch:ref})).branch,ref);
  assert.equal(fs.readFileSync(reference,'utf8'),'untouched');
  assert.equal(git('branch','--show-current'),ref);
  put('base','editor');
  await assert.rejects(write('switch',{branch:'main'}),/сохраните/);
  assert.equal(git('branch','--show-current'),ref);
  assert.equal((await read('show',{ref:'main',path:'base'})).items,'base\n');
});

test('Git tools require the live office admin and refuse stale state, unsafe paths, untrusted arguments and concurrent writes',async t=>{
  const {chat,admin,git,read,write,scheduler,office,project}=fixture(t);
  for (const opts of [{admin:false},{adminId:undefined},{consultation:{project,task:{}}}]) {
    const other=chat(opts);
    assert.ok(!other.tools.some(tool=>tool.name==='office_manage_git'||tool.name==='office_read_git'));
    await assert.rejects(other.read('status'),/недоступен/);
  }
  await assert.rejects(write('switch',{branch:'Mobs3DArt'}),/status/);
  await read('status');
  for (const ref of ['-p','HEAD:base','../bad','not-found']) await assert.rejects(read('history',{ref}));
  for (const file of ['../base','/etc/passwd','.git/config','private/other.txt',':(glob)*']) {
    await assert.rejects(read('show',{path:file,ref:'Mobs3DArt'}),/доступный относительный путь/,file);
  }
  assert.ok(!(await read('tree',{ref:'Mobs3DArt',recursive:true})).items.some(e=>e.path.startsWith('private/')));
  assert.doesNotMatch((await read('diff',{base:'main',ref:'Mobs3DArt'})).items,/hidden/);
  git('switch','-qc','changed');
  await assert.rejects(write('switch',{branch:'main'}),/изменились/);
  await read('status');
  scheduler.running.set('worker',{office,task:{},workspace:project});
  await assert.rejects(write('switch',{branch:'main'}),/завершения/);
  scheduler.running.clear();
  const busy=chat({otherChatBusy:()=>true});
  await busy.read('status');
  await assert.rejects(busy.write('switch',{branch:'main'}),/другой чат/);
  await read('status');
  await assert.rejects(write('fetch',{remote:'https://example.invalid'}));
  await read('status');
  await assert.rejects(write('stage',{files:['../file']}));
  admin.enabled=false;
  await assert.rejects(read('status'),/недоступен/);
  assert.equal(git('branch','--show-current'),'changed');
});

test('Git exclusions through a directory link apply even when the folder only exists on another branch',async t=>{
  const {root,project,chat}=fixture(t);
  const alias=path.join(root,'linked-project');
  fs.symlinkSync(project,alias,process.platform==='win32'?'junction':'dir');
  assert.equal(fs.existsSync(path.join(alias,'private')),false);
  const {read}=chat({excluded:[path.join(alias,'private')]});
  const ref='Mobs3DArt';
  await assert.rejects(read('show',{ref,path:'private/other.txt'}),/доступный относительный путь/);
  assert.doesNotMatch((await read('diff',{base:'main',ref})).items,/hidden/);
  const {items}=await read('tree',{ref,recursive:true});
  assert.ok(items.some(item=>item.path==='base'));
  assert.ok(!items.some(item=>item.path.startsWith('private/')));
});

test('Admin creates, stages, unstages, commits and merges with explicit paths',async t=>{
  const {chat,put,git}=fixture(t);
  const {read,write}=chat({latest:'Создай ветку, добавь файлы, убери из индекса, закоммить, переключись, объедини и поставь тег.'});
  await read('status');
  await write('create',{branch:'feature/model',ref:'main'});
  put('model file','one');
  await write('stage',{files:['model file']});
  assert.match((await read('staged')).items,/one/);
  await write('unstage',{files:['model file']});
  assert.equal(git('diff','--cached','--name-only'),'');
  put('other','unrelated');
  git('add','other');
  const receipt=await write('commit',{message:'Model file',files:['model file']});
  assert.equal(receipt.head,git('rev-parse','HEAD'));
  assert.equal(git('diff','--cached','--name-only'),'other');
  await write('commit',{message:'Other'});
  await write('switch',{branch:'main'});
  await write('merge',{ref:'feature/model'});
  assert.equal(git('show','main:model file'),'one');
  await write('tag',{tag:'release-1'});
  assert.equal((await read('tags')).items[0].name,'release-1');
});

test('Admin can publish to a configured remote only after approval',async t=>{
  const {chat,git,root,read,write}=fixture(t);
  const bare=path.join(root,'remote.git');
  git('init','--bare','-q',bare);
  git('remote','add','origin',bare);
  await read('status');
  await assert.rejects(write('push'),/подтверждена/);
  assert.equal(git('ls-remote','origin'),'');
  const allowed=chat({latest:'Запушь main, fetch и pull',confirmGit:async detail=>detail.includes('push')});
  await allowed.read('status');
  await allowed.write('push');
  assert.ok(git('ls-remote','origin','refs/heads/main').startsWith(git('rev-parse','HEAD')));
  await allowed.write('fetch');
  assert.ok((await allowed.read('branches')).items.some(r=>r.name==='origin/main'));
  await allowed.write('pull');
  assert.equal((await allowed.read('history',{ref:'origin/main'})).commit,git('rev-parse','HEAD'));
});

test('accepted card files are imported on their assigned branch without overwriting or staging unrelated changes',async t=>{
  const {chat,put,store,office,git,project}=fixture(t);
  const {read,write}=chat({latest:'Переключись на ветку, перенеси модели и закоммить.'});
  const {id}=store.saveTask(office.id,{kind:'3d',title:'Model',description:'Model',tags:['3D'],gitBranch:'Mobs3DArt'});
  const task=store.task(office.id,id);
  const file=store.addOutput(office.id,id,put('source','model data'),'Test.fbx');
  file.relativePath='Assets/Art/Mobs/Test/Test.fbx';
  task.status='Done';
  task.humanDecision={versionId:file.id};
  const args={cardId:task.cardId,path:'Assets/Art/Mobs'};
  await read('status');
  await assert.rejects(write('import_result',args),/ветку/);
  await read('status');
  await write('switch',{branch:'Mobs3DArt'});
  const collision=put(file.relativePath,'local edits');
  await assert.rejects(write('import_result',args),/другой файл/);
  assert.equal(fs.readFileSync(collision,'utf8'),'local edits');
  fs.unlinkSync(collision);
  await read('status');
  await write('import_result',args);
  assert.equal(fs.readFileSync(path.join(project,file.relativePath),'utf8'),'model data');
  put(file.relativePath,'manual');
  await assert.rejects(write('commit',{imported:true,message:'Import accepted model'}),/После импорта/);
  put(file.relativePath,'model data');
  await read('status');
  await write('commit',{imported:true,message:'Import accepted model'});
  assert.equal(git('show','HEAD:'+file.relativePath),'model data');
  assert.equal(git('status','--porcelain'),'?? source');
});

test('questions cannot silently authorize a write and approval is rechecked against the live profile',async t=>{
  const {chat,admin,git}=fixture(t);
  for (const latest of ['Что в другой ветке?','Не переключай ветку, только проверь историю.']) {
    const other=chat({latest});
    await other.read('status');
    await assert.rejects(other.write('switch',{branch:'Mobs3DArt'}),/подтверждена/);
  }
  admin.approvalMode='ask';
  const stopped=chat({confirmGit:async()=>{admin.enabled=false;return true}});
  await stopped.read('status');
  await assert.rejects(stopped.write('switch',{branch:'Mobs3DArt'}),/недоступен/);
  assert.equal(git('branch','--show-current'),'main');
});

test('Admin handles a real conflict, selects a file version and completes the merge',async t=>{
  const {git,put,chat}=fixture(t);
  git('switch','-q','Mobs3DArt');
  put('base','theirs');
  git('commit','-qam','Theirs');
  git('switch','-q','main');
  put('base','ours');
  git('commit','-qam','Ours');
  const {read,write}=chat({latest:'Влей ветку и возьми их версию файла',confirmGit:async()=>true});
  await read('status');
  await assert.rejects(write('merge',{ref:'Mobs3DArt'}));
  assert.ok((await read('status')).changes.some(row=>row.file==='base' && row.code==='UU'));
  await write('resolve',{files:['base'],side:'theirs'});
  await write('continue',{sequence:'merge'});
  assert.equal(git('show','main:base'),'theirs');
  assert.equal(git('status','--porcelain'),'');
});

test('card history works even for a delivery without a Git manifest',async t=>{
  const {store,office,git}=fixture(t);
  const {id}=store.saveTask(office.id,{kind:'3d',title:'Model',description:'Model',tags:['3D'],gitBranch:'Mobs3DArt'});
  const task=store.task(office.id,id);
  git('switch','-q','Mobs3DArt');
  task.branchWorkspace=task.gitBranch;
  task.managedWorktreeId=null;
  const output=JSON.parse(await chatProjectTools({store,officeId:office.id,admin:true,
    adminId:office.agents.find(a=>a.role==='admin').id,scheduler:new Scheduler({store})}).call('office_read_card',{
    cardId:task.cardId,section:'git',gitOperation:'history'}));
  assert.equal(output.scope,'card worktree');
  assert.match(output.output,/Model/);
});
