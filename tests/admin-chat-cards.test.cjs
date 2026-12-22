const test=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Store}=require('../src/store.cjs');
const {Scheduler}=require('../src/scheduler.cjs');
const {chatProjectTools}=require('../src/chat-project-tools.cjs');
const {adminChatSchema,createChatCards,editChatDrafts}=require('../src/admin-chat-cards.cjs');

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'minion-batch-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new Store(path.join(root,'data'),path.join(root,'local'));
  const office=store.state.offices[0];
  const project=path.join(root,'project');
  fs.mkdirSync(project);
  store.bind(office.id,project);
  const admin=office.agents.find(a=>a.role==='admin');
  const artist=office.agents.find(a=>a.role==='worker' && a.tags.includes('3D'));
  const chatId=randomUUID();
  const scheduler=new Scheduler({store});
  const {signal}=new AbortController();
  const projectTools=chatProjectTools({store,officeId:office.id,admin:true,adminId:admin.id,chatId,scheduler,signal});
  const chatOptions={cwd:root,prompt:'Create',signal,dynamicTools:projectTools.tools,outputSchema:adminChatSchema};
  const names=Array.from({length:7},(_,i)=>'model-'+(i+1)+'.png');
  const latest='Создай задачи на 3Д художника. На 1 референс - 1 задача. Общая ветка Models.\n'+
    names.map((name,i)=>(i+1)+'. '+name).join('\n');
  const cards=names.map((name,i)=>{
    fs.writeFileSync(path.join(project,name),'input '+i);
    return {title:'Модель '+(i+1),description:'Модель по '+name,criteria:['До 12 000 вершин','Без анимаций'],
      assignedAgentId:artist.id,kind:'3d',gitBranch:'Models',createIfMissing:true,
      references:[{path:name,boardId:'',layerId:''}]};
  });
  const plan={action:'draft',requestedCount:cards.length,cards};
  const bridge={run:async()=>({text:JSON.stringify(plan)})};
  return {store,office,project,artist,admin,scheduler,projectTools,chatId,chatOptions,latest,plan,bridge};
}

test('general chat repairs a one-card proposal and saves all seven with references, ownership and shared branch',async t=>{
  const f=fixture(t);
  let retries=0;
  f.bridge.run=async options=>{
    retries++;
    assert.equal(f.office.tasks.length,0);
    assert.equal(options.adminPlanRepair,true);
    assert.ok(options.outputSchema.properties.cards.items.required.includes('assignedAgentId'));
    assert.ok(options.dynamicTools.some(tool=>tool.name==='office_find_references'));
    assert.ok(!options.dynamicTools.some(tool=>tool.name==='office_manage_card'));
    return {text:JSON.stringify(f.plan)};
  };
  const text=await createChatCards({...f,plan:{action:'draft',requestedCount:1,cards:f.plan.cards.slice(0,1)}});
  assert.equal(retries,1);
  assert.match(text,/Создано черновиков — 7/);
  const saved=new Store(f.store.dataRoot,f.store.localRoot).office(f.office.id);
  assert.equal(saved.tasks.length,7);
  saved.tasks.forEach((task,i)=>{
    assert.ok(text.includes(task.cardId));
    assert.equal(task.status,'Created');
    assert.equal(task.assignedAgentId,f.artist.id);
    assert.equal(task.gitBranch,'Models');
    assert.equal(task.gitCreateIfMissing,true);
    assert.equal(task.criteria,'До 12 000 вершин\nБез анимаций');
    assert.equal(task.attachments.length,1);
    assert.equal(fs.readFileSync(f.store.file(saved.id,task.id,task.attachments[0].id,'input'),'utf8'),'input '+i);
  });
  assert.match(await createChatCards(f),/Уже существовало — 7/);
  assert.equal(f.office.tasks.length,7);
});

test('queue request skips an existing draft, creates the remainder and schedules them together',async t=>{
  const f=fixture(t);
  const first=f.store.saveTask(f.office.id,{title:f.plan.cards[0].title,description:'Original',kind:'3d',tags:['3D']});
  f.plan.action='queue';
  const receipt=await createChatCards(f);
  assert.match(receipt,/поставлено в очередь — 6/);
  assert.match(receipt,/Уже существовало — 1/);
  assert.equal(f.office.tasks.length,7);
  assert.equal(f.store.task(f.office.id,first.id).status,'Created');
  assert.ok(f.office.tasks.slice(1).every(task=>task.status==='To Do' && task.comments[0].author===f.admin.name));
});

test('a board layer becomes an attachment and single-card creation still works',async t=>{
  const f=fixture(t);
  f.latest='Создай карточку для модели';
  f.plan.cards.length=f.plan.requestedCount=1;
  f.plan.cards[0].references=[{path:'',boardId:'board',layerId:'image'}];
  f.referenceEditor={attachImage:async(office,board,layer,attach)=>{
    assert.equal(office,f.office);
    assert.equal(board,'board');
    assert.equal(layer,'image');
    return attach(path.join(f.project,'model-1.png'),'Board.png');
  }};
  assert.match(await createChatCards(f),/Создано черновиков — 1/);
  assert.equal(f.office.tasks[0].attachments[0].name,'Board.png');
});

test('invalid, incomplete and unauthorized proposals do not leave partial cards',async t=>{
  const f=fixture(t);
  const last=f.plan.cards.at(-1);
  f.plan.cards.pop();
  await assert.rejects(createChatCards(f),/подготовлено — 6/);
  f.plan.cards.push(last);
  last.references[0].path='model-1.png';
  await assert.rejects(createChatCards(f),/референс/);
  last.references[0].path='../secret.png';
  await assert.rejects(createChatCards(f));
  last.references[0].path='model-7.png';
  last.assignedAgentId='unavailable';
  await assert.rejects(createChatCards(f),/исполнитель/);
  last.assignedAgentId=f.artist.id;
  f.admin.enabled=false;
  await assert.rejects(createChatCards(f),/Админа/);
  assert.equal(f.office.tasks.length,0);
});

test('a failed batch persistence rolls back numbers, cards and copied attachments',async t=>{
  const f=fixture(t);
  const next=f.office.nextTaskNumber;
  const save=f.store.save.bind(f.store);
  let ids;
  f.store.save=()=>{ids=f.office.tasks.map(task=>task.id);throw new Error('disk full');};
  await assert.rejects(createChatCards(f),/disk full/);
  assert.equal(ids.length,7);
  assert.equal(f.office.tasks.length,0);
  assert.equal(f.office.nextTaskNumber,next);
  for (const id of ids) assert.ok(!fs.existsSync(path.join(f.store.dataRoot,'files',f.office.id,id)));
  f.store.save=save;
  await createChatCards(f);
  assert.equal(f.office.tasks[0].cardId,f.office.name+'-'+next);
});

test('concurrent chat cards create a shared branch once and switch the main checkout',async t=>{
  const f=fixture(t);
  const git=(...args)=>execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim();
  git('init','-q','-b','main');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial');
  await createChatCards(f);
  assert.equal(git('branch','--list','Models'),'');
  const folders=await Promise.all([6,2].map(i=>f.scheduler.prepareWorktree({
    task:f.office.tasks[i],office:f.office,agent:f.artist,controller:new AbortController(),isolated:true
  },f.project)));
  assert.equal(...folders);
  assert.equal(folders[0],fs.realpathSync.native(f.project));
  assert.equal(git('branch','--show-current'),'Models');
  assert.equal(git('rev-parse','HEAD'),git('rev-parse','main'));
  assert.equal(f.office.tasks.flatMap(t=>t.comments).filter(c=>c.text.includes('Создана локальная ветка')).length,1);
});

function editing(t) {
  const f=fixture(t);
  const {store,office}=f;
  office.name='Test';
  office.nextTaskNumber=5;
  for (let i=0;i<7;i++) {
    store.saveTask(office.id,{title:'Модель '+i,description:'Источник '+i+'. Общее условие. Сохранить '+i+'.',
      criteria:'Проверка '+i,kind:'3d',tags:['3D'],gitBranch:'Models',assignedAgentId:f.artist.id});
  }
  const drafts=structuredClone(office.tasks);
  const visibleDrafts=new Set(drafts.map(task=>task.id));
  const edits=drafts.map(({cardId})=>({cardId,title:'',description:'',criteria:null,
    replacements:[{find:' Общее условие.',replace:''}]}));
  const plan={action:'edit_draft',cardIds:drafts.map(task=>task.cardId),requestedCount:7,edits};
  const bridge={run:async()=>({text:JSON.stringify(plan)})};
  return {...f,plan,bridge,drafts,visibleDrafts,latest:'Исправь описания Test-5–11 по очереди'};
}

test('one-by-one follow-up repairs a single reported target and preserves individual contents in all seven drafts',async t=>{
  const f=editing(t);
  const plan={...f.plan,requestedCount:1,cardIds:['Test-5'],edits:f.plan.edits.slice(0,1)};
  let retries=0;
  f.bridge.run=async options=>{
    retries++;
    assert.ok(options.outputSchema.properties.edits.items.required.includes('replacements'));
    assert.equal(options.adminPlanRepair,true);
    assert.ok(!options.dynamicTools.some(tool=>tool.name==='office_manage_card'));
    assert.deepEqual(f.office.tasks,f.drafts);
    return {text:JSON.stringify(f.plan)};
  };
  const receipt=await editChatDrafts({...f,plan,latest:'Пройдись и исправь по одному, не массово'});
  assert.equal(retries,1);
  assert.match(receipt,/7 из 7/);
  const persisted=new Store(f.store.dataRoot,f.store.localRoot).office(f.office.id);
  persisted.tasks.forEach((task,i)=>{
    assert.ok(receipt.includes(task.cardId));
    assert.deepEqual(task,{...f.drafts[i],description:'Источник '+i+'. Сохранить '+i+'.'});
  });
});

test('explicit range, list, count and incomplete edit set cannot silently shrink to one target',async t=>{
  const f=editing(t);
  f.plan.requestedCount=f.plan.edits.length=f.plan.cardIds.length=1;
  for (const latest of ['Поправь Test-5–11','Исправь с Test-5 по Test-11','Исправь Test-5 и Test-9','Измени 7 карточек','Поправь все черновики']) {
    await assert.rejects(editChatDrafts({...f,latest}),/пропущена|список|Ожидается/);
  }
  f.plan.cardIds.push('Test-7');
  await assert.rejects(editChatDrafts(f),/отдельную правку/);
  assert.deepEqual(f.office.tasks,f.drafts);
});

test('single edit can read an omitted draft and report an already correct draft separately',async t=>{
  const f=editing(t);
  f.latest='Исправь Test-11';
  f.plan.cardIds=['Test-11'];
  f.plan.edits=f.plan.edits.slice(-1);
  f.plan.requestedCount=1;
  f.visibleDrafts.clear();
  await assert.rejects(editChatDrafts(f),/office_read_card/);
  await f.projectTools.call('office_read_card',{cardId:'Test-11',section:'overview'});
  assert.match(await editChatDrafts(f),/1 из 1/);
  assert.deepEqual(f.office.tasks.slice(0,6),f.drafts.slice(0,6));
  f.drafts=structuredClone(f.office.tasks);
  f.plan.edits[0].replacements=[];
  assert.match(await editChatDrafts(f),/Без изменений — Test-11/);
});

test('append adds individual notes and criteria once without queuing drafts',async t=>{
  const f=editing(t);
  f.plan.action='append_draft';
  f.plan.edits.forEach((edit,i)=>Object.assign(edit,{replacements:[],description:'Заметка '+i,criteria:['Условие '+i]}));
  await editChatDrafts(f);
  f.drafts=structuredClone(f.office.tasks);
  assert.match(await editChatDrafts(f),/0 из 7/);
  f.office.tasks.forEach((task,i)=>{
    assert.equal(task.status,'Created');
    assert.equal(task.criteria,'Проверка '+i+'\nУсловие '+i);
    assert.equal(task.description,'Источник '+i+'. Общее условие. Сохранить '+i+'.\n\nЗаметка '+i);
  });
});

test('a changed draft, unmatched fragment or failed write leaves the entire edit set untouched',async t=>{
  const f=editing(t);
  const last=f.office.tasks.at(-1);
  last.description='Редакция пользователя';
  await assert.rejects(editChatDrafts(f),/изменилась/);
  assert.equal(last.description,'Редакция пользователя');
  last.description=f.drafts.at(-1).description;
  last.status='To Do';
  await assert.rejects(editChatDrafts(f),/изменилась/);
  last.status='Created';
  const patch=f.plan.edits.at(-1).replacements[0];
  const original=patch.find;
  patch.find='Не существует';
  await assert.rejects(editChatDrafts(f),/фрагмент/);
  patch.find=original;
  f.store.save=()=>{throw new Error('disk full');};
  await assert.rejects(editChatDrafts(f),/disk full/);
  assert.deepEqual(f.office.tasks,f.drafts);
});

test('a retry cannot change edit into queue or address drafts outside the specified range',async t=>{
  const f=editing(t);
  f.latest='Поправь Test-6–Test-11';
  await assert.rejects(editChatDrafts(f),/пределы/);
  f.bridge.run=async()=>({text:JSON.stringify({...f.plan,action:'queue'})});
  await assert.rejects(editChatDrafts(f),/пределы/);
  assert.deepEqual(f.office.tasks,f.drafts);
});

test('a series reports six actual changes and one unchanged entry',async t=>{
  const f=editing(t);
  f.plan.edits[0].replacements=[];
  const receipt=await editChatDrafts(f);
  assert.match(receipt,/6 из 7/);
  assert.match(receipt,/Без изменений — Test-5/);
  assert.deepEqual(f.office.tasks[0],f.drafts[0]);
  assert.ok(f.office.tasks.slice(1).every(task=>!task.description.includes('Общее условие.')));
});

test('the admin fills the branch field from an explicit label or a shared request without touching Git',async t=>{
  const f=fixture(t);
  f.latest='Создай 7 карточек в рамках одной ветки Mobs3DArt, по одной на модель.';
  for (const card of f.plan.cards) Object.assign(card,{gitBranch:'',createIfMissing:false});
  f.plan.cards[0].description+='\nРабочая Git-ветка — Mobs3DArt.';
  await createChatCards(f);
  assert.ok(f.office.tasks.every(task=>task.gitBranch==='Mobs3DArt' && !task.description.includes('Mobs3DArt')));
  assert.ok(!fs.existsSync(path.join(f.project,'.git')));
  const source=f.office.tasks[0];
  const item={...f.plan.cards[1],gitBranch:'feature/models'};
  assert.equal(f.store.adminDraftInput(source,item,[]).gitBranch,'feature/models');
  assert.equal(f.store.adminDraftInput(source,f.plan.cards[0],[]).gitBranch,'Mobs3DArt');
});

test('old idle chat drafts migrate standalone branch labels once, leaving existing choices and prior deliveries alone',t=>{
  const f=fixture(t);
  const description='Сохранить текст.\nРабочая Git-ветка — Mobs3DArt.\nПроверить результат.';
  function draft(props={}) {
    const {id}=f.store.saveTask(f.office.id,{title:'Test',description,kind:'3d',tags:['3D'],contextDisabled:true,...props});
    return f.store.task(f.office.id,id);
  }
  draft().blocked='Локальная ветка не найдена: Mobs3DArt';
  draft({gitBranch:'chosen'});
  draft().status='To Do';
  draft().comments.push({result:{}});
  draft({description:'Пример ветки — feature/example.'});
  draft({description:'Ветка Git: bad..name'});
  draft({description:'Ветка Git: one\nВетка Git: two'});
  f.store.save();
  const originals=structuredClone(f.office.tasks);
  const load=()=>new Store(f.store.dataRoot,f.store.localRoot).office(f.office.id).tasks;
  const tasks=load();
  assert.deepEqual(tasks[0],{...originals[0],gitBranch:'Mobs3DArt',gitCreate:false,blocked:'',description:'Сохранить текст.\nПроверить результат.'});
  assert.deepEqual(tasks.slice(1),originals.slice(1));
  assert.deepEqual(load(),tasks);
});

test('draft edits put the requested branch in the field and prevent overwriting a concurrent selection',async t=>{
  const f=editing(t);
  for(const edit of f.plan.edits) Object.assign(edit,{gitBranch:'art/next',replacements:[]});
  f.office.tasks[3].gitBranch='other';
  await assert.rejects(editChatDrafts(f),/изменилась/);
  assert.equal(f.office.tasks[0].gitBranch,'Models');
  f.drafts=structuredClone(f.office.tasks);
  await editChatDrafts(f);
  assert.ok(f.office.tasks.every((task,i)=>task.gitBranch==='art/next' && task.description===f.drafts[i].description));
});

test('admin queues a parallel batch after review, rolls back cycles and saves the join across restart',async t=>{
  const f=fixture(t);
  const cards=f.plan.cards.slice(0,4);
  cards[1].afterReview=[cards[0].title];
  cards[2].afterReview=[cards[0].title];
  cards[3].afterReview=[cards[1].title,cards[2].title];
  cards[3].requireAcceptance=[cards[2].title];
  const schedule=()=>createChatCards({...f,latest:'Поставь цепочку в очередь',plan:{action:'queue',requestedCount:4,cards}});
  cards[0].afterReview=[cards[3].title];
  await assert.rejects(schedule(),/Циклическая/);
  assert.equal(f.office.tasks.length,0);
  cards[0].afterReview=[];
  assert.match(await schedule(),/после ревью/);
  const [first,a,b,end]=new Store(f.store.dataRoot,f.store.localRoot).office(f.office.id).tasks;
  assert.deepEqual(end.afterReview.map(d=>d.id),[a.id,b.id]);
  assert.deepEqual(end.afterReview.map(d=>!!d.requireAcceptance),[false,true]);
  assert.equal(a.afterReview[0].id,first.id);
  assert.equal(end.status,'To Do');
});

async function startedDraft(t,legacy=false) {
  const f=editing(t);
  const git=(...args)=>execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim();
  git('init','-q','-b','main');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial');
  git('branch','Models');
  git('branch','next');
  const task=f.office.tasks[0];
  const prepare=()=>f.scheduler.prepareWorktree({task,office:f.office,agent:f.artist,controller:new AbortController(),isolated:true},f.project);
  let folder;
  if (legacy) {
    const {store,office}=f;
    const gitTools=require('../src/project-git.cjs');
    folder=gitTools.cardDirectory(store.materialProject(office.id),store.localRoot,office.id,task.id,task.gitBranch);
    git('worktree','add','-q','--detach',folder,task.gitBranch);
    fs.writeFileSync(folder+'.branch',task.gitBranch);
    task.managedWorktreeId=path.basename(folder);
    task.branchWorkspace=task.gitBranch;
  } else folder=await prepare();
  task.workerId=f.artist.id;
  f.scheduler.hold(task,'Остановлено вручную');
  task.gitBase='main';
  task.afterReview=[{id:f.office.tasks[1].id,cardId:f.office.tasks[1].cardId}];
  fs.writeFileSync(path.join(folder,'draft.txt'),'partial');
  f.scheduler.session(f.office,task,f.artist,'work').opened('old',{});
  for (const edit of f.plan.edits) Object.assign(edit,{gitBranch:'next',replacements:[]});
  f.drafts=structuredClone(f.office.tasks);
  return {...f,task,folder,prepare,git};
}

test('admin retargets all paused drafts after context reset without carrying old checkout changes',async t=>{
  const f=await startedDraft(t);
  f.scheduler.resetContext(f.office,f.task,f.artist.id);
  const before=structuredClone(f.task);
  assert.match(await editChatDrafts(f),/7 из 7/);
  const persisted=new Store(f.store.dataRoot,f.store.localRoot).office(f.office.id);
  assert.ok(persisted.tasks.every(t=>t.gitBranch==='next'));
  const task=persisted.tasks[0];
  assert.ok(!task.managedWorktreeId && !task.worktreeBranch && !task.branchWorkspace && !task.gitBase);
  assert.equal(task.held,true);
  assert.deepEqual(task.afterReview,before.afterReview);
  const next=await f.prepare();
  assert.notEqual(next,f.folder);
  assert.equal(fs.existsSync(path.join(next,'draft.txt')),false);
  assert.equal(fs.readFileSync(path.join(f.folder,'draft.txt'),'utf8'),'partial');
  assert.equal(f.git('branch','--show-current'),'main');
});

test('branch batch fails atomically on delivered cards and does not reuse an old session on success',async t=>{
  const f=await startedDraft(t);
  const last=f.office.tasks.at(-1);
  last.comments.push({id:'v',result:{}});
  await assert.rejects(editChatDrafts(f),/без результата/);
  assert.deepEqual(f.task,f.drafts[0]);
  last.comments.pop();
  await editChatDrafts(f);
  assert.equal(f.scheduler.session(f.office,f.task,f.artist,'work').threadId,undefined);
});

test('admin discards only a confirmed owned checkout and rebuilds it without the old worker context',async t=>{
  const f=await startedDraft(t,true);
  const {store,office,task,folder,artist,scheduler}=f;
  const chat=(latest,confirmGit)=>chatProjectTools({store,officeId:office.id,admin:true,adminId:f.admin.id,scheduler,latest,confirmGit,signal:f.chatOptions.signal});
  const clear=async tools=>{
    await tools.call('office_read_card',{cardId:task.cardId,section:'overview'});
    return JSON.parse(await tools.call('office_manage_card',{operation:'reset_workspace',cardId:task.cardId}));
  };
  const dir=store.workDir(office.id,task.id);
  for(const name of ['git-draft.json','worker-context.json']) fs.writeFileSync(path.join(dir,name),'{}');
  const input=path.join(f.project,'model-1.png');
  store.addFile(office.id,task.id,input,'model.png',false);
  const command='Очисти рабочую папку '+task.cardId;
  await assert.rejects(clear(chat('Смени ветку')),/не подтверждена/);
  await assert.rejects(clear(chat(command+'1',()=>false)),/не подтверждена/);
  const original=task.managedWorktreeId;
  task.managedWorktreeId='a'.repeat(32);
  await assert.rejects(clear(chat(command)),/не принадлежит/);
  task.managedWorktreeId=original;
  task.comments.push({id:'v',result:{}});
  await assert.rejects(clear(chat(command)),/без результата/);
  task.comments.pop();
  const save=store.save;
  store.save=()=>{throw Error('disk full')};
  await assert.rejects(clear(chat(command)),/disk full/);
  store.save=save;
  assert.equal(task.managedWorktreeId,original);
  assert.equal(fs.existsSync(folder),true);
  const result=await clear(chat(command));
  assert.equal(result.held,true);
  assert.equal(result.status,'Created');
  assert.equal(task.gitBranch,'Models');
  assert.equal(task.attachments.length,1);
  assert.deepEqual(task.afterReview,f.drafts[0].afterReview);
  assert.equal(scheduler.session(office,task,artist,'work').threadId,undefined);
  assert.equal(fs.existsSync(folder),false);
  assert.equal(fs.existsSync(folder+'.branch'),false);
  for(const name of ['git-draft.json','worker-context.json']) assert.equal(fs.existsSync(path.join(dir,name)),false);
  assert.equal(fs.readFileSync(input,'utf8'),'input 0');
  assert.equal(f.git('rev-parse','Models'),f.git('rev-parse','main'));
  const reopened=await f.prepare();
  assert.equal(execFileSync('git',['branch','--show-current'],{cwd:reopened,encoding:'utf8'}).trim(),'Models');
  assert.equal(fs.existsSync(path.join(reopened,'draft.txt')),false);
  await assert.rejects(clear(chat(command)),/Нет отдельной/);
});

for (const action of ['draft','queue']) test('office chat saves 100 linked cards in a single '+action+' request',async t=>{
  const f=fixture(t);
  const cards=Array.from({length:100},(_,i)=>({...f.plan.cards[0],title:'Шаг '+(i+1),
    references:[],afterReview:i?['Шаг '+i]:[]}));
  const context={...f,latest:'Создай 100 карточек',plan:{action,requestedCount:100,cards}};
  assert.equal(adminChatSchema.properties.cards.maxItems,100);
  const receipt=await createChatCards(context);
  const saved=new Store(f.store.dataRoot,f.store.localRoot).office(f.office.id);
  assert.equal(saved.tasks.length,100);
  assert.ok(receipt.includes(saved.tasks[99].cardId));
  for (const [i,task] of saved.tasks.entries()) {
    assert.equal(task.status,action==='queue'?'To Do':'Created');
    if (i) assert.equal(task.afterReview[0].id,saved.tasks[i-1].id);
  }
  assert.match(await createChatCards(context),/Уже существовало — 100/);
  assert.equal(f.office.tasks.length,100);
});

test('101 requested cards are rejected before creating a partial batch',async t=>{
  const f=fixture(t);
  const cards=Array.from({length:101},(_,i)=>({...f.plan.cards[0],title:'Шаг '+i,references:[]}));
  await assert.rejects(createChatCards({...f,latest:'Создай 101 карточку',plan:{action:'draft',requestedCount:101,cards}}),/до 100/);
  assert.equal(f.office.tasks.length,0);
});

const {draftDeletion}=require('../src/admin-draft-deletion.cjs');
function deletionChat(t) {
  const {office,admin,chatId,scheduler,chatOptions:{signal}}=editing(t);
  const send=(latest,question,plan)=>draftDeletion({office,agent:admin,chatId,latest,question,scheduler,signal,
    drafts:office.tasks.filter(d=>d.status==='Created' && !d.activeAgentId)},plan);
  return {office,send};
}

test('admin draft deletion accepts ВСЕ in reply and removes only idle drafts',async t=>{
  const {office,send}=deletionChat(t);
  const [busy,queued]=office.tasks;
  busy.activeAgentId='worker';
  queued.status='To Do';
  const reply=await send('@Админ, удали черновики');
  assert.equal(reply.draftQuestion.ids.length,5);
  assert.equal(office.tasks.length,7);
  assert.match((await send('ВСЕ',reply.draftQuestion)).text,/Удалено черновиков: 5/);
  assert.deepEqual(office.tasks.map(d=>d.id),[busy.id,queued.id]);
  assert.match((await send('Удали все черновики!')).text,/нет свободных/);
});

test('admin draft deletion accepts exact numbers and rejects a different chat, changed list or cancellation',async t=>{
  const {office,send}=deletionChat(t);
  const {draftQuestion:q}=await send('Удали черновики');
  for(const key of ['officeId','agentId','chatId']) assert.equal(await send('Все',{...q,[key]:'other'}),undefined);
  assert.match((await send('Отмена',q)).text,/отменено/);
  for(const text of ['Все?','все кроме Test-5','не все','да','Test-5, Test-999']) assert.equal(await send(text,q),undefined);
  office.tasks[0].status='To Do';
  assert.match((await send('Все!',q)).text,/изменился/);
  office.tasks[0].status='Created';
  office.tasks[0].id=randomUUID();
  assert.match((await send('всё',q)).text,/изменился/);
  assert.equal(office.tasks.length,7);
  const ids=office.tasks.slice(1,3).map(d=>d.cardId);
  assert.match((await send(ids.join(', '),q)).text,/Удалено черновиков: 2/);
  assert.equal(office.tasks.length,5);
  assert.ok(office.tasks.every(d=>!ids.includes(d.cardId)));
});

test('admin draft deletion never accepts a model plan alone, exclusions, negation or text edits as delete-all',async t=>{
  const {office,send}=deletionChat(t);
  const plan={action:'delete_all_drafts',cardIds:[]};
  for (const text of ['ВСЕ','всё','не удаляй все черновики','Удали все черновики кроме Test-6',
    'удали все упоминания из описаний','Удалить все черновики?','Расскажи как устроены черновики']) {
    assert.equal(await send(text),undefined);
    assert.ok((await send(text,undefined,plan)).text);
    assert.equal(office.tasks.length,7);
  }
  const ask=await send('Удали ненужные черновики',undefined,{action:'delete_drafts',cardIds:[]});
  assert.ok(ask.draftQuestion);
  assert.match((await send('удали Test-5',undefined,{action:'delete_drafts',cardIds:['Test-5']})).text,/Удалено черновиков: 1/);
  assert.match((await send('@Админ, удали все черновики!')).text,/Удалено черновиков: 6/);
  assert.equal(office.tasks.length,0);
});
