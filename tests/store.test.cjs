const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store.cjs');

test('subagents default off for legacy agents and require an explicit model to enable', t => {
  const { store, office, root } = setup(t);
  const agent = office.agents[0];
  assert.equal(agent.allowSubagents, false);
  assert.throws(() => store.saveAgent(office.id, { ...agent, allowSubagents: true, subagentModel: ' ' }), /модель субагентов/);
  store.saveAgent(office.id, { ...agent, allowSubagents: true, subagentModel: 'child-model' });
  assert.equal(new Store(store.dataRoot, store.localRoot).office(office.id).agents[0].subagentModel, 'child-model');
  const raw = JSON.parse(fs.readFileSync(store.stateFile));
  delete raw.offices[0].agents[0].allowSubagents;
  delete raw.offices[0].agents[0].subagentModel;
  fs.writeFileSync(store.stateFile, JSON.stringify(raw));
  const old = new Store(store.dataRoot, store.localRoot).office(office.id).agents[0];
  assert.equal(old.allowSubagents, false);
  assert.equal(old.subagentModel, '');
  assert.throws(() => store.bind(office.id, store.dataRoot), /служебных/);
  assert.throws(() => store.createOffice('Некорректный', store.localRoot), /служебных/);
  store.bind(office.id, root);
  assert.equal(store.project(office.id), fs.realpathSync.native(root));
});

test('host access is opt-in, persists across restart and clears when switching to read-only', t => {
  const { store, office } = setup(t);
  const agent = office.agents[0];
  const saved = () => new Store(store.dataRoot, store.localRoot).office(office.id).agents[0];
  store.saveAgent(office.id, { ...agent, writable: true });
  assert.equal(saved().fullAccess, false);
  store.saveAgent(office.id, { ...agent, writable: true, fullAccess: true });
  assert.equal(saved().fullAccess, true);
  store.saveAgent(office.id, { ...agent, writable: false });
  assert.equal(saved().fullAccess, false);
});

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentoffice-store-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new Store(path.join(root, 'portable'), path.join(root, 'first-PC'));
  const office = store.state.offices[0];
  const project = fs.mkdirSync(path.join(root, 'project [new]'), { recursive: true });
  store.bind(office.id, project);
  return { root, store, office, project };
}

test('profile and agent avatars survive a restart and can be removed independently', t => {
  const { store, office } = setup(t);
  const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXx8AAAAASUVORK5CYII=';
  const agent = office.agents[0];
  store.setUserAvatar(avatar);
  store.saveAgent(office.id, { ...agent, avatar });
  assert.throws(() => store.setUserAvatar('data:image/svg+xml,invalid'), /аватарку/);
  const reloaded = new Store(store.dataRoot, store.localRoot);
  const [saved] = reloaded.office(office.id).agents;
  assert.equal(reloaded.state.userAvatar, avatar);
  assert.equal(saved.avatar, avatar);
  reloaded.setUserAvatar('');
  assert.equal(saved.avatar, avatar);
  reloaded.saveAgent(office.id, { ...saved, avatar: '' });
  const cleared = new Store(store.dataRoot, store.localRoot);
  assert.equal(cleared.state.userAvatar, '');
  assert.equal(cleared.office(office.id).agents[0].avatar, '');
});

test('a quoted reply is stored without answering the pending clarification', t => {
  const { store, office, root } = setup(t);
  const { id } = store.saveTask(office.id, { title: 'Image', kind: 'image' });
  const task = store.task(office.id, id);
  const source = store.addComment(task, 'Agent', 'Which format and background?');
  store.askClarification(task, source, [{ text: 'Format?', options: ['PNG'] }, { text: 'Background?' }], 'In Progress', 0);
  store.answerClarification(task, source.questions[0].id, 'PNG');
  const pending = task.comments.find(comment => comment.id === source.id).questions[1];
  const file = path.join(root, 'sample.txt');
  fs.writeFileSync(file, 'sample');
  assert.throws(() => store.sendComment(task, { text: 'Invalid', replyToId: 'absent' }), /не найдено/);
  assert.throws(() => store.sendComment(task, { text: 'Without a quote' }), /текущий вопрос/);
  store.sendComment(task, { text: 'Reply to the message', replyToId: source.id });
  store.sendDiscussionFiles(office.id, task, { files: [{ id: 'local', path: file }], replyToId: source.questions[0].id });
  const reloaded = new Store(store.dataRoot, store.localRoot).task(office.id, id);
  assert.equal(reloaded.status, 'Clarification');
  assert.equal(reloaded.comments.find(comment => comment.id === source.id).questions[1].answerId, pending.answerId);
  assert.equal(reloaded.comments.at(-2).replyToId, source.id);
  assert.equal(reloaded.comments.at(-1).replyToId, source.questions[0].id);
  assert.equal(reloaded.comments.at(-1).attachmentIds.length, 1);
});

test('sending image markup saves the revision and attachments together', t => {
  const { store, office, root } = setup(t);
  const { id } = store.saveTask(office.id, { title: 'Image', kind: 'image' });
  const task = store.task(office.id,id);
  const original = path.join(root,'original.png');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=','base64');
  fs.writeFileSync(original,png);
  const source = store.addOutput(office.id,id,original,'original.png');
  task.status = 'Done';
  const markup = [{sourceId:source.id,png,notes:[{number:1,text:'Change the hat'}]}];
  const save = store.save;
  store.save = () => { throw new Error('failed to save'); };
  assert.throws(() => store.sendMarkupFeedback(office.id,task,'Apply notes',markup), /failed to save/);
  assert.equal(task.status,'Done');
  assert.equal(task.attachments.length,0);
  assert.equal(task.comments.length,0);
  assert.deepEqual(fs.readdirSync(path.join(store.taskDir(office.id,id),'inputs')),[]);

  store.save = save;
  assert.throws(() => store.sendMarkupFeedback(office.id,task,'Apply notes',[...markup,{sourceId:source.id,png:Buffer.alloc(40)}]));
  store.sendMarkupFeedback(office.id,task,'Apply notes',markup);
  const reloaded = new Store(store.dataRoot,store.localRoot);
  const saved = reloaded.task(office.id,id);
  const [attachment] = saved.attachments;
  const message = saved.comments.find(comment=>comment.id===saved.revisionRequest);
  assert.equal(saved.status,'To Do');
  assert.match(message.text,/^Apply notes\n\n/);
  assert.match(message.text,/1\. Change the hat$/);
  assert.deepEqual(message.markupIds,[attachment.id]);
  assert.equal(attachment.markupOf,source.id);
  assert.deepEqual(fs.readFileSync(reloaded.file(office.id,id,attachment.id,'input')),png);
  assert.deepEqual(fs.readFileSync(reloaded.file(office.id,id,source.id,'output')),png);
});
test('discussion replaces a picked image with its markup and still saves the other files', t => {
  const { store, office, root } = setup(t);
  const { id } = store.saveTask(office.id, { title: 'Image', kind: 'image' });
  const task = store.task(office.id,id);
  task.status = 'Done';
  const imagePath = path.join(root, 'reference.png');
  const textPath = path.join(root, 'brief.txt');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=','base64');
  fs.writeFileSync(imagePath,png);
  fs.writeFileSync(textPath,'brief');
  const files = [{id:'draft-image',path:imagePath},{id:'draft-brief',path:textPath}];
  const images = [{sourceId:'draft-image',png,notes:[{number:1,text:'Use this color'}]}];
  const save = store.save;
  store.save = () => { throw new Error('failed to save'); };
  assert.throws(() => store.sendDiscussionFiles(office.id,task,{files,images}),/failed to save/);
  assert.deepEqual(task.attachments,[]);
  assert.deepEqual(task.comments,[]);
  assert.deepEqual(fs.readdirSync(path.join(store.taskDir(office.id,id),'inputs')),[]);
  store.save = save;

  fs.renameSync(imagePath,path.join(root,'moved-reference.png'));
  store.sendDiscussionFiles(office.id,task,{files,images});
  const reloaded = new Store(store.dataRoot,store.localRoot);
  const card = reloaded.task(office.id,id);
  const [brief, marked] = card.attachments;
  const [message] = card.comments;
  assert.equal(card.status,'Done');
  assert.equal(card.attachments.length,2);
  assert.deepEqual(message.attachmentIds,[brief.id]);
  assert.deepEqual(message.markupIds,[marked.id]);
  assert.match(message.text,/1\. Use this color$/);
  assert.match(marked.name,/reference\.png$/);
  assert.equal(marked.markupOf,undefined);
  assert.equal(fs.readFileSync(reloaded.file(office.id,id,brief.id,'input'),'utf8'),'brief');
  assert.deepEqual(fs.readFileSync(reloaded.file(office.id,id,marked.id,'input')),png);

  reloaded.sendDiscussionFiles(office.id,card,{images:[{sourceId:marked.id,png}]});
  assert.equal(card.comments.at(-1).text,'');
  assert.equal(card.attachments.at(-1).markupOf,marked.id);
});
test('a clarification answer can include a file and still match a suggested answer', t => {
  const {store,office,root} = setup(t);
  const {id} = store.saveTask(office.id,{title:'Clarification',kind:'text'});
  const task = store.task(office.id,id);
  const source = path.join(root,'brief.txt');
  fs.writeFileSync(source,'brief');
  const prompt = store.addComment(task,'Agent','Pick one');
  store.askClarification(task,prompt,[{text:'Format?',options:['Text']}],'In Progress',0);
  const files = [{id:'draft-brief',path:source}];
  const questionId = prompt.questions[0].id;
  assert.throws(()=>store.sendDiscussionFiles(office.id,task,{questionId:'stale',text:'Text',files}),/Вопрос уже изменился/);
  assert.equal(task.attachments.length,0);
  store.sendDiscussionFiles(office.id,task,{questionId,text:'Text',files});
  const answer = task.comments.find(comment=>comment.questionId===questionId);
  assert.equal(answer.text,'Text');
  assert.deepEqual(answer.attachmentIds,[task.attachments[0].id]);
  assert.equal(task.status,'In Progress');
  assert.equal(task.clarificationCheck,undefined);
});
test('a clarification accepts a Blender attachment without text', t => {
  const {store,office,root} = setup(t);
  const {id} = store.saveTask(office.id,{title:'Стадион',kind:'image'});
  const task = store.task(office.id,id);
  const source = path.join(root,'stadium.blend');
  fs.writeFileSync(source,'BLENDER fixture');
  const prompt = store.addComment(task,'Agent','Приложите модель стадиона');
  store.askClarification(task,prompt,[{text:'Где исходная модель?',options:[]}],'In Progress',0);
  const questionId = prompt.questions[0].id;
  assert.throws(()=>store.answerClarification(task,questionId,''),/Ответ/);
  store.sendDiscussionFiles(office.id,task,{questionId,text:'',files:[{id:'model',path:source}]});
  const answer = task.comments.find(comment=>comment.questionId===questionId);
  assert.equal(answer.text,'');
  assert.deepEqual(answer.attachmentIds,[task.attachments[0].id]);
  assert.equal(task.status,'In Progress');
  assert.equal(task.clarificationCheck,prompt.id);
});
test('typed task requirements and picked attachments survive a reload and edit', t => {
  const {store,office,root}=setup(t);
  const input=path.join(root,'reference.png');
  fs.writeFileSync(input,'reference bytes');
  const values={title:'Референсы',kind:'image',parameters:{count:'10',width:'1024',height:'1024',format:'PNG',background:' ',genre:'Бриф'},
    suggestedCriteria:['angles','tests'],criteria:'Без водяных знаков',pickedFiles:[input]};
  const {id}=store.saveTask(office.id,values);
  const reopened=new Store(store.dataRoot,store.localRoot);
  const card=reopened.task(office.id,id);
  assert.deepEqual(card.parameters,{count:10,width:1024,height:1024,format:'PNG'});
  assert.deepEqual(card.suggestedCriteria,['angles']);
  assert.equal(fs.readFileSync(reopened.file(office.id,id,card.attachments[0].id,'input'),'utf8'),'reference bytes');
  assert.throws(()=>reopened.saveTask(office.id,{...values,id,parameters:{count:'-1'}}),/целым положительным/);
  assert.throws(()=>reopened.saveTask(office.id,{...values,id,pickedFiles:[input,path.join(root,'missing.png')]}),/ENOENT/);
  assert.equal(card.attachments.length,1);
  reopened.saveTask(office.id,{id,title:card.title,kind:'3d',parameters:{formats:'GLB, FBX'},suggestedCriteria:['import','textures']});
  assert.deepEqual(card.parameters,{formats:'GLB, FBX'});
  assert.deepEqual(card.suggestedCriteria,['textures']);
  assert.equal(card.attachments.length,1);
});

test('a square image keeps both dimensions, while the lock itself is not a review requirement', t => {
  const { store, office } = setup(t);
  const { acceptance } = require('../src/ui/task-requirements.js');
  const { id } = store.saveTask(office.id, { title: 'Квадратная обложка', kind: 'image',
    parameters: { height: '1024', square: true, format: 'PNG' } });
  const restored = new Store(store.dataRoot, store.localRoot).task(office.id, id);
  assert.deepEqual(restored.parameters, { width: 1024, height: 1024, format: 'PNG', square: true });
  assert.match(acceptance(restored), /Ширина, px — 1024\nВысота, px — 1024/);
  assert.doesNotMatch(acceptance(restored), /square|true/);
});

test('acceptance templates can be saved and removed per kind without altering existing criteria', t => {
  const {store,office}=setup(t);
  const {acceptance,criteria,editorCriteria,templates}=require('../src/ui/task-requirements.js');
  const {id}=store.saveTask(office.id,{title:'Обложка',kind:'image',criteria:'1. Прозрачный фон.\n2. **Чёткий контур.**',suggestedCriteria:['thumbnail']});
  const original=templates('image',office.acceptanceTemplates);
  const added=store.editAcceptanceTemplates(office.id,{kind:'image',operation:'add',text:'1. Без водяного знака.\n- Без водяного знака.\n+ PNG без обводки.\n3. '});
  assert.equal(added.length,original.length+2);
  const removed=store.editAcceptanceTemplates(office.id,{kind:'image',operation:'remove',id:'thumbnail'});
  assert.equal(removed.some(template=>template.id==='thumbnail'),false);
  const reopened=new Store(store.dataRoot,store.localRoot);
  const settings=reopened.office(office.id).acceptanceTemplates;
  assert.deepEqual(templates('image',settings),removed);
  assert.equal(templates('code',settings).length,2);
  const card=reopened.task(office.id,id);
  assert.match(acceptance(card),/Лицо и силуэт читаются в миниатюре\./);
  assert.deepEqual(criteria(card),['Лицо и силуэт читаются в миниатюре.','Прозрачный фон.','**Чёткий контур.**']);
  assert.equal(editorCriteria(card),'Лицо и силуэт читаются в миниатюре.\n1. Прозрачный фон.\n2. **Чёткий контур.**');
});

test('a human accepts the saved reviewed version and image comparison uses the file bytes', async t => {
  const {store,office,root}=setup(t);
  const task=store.task(office.id,store.saveTask(office.id,{title:'Изображения',kind:'image'}).id);
  const file=path.join(root,'ref.png');
  fs.writeFileSync(file,'old');
  const before=store.addOutput(office.id,task.id,file,'ref.png',false);
  const copy=store.addOutput(office.id,task.id,file,'ref.png',false);
  fs.writeFileSync(file,'new');
  const after=store.addOutput(office.id,task.id,file,'ref.png',false);
  const delivery=store.addComment(task,'Агент','Готово');
  after.batchId='final';
  delivery.result={batchId:'final'};
  assert.throws(()=>store.acceptResult(task,delivery.id),/проверенную версию/);
  task.status='Awaiting Approval';
  assert.throws(()=>store.acceptResult(task,'old'),/проверенную версию/);
  assert.throws(()=>store.followUpPlan(office.id,task,delivery.id),/проверенную версию/);
  store.acceptResult(task,delivery.id);
  assert.equal(task.status,'Done');
  assert.equal(task.humanDecision.versionId,delivery.id);
  assert.equal(new Store(store.dataRoot,store.localRoot).task(office.id,task.id).status,'Done');
  assert.deepEqual(await store.compareResultFiles(office.id,task,[[before.id,copy.id],[before.id,after.id],[null,after.id]]),[false,true,true]);
});
test('follow-ups preview reviewed results and keep pinned inputs and draft IDs through undo and reload', t => {
  const { root, store, office } = setup(t);
  const parent = store.task(office.id, store.saveTask(office.id, { title: 'ТЗ пака' }).id);
  const report = path.join(root, 'brief.md');
  fs.writeFileSync(report, '## 1. Яблоко\nС красной кожурой.\n## 2. Груша\nС зелёной кожурой.');
  const file = store.addOutput(office.id, parent.id, report, 'brief.md');
  Object.assign(file, { batchId: 'first', relativePath: 'docs/brief.md' });
  const delivery = store.addComment(parent, 'Агент', 'ТЗ готово.');
  delivery.result = { batchId: 'first', body: delivery.text, summaryOnly: true };
  assert.throws(() => store.followUpPlan(office.id, parent, delivery.id), /проверенную/);
  parent.status = 'Done';
  const plan = store.followUpPlan(office.id, parent, delivery.id);
  assert.deepEqual(plan.items, [{ title: 'Яблоко', description: 'С красной кожурой.' }, { title: 'Груша', description: 'С зелёной кожурой.' }]);
  const data = { requestId: 'test-request', versionId: delivery.id, includeFiles: true,
    items: plan.items.map(item => ({ ...item, kind: 'image' })) };
  assert.deepEqual(store.createFollowUps(office.id, parent, data), { count: 2 });
  assert.deepEqual(store.createFollowUps(office.id, parent, data), { count: 2 });
  const ids = office.tasks.slice(1).map(task => task.id);
  const draft = store.task(office.id, ids[0]);
  assert.deepEqual([draft.status, draft.tags, draft.relatedIds], ['Created', ['Изображения'], [parent.id]]);
  assert.equal(draft.attachments[0].followUpPath, 'docs/brief.md');
  assert.equal(store.followUpSummary(office)[0].source.versionId, delivery.id);
  const next = store.addComment(parent, 'Агент', 'Новая версия');
  next.result = { body: next.text };
  assert.throws(() => store.createFollowUps(office.id, parent, { ...data, requestId: 'stale' }), /изменился/);
  store.setFollowUpDrafts(office.id, data.requestId, false);
  assert.equal(office.tasks.length, 1);
  const copy = new Store(store.dataRoot, store.localRoot);
  assert.equal(copy.followUpSummary(copy.office(office.id))[0].archived, 2);
  copy.setFollowUpDrafts(office.id, data.requestId, true);
  const restored = copy.task(office.id, ids[0]);
  assert.equal(restored.cardId, draft.cardId);
  assert.equal(fs.readFileSync(copy.file(office.id, restored.id, restored.attachments[0].id, 'input'), 'utf8'), fs.readFileSync(report, 'utf8'));
  restored.status = 'To Do';
  assert.throws(() => copy.setFollowUpDrafts(office.id, data.requestId, false), /черновиков/);
});

test('follow-up creation rolls back all cards and numbering when an approved file is missing', t => {
  const { root, store, office } = setup(t);
  const parent = store.task(office.id, store.saveTask(office.id, { title: 'Референс' }).id);
  const source = path.join(root, 'source.png');
  fs.writeFileSync(source, 'test content');
  for (const name of ['first.png', 'missing.png']) store.addOutput(office.id, parent.id, source, name).batchId = 'version';
  const missing = parent.outputs[1];
  fs.unlinkSync(store.file(office.id, parent.id, missing.id, 'output'));
  const delivery = store.addComment(parent, 'Агент', 'Готово.');
  delivery.result = { batchId: 'version' };
  parent.status = 'Done';
  store.save();
  const number = office.nextTaskNumber;
  const data = { requestId: 'retry', versionId: delivery.id, includeFiles: true,
    items: [{ title: 'Следующий шаг', description: 'Сделать модель', kind: '3d' }] };
  assert.throws(() => store.createFollowUps(office.id, parent, data), /ENOENT/);
  assert.equal(office.tasks.length, 1);
  assert.equal(office.nextTaskNumber, number);
  assert.deepEqual(fs.readdirSync(path.join(store.dataRoot, 'files', office.id)), [parent.id]);
  assert.deepEqual(store.createFollowUps(office.id, parent, { ...data, includeFiles: false }), { count: 1 });
});

test('existing offices preserve worker assignments and convert image profiles into workers with configurable context', t => {
  const { store, office } = setup(t);
  const [base, review] = office.agents;
  const broad = { ...base, name: 'Исполнитель', tags: ['Код', 'Текст', 'FX', '3D'] };
  const image = { ...base, id: 'old-image', role: 'image', name: 'Превиз', tags: ['FX'], model: 'image-model', effort: 'high' };
  const coder = { ...base, id: 'assigned-coder', name: 'Мой разработчик', tags: ['Код'], enabled: false };
  office.agents = [broad, review, image, coder];
  store.save();
  const migrated = new Store(store.dataRoot, store.localRoot);
  const agents = migrated.office(office.id).agents;
  assert.deepEqual(agents, [broad, review, { ...image, role: 'worker', shared: false }, coder]);
  migrated.saveAgent(office.id, { ...agents[2], shared: true, forceFreshContext: false });
  const reopened = new Store(store.dataRoot, store.localRoot).office(office.id);
  assert.equal(reopened.agents[2].shared, true);
  assert.deepEqual(reopened.agents.map(a => a.id), office.agents.map(a => a.id));
});
test('copying a portable office preserves its board and excludes machine paths', t => {
  const { root, store, office, project } = setup(t);
  const other = store.createOffice('Другой проект');
  store.addTag(office.id, 'Новый тег');
  const { id } = store.saveTask(office.id, { title: 'Реализовать', kind: 'code', refs: [path.join(project, 'src', 'a.js')], tags: ['Новый тег'] });
  store.addComment(store.task(office.id, id), 'Офис', 'Файл ' + path.join(project, 'src', 'a.js'));
  store.save();
  assert.equal(store.project(other.id), '');
  const raw = fs.readFileSync(store.stateFile, 'utf8');
  assert.ok(!raw.includes('project [new]'));
  const copy = new Store(store.dataRoot, path.join(root, 'second-PC'));
  assert.equal(copy.project(office.id), '');
  assert.deepEqual(copy.task(office.id, id).refs, ['src/a.js']);
  assert.deepEqual(copy.office(office.id).tags.at(-1), 'Новый тег');
  assert.equal(new Store(store.dataRoot, store.localRoot).project(office.id), fs.realpathSync.native(project));
});
test('linked project paths stay portable and a retargeted link cannot supply references', t => {
  const { root, project, store } = setup(t);
  const alias = path.join(root, 'linked-project');
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(project, alias, type);
  const { id } = store.createOffice('Связанный проект', alias);
  const ref = path.join(alias, 'future', 'a.js');
  const card = { title: 'Файл проекта', kind: 'code', refs: [ref, path.join(store.project(id), 'future', 'a.js')] };
  const task = store.saveTask(id, card);
  assert.deepEqual(store.task(id, task.id).refs, ['future/a.js']);
  store.addComment(store.task(id, task.id), 'Офис', 'Файл ' + ref);
  store.save();
  assert.ok(!fs.readFileSync(store.stateFile, 'utf8').includes('linked-project'));
  fs.unlinkSync(alias);
  fs.symlinkSync(store.localRoot, alias, type);
  assert.throws(() => store.saveTask(id, card), /вне проекта/);
});
test('task links cannot leave the bound project and card updates preserve history', t => {
  const { root, store, office } = setup(t);
  const card = { title: 'Карточка', kind: 'text', tags: ['Текст'] };
  assert.throws(() => store.saveTask(office.id, { ...card, refs: [path.join(root, 'private.md')] }), /вне проекта/);
  const { id } = store.saveTask(office.id, card);
  const task = store.task(office.id, id);
  store.addComment(task, 'Вы', 'Уточнение');
  store.saveTask(office.id, { ...card, id, title: 'Дополнено' });
  assert.equal(task.comments[0].text, 'Уточнение');
  task.status = 'To Do';
  assert.throws(() => store.saveTask(office.id, { ...card, id }), /Created/);
});
test('export reconstructs a delivery with original sidecar names across portable copies', t => {
  const { root, store, office } = setup(t);
  const task = store.saveTask(office.id, { title: '3D модель', kind: '3d' });
  for (const name of ['mesh.obj', 'materials/mesh.mtl']) {
    const input = path.join(root, path.basename(name));
    fs.writeFileSync(input, name);
    Object.assign(store.addOutput(office.id, task.id, input, path.basename(name)), { relativePath: name, batchId: 'one' });
  }
  store.save();
  const copy = new Store(store.dataRoot, path.join(root, 'second'));
  const file = copy.task(office.id, task.id).outputs[0];
  const exported = copy.exportBatch(office.id, task.id, file.id, root);
  assert.equal(fs.readFileSync(path.join(exported, 'materials', 'mesh.mtl'), 'utf8'), 'materials/mesh.mtl');
  assert.equal(fs.readFileSync(path.join(exported, 'mesh.obj'), 'utf8'), 'mesh.obj');
  assert.throws(() => copy.file(office.id, task.id, '../unlisted', 'output'));
});

test('public IDs survive renames, deletion gaps, portable reload and office name conflicts', t => {
  const { store } = setup(t);
  const a = store.createOffice('Арт студия');
  const b = store.createOffice('Код');
  const add = (office, title) => store.saveTask(office.id, { title });
  assert.equal(add(a, 'Эскиз').cardId, 'Арт студия-1');
  assert.equal(add(b, 'Макет').cardId, 'Код-1');
  assert.throws(() => store.createOffice(' арт   студия '), /названи/);
  assert.throws(() => store.renameOffice(b.id, 'Арт студия'), /названи/);
  store.renameOffice(a.id, 'Графика');
  assert.throws(() => store.createOffice('Арт студия'), /ID карточек/);
  assert.throws(() => store.renameOffice(b.id, 'Арт студия'), /ID карточек/);
  const second = add(a, 'Баннер');
  assert.equal(second.cardId, 'Графика-2');
  store.office(a.id).tasks.pop(); // A removed card does not release its sequence number.
  store.save();
  const reopened = new Store(store.dataRoot, store.localRoot);
  assert.equal(reopened.office(a.id).tasks[0].cardId, 'Арт студия-1');
  assert.equal(reopened.saveTask(a.id, { title: 'Новый' }).cardId, 'Графика-3');
});

test('opening a legacy board assigns IDs chronologically and preserves custom agent roles and links', t => {
  const { store } = setup(t);
  const custom = { id: 'r', name: 'Проверка проекта', role: 'reviewer', tags: ['Код'], enabled: false, model: 'custom' };
  const card = (id, day, title) => ({ id, title, description: '', tags: ['Код'], kind: 'code',
    createdAt: '2026-01-0' + day + 'T03:00:00Z', status: 'Created', comments: [], outputs: [], attachments: [] });
  const late = card('unchanged-uuid-b', 2, 'Дополни описание задачи Арт-1');
  const early = card('unchanged-uuid-a', 1, 'Эскиз');
  early.status = 'Done';
  const old = { name: 'Арт', tags: ['Код'], skills: [], agents: [custom], paused: false };
  fs.writeFileSync(store.stateFile, JSON.stringify({ version: 1, offices: [
    { ...old, id: 'first', tasks: [late, early] },
    { ...old, id: 'second', tasks: [card('third', 1, 'Своя задача')] }
  ] }));
  let migrated = new Store(store.dataRoot, store.localRoot);
  const first = migrated.office('first'), second = migrated.office('second');
  assert.deepEqual(first.tasks.map(t => t.cardId), ['Арт-2', 'Арт-1']);
  assert.equal(first.tasks[0].contextTargetId, early.id);
  assert.equal(first.tasks[0].kind, 'text');
  assert.ok(first.tasks[0].tags.includes('Контекст'));
  assert.equal(first.tasks[1].status, 'Done');
  assert.deepEqual(first.agents[0], { ...custom, skillIds: [], allowSubagents: false, subagentModel: '' });
  assert.ok(first.agents.some(a => a.role === 'worker' && a.tags.includes('Контекст')));
  assert.ok(first.agents.some(a => a.role === 'reviewer' && a.tags.includes('Контекст')));
  assert.equal(second.name, 'Арт (2)');
  assert.equal(second.tasks[0].cardId, 'Арт (2)-1');
  const persisted = fs.readFileSync(store.stateFile, 'utf8');
  migrated = new Store(store.dataRoot, store.localRoot);
  assert.equal(fs.readFileSync(store.stateFile, 'utf8'), persisted);
  assert.equal(migrated.saveTask('first', { title: 'Ещё' }).cardId, 'Арт-3');
});

test('office creation validates and commits the local project binding with its board', t => {
  const { root, project, store } = setup(t);
  const before = store.state.offices.length;
  assert.throws(() => store.createOffice('Не сохранён', path.join(root, 'не существует')));
  assert.equal(store.state.offices.length, before);
  const save = store.save;
  store.save = () => { throw new Error('mock disk error'); };
  const map = JSON.parse(fs.readFileSync(store.mapFile));
  assert.throws(() => store.createOffice('Нет места', project), /disk error/);
  assert.equal(store.state.offices.length, before);
  assert.deepEqual(JSON.parse(fs.readFileSync(store.mapFile)), map);
  store.save = save;
  const { id } = store.createOffice('С папкой', project);
  assert.equal(new Store(store.dataRoot, store.localRoot).project(id), fs.realpathSync.native(project));
  assert.equal(new Store(store.dataRoot, path.join(root, 'другой-ПК')).project(id), '');
  assert.ok(!fs.readFileSync(store.stateFile, 'utf8').includes('project [new]'));
});

test('office material uploads use the project folders and preserve copies with the same name', async t => {
  const { root, project, store } = setup(t);
  const { id } = store.createOffice('Арт', project, 'Подготовить референсы персонажа.');
  for (const name of ['Инструкции', 'Референсы', 'Материалы']) {
    assert.ok(fs.statSync(path.join(project, name)).isDirectory());
  }
  const source = path.join(root, 'Палитра.txt');
  fs.writeFileSync(source, 'Первая палитра');
  await store.uploadProjectMaterials(id, 'references', [source]);
  fs.writeFileSync(source, 'Вторая палитра');
  const { count, groups } = await store.uploadProjectMaterials(id, 'references', [source]);
  assert.equal(count, 1);
  assert.equal(groups.find(group => group.id === 'references').files.length, 2);
  assert.equal(fs.readFileSync(path.join(project, 'Референсы', 'Палитра.txt'), 'utf8'), 'Первая палитра');
  assert.equal(fs.readFileSync(path.join(project, 'Референсы', 'Палитра (2).txt'), 'utf8'), 'Вторая палитра');
  await assert.rejects(store.uploadProjectMaterials(id, '../outside', [source]), /Неизвестная папка/);
  const reloaded = new Store(store.dataRoot, store.localRoot);
  assert.equal(reloaded.office(id).description, 'Подготовить референсы персонажа.');
  reloaded.saveOfficeProfile(id, {name:'Арт студия', description:'Уточнить силуэт.'});
  assert.equal(new Store(store.dataRoot, store.localRoot).office(id).description, 'Уточнить силуэт.');
});

test('disabling an office skill blocks staging but preserves the assignment through edits and reload', t => {
  const { root, store, office } = setup(t);
  const { id } = store.saveSkill({ name:'Цвет', body:'Проверьте палитру.' });
  const agent = office.agents.find(item => item.role === 'worker');
  store.setSkillEnabled(office.id, id, true);
  store.saveAgent(office.id, { ...agent, skillIds: [id] });
  store.setSkillEnabled(office.id, id, false);
  store.saveAgent(office.id, { ...agent, skillIds: [] });
  const reloaded = new Store(store.dataRoot, store.localRoot);
  assert.deepEqual(reloaded.office(office.id).agents.find(item=>item.id===agent.id).skillIds, [id]);
  assert.deepEqual(reloaded.stageSkills(office.id, agent.id, path.join(root, 'disabled')), []);
  reloaded.setSkillEnabled(office.id, id, true);
  assert.equal(reloaded.stageSkills(office.id, agent.id, path.join(root, 'enabled'))[0].instructions, 'Проверьте палитру.');
});

test('a migrated skill package remains shared across offices with independent switches', t => {
  const { root, store, office } = setup(t);
  const { id: secondId } = store.createOffice('Второй офис', fs.mkdirSync(path.join(root, 'project-2'), { recursive: true }));
  const legacy = { id: 'palette', name: 'Палитра', description: 'Цвета', body: 'Проверьте цвета.', source: 'folder', enabled: true };
  office.skills = [legacy];
  const originalAgent = office.agents[0];
  originalAgent.skillIds = [legacy.id];
  const legacyFolder = path.join(store.dataRoot, 'skills', office.id, legacy.id);
  fs.mkdirSync(legacyFolder, { recursive: true });
  fs.writeFileSync(path.join(legacyFolder, 'guide.txt'), 'reference');
  store.save();

  const migrated = new Store(store.dataRoot, store.localRoot);
  const skill = migrated.state.skills.find(s=>s.id===legacy.id);
  const second = migrated.office(secondId);
  const secondAgent = second.agents[0];
  assert.equal(Object.hasOwn(migrated.office(office.id), 'skills'), false);
  assert.deepEqual(migrated.office(office.id).enabledSkillIds, [skill.id]);
  assert.deepEqual(migrated.office(office.id).agents[0].skillIds, [skill.id]);
  assert.deepEqual(second.enabledSkillIds, []);
  migrated.saveAgent(secondId, { ...secondAgent, skillIds: [skill.id] });
  assert.deepEqual(secondAgent.skillIds, []);

  migrated.setSkillEnabled(secondId, skill.id, true);
  migrated.saveAgent(secondId, { ...secondAgent, skillIds: [skill.id] });
  migrated.setSkillEnabled(office.id, skill.id, false);
  assert.deepEqual(migrated.stageSkills(office.id, originalAgent.id, path.join(root, 'disabled')), []);
  migrated.remove(office.id);
  const reloaded = new Store(store.dataRoot, store.localRoot);
  const [staged] = reloaded.stageSkills(secondId, secondAgent.id, path.join(root, 'enabled'));
  assert.equal(staged.instructions, legacy.body);
  assert.equal(fs.readFileSync(path.join(staged.path, 'guide.txt'), 'utf8'), 'reference');

  reloaded.removeSkill(skill.id);
  assert.deepEqual(reloaded.office(secondId).enabledSkillIds, []);
  assert.deepEqual(reloaded.office(secondId).agents[0].skillIds, []);
  assert.equal(fs.existsSync(legacyFolder), false);
});

test('explicit and Russian cross-card requests resolve whole scoped public IDs', t => {
  const { store, office } = setup(t);
  store.renameOffice(office.id, 'Арт студия');
  const cards = Array.from({ length: 12 }, (_, i) => store.saveTask(office.id, { title: 'Карточка ' + i }));
  store.task(office.id, cards[11].id).status = 'Done';
  const save = input => store.saveTask(office.id, { kind: 'code', tags: [], ...input });
  const lookup = input => store.task(office.id, save(input).id);
  for (const input of [
    { title: 'Дополни описание задачи «Арт студия-12».' },
    { title: 'Подготовка', description: 'Пожалуйста, дополни описание задачи с ID Арт студия-12.' },
    { title: 'Дополни описание задачи', contextTarget: 'АРТ СТУДИЯ-12' },
    { title: 'Дополни описание задачи', description: 'Арт студия-12' },
    { title: 'Арт студия-12', description: 'Дополни описание задачи' },
    { title: 'Подготовить постановку', contextTarget: 'Арт студия-12' }
  ]) {
    const task = lookup(input);
    assert.equal(task.contextTarget, cards[11].cardId);
    assert.equal(task.contextTargetId, cards[11].id);
    assert.equal(task.kind, 'text');
    assert.deepEqual(task.tags, ['Контекст']);
  }
  assert.equal(lookup({ title: 'Ссылка на Арт студия-1 в отчёте' }).contextTargetId, '');
  const foreign = store.createOffice('Другой');
  const foreignCard = store.saveTask(foreign.id, { title: 'Карточка' });
  assert.throws(() => save({ title: 'Уточнить', contextTarget: foreignCard.cardId }), /В этом офисе нет/);
  for (const id of ['Арт студия-123', 'Арт студия-1.5', 'Арт студия-12x']) {
    assert.throws(() => save({ title: 'Дополни описание задачи ' + id }), /В этом офисе нет/);
  }
  assert.throws(() => save({ id: cards[0].id, title: 'Сам', contextTarget: cards[0].cardId }), /собственное/);
  assert.throws(() => save({ title: 'Дополни описание задачи Арт студия-1', contextTarget: cards[1].cardId }), /различаются/);
  assert.throws(() => save({ title: 'Дополни описание задачи', description: 'Арт студия-3 и Арт студия-4' }), /одну целевую/);
});

test('disabling a context task preserves a related card and the selected image tag across reloads', t => {
  const { store, office } = setup(t);
  const target = store.saveTask(office.id, { title: 'ТЗ' });
  const input = { title: 'Дополни описание карточки ' + target.cardId, tags: ['Изображения'],
    relatedIds: [target.id], kind: 'image' };
  const { id } = store.saveTask(office.id, { ...input, contextTarget: target.cardId });
  assert.equal(store.task(office.id, id).contextOriginalKind, 'image');
  store.saveTask(office.id, { ...input, id, contextTarget: '', contextDisabled: true });
  const reopened = new Store(store.dataRoot, store.localRoot);
  reopened.saveTask(office.id, { ...input, id, contextTarget: '' });
  const card = reopened.task(office.id, id);
  assert.equal(card.contextTarget, '');
  assert.equal(card.contextTargetId, '');
  assert.equal(card.kind, 'image');
  assert.deepEqual(card.tags, ['Изображения']);
  assert.deepEqual(card.relatedIds, [target.id]);
  reopened.saveTask(office.id, { ...input, id, contextTarget: target.cardId });
  assert.equal(card.contextTargetId, target.id);
  assert.ok(card.tags.includes('Контекст'));
});

test('a stale editor cannot erase a context addition saved after opening', t => {
  const { store, office } = setup(t);
  const { id } = store.saveTask(office.id, { title: 'Экран', description: 'Основная задача' });
  const card = store.task(office.id, id), expectedDescription = card.description;
  card.description += '\n\nТребования: проверить навигацию.';
  store.save();
  assert.throws(() => store.saveTask(office.id, { id, title: 'Экран', expectedDescription, description: 'Мои правки' }), /изменилось/);
  assert.match(new Store(store.dataRoot, store.localRoot).task(office.id, id).description, /проверить навигацию/);
});

test('office guide uses project Markdown and Unity markers, survives edits, and follows a new binding', t=>{
  const {root,store}=setup(t);
  const project=fs.mkdirSync(path.join(root,'game'),{recursive:true});
  for (const dir of ['Assets','Packages','ProjectSettings','docs/design','node_modules/example']) fs.mkdirSync(path.join(project,dir),{recursive:true});
  fs.writeFileSync(path.join(project,'.git'),'gitdir: ../main/.git/worktrees/game\n');
  fs.writeFileSync(path.join(project,'ProjectSettings/ProjectVersion.txt'),'m_EditorVersion: 6000.0.60f1\n');
  fs.writeFileSync(path.join(project,'Packages/manifest.json'),'{}');
  fs.writeFileSync(path.join(project,'README.md'),'# Наш проект\n\nМатчи запускаются из Lobby.');
  fs.writeFileSync(path.join(project,'docs/design/Overview.md'),'Подготовка игровой сцены');
  fs.writeFileSync(path.join(project,'node_modules/example/README.md'),'dependency docs');
  const {id}=store.createOffice('Игра',project);
  const guide=path.join(project,'PROJECT_CONTEXT.md');
  assert.match(fs.readFileSync(guide,'utf8'),/Unity.*\n.*6000\.0\.60f1/);
  const first=store.officeProjectContext(id);
  assert.match(first.overview.text,/Git-репозиторий/);
  assert.match(first.overview.text,/Assets\//);
  assert.match(first.overview.text,/Packages\/manifest.json/);
  assert.deepEqual(first.documents.map(d=>d.path),['README.md','docs/design/Overview.md']);
  assert.match(first.documents[0].text,/Lobby/);
  fs.writeFileSync(guide,'Ручное описание офиса');
  fs.writeFileSync(path.join(project,'README.md'),'Обновлённая документация');
  store.bind(id,project);
  assert.equal(store.officeProjectContext(id).overview.text,'Ручное описание офиса');
  assert.equal(store.officeProjectContext(id).documents[0].text,'Обновлённая документация');
  const other=fs.mkdirSync(path.join(root,'engine'),{recursive:true});
  fs.writeFileSync(path.join(other,'Cargo.toml'),'[package]');
  store.bind(id,other);
  assert.match(store.officeProjectContext(id).overview.text,/Rust/);
  assert.deepEqual(store.officeProjectContext(id).documents,[]);
});

test('empty projects are left without a guide and failed office creation rolls the guide back', t=>{
  const {root,project,store}=setup(t);
  assert.ok(!fs.existsSync(path.join(project,'PROJECT_CONTEXT.md')));
  const other=fs.mkdirSync(path.join(root,'existing'),{recursive:true});
  fs.writeFileSync(path.join(other,'AGENTS.md'),'Existing instructions');
  store.save=()=>{throw Error('board unavailable')};
  assert.throws(()=>store.createOffice('Ошибка',other),/board unavailable/);
  assert.deepEqual(fs.readdirSync(other),['AGENTS.md']);
});

test('parallel card limits are validated and persist separately for each agent', t => {
  const {store,office}=setup(t);
  const first=office.agents[0];
  const other=store.createOffice('Другой офис');
  for (const value of [0,-1,1.5,NaN,Infinity,'3',null,Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(()=>store.setAgentTaskLimit(office.id,first.id,value),/целое число/);
    assert.throws(()=>store.saveAgent(office.id,{...first,maxParallelTasks:value}),/целое число/);
  }
  assert.throws(()=>store.setAgentTaskLimit(other.id,first.id,3),/не найден/);
  const {id}=store.saveAgent(office.id,{name:'Новый агент',role:'reviewer',tags:['3D'],maxParallelTasks:7});
  const before={...first};
  store.setAgentTaskLimit(office.id,first.id,4);
  assert.deepEqual(first,{...before,maxParallelTasks:4});
  store.saveAgent(office.id,{...before,name:'Другое имя'});
  const saved=new Store(store.dataRoot,store.localRoot).office(office.id);
  assert.equal(saved.agents.find(a=>a.id===first.id).maxParallelTasks,4);
  assert.equal(saved.agents.find(a=>a.id===id).maxParallelTasks,7);
});
