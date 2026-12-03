const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Store } = require('../src/store.cjs');
const { Scheduler } = require('../src/scheduler.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'minion-delete-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new Store(path.join(root, 'data'), path.join(root, 'local'));
  const office = store.state.offices[0];
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  store.bind(office.id, project);
  const source = path.join(project, 'original.txt');
  fs.writeFileSync(source, 'project source');
  const card = (extra = {}) => store.task(office.id, store.saveTask(office.id, {
    title: 'Карточка', tags: ['Текст'], description: 'Подготовь текст', ...extra
  }).id);
  return { store, office, project, source, card };
}

test('deleting a card removes its copies, unlinks related cards and preserves numbering and the project', t => {
  const { store, office, source, card } = fixture(t);
  const one = card();
  const two = card({ relatedIds: [one.id] });
  const mine = store.addOutput(office.id, one.id, source, 'one.txt');
  const other = store.addOutput(office.id, two.id, source, 'two.txt');
  const minePath = store.file(office.id, one.id, mine.id, 'output');
  const otherPath = store.file(office.id, two.id, other.id, 'output');
  const run = store.workDir(office.id, one.id);
  assert.deepEqual(store.remove(office.id, one.id), { cleanupPending: false });
  assert.ok(!fs.existsSync(minePath) && !fs.existsSync(run));
  assert.equal(fs.readFileSync(otherPath, 'utf8'), 'project source');
  assert.equal(fs.readFileSync(source, 'utf8'), 'project source');
  const reopened = new Store(store.dataRoot, store.localRoot);
  assert.deepEqual(reopened.task(office.id, two.id).relatedIds, []);
  assert.throws(() => reopened.task(office.id, one.id));
  assert.equal(reopened.saveTask(office.id, { title: 'Следующая' }).cardId, office.name + '-3');
});

test('removing the last office clears its own files and binding, the empty board can create an office', t => {
  const { store, office, project, source, card } = fixture(t);
  const one = card();
  const file = store.addOutput(office.id, one.id, source, 'result.txt');
  const copy = store.file(office.id, one.id, file.id, 'output');
  const run = store.workDir(office.id, one.id);
  const skill = path.join(store.dataRoot, 'skills', office.id, 'myskill');
  fs.mkdirSync(skill, { recursive: true });
  store.remove(office.id);
  for (const dir of [run, skill, copy]) assert.equal(fs.existsSync(dir), false);
  const reopened = new Store(store.dataRoot, store.localRoot);
  assert.deepEqual(reopened.state.offices, []);
  assert.ok(!Object.hasOwn(reopened.map, office.id));
  const fresh = reopened.createOffice('Ещё один офис', project);
  assert.equal(reopened.project(fresh.id), fs.realpathSync.native(project));
  assert.equal(fs.readFileSync(source, 'utf8'), 'project source');
});

test('pending cleanup on restart refuses redirected service trees and resumes when restored', t => {
  const { store, office, project, source, card } = fixture(t);
  const one = card();
  const suspended = store.finishDeletion;
  store.finishDeletion = () => false; // interruption immediately after committing the board
  store.remove(office.id, one.id);
  store.finishDeletion = suspended;
  const group = path.join(store.dataRoot, 'files', office.id);
  fs.mkdirSync(path.dirname(group), { recursive: true });
  fs.symlinkSync(project, group, process.platform === 'win32' ? 'junction' : 'dir');
  const inside = path.join(project, one.id);
  fs.mkdirSync(inside);
  const reopened = new Store(store.dataRoot, store.localRoot);
  assert.equal(reopened.state.pendingDeletes.length, 1);
  assert.ok(fs.existsSync(inside) && fs.existsSync(source));
  fs.unlinkSync(group);
  fs.mkdirSync(path.join(group, one.id), { recursive: true });
  assert.deepEqual(new Store(store.dataRoot, store.localRoot).state.pendingDeletes, []);
  assert.ok(!fs.existsSync(path.join(group, one.id)));
  assert.ok(fs.existsSync(inside) && fs.existsSync(source));
});

test('deleting an office drains active jobs and pending confirmations before removing data', async t => {
  const { store, office, source, card } = fixture(t);
  const one = card();
  one.status = 'To Do';
  const started = Promise.withResolvers();
  const released = Promise.withResolvers();
  const scheduler = new Scheduler({ store, bridge: { async run(opts) {
    opts.onParticipant({ id: 'run', kind: 'agent', status: 'running' });
    const permission = opts.onApproval('test', 'run');
    started.resolve();
    assert.equal(await permission, false);
    await released.promise;
    opts.signal.throwIfAborted();
  } } });
  const work = scheduler.tick();
  await started.promise;
  const deletion = scheduler.remove(office.id);
  assert.equal(scheduler.approvals.length, 0);
  assert.equal(store.state.offices.length, 1);
  await scheduler.tick();
  await assert.rejects(scheduler.remove(office.id, one.id), /удаления/);
  released.resolve();
  await Promise.all([work, deletion]);
  assert.equal(scheduler.participants.length, 0);
  assert.equal(scheduler.running.size, 0);
  assert.equal(store.state.offices.length, 0);
  assert.ok(fs.existsSync(source));
});

test('user tag colors persist per office including names that are object keys', t => {
  const { store, office } = fixture(t);
  const second = store.createOffice('Другой');
  store.addTag(office.id, '__proto__');
  store.setTagColor(office.id, '__proto__', '#0099CC');
  store.setTagColor(office.id, 'Код', '#AAFF00');
  assert.throws(() => store.setTagColor(office.id, 'Код', 'red'));
  assert.throws(() => store.setTagColor(office.id, 'Неизвестный', '#ffaa22'));
  const saved = new Store(store.dataRoot, store.localRoot);
  assert.equal(saved.office(office.id).tagColors['Код'], '#aaff00');
  assert.equal(saved.office(office.id).tagColors['__proto__'], '#0099cc');
  assert.deepEqual(saved.office(second.id).tagColors, {});
});

test('removing a custom tag detaches it everywhere in one project and protects built-in tags', t => {
  const {store,office,card}=fixture(t);
  const custom='Координатор';
  store.addTag(office.id,custom);
  store.setTagColor(office.id,custom,'#0099cc');
  const active=card({tags:['Текст',custom]});
  const archived=card({tags:[custom]});
  archived.followUpBatchId='batch';
  office.followUpBatches=[{id:'batch',taskIds:[archived.id]}];
  store.setFollowUpDrafts(office.id,'batch',false);
  const worker=office.agents[0];
  store.saveAgent(office.id,{...worker,tags:[...worker.tags,custom]});
  assert.throws(()=>store.removeTag(office.id,'Код'),/Системный тег/);
  store.removeTag(office.id,custom);
  assert.equal(store.task(office.id,active.id),active);
  const restored=new Store(store.dataRoot,store.localRoot);
  const project=restored.office(office.id);
  assert.ok(!project.tags.includes(custom));
  assert.ok(!Object.hasOwn(project.tagColors,custom));
  assert.deepEqual(project.agents[0].tags,['Текст']);
  assert.deepEqual(restored.task(office.id,active.id).tags,['Текст']);
  restored.setFollowUpDrafts(office.id,'batch',true);
  assert.deepEqual(restored.task(office.id,archived.id).tags,[]);
});
