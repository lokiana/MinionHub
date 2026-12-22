const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { runMacUnity, snapshot } = require('../src/unity-mac.cjs');
const { Store } = require('../src/store.cjs');
const { Scheduler } = require('../src/scheduler.cjs');

const mac = { skip: process.platform !== 'darwin' };
const version = '6000.3.30f1';
const marker = 'ProjectSettings/ProjectVersion.txt';
const read = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8');
function write(dir, name, bytes) {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'Mac Unity '));
  const project = path.join(root, 'Project');
  const art = path.join(root, 'work/deliverables');
  const binary = path.join(root, version, 'Unity.app/Contents/MacOS/Unity');
  const before = process.env.MINION_HUB_UNITY_EDITORS;
  process.env.MINION_HUB_UNITY_EDITORS = root;
  t.after(() => {
    if (before == null) delete process.env.MINION_HUB_UNITY_EDITORS;
    else process.env.MINION_HUB_UNITY_EDITORS = before;
    fs.rmSync(root, { recursive: true, force: true });
  });
  write(project, marker, 'm_EditorVersion: ' + version);
  write(project, 'Assets/Scene.unity', 'source');
  write(project, 'Packages/manifest.json', '{}');
  write(project, 'Library/cache', 'cache');
  write(project, 'Temp/UnityLockfile', 'busy');
  write(art, 'Assets/Scene.unity', 'new');
  write(art, 'Assets/Model.fbx', 'model');
  write(root, path.relative(root, binary), 'exe');
  const verify = t.mock.method(cp, 'execFile', (exe, argv, options, callback) => {
    assert(['plutil', 'codesign'].includes(path.basename(exe)));
    if (exe.endsWith('codesign')) assert.match(argv.join(' '), /9QW8UQUTAA/);
    callback(null, 'Unity version ' + version);
  });
  const events = new EventEmitter();
  const spawn = t.mock.method(cp, 'spawn', (exe, args, opts) => {
    // Covers all six Editor operations and both standalone GPU passes.
    assert.equal(args.filter(arg => arg === '-disableAudio').length, 1);
    const child = new EventEmitter();
    child.kill = () => setImmediate(() => child.emit('close', null));
    const output = opts.env.MINIONHUB_OUTPUT;
    setImmediate(() => events.emit('launch', { child, args, opts, output, exe }));
    return child;
  });
  const run = (args, options) => runMacUnity({ project, args, onApproval: () => true, ...options });
  return { root, project, art, run, verify, spawn, binary, events };
}

test('macOS rejects invalid arguments and requires confirmation without both full access and auto mode', mac, async t => {
  const { run, verify, binary, spawn } = fixture(t);
  for (const args of [
    { operation: 'Graphics', scene: 'Assets/../escape.unity' },
    { operation: 'Import', version: '../Unity' }, { operation: 'Import', project: '/tmp/foo' },
    { operation: 'ProjectCheck', method: 'Other.Run' }, { operation: 'PlayMode', testFilter: '-quit' },
    { operation: 'EditMode', testFilter: 'One', assembly: 'Two' }, { operation: 'Build' },
    { operation: 'Import', fullAccess: true, approvalMode: 'auto' }
  ]) await assert.rejects(run(args));
  assert.equal(verify.mock.callCount(), 0);
  let prompt;
  for (const access of [{ approvalMode: 'auto' }, { fullAccess: true, approvalMode: 'ask' },
    { fullAccess: true }, { fullAccess: 'true', approvalMode: 'auto' }]) {
    prompt = undefined;
    await assert.rejects(run({ operation: 'Graphics', scene: 'Assets/Scene.unity' },
      { ...access, onApproval(value) { prompt = value; return false; } }), { code: 'UNITY_DENIED' });
    assert.ok(prompt.includes(binary) && prompt.includes('Assets/Scene.unity') && prompt.includes('вне песочницы'));
  }
  await assert.rejects(run({ operation: 'Import' }, { onApproval() { fs.appendFileSync(binary, 'changed'); return true; } }), /Изменился/);
  assert.equal(spawn.mock.callCount(), 0);
});

test('macOS Graphics merges deliverables, sends Metal metrics and PNG, leaves sources intact', mac, async t => {
  const { project, art, run, binary, events } = fixture(t);
  events.once('launch', ({ child, exe, args, opts, output }) => {
    assert.equal(exe, binary);
    assert.equal(opts.shell, false);
    assert.equal(opts.env.HOME, os.homedir());
    assert.equal(opts.env.MINION_HUB_UNITY_EDITORS, undefined);
    assert.equal(opts.env.MINIONHUB_SCENE, 'Assets/Scene.unity');
    assert.ok(args.includes('-force-metal') && !args.includes('-nographics'));
    assert.equal(args[args.indexOf('-executeMethod') + 1], 'MinionHub.EditorCheck.Graphics');
    assert.equal(read(opts.cwd, 'Assets/Scene.unity'), 'new');
    assert.equal(read(opts.cwd, 'Assets/Model.fbx'), 'model');
    assert.equal(read(opts.cwd, 'Packages/manifest.json'), '{}');
    assert.ok(!fs.existsSync(path.join(opts.cwd, 'Library')) && !fs.existsSync(path.join(opts.cwd, 'Temp')));
    write(opts.cwd, 'Assets/Scene.unity', 'modified by Unity');
    write(output, 'success.txt', version);
    write(output, 'metrics.csv', 'Metal,Test');
    write(output, 'preview.png', Buffer.from('89504e470d0a1a0a', 'hex'));
    child.emit('close', 0);
  });
  const result = await run({ operation: 'Graphics', scene: 'Assets/Scene.unity' },
    { deliverables: art, excluded: [path.dirname(art)], fullAccess: true, approvalMode: 'auto',
      onApproval: () => assert.fail('Full automatic access prompted for Graphics') });
  assert.match(result.image, /^data:image\/png;base64,/);
  assert.match(result.text, /Metal,Test/);
  assert.equal(read(project, 'Assets/Scene.unity'), 'source');
  assert.equal(read(art, 'Assets/Scene.unity'), 'new');
});

test('Unity scope includes edits and removals only, rejects links and external dependencies', mac, async t => {
  const { root, project, art } = fixture(t);
  write(project, 'Assets/Deleted.cs', 'original');
  write(project, 'Assets/Kept.cs', 'keep');
  write(art, 'Assets/Kept.cs', 'ignore');
  const scoped = { root: art, paths: [{ rel: 'Assets/Deleted.cs' }, { rel: 'Assets/Scene.unity' }] };
  const dest = path.join(root, 'copy');
  await snapshot({ project, scoped }, dest);
  assert.equal(read(dest, 'Assets/Kept.cs'), 'keep');
  assert.equal(read(dest, 'Assets/Scene.unity'), 'new');
  assert.ok(!fs.existsSync(path.join(dest, 'Assets/Deleted.cs')));
  assert.ok(!fs.existsSync(path.join(dest, 'Assets/Model.fbx')));
  fs.symlinkSync(project, path.join(art, 'Assets/Link'));
  await assert.rejects(snapshot({ project, deliverables: art }, dest + '2'), /без ссылок/);
  write(project, 'Packages/manifest.json', '{"dependencies":{"pkg":"file:../../outside"}}');
  await assert.rejects(snapshot({ project }, dest + '3'), /за пределами/);
});

test('Unity rejects empty test receipts, reports compiler diagnostics and filters secrets', mac, async t => {
  const { run, events } = fixture(t);
  events.once('launch', ({ child, args, output }) => {
    assert.ok(args.includes('-runTests') && args.includes('My.Test') && !args.includes('-quit'));
    write(output, 'editor.log', 'error CS1111: secret=hello\nAssets/B.cs(1): error CS1234: bad code');
    child.emit('close', 0);
  });
  await assert.rejects(run({ operation: 'EditMode', testFilter: 'My.Test' }), e =>
    /CS1234/.test(e.message) && !/hello/.test(e.message));
  events.once('launch', ({ child, output }) => {
    write(output, 'results.xml', '<test-run total="1" passed="1" failed="0" skipped="0" inconclusive="0" result="Passed"></test-run>');
    child.emit('close', 0);
  });
  assert.match(await run({ operation: 'PlayMode' }), /успешно 1/);
});

test('cancelling active and queued macOS checks cleans temporary copies before releasing', mac, async t => {
  const { run, events, spawn } = fixture(t);
  const active = new AbortController(), queued = new AbortController();
  const launched = once(events, 'launch');
  const first = run({ operation: 'Import' }, { signal: active.signal });
  const [{ opts }] = await launched;
  const second = run({ operation: 'ProjectCheck' }, { signal: queued.signal });
  queued.abort();
  await assert.rejects(second, { name: 'AbortError' });
  active.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(spawn.mock.callCount(), 1);
  assert.ok(!fs.existsSync(opts.cwd));
});

for (const [fullAccess, approvalMode, expectedPrompts] of [[false, 'auto', 1], [true, 'auto', 0], [true, 'ask', 1]]) {
  test(`macOS card records Unity check with fullAccess=${fullAccess} and approvalMode=${approvalMode}`, mac, async t => {
    const { root, project, events } = fixture(t);
    const store = new Store(path.join(root, 'data'), path.join(root, 'local'));
    const office = store.state.offices[0];
    store.bind(office.id, project);
    const worker = office.agents.find(a => a.role === 'worker' && a.tags.includes('3D'));
    store.saveAgent(office.id, { ...worker, writable: true, fullAccess, approvalMode });
    const task = store.saveTask(office.id, { kind: '3d', title: 'Модель', description: 'Проверить модель', tags: ['3D'] });
    const card = store.task(office.id, task.id);
    card.status = 'To Do';
    events.once('launch', ({ child, opts, output }) => {
      assert.equal(read(opts.cwd, 'Assets/Model.fbx'), '; FBX 7.4.0');
      write(output, 'success.txt', version);
      child.emit('close', 0);
    });
    const scheduler = new Scheduler({ store, bridge: { async run(opts) {
      assert.ok(opts.dynamicTools.some(tool => tool.name === 'office_unity_check'));
      assert.equal(opts.fullAccess, fullAccess);
      assert.equal(opts.approvalMode, approvalMode);
      assert.ok(opts.unityProject);
      write(opts.cwd, 'deliverables/Assets/Model.fbx', '; FBX 7.4.0');
      const summary = await opts.onTool('office_unity_check', { operation: 'Import' });
      return { text: JSON.stringify({ outcome: 'complete', summary, files: ['deliverables/Assets/Model.fbx'] }), images: [] };
    } } });
    const approval = t.mock.method(scheduler, 'approval', async () => true);
    await scheduler.tick();
    assert.equal(approval.mock.callCount(), expectedPrompts, card.comments.at(-1)?.text);
    assert.ok(card.comments.some(c => c.source === 'unity-test' && c.text.includes('Проверка выполнена')), card.comments.at(-1)?.text);
    assert.ok(card.outputs.some(file => file.name === 'Model.fbx'), card.comments.at(-1)?.text);
    assert.ok(!fs.existsSync(path.join(project, 'Assets/Model.fbx')));
  });
}

test('macOS code card runs Graphics automatically until full access is revoked', mac, async t => {
  const { root, project, events, spawn } = fixture(t);
  const store = new Store(path.join(root, 'data'), path.join(root, 'local'));
  const office = store.state.offices[0];
  store.bind(office.id, project);
  const worker = office.agents.find(a => a.role === 'worker' && a.tags.includes('Код'));
  store.saveAgent(office.id, { ...worker, writable: true, fullAccess: true, approvalMode: 'auto' });
  const { id } = store.saveTask(office.id, { kind: 'code', title: 'Metal', description: 'Проверить сцену', tags: ['Код'] });
  const card = store.task(office.id, id);
  card.status = 'To Do';
  events.once('launch', ({ child, output }) => {
    write(output, 'success.txt', version);
    write(output, 'metrics.csv', 'Metal,Test');
    write(output, 'preview.png', Buffer.from('89504e470d0a1a0a', 'hex'));
    child.emit('close', 0);
  });
  const scheduler = new Scheduler({ store, bridge: { async run(opts) {
    const check = () => opts.onTool('office_unity_check', { operation: 'Graphics', scene: 'Assets/Scene.unity' });
    const result = await check();
    assert.match(result.text, /Metal,Test/);
    store.saveAgent(office.id, { ...worker, fullAccess: false });
    await assert.rejects(check(), { code: 'UNITY_DENIED' });
    await assert.rejects(check(), { code: 'UNITY_DENIED' });
    assert.equal(opts.signal.aborted, false);
    const status = await opts.onTool('office_card_context', {});
    assert.ok(JSON.parse(status).cardId);
    return { text: JSON.stringify({ outcome: 'blocked', summary: 'Нужна обязательная повторная проверка.', files: [] }), images: [] };
  } } });
  const approval = t.mock.method(scheduler, 'approval', async () => false);
  await scheduler.tick();
  assert.equal(spawn.mock.callCount(), 1);
  assert.equal(approval.mock.callCount(), 1);
  assert.ok(card.held, card.blocked);
  assert.match(card.blocked, /обязательная повторная проверка/);
  assert.match(approval.mock.calls[0].arguments[1], /Graphics · Assets\/Scene.unity/);
  assert.ok(card.comments.some(c => c.source === 'unity-test' && c.text.includes('Metal,Test')));
});

test('macOS ProjectCheck only accepts the fixed entry point and a fresh receipt in the migrated copy', mac, async t => {
  const { project, run, events } = fixture(t);
  write(project, marker, 'm_EditorVersion: 6000.3.23f1');
  const args = { operation: 'ProjectCheck', version };
  events.once('launch', ({ child, opts, args, output }) => {
    assert.equal(args[args.indexOf('-executeMethod') + 1], 'MinionHub.ProjectCheck.Run');
    assert.ok(args.includes('-accept-apiupdate') && !args.includes('-quit'));
    write(opts.cwd, marker, 'm_EditorVersion: ' + version);
    write(output, 'success.txt', version);
    write(output, 'metrics.csv', 'sample,gpuMs\n1,3.5');
    child.emit('close', 0);
  });
  const result = await run(args, { onApproval(prompt) {
    assert.match(prompt, /6000\.3\.23f1 → 6000\.3\.30f1/);
    return true;
  } });
  assert.match(result, /gpuMs/);
  assert.equal(read(project, marker), 'm_EditorVersion: 6000.3.23f1');
  events.once('launch', ({ child }) => child.emit('close', 0));
  await assert.rejects(run(args), /не подтверждено/);
});

test('macOS stops before approval if codesign rejects the installed editor', mac, async t => {
  const { run, verify, spawn } = fixture(t);
  verify.mock.mockImplementation((file, args, opts, done) => {
    if (file.endsWith('codesign')) done(new Error('invalid signature'));
    else done(null, version);
  });
  await assert.rejects(run({ operation: 'Import' }, { fullAccess: true, approvalMode: 'auto', onApproval: () => assert.fail('unexpected prompt') }), /подпись/);
  assert.equal(spawn.mock.callCount(), 0);
});

const GPU=require('../src/gpu-report.cjs');
const {GpuProjects,profileInfo,reportFolder}=require('../src/gpu-project.cjs');
const profileArgs={operation:'GPUProfile',scene:'Assets/Scene.unity',samples:30,warmup:45,resolution:'1280x720'};
function measurement(direct=false) {
  const csv=[GPU.header,...Array.from({length:30},(_,i)=>
    [i+45,9007199254740993n+BigInt(i),direct?99:i+1,4,3,6,direct?10:88,5,14,200,500,3145728,2097152,0,0].join(','))].join('\n')+'\n';
  const device=[version,'Metal','Test GPU','1280','720',profileArgs.scene,'High',direct?'Direct':'MultiThreaded'].join('\n');
  return {csv,device};
}
function passReport(direct,changes={}) {
  const {csv,device}=measurement(direct);
  return {...GPU.summarize(csv,device,{version,...profileArgs}),csv,errors:0,transitions:0,...changes};
}

test('GPU profile only uses the normal player for timing and Direct player for counters',()=>{
  const normal=passReport(false),direct=passReport(true);
  const report=GPU.combine(normal,direct,profileArgs);
  assert.ok(report.complete);
  assert.equal(report.metrics.gpuMs.p50,15);
  assert.equal(report.metrics.gpuMs.p95,29);
  assert.equal(report.metrics.usedBytes.p50,3);
  assert.equal(report.metrics.batches.p50,10);
  assert.equal(report.metrics.instancedBatches.p50,0);
  assert.equal(report.metrics.instancedBatches.valid,30);
  assert.throws(()=>GPU.combine(normal,normal,profileArgs),/Direct/);
  assert.throws(()=>GPU.combine(normal,{...direct,width:1920},profileArgs),/различаются/);
  assert.ok(!GPU.combine({...normal,errors:1},direct,profileArgs).complete);
  assert.ok(!GPU.combine(normal,{...direct,transitions:1},profileArgs).complete);
});

test('GPU profile refuses invalid measurements, no synthetic fallback for missing GPU time',()=>{
  const {csv,device}=measurement();
  const read=(s,d=device)=>GPU.summarize(s,d,{version,...profileArgs});
  assert.throws(()=>read(csv.replace('9007199254740994','9007199254740993')),/метка/);
  assert.throws(()=>read(csv.replace(',1,4,3,',',NaN,4,3,')),/Недопустимый/);
  assert.throws(()=>read(csv.replace(',1,4,3,',',=A1,4,3,')),/Недопустимый/);
  assert.throws(()=>read(csv,device.replace('Metal','Null')),/Metal/);
  assert.throws(()=>read(csv,device.replace('Scene.unity','Other.unity')),/сцена/);
  assert.throws(()=>read(csv.trim().split('\n').slice(0,-1).join('\n')),/Неполный/);
  const partial=read(csv.replace(',1,4,3,',',,4,3,'));
  assert.equal(partial.metrics.gpuMs.valid,29);
  assert.deepEqual(GPU.combine(partial,passReport(true),profileArgs).missing,['gpuMs']);
});

test('GPU profile validates args before resolving editor and does not run without explicit consent',mac,async t=>{
  const {run,root,verify,spawn}=fixture(t);
  const profileRoot=path.join(root,'saved');
  for (const args of [{warmup:'30'},{samples:29},{warmup:1801},{resolution:'4k'},{capture:'yes'},
    {scene:'Assets/../S.unity'},{testFilter:'X'},{playerPath:'/bin/sh'},{operation:'Graphics',samples:30}]) {
    await assert.rejects(run({...profileArgs,...args},{profileRoot}));
  }
  assert.equal(verify.mock.callCount(),0);
  let detail;
  await assert.rejects(run({...profileArgs,capture:true},{profileRoot,onApproval:msg=>{detail=msg;return false;}}),{code:'UNITY_DENIED'});
  assert.match(detail,/два запуска/);
  assert.match(detail,/Xcode/);
  assert.equal(spawn.mock.callCount(),0);
});

function mockBuild(event) {
  const {child,opts,output,args}=event;
  assert.equal(args[args.indexOf('-executeMethod')+1],'MinionHub.ProfileBuild.Run');
  assert.match(read(opts.cwd,'Assets/MinionHubProfile/ProfileSampler.cs'),/FrameTimingManager/);
  assert.ok(args.includes('-batchmode') && args.includes('-force-metal'));
  write(output,'build.txt',version);
  const binary='MinionHubProfile.app/Contents/MacOS/MinionHubProfile';
  write(output,binary,'test');
  fs.chmodSync(path.join(output,binary),0o755);
  child.emit('close',0);
}
function mockPass({child,args,output,opts,exe},direct) {
  assert.equal(args.includes('-force-gfx-direct'),direct);
  assert.ok(!args.includes('-batchmode') && !args.includes('-nographics'));
  assert.ok(exe.endsWith('/MinionHubProfile.app/Contents/MacOS/MinionHubProfile'));
  assert.equal(opts.env.MINIONHUB_SAMPLES,'30');
  assert.equal(opts.env.MINIONHUB_WARMUP,'45');
  assert.equal(opts.env.MTL_CAPTURE_ENABLED,undefined);
  const {device,csv}=measurement(direct);
  write(output,'success.txt',version);
  write(output,'device.txt',device);
  write(output,'issues.txt','0,0');
  write(output,'frames.csv',csv);
  child.emit('close',0);
}

test('approved GPU profile stores both CSVs outside the project and cleans the disposable build',mac,async t=>{
  const {root,project,run,events}=fixture(t);
  const profileRoot=GPU.reportRoot(root,'office',project);
  let report,copy;
  events.on('launch',event=>{
    if (event.args.includes('-executeMethod')) { copy=event.opts.cwd; mockBuild(event); }
    else mockPass(event,event.output.endsWith('/render'));
  });
  const result=await run(profileArgs,{profileRoot,cardId:'Test-1',onProfile:r=>{report=r;}});
  assert.match(result,/GPUProfile/);
  assert.ok(!fs.existsSync(copy));
  assert.ok(!fs.existsSync(path.join(project,'Assets/MinionHubProfile')));
  const {scenes,reports}=await profileInfo(project,profileRoot);
  assert.deepEqual(scenes,['Assets/Scene.unity']);
  assert.equal(reports[0].cardId,'Test-1');
  assert.equal(reports[0].id,report.id);
  const dir=reportFolder(profileRoot,report.id);
  assert.equal(read(dir,'timing.csv'),measurement().csv);
  assert.equal(read(dir,'render.csv'),measurement(true).csv);
  assert.throws(()=>reportFolder(profileRoot,'../other'));
});

test('manual profiling cancels the active player, prevents duplicate starts and releases the queue',mac,async t=>{
  const {root,project,events,spawn}=fixture(t);
  const store=new Store(path.join(root,'data'),path.join(root,'local'));
  const office=store.state.offices[0];
  store.bind(office.id,project);
  const jobs=new GpuProjects(()=>{});
  let copy;
  events.once('launch',event=>{
    copy=event.opts.cwd;
    events.once('launch',()=>jobs.stop(office.id));
    mockBuild(event);
  });
  const first=jobs.start(store,office,profileArgs,()=>true);
  assert.throws(()=>jobs.start(store,office,profileArgs,()=>true),/запущено/);
  await first;
  assert.equal(spawn.mock.callCount(),2);
  assert.equal(jobs.jobs.size,0);
  assert.ok(!fs.existsSync(copy));
});

test('a Metal trace permits only internal buffer aliases, not links to other files',mac,async t=>{
  const {root}=fixture(t);
  const trace=path.join(root,'Frame.gputrace');
  for (const file of ['metadata','index','capture','buffer']) write(trace,file,file);
  write(trace,'metadata','{"DYCaptureEngine.captured_frames_count":1}');
  fs.symlinkSync('buffer',path.join(trace,'link'));
  const options={...profileArgs,capture:true};
  const good=await GPU.saveProfile(root,passReport(false),passReport(true,{trace}),options);
  assert.ok(good.complete && good.captured);
  assert.equal(read(root,good.id+'/Frame.gputrace/link'),'buffer');
  fs.symlinkSync('../Project/Assets/Scene.unity',path.join(trace,'external'));
  const bad=await GPU.saveProfile(root,passReport(false),passReport(true,{trace}),options);
  assert.ok(!bad.complete && !bad.captured);
  assert.ok(!fs.existsSync(path.join(root,bad.id,'Frame.gputrace')));
});

test('macOS picks the version in the selected files before approval and checks it again after copying', mac, async t => {
  const { root, project, run, events, spawn } = fixture(t);
  const old = 'm_EditorVersion: 6000.3.23f1', next = 'm_EditorVersion: ' + version;
  const scoped = { root: path.join(root, 'workspace'), paths: [{ rel: marker }] };
  write(project, marker, old);
  write(scoped.root, marker, next);
  for (const args of [{ operation: 'Import' }, { operation: 'Import', version }]) {
    events.once('launch', ({ child, opts, output }) => {
      assert.equal(read(opts.cwd, marker), next);
      assert.equal(read(opts.cwd, 'Assets/Scene.unity'), 'source');
      write(output, 'success.txt', version);
      child.emit('close', 0);
    });
    await run(args, { scoped, onApproval(prompt) {
      assert.ok(prompt.includes('6000.3.23f1 → ' + version));
      return true;
    } });
    assert.equal(read(project, marker), old);
  }
  await assert.rejects(run({ operation: 'Import' }, { scoped, onApproval() {
    write(scoped.root, marker, old);
    return true;
  } }), /изменилась версия/);
  fs.unlinkSync(path.join(scoped.root, marker));
  await assert.rejects(run({ operation: 'Import', version }, { scoped }), /ProjectVersion/);
  assert.equal(spawn.mock.callCount(), 2);
});

test('duty approves a validated ProjectCheck for a restricted 3D worker and reports the decision to Admin',mac,async t=>{
  const {root,project,events,spawn}=fixture(t);
  const store=new Store(path.join(root,'data'),path.join(root,'local'));
  const office=store.state.offices[0];
  store.bind(office.id,project);
  const adminId=office.agents.find(a=>a.role==='admin').id;
  const {id}=store.saveTask(office.id,{kind:'3d',title:'Модель',description:'Проверить эффекты',tags:['3D']});
  const task=store.task(office.id,id);
  task.status='To Do';
  const scheduler=new Scheduler({store,bridge:{async run(opts){
    assert.equal(opts.fullAccess,false);
    assert.equal(opts.approvalMode,'auto');
    write(opts.cwd,'deliverables/Assets/Model.fbx','; FBX 7.4.0');
    await opts.onTool('office_unity_check',{operation:'ProjectCheck'});
    await opts.onTool('office_unity_check',{operation:'Import'});
    return {text:JSON.stringify({outcome:'complete',summary:'Готово',files:['deliverables/Assets/Model.fbx']}),images:[]};
  }}});
  t.after(()=>scheduler.stop());
  const configure=actions=>scheduler.duty.configure(office,{enabled:true,adminId,actions});
  configure(['listing','unityChecks']);
  const ready=Promise.withResolvers();
  const original=scheduler.approval.bind(scheduler);
  t.mock.method(scheduler,'approval',(...args)=>{
    const result=original(...args);
    ready.resolve();
    return result;
  });
  events.on('launch',({child,output})=>{
    write(output,'success.txt',version);
    child.emit('close',0);
  });
  const work=scheduler.tick();
  await ready.promise;
  assert.equal(scheduler.approvals.length,1);
  const chat=require('../src/chat-project-tools.cjs').chatProjectTools({store,officeId:office.id,scheduler,admin:true,adminId});
  const overview=async()=>JSON.parse(await chat.call('office_read_card',{cardId:task.cardId}));
  const pending=await overview();
  assert.equal(pending.awaitingPermission,true);
  assert.equal(pending.dutyAdmin.active,true);
  assert.equal(pending.pendingPermissions[0].setting,'Unity ProjectCheck');
  assert.match(pending.pendingPermissions[0].reason,/выключено/);
  assert.match(pending.pendingPermissions[0].detail,/MinionHub.ProjectCheck.Run/);
  assert.ok(JSON.parse(await chat.call('office_find_cards',{})).cards[0].awaitingPermission);
  assert.equal(spawn.mock.callCount(),0);
  configure(['unityProjectCheck','unityChecks']);
  assert.equal(scheduler.approvals.length,0);
  await work;
  assert.equal(spawn.mock.callCount(),2);
  assert.equal(task.status,'Review / Testing',task.blocked);
  const after=await overview();
  assert.equal(after.awaitingPermission,false);
  assert.deepEqual(after.pendingPermissions,[]);
  assert.deepEqual(after.dutyAdmin.decisions.map(d=>d.type),['user','allow','allow']);
  assert.match(after.dutyAdmin.decisions[1].text,/ProjectCheck/);
  assert.match(after.dutyAdmin.decisions[2].text,/Import/);
  assert.equal(office.agents.find(a=>a.id===task.workerId).fullAccess,false);
});

test('duty requires separate GPU permission and never grants capture, migrations or lookalikes',mac,async t=>{
  const {root,project,run,spawn}=fixture(t);
  const store=new Store(path.join(root,'data'),path.join(root,'local'));
  const office=store.state.offices[0];
  store.bind(office.id,project);
  const adminId=office.agents.find(a=>a.role==='admin').id;
  const agent=office.agents[0],task={id:'task',cardId:'Ludus-17',activeAgentId:agent.id};
  const job={office,task,agent,controller:new AbortController(),unityProject:true};
  const scheduler=new Scheduler({store});
  scheduler.duty.configure(office,{enabled:true,adminId,actions:['unityChecks','unityProjectCheck']});
  const onApproval=(detail,request)=>{
    const result=scheduler.approval(job,detail,undefined,undefined,request);
    assert.equal(scheduler.approvals.length,1);
    scheduler.decideApproval(scheduler.approvals[0].id,false);
    return result;
  };
  assert.equal(await onApproval('Unity ProjectCheck'),false);
  assert.equal(await onApproval('Unity ProjectCheck',{command:['Unity','-batchmode'],profile:'office_write'}),false);
  await assert.rejects(run({operation:'GPUProfile'},{onApproval,profileRoot:path.join(root,'profiles')}),{code:'UNITY_DENIED'});
  scheduler.duty.configure(office,{enabled:true,adminId,actions:['unityChecks','unityProjectCheck','unityGPUProfile']});
  await assert.rejects(run({...profileArgs,capture:true},{onApproval,profileRoot:path.join(root,'profiles')}),{code:'UNITY_DENIED'});
  write(project,marker,'m_EditorVersion: 6000.3.23f1');
  await assert.rejects(run({...profileArgs,version},{onApproval,profileRoot:path.join(root,'profiles')}),{code:'UNITY_DENIED'});
  await assert.rejects(run({operation:'ProjectCheck',version},{onApproval}),{code:'UNITY_DENIED'});
  assert.equal(spawn.mock.callCount(),0);
  assert.ok(office.dutyLog.every(row=>row.type==='user'));
});

test('pending GPU approval leaves Unity free, then joins behind the running check', {...mac,timeout:5000}, async t=>{
  const {root,run,events,spawn}=fixture(t);
  const pending=Promise.withResolvers(), decision=Promise.withResolvers(), queued=Promise.withResolvers();
  const controller=new AbortController();
  t.after(()=>controller.abort());
  const gpu=run(profileArgs,{profileRoot:path.join(root,'saved'),signal:controller.signal,
    onApproval(){pending.resolve();return decision.promise;},
    onStart(_,phase){if (phase==='queued') queued.resolve();}
  });
  await pending.promise;
  const launch=once(events,'launch');
  const other=run({operation:'ProjectCheck'},{signal:controller.signal});
  const [event]=await launch;
  assert.ok(event.args.includes('MinionHub.ProjectCheck.Run'));
  decision.resolve(true);
  await queued.promise;
  assert.equal(spawn.mock.callCount(),1);
  controller.abort();
  await Promise.all([assert.rejects(gpu,{name:'AbortError'}),assert.rejects(other,{name:'AbortError'})]);
  assert.equal(spawn.mock.callCount(),1);
});

test('card, duty consultation and Admin see approval before queue, then GPU permission starts both passes', {...mac,timeout:5000}, async t=>{
  const {root,project,events,spawn,run}=fixture(t);
  const store=new Store(path.join(root,'data'),path.join(root,'local'));
  const office=store.state.offices[0];
  store.bind(office.id,project);
  const adminId=office.agents.find(a=>a.role==='admin').id;
  const {id}=store.saveTask(office.id,{kind:'3d',title:'Клео',description:'Проверить модель',tags:['3D']});
  const task=store.task(office.id,id);
  task.status='To Do';
  const notice=Promise.withResolvers(),queued=Promise.withResolvers();
  let tools,consulted;
  const scheduler=new Scheduler({store,bridge:{async run(opts){
    if (opts.dutyAdmin) {
      consulted=JSON.parse(opts.prompt).unityStatus;
      return {text:JSON.stringify({action:'advise',message:'Ожидается разрешение.'})};
    }
    tools=opts;
    opts.onSteerReady(async text=>notice.resolve(text));
    write(opts.cwd,'deliverables/Assets/Model.fbx','; FBX 7.4.0');
    await opts.onTool('office_unity_check',profileArgs);
    assert.equal(JSON.parse(await opts.onTool('office_unity_check',{operation:'Status'})).phase,'idle');
    return {text:JSON.stringify({outcome:'complete',summary:'Готово',files:['deliverables/Assets/Model.fbx']}),images:[]};
  }},onChange(){if (task.progress?.includes('ожидает очереди')) queued.resolve();}});
  t.after(()=>scheduler.stop());
  const configure=extra=>scheduler.duty.configure(office,{enabled:true,adminId,actions:['assist','unityChecks','unityProjectCheck',...extra]});
  configure([]);
  const work=scheduler.tick();
  assert.match(await notice.promise,/GPUProfile.*выключено/);
  const status=async()=>JSON.parse(await tools.onTool('office_unity_check',{operation:'Status'}));
  const pending=await status();
  assert.equal(pending.phase,'approval');
  assert.equal(pending.timeoutMinutes,null);
  assert.equal(pending.setting,'Unity GPUProfile');
  assert.match(pending.reason,/выключено/);
  assert.equal(scheduler.approvals.length,1);
  await assert.rejects(tools.onTool('office_unity_check',{operation:'Status',capture:true}),/только operation/);
  await assert.rejects(tools.onTool('office_unity_check',{operation:'PlayMode'}),/GPUProfile.*подтверждения/);
  await tools.onTool('office_ask_duty_admin',{question:'Почему ожидает GPUProfile?'});
  assert.deepEqual(consulted,pending);
  const chat=require('../src/chat-project-tools.cjs').chatProjectTools({store,officeId:office.id,scheduler,admin:true,adminId});
  assert.deepEqual(JSON.parse(await chat.call('office_read_card',{cardId:task.cardId})).unityStatus,pending);
  assert.equal(spawn.mock.callCount(),0);
  const launch=once(events,'launch');
  const other=run({operation:'Import'});
  const [event]=await launch;
  configure(['unityGPUProfile']);
  await queued.promise;
  assert.equal((await status()).phase,'queued');
  assert.equal(scheduler.approvals.length,0);
  assert.equal(spawn.mock.callCount(),1);
  const build=once(events,'launch');
  write(event.output,'success.txt',version);
  event.child.emit('close',0);
  await other;
  const [editor]=await build;
  assert.equal((await status()).timeoutMinutes,30);
  const first=once(events,'launch');
  mockBuild(editor);
  const [timing]=await first;
  assert.equal((await status()).timeoutMinutes,5);
  const second=once(events,'launch');
  mockPass(timing,false);
  const [render]=await second;
  assert.match((await status()).message,/2\/2/);
  mockPass(render,true);
  await work;
  assert.equal(task.status,'Review / Testing',task.blocked);
  assert.ok(office.dutyLog.some(r=>r.type==='allow' && r.text.includes('GPUProfile')));
  assert.equal(task.comments.filter(c=>c.source==='unity-test' && c.profileId).length,1);
  assert.equal(spawn.mock.callCount(),4);
});

test('cancelled GPU approval cannot start Unity after a late grant', {...mac,timeout:5000}, async t=>{
  const {root,run,spawn}=fixture(t);
  const pending=Promise.withResolvers(), decision=Promise.withResolvers();
  const controller=new AbortController();
  const stages=[];
  const gpu=run(profileArgs,{profileRoot:path.join(root,'saved'),signal:controller.signal,
    onApproval(){pending.resolve();return decision.promise;},
    onStart(_,phase){stages.push(phase);}
  });
  await pending.promise;
  controller.abort();
  await assert.rejects(gpu,{name:'AbortError'});
  decision.resolve(true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(stages,['verify','approval']);
  assert.equal(spawn.mock.callCount(),0);
});
