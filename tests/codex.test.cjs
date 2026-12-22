'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CodexBridge, normalizeWeeklyLimit } = require('../src/codex.cjs');

function harness({ commandGate, monoProvider = () => null, confirmIsolation = true } = {}) {
  const child = new EventEmitter(), events = new EventEmitter(), calls = [], replies = new Map();
  let sequence = 0;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => { child.stdout.end(); child.stderr.end(); };
  const send = message => child.stdout.write(JSON.stringify(message) + '\n');
  child.stdin = new Writable({ write(chunk, _, callback) {
    const message = JSON.parse(chunk);
    calls.push(message);
    if (message.id !== undefined && !message.method) {
      replies.set(message.id, message);
      events.emit('reply/' + message.id, message);
    } else if (message.id !== undefined) {
      const { method, params = {}, id } = message;
      const result = {
        initialize: {}, 'account/read': { account: { type: 'chatgpt', planType: 'plus', email:'artist@example.org' } },
        'account/logout': {},
        'config/read': { config: { mcp_servers: { unrelated: {} } } },
        'thread/start': { thread: { id: 'thread-' + (++sequence) },
          ...(confirmIsolation && params.isolatedDynamicTools && { isolatedDynamicTools: true }) },
        'thread/resume': { thread:{ id:params.threadId },model:params.model,serviceTier:params.serviceTier },
        'turn/start': { turn: { id: 'turn-' + params.threadId } }, 'thread/unsubscribe': { status: 'unsubscribed' },
        'turn/steer': {turnId:params.expectedTurnId},
        'turn/interrupt': {}, 'command/exec/terminate': {}, 'command/exec': { stdout: 'ok', stderr: '', exitCode: 0 }
      }[method];
      assert.ok(result, method);
      queueMicrotask(async () => {
        if (method === 'command/exec' && commandGate) {
          events.emit('executingCommand');
          await commandGate.promise;
        }
        send({ id, result });
        events.emit(method, params);
        if (method === 'turn/interrupt') {
          send({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: params.turnId, status: 'interrupted', items: [] } } });
        }
        if (method === 'thread/unsubscribe') {
          send({ method: 'thread/closed', params: { threadId: params.threadId } });
        }
      });
    }
    callback();
  } });
  const bridge = new CodexBridge({ home: os.tmpdir(), monoProvider, spawnProcess: () => child });
  return { bridge, send, calls, events, stdout: child.stdout,
    reply: async id => replies.get(id) || (await once(events, 'reply/' + id))[0] };
}

const input = { cwd: process.cwd(), prompt: 'Task', model: 'test', writable: true, approvalMode: 'ask' };
function finish(mock, threadId, items) {
  mock.send({ method: 'turn/completed', params: { threadId, turn: { id: 'turn-' + threadId, status: 'completed', items } } });
}

test('native sandbox retries with a new approvalId are handled independently on the same item', async t => {
  const mock = harness();
  t.after(() => mock.bridge.shutdown());
  const started = once(mock.events, 'turn/start');
  const run = mock.bridge.run({ ...input, onApproval: () => assert.fail('native permission escalation') });
  const [{ threadId }] = await started;
  for (const [id, approvalId] of [[901, null], [902, 'retry-id']]) {
    mock.send({ id, method: 'item/commandExecution/requestApproval',
      params: { threadId, turnId: 'turn-' + threadId, itemId: 'command-1', approvalId } });
    assert.deepEqual((await mock.reply(id)).result, { decision: 'decline' });
  }
  finish(mock, threadId, []);
  await run;
});

test('a failed request gives recovery advice and suppresses only identical retries within the turn', async t=>{
  const mock=harness();
  t.after(()=>mock.bridge.shutdown());
  const started=once(mock.events,'turn/start');
  const reads=[];
  const run=mock.bridge.run({...input,
    dynamicTools:[{name:'office_read_project',description:'Read',inputSchema:{type:'object'}}],
    onFailure:(tool,error,code)=>require('../src/card-control.cjs').toolFailure(tool,error,code).hint,
    onTool:(tool,args)=>{
      reads.push(args.path);
      if (args.path==='missing') throw Object.assign(new Error('missing'),{code:'ENOENT'});
      return 'ok';
    }});
  const [{threadId}]=await started;
  const read=async(id,path)=>{
    mock.send({id,method:'item/tool/call',params:{threadId,tool:'office_read_project',arguments:{path}}});
    return (await mock.reply(id)).result;
  };
  const failure=await read(601,'missing');
  assert.equal(failure.success,false);
  assert.match(failure.contentItems[0].text,/office_list_project/);
  assert.match((await read(602,'missing')).contentItems.at(-1).text,/Не повторяйте/);
  assert.match((await read(603,'missing')).contentItems[0].text,/Измените параметры/);
  assert.equal((await read(604,'available')).success,true);
  assert.match((await read(605,'missing')).contentItems[0].text,/office_list_project/);
  assert.deepEqual(reads,['missing','missing','available','missing']);
  assert.ok(!mock.calls.some(c=>c.method==='turn/interrupt'));
  finish(mock,threadId,[{type:'agentMessage',text:'Done'}]);
  assert.equal((await run).text,'Done');
});

test('a failed image tool does not discard a card report delivered through another tool',async t=>{
  const mock=harness();
  t.after(()=>mock.bridge.shutdown());
  const started=once(mock.events,'turn/start');
  const issues=[];
  const work=mock.bridge.run({...input,outputSchema:{properties:{outcome:{type:'string'}}},onFailure:tool=>issues.push(tool)});
  const [{threadId}]=await started;
  const text=JSON.stringify({outcome:'complete',summary:'Rendered SVG',files:['result.svg']});
  finish(mock,threadId,[{id:'img',type:'imageGeneration',status:'failed'},{id:'answer',type:'agentMessage',phase:'final_answer',text}]);
  assert.equal((await work).text,text);
  assert.deepEqual(issues,['imageGeneration']);
});

test('live guidance targets only the active turn and expires on completion',async t=>{
  const mock=harness();
  t.after(()=>mock.bridge.shutdown());
  const ready=Promise.withResolvers();
  const work=mock.bridge.run({...input,onSteerReady:ready.resolve});
  const steer=await ready.promise;
  await steer('Используй PNG');
  const threadId=mock.calls.find(call=>call.method==='turn/start').params.threadId;
  assert.deepEqual(mock.calls.find(call=>call.method==='turn/steer').params,{
    threadId,expectedTurnId:'turn-'+threadId,input:[{type:'text',text:'Используй PNG'}]
  });
  finish(mock,threadId,[{type:'agentMessage',text:'Done'}]);
  await work;
  await assert.rejects(steer('another'),/завершён/);
});

test('plain diagnostics and malformed frames do not interrupt an active Codex turn', async t => {
  const mock = harness();
  t.after(() => mock.bridge.shutdown());
  const started = once(mock.events, 'turn/start');
  const work = mock.bridge.run(input);
  const [{threadId}] = await started;
  mock.stdout.write('Process diagnostic on stdout\r\n\r\n{"method":broken}\n');
  finish(mock, threadId, [{type:'agentMessage', text:'Done'}]);
  assert.equal((await work).text, 'Done');
});

test('account logout is sent to the configured Codex connection', async t => {
  const mock=harness();
  t.after(()=>mock.bridge.shutdown());
  await mock.bridge.logout();
  assert.ok(mock.calls.some(call=>call.method==='account/logout'));
});

test('fresh runs route tool requests and final outputs to the owning card', async t => {
  const mock = harness();
  t.after(() => mock.bridge.shutdown());
  assert.deepEqual(await mock.bridge.account(), { signedIn: true, plan: 'plus', authMode: 'chatgpt', email:'artist@example.org' });
  const peer = { name: 'ask_peer', description: 'Ask peer', inputSchema: { type: 'object' } };
  const firstStarted = once(mock.events, 'turn/start');
  const first = mock.bridge.run({ ...input, dynamicTools: [peer], onTool: async () => 'peer reply' });
  const [{ threadId: a }] = await firstStarted;
  const secondStarted = once(mock.events, 'turn/start');
  const second = mock.bridge.run(input);
  const [{ threadId: b }] = await secondStarted;
  assert.notEqual(a, b);
  const starts = mock.calls.filter(c => c.method === 'thread/start');
  assert.ok(starts.every(c => c.params.ephemeral && c.params.config.mcp_servers.unrelated.enabled === false));
  assert.equal(starts[1].params.config.features.shell_tool, false);
  assert.equal(starts[1].params.permissions, 'office_write');
  assert.match(starts[1].params.developerInstructions, /grants write access/);
  for (const [id, threadId] of [[77, a], [78, b]]) {
    mock.send({ id, method: 'item/tool/call', params: { threadId, tool: 'ask_peer', arguments: {} } });
  }
  assert.equal((await mock.reply(77)).result.contentItems[0].text, 'peer reply');
  assert.equal((await mock.reply(78)).result.success, false);
  finish(mock, b, [{ id: 'x', type: 'agentMessage', text: 'B' }]);
  finish(mock, a, [{ id: 'y', type: 'agentMessage', text: 'A' }, { id: 'img', type: 'imageGeneration', status: 'completed', result: 'aGVsbG8=' }]);
  assert.deepEqual(await second, { text: 'B', images: [] });
  assert.equal((await first).images[0].base64, 'aGVsbG8=');
});

test('exact argv waits for one-time user approval before command/exec', async t => {
  const mock = harness();
  t.after(() => mock.bridge.shutdown());
  const pending = Promise.withResolvers(), visible = Promise.withResolvers();
  const started = once(mock.events, 'turn/start');
  const run = mock.bridge.run({ ...input, onApproval: detail => { visible.resolve(detail); return pending.promise; } });
  const [{ threadId }] = await started;
  const command = ['cmd.exe', '/d', '/c', 'echo hello world'];
  mock.send({ id: 44, method: 'item/tool/call', params: { threadId, tool: 'office_command', arguments: { command } } });
  assert.ok((await visible.promise).includes(JSON.stringify(command)));
  assert.equal(mock.calls.some(m => m.method === 'command/exec'), false);
  pending.resolve(true);
  assert.equal((await mock.reply(44)).result.success, true);
  const execution = mock.calls.find(c => c.method === 'command/exec').params;
  assert.deepEqual(execution.command, command);
  assert.equal(execution.permissionProfile, 'office_write');
  assert.equal('outputBytesCap' in execution, false);
  finish(mock, threadId, []);
  await run;
});

test('a desktop step needs evidence from the same run and a reason before capture', async t => {
  const { computerTool } = require('../src/computer-use.cjs');
  for (const approvalMode of ['auto','ask']) {
    const mock = harness();
    t.after(() => mock.bridge.shutdown());
    const captures = [];
    let allow = false;
    const started = once(mock.events, 'turn/start');
    const run = mock.bridge.run({ ...input, fullAccess:true, approvalMode, dynamicTools:[computerTool],
      onApproval:() => allow, onTool:(_, args) => { captures.push(args.action); return 'ok'; } });
    const [{ threadId }] = await started;
    let id = 100;
    async function call(tool, args) {
      mock.send({ id:++id, method:'item/tool/call', params:{ threadId, tool, arguments:args } });
      return (await mock.reply(id)).result.success;
    }
    const probe = 'command -v gws';
    const shot = { action:'screenshot', backgroundCheck:probe, fallbackReason:'Клиент недоступен. Для этого шага нужен экран.' };
    assert.equal(await call(computerTool.name, shot), false);
    if (approvalMode === 'auto') {
      const item = { type:'commandExecution', command:probe, status:'completed', exitCode:1 };
      mock.send({method:'item/completed', params:{threadId:'other', item}});
      mock.send({method:'item/started', params:{threadId, item}});
      assert.equal(await call(computerTool.name, shot), false);
      mock.send({method:'item/completed', params:{threadId, item}});
    } else {
      const args = {command:['/bin/sh','-c',probe]};
      assert.equal(await call('office_command', args), false);
      assert.equal(await call(computerTool.name, shot), false);
      allow = true;
      assert.equal(await call('office_command', args), true);
    }
    assert.equal(await call(computerTool.name, {...shot, backgroundCheck:'firebase --version'}), false);
    assert.equal(await call(computerTool.name, {...shot, fallbackReason:''}), false);
    assert.equal(await call(computerTool.name, {...shot, action:'click'}), false);
    assert.deepEqual(captures, []);
    assert.equal(await call(computerTool.name, shot), true);
    assert.equal(await call(computerTool.name, {action:'click'}), true);
    assert.equal(await call(computerTool.name, {action:'release'}), true);
    assert.equal(await call(computerTool.name, shot), false);
    assert.deepEqual(captures, ['screenshot','click','release']);
    finish(mock,threadId,[]);
    await run;
  }
});

test('full access uses the host profile for native and approved commands', async t => {
  for (const approvalMode of ['ask', 'auto']) {
    const mock = harness();
    t.after(() => mock.bridge.shutdown());
    let approvals = 0;
    const started = once(mock.events, 'turn/start');
    const run = mock.bridge.run({ ...input, fullAccess: true, unityProject: true, approvalMode,
      onApproval: () => { approvals++; return true; } });
    const [{ threadId }] = await started;
    const start = mock.calls.find(c => c.method === 'thread/start').params;
    assert.equal(start.permissions, ':danger-full-access');
    assert.equal(start.config.features.shell_tool, approvalMode === 'auto');
    if (approvalMode === 'ask') {
      mock.send({ id: 45, method: 'item/tool/call', params: { threadId, tool: 'office_command', arguments: { command: ['Unity.exe', '-version'] } } });
      assert.equal((await mock.reply(45)).result.success, true);
      assert.equal(approvals, 1);
      assert.equal(mock.calls.find(c => c.method === 'command/exec').params.permissionProfile, start.permissions);
    }
    finish(mock, threadId, []);
    await run;
  }
});

const packagedCodex = process.env.MINION_HUB_TEST_CODEX ||
  path.join(__dirname, '../dist/MinionHub-win-x64/resources/codex/bin/codex.exe');

test('Windows restricted agents route commands through the office shell', async t => {
  const mock = harness();
  t.after(() => mock.bridge.shutdown());
  const started = once(mock.events, 'turn/start');
  const run = mock.bridge.run({ ...input, approvalMode: 'auto' });
  const [{ threadId }] = await started;
  const options = mock.calls.find(c => c.method === 'thread/start').params;
  assert.equal(options.config.features.shell_tool, process.platform!=='win32');
  assert.equal(Boolean(options.dynamicTools?.some(t => t.name === 'office_command')),process.platform==='win32');
  finish(mock, threadId, []);
  await run;
});

test('Unity office routes commands through the workspace and blocks licensing collisions in both approval modes', async t => {
  for (const approvalMode of ['auto', 'ask']) {
    const mock = harness();
    t.after(() => mock.bridge.shutdown());
    const approvals = [];
    const started = once(mock.events, 'turn/start');
    const run = mock.bridge.run({ ...input, unityProject: true, writable: false, approvalMode,
      onApproval: detail => { approvals.push(detail); return true; } });
    const [{ threadId }] = await started;
    const options = mock.calls.find(c => c.method === 'thread/start').params;
    assert.equal(options.config.features.shell_tool, false);
    assert.ok(options.dynamicTools.some(t => t.name === 'office_command'));
    assert.match(options.developerInstructions, /office_unity_tests/);
    assert.match(options.developerInstructions, /office_unity_check/);
    let id = 500;
    async function invoke(command) {
      mock.send({ id: ++id, method: 'item/tool/call', params: { threadId, tool: 'office_command', arguments: { command } } });
      return (await mock.reply(id)).result;
    }
    const ps = script => ['powershell.exe', '-NoProfile', '-Command', script];
    const unity = 'C:\\Program Files\\Unity\\Hub\\Editor\\6000.3.23f1\\Editor\\Unity.exe';
    for (const command of [
      [unity, '-batchmode'], ['Unity.Licensing.Client.exe', '--namedPipe', 'test'],
      ['/Applications/Unity/Hub/Editor/6000.3.30f1/Unity.app/Contents/MacOS/Unity', '-batchmode'],
      ['/bin/zsh', '-lc', 'exec "/Applications/Unity.app/Contents/MacOS/Unity" -projectPath .'],
      ['/usr/bin/open', '-a', 'Unity'], ['env', 'Unity.Licensing.Client'],
      ['dotnet', 'exec', 'C:\\Tools\\Unity.Licensing.Client.dll'],
      ps("& 'C:\\Program Files\\Unity\\Hub\\Editor\\6000.3.23f1\\Editor\\Unity.exe' -batchmode"),
      ps('Start-Process -FilePath $editor -ArgumentList $args -NoNewWindow -Wait'),
      ps("$path = 'C:\\Tools\\Unity.exe'; $p = Start-Process -FilePath $path -PassThru"),
      ps('& $env:UNITY_EDITOR_PATH -runTests'), ['cmd.exe', '/c', 'start "" "C:\\Tools\\Unity.exe" -batchmode'],
      ['pwsh', '-EncodedCommand', Buffer.from('Start-Process Unity.exe', 'utf16le').toString('base64')]
    ]) {
      const reply = await invoke(command);
      assert.equal(reply.success, false, JSON.stringify(command));
      assert.match(reply.contentItems[0].text, /office_unity_tests/);
    }
    assert.equal(approvals.length, 0);
    assert.equal(mock.calls.filter(c => c.method === 'command/exec').length, 0);
    for (const command of [
      ps("Get-Item 'C:\\Tools\\Unity.exe'"), ps("rg -F 'Start-Process Unity.exe' Assets"),
      ps("$editor = 'C:\\Tools\\Unity.exe'; Test-Path $editor"), ['dotnet', 'build', 'UnityEngine.sln'],
      ['dotnet', 'test', 'Tests.csproj'], ['rg', '-F', 'Unity.Licensing.Client.dll', 'Packages'],
      ps("Start-Process -FilePath 'dotnet' -ArgumentList 'build' -Wait")
    ]) assert.equal((await invoke(command)).success, true, JSON.stringify(command));
    const calls = mock.calls.filter(c => c.method === 'command/exec');
    assert.ok(calls.every(c => c.params.permissionProfile === 'office_read'));
    assert.equal(approvals.length, approvalMode === 'ask' ? calls.length : 0);
    finish(mock, threadId, []);
    await run;
  }
});

test('a Unity subagent inherits mediated shell access and cannot run the host test tool', async t => {
  const mock = harness();
  t.after(() => mock.bridge.shutdown());
  const started = once(mock.events, 'turn/start');
  const tool = { name: 'office_unity_tests', description: 'Run Unity tests', inputSchema: { type: 'object' } };
  const run = mock.bridge.run({ ...input, unityProject: true, approvalMode: 'auto', allowSubagents: true, subagentModel: 'child',
    dynamicTools: [tool], onTool: () => 'host result' });
  const [{ threadId }] = await started;
  const childStarted = once(mock.events, 'turn/start');
  mock.send({ id: 490, method: 'item/tool/call', params: { threadId, tool: 'delegate_subtask', arguments: { title: 'Inspect', task: 'Read source' } } });
  const [{ threadId: child }] = await childStarted;
  const [parentOptions, childOptions] = mock.calls.filter(c => c.method === 'thread/start').map(c => c.params);
  assert.ok(parentOptions.dynamicTools.some(t => t.name === 'office_unity_tests'));
  assert.deepEqual(childOptions.dynamicTools.map(t => t.name), ['office_command']);
  assert.equal(childOptions.config.features.shell_tool, false);
  mock.send({ id: 491, method: 'item/tool/call', params: { threadId: child, tool: 'office_unity_tests', arguments: {} } });
  assert.equal((await mock.reply(491)).result.success, false);
  mock.send({ id: 492, method: 'item/tool/call', params: { threadId: child, tool: 'office_command', arguments: { command: ['Unity.exe'] } } });
  assert.match((await mock.reply(492)).result.contentItems[0].text, /office_unity_tests/);
  mock.send({ id: 493, method: 'item/tool/call', params: { threadId, tool: 'office_unity_tests', arguments: {} } });
  assert.equal((await mock.reply(493)).result.contentItems[0].text, 'host result');
  finish(mock, child, [{ id: 'child', type: 'agentMessage', text: 'reviewed source' }]);
  await mock.reply(490);
  finish(mock, threadId, []);
  await run;
});

test('real Windows sandbox runs an approved command and returns its output', {
  skip: process.platform !== 'win32' || !fs.existsSync(packagedCodex)
    ? 'Requires the packaged Windows Codex or MINION_HUB_TEST_CODEX' : false,
  timeout: 30_000
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'minion-approved-command-'));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd);
  const bridge = new CodexBridge({ binary: packagedCodex, home: path.join(root, 'auth') });
  try {
    const connection = await bridge.connect();
    const job = { threadId: 'test-card', cwd, commands: new Map(), writable: true, approvalMode: 'ask' };
    connection.jobs.set(job.threadId, job);
    try {
      const command = ['cmd.exe', '/d', '/c', 'echo MINION_APPROVED_OK'];
      const operation = { threadId: job.threadId, tool: 'office_command', arguments: { command } };
      job.onApproval = async detail => {
        assert.equal(detail, cwd + '\n' + JSON.stringify(command));
        return true;
      };
      const result = await connection.serverRequest('item/tool/call', operation, job);
      assert.equal(result.success, true, result.contentItems[0].text);
      assert.equal(JSON.parse(result.contentItems[0].text).stdout.trim(), 'MINION_APPROVED_OK');
      const edit = ['cmd.exe', '/d', '/c', 'echo approved>accepted.txt'];
      job.onApproval = async detail => detail === cwd + '\n' + JSON.stringify(edit);
      const write = await connection.serverRequest('item/tool/call', { ...operation, arguments: { command: edit } }, job);
      assert.equal(write.success, true, write.contentItems[0].text);
      assert.equal(fs.readFileSync(path.join(cwd, 'accepted.txt'), 'utf8').trim(), 'approved');
    } finally { connection.jobs.delete(job.threadId); }
  } finally {
    bridge.shutdown();
    const resolved = fs.realpathSync(root);
    if (path.dirname(resolved) === fs.realpathSync(os.tmpdir()) && path.basename(resolved).startsWith('minion-approved-command-')) {
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    }
  }
});

test('stopping a card waiting for approval prevents a late command from running', async t => {
  const mock = harness();
  t.after(() => mock.bridge.shutdown());
  const approval = Promise.withResolvers(), controller = new AbortController();
  const started = once(mock.events, 'turn/start');
  const run = mock.bridge.run({ ...input, signal: controller.signal, onApproval: () => approval.promise });
  const [{ threadId }] = await started;
  mock.send({ id: 42, method: 'item/tool/call', params: { threadId, tool: 'office_command', arguments: { command: ['whoami'] } } });
  controller.abort();
  await assert.rejects(run, /остановлено/);
  approval.resolve(true);
  assert.equal((await mock.reply(42)).result.success, false);
  assert.equal(mock.calls.some(c => c.method === 'command/exec'), false);
  assert.ok(mock.calls.some(c => c.method === 'turn/interrupt'));
});

test('an interrupted card retains its workspace until an in-flight approved command exits', async t => {
  const commandGate = Promise.withResolvers();
  const mock = harness({ commandGate });
  t.after(() => mock.bridge.shutdown());
  const controller = new AbortController();
  const started = once(mock.events, 'turn/start');
  const run = mock.bridge.run({ ...input, signal: controller.signal, onApproval: async () => true });
  const [{ threadId }] = await started;
  const executing = once(mock.events, 'executingCommand');
  mock.send({ id: 43, method: 'item/tool/call', params: { threadId, tool: 'office_command', arguments: { command: ['test'] } } });
  await executing;
  const interrupted = once(mock.events, 'turn/interrupt');
  controller.abort();
  await interrupted;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(mock.calls.some(c => c.method === 'thread/unsubscribe'), false);
  commandGate.resolve();
  await assert.rejects(run, /остановлено/);
  assert.ok(mock.calls.some(c => c.method === 'thread/unsubscribe'));
});

test('exposes quota failure code even when service message is generic', async t => {
  const mock = harness();
  t.after(() => mock.bridge.shutdown());
  const started = once(mock.events, 'turn/start');
  const run = mock.bridge.run(input);
  const [{ threadId }] = await started;
  mock.send({ method: 'turn/completed', params: { threadId, turn: { status: 'failed', error: { message: 'Quota exhausted', codexErrorInfo: 'usageLimitExceeded' } } } });
  await assert.rejects(run, { code: 'RATE_LIMIT' });
});

test('weekly allowance follows the general Codex window duration, independently of position', async t => {
  const weekly = { usedPercent: 37, resetsAt: 1800000000, windowDurationMins: 10080 };
  const short = { usedPercent: 98, resetsAt: 1700000000, windowDurationMins: 300 };
  const expected = { remainingPercent: 63, resetsAt: new Date(1800000000 * 1000).toISOString() };
  assert.deepEqual(normalizeWeeklyLimit({ rateLimits: { primary: weekly, secondary: short } }), expected);
  assert.deepEqual(normalizeWeeklyLimit({ rateLimits: { primary: short }, rateLimitsByLimitId: { codex: { secondary: weekly } } }), expected);
  assert.equal(normalizeWeeklyLimit({ rateLimits: { limitId: 'image', primary: weekly }, rateLimitsByLimitId: { image: { primary: weekly } } }), null);
  assert.equal(normalizeWeeklyLimit({ rateLimits: { primary: short, secondary: null } }), null);
  assert.deepEqual(normalizeWeeklyLimit({ rateLimits: { primary: { ...weekly, usedPercent: 100, resetsAt: null } } }), { remainingPercent: 0, resetsAt: null });
  const mock = harness();
  t.after(() => mock.bridge.shutdown());
  const update = Promise.withResolvers();
  mock.bridge.onRateLimits = raw => update.resolve(normalizeWeeklyLimit(raw));
  await mock.bridge.connect();
  mock.send({ method: 'account/rateLimits/updated', params: { rateLimits: { primary: weekly } } });
  assert.deepEqual(await update.promise, expected);
});

test('delegation uses a new scoped read-only thread and returns its actual result and images', async t => {
  const mock = harness();
  t.after(() => mock.bridge.shutdown());
  const actors = [], rootEvents = [], approvals = [];
  const start = once(mock.events, 'turn/start');
  const tools = ['ask_office_agent', 'office_read_project'].map(name => ({ name, description: name, inputSchema: { type: 'object' } }));
  const run = mock.bridge.run({ ...input, prompt: 'Card with assigned skill Research', allowSubagents: true, subagentModel: 'selected-child',
    images: [path.resolve('attachment.png')], dynamicTools: tools, projectToolNames: ['office_read_project'], onTool: () => 'project file content',
    onParticipant: p => actors.push(p), onEvent: e => rootEvents.push(e),
    onApproval: (detail, id) => { approvals.push(id); return false; } });
  const [{ threadId: root }] = await start;
  const childStarted = once(mock.events, 'turn/start');
  mock.send({ id: 57, method: 'item/tool/call', params: { threadId: root, tool: 'delegate_subtask', arguments: {
    task: 'Verify assumptions', title: 'Проверка данных', model: 'ignored', cwd: 'ignored' } } });
  const [childTurn] = await childStarted;
  const child = childTurn.threadId;
  const specs = mock.calls.filter(c => c.method === 'thread/start').map(c => c.params);
  assert.notEqual(root, child);
  assert.ok(specs[0].dynamicTools.some(t => t.name === 'delegate_subtask'));
  assert.equal(specs[1].model, 'selected-child');
  assert.equal(specs[1].allowProviderModelFallback, false);
  assert.equal(specs[1].permissions, 'office_read');
  assert.equal(specs[1].config.features.shell_tool, false);
  assert.equal(specs[1].cwd, input.cwd);
  assert.equal(specs[1].ephemeral, true);
  assert.deepEqual(specs[1].dynamicTools.map(t => t.name), ['office_read_project', 'office_command']);
  assert.match(childTurn.input[0].text, /assigned skill Research/);
  assert.equal(childTurn.input[1].path, path.resolve('attachment.png'));
  const childActor = actors.find(p => p.threadId === child);
  assert.equal(childActor.parentId, root);
  assert.equal(childActor.model, 'selected-child');
  mock.send({ method: 'item/started', params: { threadId: child, item: { type: 'commandExecution',
    command: 'type internal-secret-argument', commandActions: [{ type: 'read', path: path.join(input.cwd, 'spec.md') }] } } });
  const progress = actors.at(-1);
  assert.equal(progress.id, childActor.id);
  assert.equal(progress.action, 'read');
  assert.match(progress.activity, /spec\.md/);
  assert.doesNotMatch(progress.activity, /internal-secret/);
  assert.equal(rootEvents.length, 0);
  mock.send({ id: 58, method: 'item/tool/call', params: { threadId: child, tool: 'office_command', arguments: { command: ['echo', 'ok'] } } });
  assert.equal((await mock.reply(58)).result.success, false);
  assert.deepEqual(approvals, [childActor.id]);
  mock.send({ id: 59, method: 'item/tool/call', params: { threadId: child, tool: 'delegate_subtask', arguments: { title: 'ignored', task: 'ignored' } } });
  assert.equal((await mock.reply(59)).result.success, false);
  finish(mock, child, [{ id: 'msg-child', type: 'agentMessage', text: 'Identified two checks.' },
    { id: 'image-child', type: 'imageGeneration', result: 'aGVsbG8=', status: 'completed' }]);
  assert.match((await mock.reply(57)).result.contentItems[0].text, /two checks/);
  finish(mock, root, [{ id: 'msg-root', type: 'agentMessage', text: 'Checked' }]);
  const result = await run;
  assert.equal(result.images.length, 1);
  assert.equal(result.text, 'Checked');
  assert.ok(actors.some(p => p.id === childActor.id && p.status === 'done'));
  assert.ok(actors.some(p => p.id === root && p.status === 'done'));
});

test('cancelling a parent interrupts each child and waits for cleanup', async t => {
  const mock = harness();
  t.after(() => mock.bridge.shutdown());
  const controller = new AbortController(), actors = [];
  const started = once(mock.events, 'turn/start');
  const run = mock.bridge.run({ ...input, signal: controller.signal, allowSubagents: true, subagentModel: 'child', onParticipant: p => actors.push(p) });
  const [{ threadId: root }] = await started;
  const ids = [];
  for (let n = 0; n < 3; n++) {
    const childStart = once(mock.events, 'turn/start');
    mock.send({ id: 100 + n, method: 'item/tool/call', params: { threadId: root, tool: 'delegate_subtask', arguments: { title: 'Review', task: 'Inspect' } } });
    ids.push((await childStart)[0].threadId);
  }
  mock.send({ id: 103, method: 'item/tool/call', params: { threadId: root, tool: 'delegate_subtask', arguments: { title: 'Fourth', task: 'Extra' } } });
  assert.equal((await mock.reply(103)).result.success, false);
  controller.abort();
  await assert.rejects(run, /остановлено/);
  const interrupted = mock.calls.filter(c => c.method === 'turn/interrupt').map(c => c.params.threadId);
  assert.deepEqual(new Set(interrupted), new Set([root, ...ids]));
  assert.ok(ids.every(id => actors.some(p => p.threadId === id && p.status === 'cancelled')));
  assert.equal(mock.calls.filter(c => c.method === 'thread/unsubscribe').length, 4);
});

test('Windows restricted commands reject browser launches before spawning and retain ordinary reads', {skip:process.platform!=='win32'}, async t=>{
  const mock=harness(); t.after(()=>mock.bridge.shutdown());
  const started=once(mock.events,'turn/start');
  const run=mock.bridge.run({...input,approvalMode:'auto'});
  const [{threadId}]=await started;
  let id=800;
  for(const command of [
    ['msedge.exe','--headless'],['chrome.exe','--headless'],
    ['powershell.exe','-Command', "& 'C:/Program Files/Google/Chrome/Application/chrome.exe' --headless"],
    ['powershell.exe','-Command', "$browser='C:/Tools/msedge.exe'; & $browser --headless"],
    ['powershell.exe','-Command','Start-Process -FilePath chrome.exe -ArgumentList --headless']
  ]) {
    mock.send({id:++id,method:'item/tool/call',params:{threadId,tool:'office_command',arguments:{command}}});
    const reply=(await mock.reply(id)).result;
    assert.equal(reply.success,false);
    assert.match(reply.contentItems[0].text,/office_render_image/);
  }
  assert.equal(mock.calls.filter(c=>c.method==='command/exec').length,0);
  mock.send({id:++id,method:'item/tool/call',params:{threadId,tool:'office_command',arguments:{command:['powershell.exe','-Command','Get-Command msedge,chrome']}}});
  assert.equal((await mock.reply(id)).result.success,true);
  assert.equal(mock.calls.filter(c=>c.method==='command/exec').length,1);
  finish(mock,threadId,[]);await run;
})

test('writable card can use the supplied SVG renderer without running a browser command',async t=>{
  const mock=harness();t.after(()=>mock.bridge.shutdown());
  mock.bridge.renderImage=async(cwd,args)=>{assert.equal(cwd,path.resolve(input.cwd));assert.equal(args.source,'input.svg');return {file:'result.png'}};
  const started=once(mock.events,'turn/start');
  const run=mock.bridge.run({...input,approvalMode:'auto'});
  const [{threadId}]=await started;
  assert.ok(mock.calls.find(c=>c.method==='thread/start').params.dynamicTools.some(t=>t.name==='office_render_image'));
  mock.send({id:850,method:'item/tool/call',params:{threadId,tool:'office_render_image',arguments:{source:'input.svg',output:'result.png',width:128,height:128}}});
  assert.equal((await mock.reply(850)).result.success,true);
  assert.equal(mock.calls.filter(c=>c.method==='command/exec').length,0);
  finish(mock,threadId,[]);await run;
})

test('video inspection uses the built-in frame extractor and rejects a WinRT thumbnail helper',async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'minion-video-tool-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const root=path.join(temp,'linked-workspace');
  const workspace=path.join(temp,'workspace');
  fs.mkdirSync(workspace);
  fs.symlinkSync(workspace,root,process.platform==='win32'?'junction':'dir');
  fs.mkdirSync(path.join(root,'.review'));
  fs.writeFileSync(path.join(root,'.review','Grab.exe'),'test placeholder');
  fs.writeFileSync(path.join(root,'.review','Grab.cs'),'using Windows.Media.Editing; class Grab { void Run() { var x = new MediaComposition(); x.GetThumbnailAsync(); } }');
  const mock=harness();t.after(()=>mock.bridge.shutdown());
  mock.bridge.extractVideo=async(cwd,args)=>{
    assert.equal(cwd,path.resolve(root));assert.equal(args.source,'clip.mp4');
    return {duration:100,frames:[{time:2,file:path.join(root,'frames','02.png')}]};
  };
  const started=once(mock.events,'turn/start');
  const run=mock.bridge.run({...input,cwd:root,approvalMode:'ask',onApproval:()=>true});
  const [{threadId}]=await started;
  const spec=mock.calls.find(c=>c.method==='thread/start').params;
  assert.ok(spec.dynamicTools.some(tool=>tool.name==='office_extract_video_frames'));
  mock.send({id:860,method:'item/tool/call',params:{threadId,tool:'office_command',
    arguments:{command:['powershell.exe','-Command','& .review/Grab.exe clip.mp4']}}});
  assert.equal((await mock.reply(860)).result.success,false);
  assert.equal(mock.calls.filter(call=>call.method==='command/exec').length,0);
  const payload='A'.repeat(96000);
  const startedAt=performance.now();
  // Large positional arguments must not stall the main process or hide later helpers.
  mock.send({id:862,method:'item/tool/call',params:{threadId,tool:'office_command',
    arguments:{command:['/bin/zsh','-c','printf "%s" "$1" | /usr/bin/base64 -D','frame',payload]}}});
  assert.equal((await mock.reply(862)).result.success,true);
  assert.ok(performance.now()-startedAt<1000,'long command blocked the event loop');
  mock.send({id:863,method:'item/tool/call',params:{threadId,tool:'office_command',
    arguments:{command:['powershell.exe','-Command',payload+'; & ".review/Grab.exe" clip.mp4']}}});
  assert.equal((await mock.reply(863)).result.success,false);
  assert.equal(mock.calls.filter(call=>call.method==='command/exec').length,1);
  mock.send({id:861,method:'item/tool/call',params:{threadId,tool:'office_extract_video_frames',
    arguments:{source:'clip.mp4',outputDirectory:'frames',times:[2]}}});
  assert.equal((await mock.reply(861)).result.success,true);
  finish(mock,threadId,[]);await run;
});

test('Mono.Cecil inspection uses the agent approval and permission profile, including for reviewers', async t=>{
  const dir=path.resolve('native tools');
  const tools={dir,runtime:'Unity',mono:path.join(dir,'mono'),inspect:path.join(dir,'monodis')};
  const mock=harness({monoProvider:()=>tools});
  t.after(()=>mock.bridge.shutdown());
  let approved=false, prompt;
  const started=once(mock.events,'turn/start');
  const run=mock.bridge.run({...input,writable:false,onApproval:detail=>{prompt=detail;return approved;}});
  const [{threadId}]=await started;
  const spec=mock.calls.find(c=>c.method==='thread/start').params;
  assert.ok(spec.dynamicTools.some(t=>t.name==='office_inspect_assembly'));
  assert.match(spec.developerInstructions,/Mono.Cecil/);
  const call=async (id,tool,args)=>{
    mock.send({id,method:'item/tool/call',params:{threadId,tool,arguments:args}});
    return (await mock.reply(id)).result;
  };
  const args={file:'Folder with spaces/Editor.dll',mode:'method',filter:'A::B',offset:80};
  assert.equal((await call(90,'office_inspect_assembly',args)).success,false);
  assert.match(prompt,/Editor.dll/);
  assert.equal(mock.calls.some(c=>c.method==='command/exec'),false);
  approved=true;
  assert.equal((await call(91,'office_inspect_assembly',args)).success,true);
  const lastCommand=()=>mock.calls.findLast(c=>c.method==='command/exec').params;
  assert.deepEqual(lastCommand().command,[tools.inspect,'--method','--filter=A::B','--offset=80','--limit=80',path.resolve(args.file)]);
  assert.equal(lastCommand().permissionProfile,'office_read');
  await call(92,'office_command',{command:['/Unity/bin/monodis','--fields','A.dll']});
  assert.deepEqual(lastCommand().command,[tools.inspect,'--fields','A.dll']);
  assert.equal((await call(93,'office_inspect_assembly',{...args,mode:'--bad'})).success,false);
  assert.equal(mock.calls.filter(c=>c.method==='command/exec').length,2);
  finish(mock,threadId,[{type:'agentMessage',text:'Done'}]);
  await run;
});

test('assembly inspection is unavailable in chat and when no native runtime is installed',async t=>{
  for(const chatOnly of [true,false]) {
    const mock=harness({monoProvider:()=>({dir:path.resolve('native'),runtime:chatOnly?'Unity':undefined})});
    t.after(()=>mock.bridge.shutdown());
    const started=once(mock.events,'turn/start');
    const run=mock.bridge.run({...input,approvalMode:'auto',chatOnly});
    const [{threadId}]=await started;
    const spec=mock.calls.find(c=>c.method==='thread/start').params;
    assert.ok(!spec.dynamicTools?.some(t=>t.name==='office_inspect_assembly'));
    mock.send({id:94,method:'item/tool/call',params:{threadId,tool:'office_inspect_assembly',arguments:{file:'a.dll',mode:'fields'}}});
    assert.equal((await mock.reply(94)).result.success,false);
    assert.equal(mock.calls.some(c=>c.method==='command/exec'),false);
    finish(mock,threadId,[{type:'agentMessage',text:'Done'}]);
    await run;
  }
});

test('a durable card resumes by id with current permissions and tier, without reopening past turns',async t=>{
  const session={opened(id,details){this.threadId=id;this.details=details;}};
  for (const resume of [false,true]) {
    const mock=harness();
    t.after(()=>mock.bridge.shutdown());
    const started=once(mock.events,'turn/start');
    const savedId=session.threadId;
    const run=mock.bridge.run({...input,writable:!resume,effort:'high',serviceTier:'priority',session});
    const [turn]=await started;
    const method=resume?'thread/resume':'thread/start';
    const params=mock.calls.find(c=>c.method===method).params;
    assert.equal(params.isolatedDynamicTools,undefined);
    assert.equal(params.permissions,resume?'office_read':'office_write');
    assert.equal(params.config.features.plugins,false);
    assert.equal(params.config.features.multi_agent,false);
    assert.equal(params.config.features.shell_tool,false);
    assert.equal(params.serviceTier,'priority');
    assert.equal(turn.serviceTier,'priority');
    assert.equal(turn.effort,'high');
    assert.equal(turn.threadId,session.threadId);
    assert.equal(session.details.resumed,resume);
    if(resume){
      assert.equal(params.threadId,savedId);
      assert.equal(params.excludeTurns,true);
      assert.ok(!mock.calls.some(c=>c.method==='thread/start'));
    }else assert.equal(params.ephemeral,false);
    finish(mock,turn.threadId,[{type:'agentMessage',text:'answer'}]);
    assert.equal((await run).text,'answer');
    assert.ok(!mock.calls.some(c=>c.method==='thread/compact/start'));
  }
});

for (const mode of ['branchPlanning','mergeResolution']) test(mode+' has no tools even when command approval or delegation is configured', async t => {
  const mock = harness();
  t.after(() => mock.bridge.shutdown());
  const started = once(mock.events, 'turn/start');
  const run = mock.bridge.run({ ...input, [mode]:true, allowSubagents: true, subagentModel: 'child',
    dynamicTools: [{ name: 'office_read_git' }], onTool: () => assert.fail('unexpected branch tool') });
  const [{ threadId }] = await started;
  const start = mock.calls.find(c => c.method === 'thread/start').params;
  assert.equal(start.isolatedDynamicTools, true);
  assert.equal(start.ephemeral, true);
  assert.deepEqual(start.environments, []);
  assert.equal(start.permissions, 'office_read');
  assert.equal(start.dynamicTools, undefined);
  assert.match(start.developerInstructions,mode==='branchPlanning'?/branch operation/:/three-way merge/);
  mock.send({ id: 920, method: 'item/tool/call', params: { threadId, tool: 'office_command', arguments: { command: ['pwd'] } } });
  assert.equal((await mock.reply(920)).result.success, false);
  assert.ok(!mock.calls.some(c => c.method === 'command/exec'));
  finish(mock, threadId, []);
  await run;
});

test('only the correction pass of an admin chat isolates the supplied tools and keeps attachments and schema', async t => {
  const mock = harness();
  t.after(() => mock.bridge.shutdown());
  const outputSchema = { type: 'object', properties: { cards: { type: 'array' } } };
  const images = [path.resolve('example.png')];
  const calls = [];
  for (const repair of [false, true]) {
    const started = once(mock.events, 'turn/start');
    const run = mock.bridge.run({ cwd: input.cwd, prompt: 'batch', images, outputSchema, chatOnly: true, adminChat: true,
      adminPlanRepair: repair, dynamicTools: [{ name: 'office_read_card', inputSchema: { type: 'object' } }],
      onTool: name => { calls.push(name); return 'details'; } });
    const [turn] = await started;
    const start = mock.calls.findLast(c => c.method === 'thread/start').params;
    assert.equal(start.isolatedDynamicTools, repair ? true : undefined);
    assert.match(start.developerInstructions,/create up to 100 cards in one user request/);
    assert.match(start.developerInstructions,/supersedes any lower creation limit/);
    assert.match(start.developerInstructions,/office_replan_cards.*перепланируй.*manually held cards/);
    assert.match(start.developerInstructions,/сними ручную блокировку.*resume=true.*requireAcceptance/);
    assert.doesNotMatch(start.developerInstructions,/resuming that card by number/);
    assert.deepEqual(start.dynamicTools.map(tool => tool.name), ['office_read_card']);
    assert.deepEqual(turn.outputSchema, outputSchema);
    assert.deepEqual(turn.input[1], { type: 'localImage', path: images[0] });
    if (repair) {
      assert.match(start.developerInstructions, /correcting the rejected batch/);
      for (const [id, tool] of [[930, 'office_manage_card'], [931, 'office_read_card']]) {
        mock.send({ id, method: 'item/tool/call', params: { threadId: turn.threadId, tool, arguments: {} } });
        assert.equal((await mock.reply(id)).result.success, id === 931);
      }
    }
    finish(mock, turn.threadId, []);
    await run;
  }
  assert.deepEqual(calls, ['office_read_card']);
});

test('an older server cannot receive an isolated prompt without confirming isolation', async t => {
  const mock = harness({ confirmIsolation: false });
  t.after(() => mock.bridge.shutdown());
  await assert.rejects(mock.bridge.run({ cwd: input.cwd, prompt: 'private evidence', chatOnly: true, dutyAdmin: true }),
    /не подтвердил изоляцию/);
  assert.equal(mock.calls.filter(c => c.method === 'thread/start').length, 1);
  assert.equal(mock.calls.filter(c => c.method === 'thread/unsubscribe').length, 1);
  assert.ok(!mock.calls.some(c => c.method === 'turn/start'));
  assert.ok(!JSON.stringify(mock.calls).includes('private evidence'));
});

test('duty consultations cannot execute commands and context overflow preserves the gateway error type', async t=>{
  const mock=harness();
  t.after(()=>mock.bridge.shutdown());
  const started=once(mock.events,'turn/start');
  const run=mock.bridge.run({cwd:input.cwd,prompt:'question',chatOnly:true,dutyAdmin:true,writable:false});
  const [{threadId}]=await started;
  const settings=mock.calls.find(c=>c.method==='thread/start').params;
  assert.equal(settings.isolatedDynamicTools,true);
  assert.ok(settings.baseInstructions.trim());
  assert.match(settings.developerInstructions,/technical blocker/);
  assert.equal(settings.permissions,'office_read');
  assert.equal(settings.config.features.shell_tool,false);
  assert.equal(settings.dynamicTools,undefined);
  mock.send({id:42,method:'item/tool/call',params:{threadId,tool:'office_command',arguments:{command:['pwd']}}});
  assert.equal((await mock.reply(42)).result.success,false);
  assert.ok(!mock.calls.some(m=>m.method==='command/exec'));
  mock.send({method:'turn/completed',params:{threadId,turn:{status:'failed',error:{message:'too long',codexErrorInfo:'contextWindowExceeded'}}}});
  await assert.rejects(run,{code:'CONTEXT_WINDOW_EXCEEDED'});
});

test('Tripo-only modelling isolates Codex from shell, remote MCPs, delegation and implicit generators',async t=>{
  const mock=harness();
  t.after(()=>mock.bridge.shutdown());
  const started=once(mock.events,'turn/start');
  const run=mock.bridge.run({...input,tripoOnly:true,fullAccess:true,writable:true,allowSubagents:true,subagentModel:'child',
    dynamicTools:[{name:'office_tripo_studio',inputSchema:{type:'object'}}],onTool:async name=>{
      assert.equal(name,'office_tripo_studio');
      return 'Studio';
    }});
  const [{threadId}]=await started;
  const start=mock.calls.find(c=>c.method==='thread/start').params;
  assert.equal(start.isolatedDynamicTools,true);
  assert.equal(start.permissions,'office_read');
  assert.equal(start.config.features.shell_tool,false);
  assert.equal(start.config.mcp_servers.unrelated.enabled,false);
  assert.deepEqual(start.dynamicTools.map(t=>t.name),['office_tripo_studio']);
  let id=960;
  for(const name of ['office_command','office_tripo','delegate_subtask','office_computer','office_tripo_studio']) {
    mock.send({id,method:'item/tool/call',params:{threadId,tool:name,arguments:{}}});
    assert.equal((await mock.reply(id++)).result.success,name==='office_tripo_studio');
  }
  finish(mock,threadId,[]);
  await run;
});

for(const unityOnly of [true,false]) test('Tripo post-processing limits shell access to Blender-enabled profiles · '+unityOnly,async t=>{
  const mock=harness();
  t.after(()=>mock.bridge.shutdown());
  const started=once(mock.events,'turn/start');
  const run=mock.bridge.run({...input,tripoPost:true,tripoUnityOnly:unityOnly,unityProject:true,writable:!unityOnly,
    dynamicTools:[{name:'office_unity_check',inputSchema:{type:'object'}}],onTool:async ()=>'OK'});
  const [{threadId}]=await started;
  const start=mock.calls.find(c=>c.method==='thread/start').params;
  assert.equal(!!start.isolatedDynamicTools,unityOnly);
  assert.equal(start.permissions,unityOnly?'office_read':'office_write');
  assert.equal(start.config.features.image_generation,false);
  assert.equal(start.config.features.shell_tool,false);
  assert.equal(start.dynamicTools.some(t=>t.name==='office_command'),!unityOnly);
  assert.equal(start.dynamicTools.some(t=>t.name==='office_unity_check'),true);
  assert.match(start.developerInstructions,/Tripo models/);
  finish(mock,threadId,[]);
  await run;
});
