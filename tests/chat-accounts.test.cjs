const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChatAccounts, primaryId } = require('../src/chat-accounts.cjs');
const { Store } = require('../src/store.cjs');
const { Scheduler } = require('../src/scheduler.cjs');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'minion-accounts-'));
  const localRoot = path.join(root, 'local');
  const dataRoot = path.join(root, 'data');
  const store = new Store(dataRoot, localRoot);
  const identities = new Map([[primaryId, 'one@example.test']]);
  const calls = [];
  const open = () => new ChatAccounts({
    localRoot, onChange() {}, detachShared: () => false,
    createBridge(id) {
      return {
        account: async () => ({ signedIn: !!identities.get(id), email: identities.get(id) }),
        models: async () => [{ id: 'model-' + id }],
        rateLimits: async () => ({ rateLimits: { primary: { windowDurationMins:10080, usedPercent:id===primaryId?10:60 } } }),
        login: async () => ({ url:'https://auth.openai.com/authorize' }),
        logout: async () => identities.delete(id),
        shutdown() {},
        run: async opts => {
          calls.push({id, prompt:opts.prompt});
          return { text:JSON.stringify({outcome:'complete', summary:'Готово', files:[]}), images:[] };
        }
      };
    }
  });
  const accounts = open();
  t.after(() => { accounts.close(); fs.rmSync(root, {recursive:true, force:true}); });
  return { root, accounts, store, identities, open, calls, localRoot, dataRoot };
}

test('project bindings survive restart and reject another identity in the same login profile', async t => {
  const { accounts, store, identities, open, calls, localRoot, dataRoot } = setup(t);
  const second = accounts.add();
  identities.set(second.id, 'two@example.test');
  await Promise.all([...accounts.sessions.values()].map(s => accounts.refresh(s)));
  const [legacy] = store.state.offices;
  const bound = accounts.binding(second.id, 'two@example.test');
  const {id} = store.createOffice('Второй проект', undefined, '', bound);
  const office = store.office(id);
  assert.equal(accounts.forOffice(legacy).id, primaryId);
  assert.deepEqual(accounts.snapshot().map(a=>a.weeklyLimit.remainingPercent), [90,40]);
  assert.equal(accounts.forOffice(office).models[0].id, 'model-' + second.id);
  await accounts.runner(office).run({prompt:'first'});
  const runner = accounts.runner(office);
  identities.set(second.id, 'different@example.test');
  await assert.rejects(runner.run({prompt:'wrong user'}), /назначенный аккаунт/);
  await accounts.refresh(second);
  assert.equal(accounts.runner(office), null);
  assert.throws(() => accounts.binding(second.id, bound.email), /изменился/);
  assert.deepEqual(calls, [{id:second.id,prompt:'first'}]);

  accounts.close();
  const restarted = open();
  t.after(() => restarted.close());
  const restoredOffice = new Store(dataRoot, localRoot).office(id);
  assert.deepEqual(restoredOffice.chatAccount, bound);
  await restarted.refresh(restarted.get(second.id));
  assert.equal(restarted.runner(restoredOffice), null);
  identities.set(second.id, 'two@example.test');
  await restarted.refresh(restarted.get(second.id));
  assert.ok(restarted.runner(restoredOffice));
  assert.equal(restarted.runner({...office,chatAccount:{id:'missing',email:bound.email}}), null);
});

test('each queue uses its project login and logging out leaves other queues available', async t => {
  const {accounts, store, identities, root, calls} = setup(t);
  const second = accounts.add();
  identities.set(second.id, 'two@example.test');
  await Promise.all([...accounts.sessions.values()].map(s => accounts.refresh(s)));
  const [firstOffice] = store.state.offices;
  const other = store.office(store.createOffice('Второй', undefined, '', accounts.binding(second.id, identities.get(second.id))).id);
  for (const o of [firstOffice, other]) {
    const dir = path.join(root, o.id);
    fs.mkdirSync(dir);
    store.bind(o.id, dir);
    const {id} = store.saveTask(o.id, {title:o.name,kind:'text',tags:['Текст']});
    store.task(o.id,id).status = 'To Do';
  }
  const scheduler = new Scheduler({store, getBridge:o => accounts.runner(o)});
  t.after(() => scheduler.stop());
  await scheduler.tick();
  assert.deepEqual(calls.map(c=>c.id).sort(), [primaryId,second.id].sort());
  await accounts.logout(second);
  await scheduler.tick();
  assert.equal(calls.at(-1).id, primaryId);
  assert.equal(calls.length, 3);
  assert.equal(accounts.forOffice(other), null);
  assert.ok(accounts.forOffice(firstOffice));
});

test('a pending browser login is isolated, can be cancelled and can be retried', async t => {
  const {accounts, identities} = setup(t);
  const second = accounts.add();
  const primary = accounts.get(primaryId);
  await accounts.refresh(primary);
  let link;
  await accounts.login(second, url => { link = url; });
  assert.equal(second.loginUrl, link);
  assert.equal(accounts.snapshot()[1].pendingLogin, true);
  assert.throws(() => accounts.add(), /завершите или отмените/);
  await accounts.logout(second);
  assert.equal(second.loginUrl, null);
  assert.equal(accounts.add().id, second.id);
  await accounts.login(second, () => {});
  identities.set(second.id, 'two@example.test');
  await accounts.refresh(second);
  assert.deepEqual(accounts.snapshot().map(a => [a.email,a.signedIn,a.pendingLogin]), [
    ['one@example.test',true,false], ['two@example.test',true,false]
  ]);
});
