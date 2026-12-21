const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const { snapshot, spawnUnity } = require('./unity-runner.cjs');
const { addAbortListener } = require('node:events');

const unityTestTool = {
  name: 'office_unity_tests',
  description: 'Run Unity Test Framework with audio output muted in a disposable copy of the bound Windows project using the matching installed desktop Editor. Call the tool directly. The office applies the agent’s approval setting. Use one fixture/test name or one assembly for a focused run. No shell commands.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['platform'], properties: {
    platform: { type: 'string', enum: ['EditMode', 'PlayMode'] },
    testFilter: { type: 'string', description: 'One positive test name, fixture or namespace.' },
    assembly: { type: 'string', description: 'One test assembly name, instead of testFilter.' }
  } }
};
function editorVersion(project) {
  if (!project || !path.isAbsolute(project)) return '';
  try {
    if (!fs.statSync(path.join(project, 'Assets')).isDirectory()) return '';
  } catch { return ''; }
  return readVersionMarker(project);
}
function readVersionMarker(project) {
  if (!project || !path.isAbsolute(project)) return '';
  const file = path.join(project, 'ProjectSettings', 'ProjectVersion.txt');
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 8192) return '';
    if (path.relative(path.join(fs.realpathSync.native(project), 'ProjectSettings', 'ProjectVersion.txt'), fs.realpathSync.native(file))) return '';
    return /^\s*m_EditorVersion:[ \t]*(\d{1,4}\.\d{1,3}\.\d{1,4}[abfp]\d{1,4}(?:c\d{1,3})?)[ \t]*\r?$/m.exec(fs.readFileSync(file, 'utf8'))?.[1] || '';
  } catch { return ''; }
}
function isUnityProject(project) { return !!editorVersion(project); }

function installedEditor(version) {
  const defaultRoot = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Unity', 'Hub', 'Editor', version);
  let folder = defaultRoot;
  if (!fs.existsSync(path.join(folder, 'Editor', 'Unity.exe'))) {
    try {
      const key = 'HKLM\\SOFTWARE\\Unity Technologies\\Installer\\Unity ' + version;
      const reg = path.join(process.env.SystemRoot, 'System32', 'reg.exe');
      const value = cp.execFileSync(reg, ['query', key, '/v', 'Location x64', '/reg:64'],
        { encoding: 'utf8', windowsHide: true, timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] });
      folder = /^\s*Location x64\s+REG_SZ\s+(.+?)\s*$/mi.exec(value)?.[1] || defaultRoot;
    } catch { /* The version may not be installed. */ }
  }
  const binary = path.join(folder, 'Editor', 'Unity.exe');
  if (path.isAbsolute(folder) && fs.statSync(binary, { throwIfNoEntry: false })?.isFile()) return fs.realpathSync.native(binary);
  throw new Error('Для проекта требуется установленный редактор Unity ' + version + '.');
}
function editorStamp(binary) {
  const stat = fs.statSync(binary, { bigint: true });
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}
async function verifyEditor(binary, version, project, signal) {
  const relative = path.relative(project, binary);
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
    throw new Error('Исполняемый файл редактора должен находиться вне папки проекта.');
  }
  const stamp = editorStamp(binary);
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const readVersion = '$ErrorActionPreference="Stop"; $f=[Diagnostics.FileVersionInfo]::GetVersionInfo($env:MINION_UNITY_EDITOR); @($f.CompanyName,$f.ProductName,$f.ProductVersion) | ConvertTo-Json -Compress';
  const output = await new Promise((resolve, reject) => {
    cp.execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', readVersion], {
      windowsHide: true, signal, timeout: 10000, encoding: 'utf8', env: { ...process.env, MINION_UNITY_EDITOR: binary }
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
  let info;
  try { info = JSON.parse(output); } catch { /* Invalid or missing Windows version information. */ }
  if (!Array.isArray(info) || !/^Unity Technologies\b/i.test(info[0]) || !/^Unity(?: Editor)?$/i.test(info[1]) ||
      (info[2] !== version && !String(info[2]).startsWith(version + '_')) || editorStamp(binary) !== stamp) {
    throw new Error('Windows не подтвердил установленный редактор Unity версии ' + version + '.');
  }
  return stamp;
}
function validateScope(args) {
  if (!args || !['EditMode', 'PlayMode'].includes(args.platform) ||
      Object.keys(args).some(k => !['platform', 'testFilter', 'assembly'].includes(k))) throw new Error('Укажите EditMode или PlayMode.');
  if (Object.hasOwn(args, 'testFilter') && Object.hasOwn(args, 'assembly')) throw new Error('Выберите один тест или одну сборку тестов.');
  for (const key of ['testFilter', 'assembly']) if (Object.hasOwn(args, key)) {
    if (typeof args[key] !== 'string' || args[key].length > 256 || !/^[\p{L}\p{N}_][\p{L}\p{N}._+-]*$/u.test(args[key]))
      throw new Error('Укажите одно имя теста, класса или сборки, без параметров запуска.');
  }
}
function checkProjectLock(project) {
  // Unity holds Temp/UnityLockfile with exclusive sharing on Windows. A file
  // left behind by a crashed Editor can be opened without touching its data.
  try { fs.closeSync(fs.openSync(path.join(project, 'Temp', 'UnityLockfile'), 'r+')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Папка проекта занята редактором Unity или недоступна. Закройте редактор этого проекта перед запуском тестов.');
  }
}
function unityError(code, message) { return Object.assign(new Error(message), { code }); }
const licenseError = () => unityError('UNITY_LICENSE', 'Проверка остановлена: клиент лицензирования Unity недоступен. Откройте Unity Hub под своей учётной записью, проверьте лицензию и доступность редактора.');

function readChunk(file, offset, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const data = Buffer.alloc(bytes);
    const length = fs.readSync(fd, data, 0, bytes, offset);
    return data.toString('utf8', 0, length);
  } finally { fs.closeSync(fd); }
}
function readReport(file, exitCode) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error('Unity завершился без XML-отчёта тестов. Код выхода: ' + exitCode + '.');
  const head = readChunk(file, 0, Math.min(stat.size, 16384));
  const root = /^\s*(?:<\?xml[^?]*\?>\s*)?<(test-run|test-suite)\b([^>]+)>/.exec(head);
  const tail = readChunk(file, Math.max(0, stat.size - 2048), Math.min(stat.size, 2048)).trimEnd();
  if (!root || !tail.endsWith('</' + root[1] + '>')) throw new Error('Unity вернул неполный XML-отчёт тестов.');
  const fields = Object.fromEntries(Array.from(root[2].matchAll(/\s([\w-]+)="([^"]*)"/g), m => [m[1], m[2]]));
  const counts = ['total', 'passed', 'failed', 'skipped', 'inconclusive'].map(key => /^\d+$/.test(fields[key]) ? Number(fields[key]) : NaN);
  const [total, passed, failed, skipped, inconclusive] = counts;
  if (!counts.every(Number.isSafeInteger) || total !== passed + failed + skipped + inconclusive) throw new Error('Unity вернул некорректные счётчики тестов.');
  const summary = 'Всего ' + total + ', успешно ' + passed + ', с ошибками ' + failed + ', пропущено ' + skipped + ', без заключения ' + inconclusive + '.';
  if (!total || passed + failed === 0) throw new Error('Тесты не выполнены. ' + summary);
  if (exitCode !== 0 || failed || inconclusive || fields.result !== 'Passed') throw new Error('Проверка Unity не прошла. ' + summary + ' Код выхода: ' + exitCode + '.');
  return 'Проверка Unity пройдена. ' + summary;
}
function execute(binary, project, args, signal, temp) {
  const log = path.join(temp, 'editor.log'), report = path.join(temp, 'results.xml');
  const argv = ['-batchmode', '-projectPath', project, '-runTests', '-testPlatform', args.platform,
    '-logFile', log, '-testResults', report];
  if (args.testFilter) argv.push('-testFilter', args.testFilter);
  if (args.assembly) argv.push('-assemblyNames', args.assembly);
  return new Promise((resolve, reject) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:SystemRoot|SystemDrive|windir|ComSpec|PATH|PATHEXT|TEMP|TMP|USERNAME|USERDOMAIN|USERPROFILE|HOME|APPDATA|LOCALAPPDATA|ProgramData|ProgramFiles(?:\(x86\))?|ProgramW6432|CommonProgramFiles(?:\(x86\))?|CommonProgramW6432|PUBLIC|COMPUTERNAME|HOMEDRIVE|HOMEPATH|PROCESSOR_\w+|NUMBER_OF_PROCESSORS|UPM_(?:GLOBAL_CONFIG_FILE|USER_CONFIG_FILE|CACHE_ROOT))$/i.test(key)));
    // UPM resolves its machine-wide upmconfig.toml through ALLUSERSPROFILE.
    const commonProfile = process.env.ALLUSERSPROFILE || process.env.ProgramData;
    if (commonProfile) env.ALLUSERSPROFILE = commonProfile;
    const child = spawnUnity(binary, argv, { cwd: project, env, windowsHide: true, shell: false, stdio: 'ignore' });
    let stopReason, offset = 0, recent = '', refused = false, collision = false, disposed = false;
    let packageFailure = false, compilerError = '';
    function stop(reason) {
      if (stopReason) return;
      stopReason = reason;
      child.kill();
    }
    function checkLog() {
      try {
        const size = fs.statSync(log, { throwIfNoEntry: false })?.size;
        if (!size || size === offset) return;
        const start = Math.max(0, Math.min(offset, size), size - 131072);
        recent = (recent.slice(-1024) + readChunk(log, start, size - start));
        offset = size;
        packageFailure ||= /failed to resolve packages|error occurred while resolving packages|no packages loaded due to errors/i.test(recent);
        compilerError ||= /\berror (CS\d{4})\b/i.exec(recent)?.[1] || '';
        // A refused first connection can be followed by a successful client
        // launch. Require the actual collision/exception or a terminal timeout.
        refused ||= /\[Licensing::[^\]]+\][^\r\n]*connection to channel[^\r\n]*refused/i.test(recent);
        collision ||= /Failed to acquire global mutex Unity-LicenseClient|Another instance of Unity\.Licensing\.Client is already running/i.test(recent);
        disposed ||= /Unhandled exception\. System\.ObjectDisposedException/i.test(recent);
        if ((refused && collision && disposed) || /\[Licensing::[^\]]+\][^\r\n]*(?:licensing initialization failed|timed-out[^\r\n]*(?:licensing|channel))/i.test(recent)) stop(licenseError());
        else if (/another Unity instance is running|already open in another Unity/i.test(recent))
          stop(new Error('Этот проект уже открыт в Unity. Закройте редактор проекта перед запуском тестов.'));
      } catch { /* The editor may not yet have opened its log for reading. */ }
    }
    const poll = setInterval(checkLog, 300);
    const deadline = setTimeout(() => stop(new Error('Проверка Unity остановлена по истечении 30 минут.')), 30 * 60_000);
    const listener = signal && addAbortListener(signal, () => stop(signal.reason));
    child.once('error', error => { stopReason ??= error; });
    child.once('close', code => {
      clearInterval(poll); clearTimeout(deadline); listener?.[Symbol.dispose]();
      checkLog();
      if (stopReason) { reject(stopReason); return; }
      try { resolve(readReport(report, code)); }
      catch (error) {
        if (packageFailure) error.message += ' Unity Package Manager сообщил об ошибке загрузки зависимостей.';
        if (compilerError) error.message += ' Ошибка компиляции ' + compilerError + '.';
        reject(error);
      }
    });
  });
}
// Different offices may share a project and the same per-user licensing client.
let queue = Promise.resolve();
async function runUnityTests({ project, args, signal, approvalMode, onApproval, onStart, excluded, deliverables }) {
  signal?.throwIfAborted();
  validateScope(args);
  args = { ...args };
  const version = editorVersion(project);
  if (!version || process.platform !== 'win32') throw new Error('Нужна привязанная папка проекта Unity в Windows.');
  const root = fs.realpathSync.native(project);
  const binary = installedEditor(version);
  checkProjectLock(root);
  const stamp = await verifyEditor(binary, version, root, signal);
  signal?.throwIfAborted();
  if (approvalMode !== 'auto') {
    const scope = args.testFilter || args.assembly || 'все тесты';
    const prompt = ['Запустить тесты Unity под вашей учётной записью Windows?', 'Редактор: ' + binary,
      'Проект: ' + root, 'Проверка: ' + args.platform + ' · ' + scope,
      'Редактор откроет временную копию без звука и выполнит код проекта с правами текущего пользователя.'].join('\n');
    const request = {kind:'unity',operation:args.platform,version,versionChanged:false};
    if (typeof onApproval !== 'function' || await waitForSignal(Promise.resolve(onApproval(prompt,request)), signal) !== true) {
      signal?.throwIfAborted();
      throw unityError('UNITY_DENIED', 'Пользователь не разрешил запуск тестов Unity.');
    }
  }
  signal?.throwIfAborted();
  let started = false;
  const run = queue.then(async () => {
    signal?.throwIfAborted();
    started = true;
    if (fs.realpathSync.native(project) !== root || editorVersion(root) !== version) throw new Error('Перед запуском изменилась папка или версия проекта Unity.');
    if (fs.realpathSync.native(binary) !== binary || editorStamp(binary) !== stamp) throw new Error('Перед запуском изменился файл редактора Unity.');
    checkProjectLock(root);
    onStart?.();
    const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'MinionHub-Unity-'));
    try {
      const copy = path.join(dir, 'Project');
      await snapshot({ project: root, excluded, signal, deliverables }, copy);
      signal?.throwIfAborted();
      if (editorVersion(copy) !== version || editorVersion(root) !== version)
        throw new Error('Перед запуском изменилась версия проекта Unity.');
      if (editorStamp(binary) !== stamp) throw new Error('Перед запуском изменился файл редактора Unity.');
      return await execute(binary, copy, args, signal, dir);
    } finally { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  });
  queue = run.catch(() => {});
  // A cancelled card waiting behind another office can return immediately. Its
  // queued slot checks its own signal before touching the workspace or editor.
  return waitForSignal(run, signal, () => !started);
}

async function waitForSignal(work, signal, canLeave = () => true) {
  if (!signal) return work;
  let listener;
  const aborted = new Promise((_, reject) => {
    listener = addAbortListener(signal, () => { if (canLeave()) reject(signal.reason); });
  });
  try { return await Promise.race([work, aborted]); }
  finally { listener[Symbol.dispose](); }
}

module.exports = { editorVersion, readVersionMarker, isUnityProject, unityTestTool, runUnityTests, validateScope, readReport, editorStamp, waitForSignal };
