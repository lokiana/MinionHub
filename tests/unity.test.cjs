const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { isUnityProject, runUnityTests } = require('../src/unity.cjs');
const { Store } = require('../src/store.cjs');
const { Scheduler } = require('../src/scheduler.cjs');

const windows = { skip: process.platform !== 'win32' && 'Windows desktop Unity runner' };
const version = '6000.3.23f1';
const passed = '<?xml version="1.0"?><test-run id="2" total="1" passed="1" failed="0" skipped="0" inconclusive="0" result="Passed"></test-run>';
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'minion-unity-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'Project with space');
  for (const dir of ['Assets', 'ProjectSettings', 'Temp']) fs.mkdirSync(path.join(project, dir), { recursive: true });
  const marker = path.join(project, 'ProjectSettings', 'ProjectVersion.txt');
  fs.writeFileSync(marker, 'm_EditorVersion: ' + version + '\r\n');
  const binary = path.join(root, 'Unity', 'Hub', 'Editor', version, 'Editor', 'Unity.exe');
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.writeFileSync(binary, '');
  const original = process.env.ProgramFiles;
  process.env.ProgramFiles = root;
  t.after(() => { if (original === undefined) delete process.env.ProgramFiles; else process.env.ProgramFiles = original; });
  const metadata = t.mock.method(cp, 'execFile', (cmd, argv, opts, done) => {
    assert.equal(path.basename(cmd).toLowerCase(), 'powershell.exe');
    assert.match(argv.at(-1), /FileVersionInfo/);
    assert.equal(opts.env.MINION_UNITY_EDITOR, binary);
    done(null, JSON.stringify(['Unity Technologies', 'Unity', version + '_1234abcd']));
  });
  const captures = [];
  function useEditor(action) {
    t.mock.method(cp, 'spawn', (exe, argv, options) => {
      assert.equal(argv.filter(arg => arg === '-disableAudio').length, 1);
      const child = new EventEmitter();
      child.kill = () => setImmediate(() => child.emit('close', null));
      const request = { exe, argv, options, child, log: argv[argv.indexOf('-logFile') + 1], xml: argv[argv.indexOf('-testResults') + 1] };
      captures.push(request);
      setImmediate(() => action(request));
      return child;
    });
  }
  const run = (args, opts = {}) => runUnityTests({ project, args, onApproval: () => true, ...opts });
  return { project, marker, run, useEditor, binary, captures, metadata };
}
test('recognizes real Assets with a version marker and rejects ambiguous editor version paths', t => {
  const { project, marker } = fixture(t);
  assert.equal(isUnityProject(project), true);
  fs.writeFileSync(marker, 'm_EditorVersion: ../another-editor');
  assert.equal(isUnityProject(project), false);
  assert.equal(isUnityProject('.'), false);
});
test('requires approval with editor, project and scope, rejects shell arguments and negative/list filters before approval', windows, async t => {
  const { project, binary, run, useEditor, captures } = fixture(t);
  useEditor(() => {});
  for (const args of [
    { platform: 'StandaloneWindows' }, { platform: 'EditMode', testFilter: '!Class' },
    { platform: 'EditMode', testFilter: 'A;B' }, { platform: 'PlayMode', assembly: '-executeMethod' },
    { platform: 'EditMode', testFilter: 'A', assembly: 'B' }, { platform: 'EditMode', project: 'other' }
  ]) await assert.rejects(run(args, { onApproval: () => assert.fail('Unexpected approval') }));
  for (const mode of [{}, { approvalMode: 'ask' }, { approvalMode: 'AUTO' }]) {
    let asked = 0;
    await assert.rejects(run({ platform: 'EditMode', testFilter: 'Tests.Example' }, { ...mode, onApproval(prompt) {
      ++asked;
      assert(prompt.includes(project) && prompt.includes(binary) && prompt.includes('EditMode') && prompt.includes('Tests.Example'));
      return false;
    } }), { code: 'UNITY_DENIED' });
    assert.equal(asked, 1);
  }
  assert.equal(captures.length, 0);
});
test('auto uses a silent disposable copy with fresh XML and skips a stale lock', windows, async t => {
  const { project, binary, run, useEditor, captures } = fixture(t);
  fs.writeFileSync(path.join(project, 'Temp', 'UnityLockfile'), '');
  useEditor(({ exe, argv, options, xml, child }) => {
    assert.equal(exe, binary);
    assert.equal(options.shell, false);
    const copy = path.join(path.dirname(xml), 'Project');
    assert.equal(options.cwd, copy);
    assert.notEqual(copy, project);
    assert.equal(isUnityProject(copy), true);
    assert.equal(fs.existsSync(path.join(copy, 'Temp')), false);
    fs.writeFileSync(path.join(copy, 'Assets', 'Generated.cs'), 'temporary');
    assert.equal(options.env.OPENAI_API_KEY, undefined);
    assert.equal(options.env.ALLUSERSPROFILE, process.env.ALLUSERSPROFILE || process.env.ProgramData);
    assert.deepEqual(argv.slice(0, 7), ['-disableAudio', '-batchmode', '-projectPath', copy, '-runTests', '-testPlatform', 'PlayMode']);
    assert.deepEqual(argv.slice(-2), ['-assemblyNames', 'Arena.Tests']);
    assert(!argv.includes('-quit') && !xml.startsWith(project));
    fs.writeFileSync(xml, passed);
    child.emit('close', 0);
  });
  const auto = { approvalMode: 'auto', onApproval: () => assert.fail('Auto prompted for a Unity test') };
  await assert.rejects(run({ platform: 'PlayMode', project: 'another' }, auto));
  assert.equal(captures.length, 0);
  assert.match(await run({ platform: 'PlayMode', assembly: 'Arena.Tests' }, auto), /успешно 1/);
  assert.equal(fs.existsSync(path.join(project, 'Assets', 'Generated.cs')), false);
  assert.equal(captures.length, 1);
  assert.equal(fs.existsSync(path.dirname(captures[0].xml)), false);
});
test('a scheduled Unity card uses the assigned worker’s saved auto mode and records its test result without an approval', windows, async t => {
  const { project, useEditor, captures } = fixture(t);
  const root = path.dirname(project);
  const store = new Store(path.join(root, 'board'), path.join(root, 'local'));
  const office = store.state.offices[0];
  store.bind(office.id, project);
  const worker = office.agents.find(a => a.role === 'worker' && a.tags.length === 1 && a.tags[0] === 'Код');
  store.saveAgent(office.id, { ...worker, approvalMode: 'auto' });
  const { id } = store.saveTask(office.id, { title: 'Проверить изменения', kind: 'code', tags: ['Код'], description: 'Запусти проверку EditMode.' });
  const card = store.task(office.id, id);
  card.status = 'To Do';
  useEditor(({ xml, child }) => {
    fs.writeFileSync(xml, passed);
    child.emit('close', 0);
  });
  const scheduler = new Scheduler({ store, bridge: { async run(opts) {
    assert.ok(opts.dynamicTools.some(tool => tool.name === 'office_unity_tests'));
    const summary = await opts.onTool('office_unity_tests', { platform: 'EditMode', testFilter: 'Arena.FocusedTest' });
    return { text: JSON.stringify({ outcome: 'complete', summary, files: [] }), images: [] };
  } } });
  const approval = t.mock.method(scheduler, 'approval', async () => false);
  await scheduler.tick();
  assert.equal(approval.mock.callCount(), 0);
  assert.equal(captures.length, 1);
  assert.equal(card.workerId, worker.id);
  assert.equal(card.status, 'Review / Testing');
  assert.ok(card.comments.some(c => c.source === 'unity-test' && c.text.includes('успешно 1') && c.text.includes('Arena.FocusedTest')));
});
test('invalid Windows version metadata and editor replacement after approval cannot launch a binary', windows, async t => {
  const { run, binary, captures, metadata } = fixture(t);
  metadata.mock.mockImplementationOnce((cmd,argv,opts,done) => done(null, '["Unity Technologies","Unity","5.0.0f1"]'));
  await assert.rejects(run({ platform: 'PlayMode' }, { approvalMode: 'auto', onApproval: () => assert.fail('Unexpected approval') }), /Windows не подтвердил/);
  await assert.rejects(run({ platform: 'PlayMode' }, { onApproval() { fs.writeFileSync(binary, 'changed'); return true; } }), /изменился файл редактора/);
  assert.equal(captures.length, 0);
});
test('a real exclusive Windows lock blocks a second editor for that project', { ...windows, timeout: 15000 }, async t => {
  const { project, run } = fixture(t);
  const lock = path.join(project, 'Temp', 'UnityLockfile');
  const locker = cp.spawn(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', '$h=[IO.File]::Open($env:MINION_TEST_LOCK,"Create","ReadWrite","None"); try { [Console]::WriteLine("locked"); [Console]::Out.Flush(); [void][Console]::ReadLine() } finally { $h.Dispose() }'],
    { windowsHide: true, env: { ...process.env, MINION_TEST_LOCK: lock }, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = once(locker, 'close');
  try {
    const ready = await Promise.race([once(locker.stdout, 'data'), closed]);
    assert.match(String(ready[0]), /locked/);
    await assert.rejects(run({ platform: 'EditMode' }, { approvalMode: 'auto', onApproval: () => assert.fail('Unexpected approval for busy project') }), /занята/);
  } finally { locker.stdin.end(); await closed; }
});
test('cancelled version verification cannot ask for approval afterward', windows, async t => {
  const { run, metadata } = fixture(t);
  const controller = new AbortController(), inspecting = Promise.withResolvers();
  metadata.mock.mockImplementationOnce((cmd,argv,opts,done) => inspecting.resolve(done));
  const work = run({ platform: 'EditMode' }, { signal: controller.signal, onApproval: () => assert.fail('Late approval request') });
  const finish = await inspecting.promise;
  controller.abort();
  finish(null, JSON.stringify(['Unity Technologies', 'Unity', version]));
  await assert.rejects(work, { name:'AbortError' });
});
test('missing, failed, interrupted, zero-test and all-skipped reports cannot pass', windows, async t => {
  const { run, useEditor } = fixture(t);
  const reports = [null, passed.replace('result="Passed"', 'result="Failed"'), passed.slice(0,-5),
    passed.replace('total="1"', 'total="0"').replace('passed="1"', 'passed="0"'),
    passed.replace('passed="1"', 'passed="0"').replace('skipped="0"', 'skipped="1"'), passed];
  useEditor(({ xml, child }) => {
    const text = reports.shift();
    if (text) fs.writeFileSync(xml, text);
    child.emit('close', reports.length ? 0 : 2);
  });
  for (const reason of [/без XML/, /не прошла/, /неполный/, /не выполнены/, /не выполнены/, /выхода: 2/])
    await assert.rejects(run({ platform: 'EditMode' }), reason);
});
test('an editor exit before XML records a package resolution error in the card diagnostic', windows, async t => {
  const { run, useEditor } = fixture(t);
  useEditor(({ log, child }) => {
    fs.writeFileSync(log, '[Package Manager] Failed to resolve packages.');
    child.emit('close', 1);
  });
  await assert.rejects(run({ platform: 'EditMode' }), /Unity Package Manager/);
});
test('detected licensing mutex refusal stops the owned editor once and clears temporary logs', windows, async t => {
  const { run, useEditor, captures } = fixture(t);
  let stops = 0;
  useEditor(({ log, child }) => {
    child.kill = () => { ++stops; setImmediate(() => child.emit('close', null)); };
    fs.writeFileSync(log, "[Licensing::IpcConnector] Connection to channel local refused\nAnother instance of Unity.Licensing.Client is already running.\nUnhandled exception. System.ObjectDisposedException: Cannot access a disposed object.\n");
  });
  await assert.rejects(run({ platform: 'EditMode' }), { code: 'UNITY_LICENSE' });
  assert.equal(stops, 1);
  assert.equal(fs.existsSync(path.dirname(captures[0].log)), false);
});
test('a transient licensing refusal followed by a successful reconnect and XML does not stop Unity', windows, async t => {
  const { run, useEditor } = fixture(t);
  useEditor(({ log, xml, child }) => {
    fs.writeFileSync(log, '[Licensing::IpcConnector] Connection to channel local refused\n[Licensing::Module] Successfully launched the LicensingClient\n');
    child.kill = () => assert.fail('Transient reconnect killed a working editor');
    setTimeout(() => {
      fs.appendFileSync(log, '[Licensing::IpcConnector] Successfully connected to channel\n');
      fs.writeFileSync(xml, passed);
      child.emit('close', 0);
    }, 400);
  });
  assert.match(await run({ platform: 'EditMode' }), /успешно 1/);
});
test('active cancellation waits for child to exit and neither queued nor unapproved cancelled jobs start later', windows, async t => {
  const { run, useEditor, captures } = fixture(t);
  const active = new AbortController(), queued = new AbortController(), pending = new AbortController();
  const started = Promise.withResolvers(), kill = Promise.withResolvers(), approval = Promise.withResolvers();
  const args = { platform: 'EditMode' };
  useEditor(({ child }) => { child.kill = () => kill.resolve(); started.resolve(child); });
  const first = run(args, { signal: active.signal, approvalMode: 'auto' });
  const child = await started.promise;
  const second = run(args, { signal: queued.signal, approvalMode: 'auto' });
  const third = run(args, { signal: pending.signal, approvalMode: 'ask', onApproval: () => approval.promise });
  queued.abort(); pending.abort();
  await Promise.all([assert.rejects(second, { name: 'AbortError' }), assert.rejects(third, { name: 'AbortError' })]);
  approval.resolve(true);
  active.abort();
  await kill.promise;
  assert.equal(fs.existsSync(path.dirname(captures[0].xml)), true);
  child.emit('close', null);
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(captures.length, 1);
  assert.equal(fs.existsSync(path.dirname(captures[0].xml)), false);
});
