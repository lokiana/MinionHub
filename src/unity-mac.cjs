'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { editorVersion, readVersionMarker, unityTestTool, validateScope, readReport, editorStamp, waitForSignal } = require('./unity.cjs');

const GPU = require('./gpu-report.cjs');
const versionPattern = /^\d{1,4}\.\d{1,3}\.\d{1,4}[abfp]\d{1,4}(?:c\d{1,3})?$/;
const operations = ['Import', 'EditMode', 'PlayMode', 'Graphics', 'GPUProfile', 'ProjectCheck'];
const unityMacTool = {
  name: 'office_unity_check',
  description: 'Run one macOS Unity check using the office approval settings on a fresh disposable copy including current card changes. Import checks compilation. Graphics renders the scene main camera or a built-in Metal probe and returns a PNG and metrics. GPUProfile builds a macOS Metal Development Player and runs two passes for GPU/CPU timing, memory, rendering and instancing counters. The default is the first enabled scene. Use capture for an optional local Xcode Metal trace. ProjectCheck calls only MinionHub.ProjectCheck.Run in trusted project Editor code. It must write Application.unityVersion to success.txt under MINIONHUB_OUTPUT on success, optionally metrics.csv (16 KiB) and preview.png (4 MiB), then call EditorApplication.Exit(0). MINIONHUB_SCENE supplies the optional scene. No shell or custom arguments.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['operation'], properties: {
    operation: { type: 'string', enum: operations },
    version: { type: 'string', description: 'Defaults to ProjectVersion.txt. Specify an installed version only for an intended migration of the copy.' },
    scene: { type: 'string', description: 'Optional Assets/...unity path for Graphics, GPUProfile or ProjectCheck.' },
    warmup: { type:'integer', minimum:30, maximum:1800, description:'GPUProfile only. Warm-up frames per pass, default 90.' },
    samples: { type:'integer', minimum:30, maximum:1200, description:'GPUProfile only. Measured frames per pass, default 180.' },
    resolution: { type:'string', enum:['1280x720','1920x1080','2560x1440'], description:'GPUProfile only, default 1920x1080.' },
    capture: { type:'boolean', description:'GPUProfile only. Save an additional local .gputrace for Xcode, macOS 14+.' },
    testFilter: unityTestTool.inputSchema.properties.testFilter,
    assembly: unityTestTool.inputSchema.properties.assembly
  } }
};

function validate(args) {
  if (!args || !operations.includes(args.operation) ||
      Object.keys(args).some(k => !Object.hasOwn(unityMacTool.inputSchema.properties, k)))
    throw new Error('Выберите одну из разрешённых проверок Unity.');
  const { operation, scene, version, ...filters } = args;
  if ('version' in args && (typeof version !== 'string' || !versionPattern.test(version)))
    throw new Error('Неверная версия Unity.');
  if ('scene' in args && (!['Graphics', 'GPUProfile', 'ProjectCheck'].includes(operation) ||
      typeof scene !== 'string' || scene.length > 512 || !scene.startsWith('Assets/') || !scene.endsWith('.unity') ||
      /[\\:\x00-\x1f]/.test(scene) || scene.split('/').some(s => !s || s === '.' || s === '..')))
    throw new Error('Укажите путь к сцене Assets/….unity для графической или проектной проверки.');
  if (operation==='GPUProfile') {
    if (Object.keys(filters).some(k=>!['warmup','samples','resolution','capture'].includes(k)) ||
        ('capture' in filters && typeof filters.capture!=='boolean') ||
        ('resolution' in filters && !unityMacTool.inputSchema.properties.resolution.enum.includes(filters.resolution)))
      throw new Error('Недопустимые параметры профилирования.');
    for (const k of ['warmup','samples']) {
      const {minimum,maximum}=unityMacTool.inputSchema.properties[k];
      if (k in filters && (!Number.isInteger(filters[k]) || filters[k]<minimum || filters[k]>maximum))
        throw new Error('Недопустимое количество кадров: '+k);
    }
    return;
  }
  if (operation === 'EditMode' || operation === 'PlayMode') validateScope({ platform: operation, ...filters });
  else if (Object.keys(filters).length) throw new Error('Фильтры доступны только для EditMode и PlayMode.');
}

async function resolveEditor(version, signal) {
  const root = process.env.MINION_HUB_UNITY_EDITORS || '/Applications/Unity/Hub/Editor';
  if (!path.isAbsolute(root)) throw new Error('Укажите абсолютный путь к папке редакторов Unity.');
  const contents = path.join(root, version, 'Unity.app/Contents');
  const binary = path.join(contents, 'MacOS/Unity');
  if (!fs.statSync(binary, { throwIfNoEntry: false })?.isFile()) {
    const available = (await fsp.readdir(root).catch(() => [])).filter(v => versionPattern.test(v));
    throw new Error('Unity ' + version + ' не найдена в ' + root + '. Установлены: ' + (available.join(', ') || 'нет') + '.');
  }
  const stamp = editorStamp(binary);
  const exec = (file, argv, options) => new Promise((resolve, reject) => {
    cp.execFile(file, argv, options, (err, stdout) => err ? reject(err) : resolve(stdout));
  });
  const opts = { signal, timeout: 90000, env: { PATH: '/usr/bin:/bin' } };
  const plist = path.join(contents, 'Info.plist');
  const stdout = await exec('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist], opts);
  if (stdout.trim().split(/\s+/).at(-1) !== version) throw new Error('Версия установленного редактора Unity не совпадает.');
  try {
    await exec('/usr/bin/codesign', ['--verify', '-R=anchor apple generic and certificate leaf[subject.OU] = "9QW8UQUTAA" and identifier "com.unity3d.UnityEditor5.x"', binary], opts);
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error('macOS не подтвердила подпись Unity Technologies у редактора ' + version + '.', { cause: error });
  }
  return { binary, stamp };
}

function inside(root, file) {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

// Copy-on-write on APFS. Never hard-link writable files to a checkout.
// Direct code and branch FX already live in project. Scoped code replaces
// entire selected paths (including deletions). Art deliveries merge by path.
async function snapshot({ project, scoped, deliverables, excluded = [], signal }, dest) {
  const skip = new Set(['.git', '.hg', '.svn', 'library', 'temp', 'logs', 'obj', 'usersettings', '.vs', '.idea']);
  const sources = ['Assets', 'Packages', 'ProjectSettings'];
  const selected = scoped?.paths.map(p => path.join(scoped.root, p.rel));
  const replaced = scoped?.paths.map(p => path.join(project, p.rel));
  async function copy(root, from, overlay) {
    signal?.throwIfAborted();
    const rel = path.relative(root, from);
    if (!inside(root, from) || (!overlay && excluded.some(dir => inside(dir, from))) || inside(dest, from)) return;
    if (path.basename(from).toLowerCase() === '.git' || (!rel.includes(path.sep) && skip.has(rel.toLowerCase()))) return;
    if (overlay === 'scoped' && !selected.some(p => inside(p, from) || inside(from, p))) return;
    if (!overlay && replaced?.some(p => inside(p, from))) return;
    const stat = await fsp.lstat(from);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) || await fsp.realpath(from) !== from)
      throw new Error('Для проверки Unity нужны обычные файлы без ссылок: ' + rel);
    const to = path.join(dest, rel);
    if (stat.isDirectory()) {
      await fsp.mkdir(to, { recursive: true });
      for (const name of await fsp.readdir(from)) await copy(root, path.join(from, name), overlay);
    } else {
      await fsp.copyFile(from, to, fs.constants.COPYFILE_FICLONE);
      if (!(stat.mode & 0o200)) await fsp.chmod(to, (stat.mode & 0o777) | 0o600);
    }
  }
  await fsp.mkdir(dest);
  for (const name of await fsp.readdir(project)) await copy(project, path.join(project, name));
  const extra = scoped?.root || deliverables;
  if (extra) {
    if (await fsp.realpath(extra) !== extra) throw new Error('Изменилась рабочая папка карточки Unity.');
    for (const name of await fsp.readdir(extra)) {
      if (scoped || sources.includes(name)) await copy(extra, path.join(extra, name), scoped ? 'scoped' : 'art');
    }
  }
  const manifest = path.join(dest, 'Packages/manifest.json');
  if (fs.existsSync(manifest)) {
    const { dependencies } = JSON.parse((await fsp.readFile(manifest, 'utf8')).replace(/^\uFEFF/, ''));
    for (const value of Object.values(dependencies || {})) {
      if (/^file:/i.test(value) && !inside(dest, path.resolve(dest, 'Packages', decodeURIComponent(value.slice(5)))))
        throw new Error('Локальный пакет за пределами копии Unity. Перенесите его внутрь проекта.');
    }
  }
}

function launch(binary, argv, project, output, scene, signal, player, profileId) {
  const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', MINIONHUB_OUTPUT: output, MINIONHUB_SCENE: scene || '' };
  if (profileId) env.MINIONHUB_PROFILE_ID=profileId;
  if (player) {
    env.MINIONHUB_WARMUP=String(player.warmup);
    env.MINIONHUB_SAMPLES=String(player.samples);
    if (player.capture) env.MINIONHUB_CAPTURE=env.MTL_CAPTURE_ENABLED='1';
  }
  for (const key of ['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL', 'UPM_GLOBAL_CONFIG_FILE', 'UPM_USER_CONFIG_FILE', 'UPM_CACHE_ROOT']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = cp.spawn(binary, argv, { cwd: project, env, stdio: 'ignore', shell: false });
    let reason, force;
    function stop(error) {
      if (reason) return;
      reason = error;
      child.kill();
      force = setTimeout(() => child.kill('SIGKILL'), 8000);
    }
    const abort = () => stop(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const minutes=player?5:30;
    const timeout = setTimeout(() => stop(new Error('Проверка Unity превысила '+minutes+' мин.')), minutes * 60000);
    child.once('error', err => { reason ??= err; });
    child.once('close', code => {
      clearTimeout(timeout);
      clearTimeout(force);
      signal?.removeEventListener('abort', abort);
      if (reason) reject(reason);
      else resolve(code);
    });
  });
}

function artifact(dir, name, limit, tail = false) {
  const file = path.join(dir, name);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync.native(file) !== file || (!tail && stat.size > limit))
    throw new Error('Недопустимый или слишком большой отчёт Unity: ' + name);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const buffer = Buffer.alloc(Math.min(limit, stat.size));
    fs.readSync(fd, buffer, 0, buffer.length, stat.size - buffer.length);
    return buffer;
  } finally { fs.closeSync(fd); }
}

function diagnostics(output, code) {
  const log = artifact(output, 'editor.log', 512 * 1024, true)?.toString() || '';
  if (code !== 0 && /licensing initialization failed|no valid Unity Editor license|timed-out.*(?:licensing|channel)|failed to connect to LicenseClient/i.test(log))
    throw Object.assign(new Error('Unity не получила лицензию. Проверьте вход и лицензию в Unity Hub.'), { code: 'UNITY_LICENSE' });
  if (/failed to resolve packages|error occurred while resolving packages|failed to start the Unity Package Manager|listen EPERM.*Unity-Upm/i.test(log))
    throw new Error('Не удалось запустить Unity Package Manager или загрузить пакеты проекта.');
  const lines = log.split(/\r?\n/).filter(line =>
    /\berror CS\d+|shader error in|exception:|aborting batchmode|executeMethod .*failed|Scripts have compiler errors|\[MinionHub\]/i.test(line) &&
    !/token|license|serial|authorization|bearer|password|secret|cookie|@|:\/\//i.test(line));
  return [...new Set(lines)].slice(0, 5).map(line => line.slice(0, 350)).join('\n');
}

async function installProfiler(copy,capture) {
  const dir=path.join(copy,'Assets','MinionHubProfile');
  await fsp.mkdir(dir);
  await fsp.mkdir(path.join(dir,'Editor'));
  await fsp.writeFile(path.join(dir,'MinionHub.Profile.asmdef'),JSON.stringify({name:'MinionHub.Profile'}));
  await fsp.writeFile(path.join(dir,'Editor/MinionHub.Profile.Editor.asmdef'),
    JSON.stringify({name:'MinionHub.Profile.Editor',includePlatforms:['Editor']}));
  await fsp.copyFile(path.join(__dirname,'ProfileSampler.cs'),path.join(dir,'ProfileSampler.cs'));
  await fsp.copyFile(path.join(__dirname,'ProfileBuild.cs'),path.join(dir,'Editor/ProfileBuild.cs'));
  if (capture) {
    const name='libMinionHubCapture.dylib';
    const native=path.join(__dirname,name);
    await fsp.mkdir(path.join(dir,'Plugins'));
    await fsp.copyFile(fs.existsSync(native)?native:path.resolve(__dirname,'../dist/native',name),path.join(dir,'Plugins',name));
  }
}

async function runPlayers(output,config,{signal,onStart,profileRoot,onProfile}) {
  const binary=path.join(output,'MinionHubProfile.app/Contents/MacOS/MinionHubProfile');
  const [width,height]=config.resolution.split('x');
  async function pass(direct) {
    signal?.throwIfAborted();
    const name=direct?'render':'timing';
    const dir=path.join(output,name);
    await fsp.mkdir(dir);
    const argv=['-force-metal','-screen-fullscreen','0','-screen-width',width,'-screen-height',height,
      '-logFile',path.join(dir,'player.log')];
    if (direct) argv.push('-force-gfx-direct');
    const capture=direct && config.capture;
    const stat=await fsp.lstat(binary);
    if (!stat.isFile() || stat.nlink!==1 || await fsp.realpath(binary)!==binary || !(stat.mode & 0o111))
      throw new Error('Некорректный исполняемый файл Unity Player.');
    onStart?.(direct?'Metal · 2/2 · счётчики рендера'+(capture?' и захват кадра':''):'Metal · 1/2 · время GPU, CPU и память');
    const code=await launch(binary,argv,output,dir,config.scene,signal,{...config,capture});
    signal?.throwIfAborted();
    const read=(file,max=128)=>artifact(dir,file,max)?.toString().trim();
    if (code!==0 || read('success.txt')!==config.version)
      throw new Error('Unity Player не завершил проход '+name+' (код '+code+'). Проверьте Metal, запуск сцены и Frame Timing Stats.');
    const csv=artifact(dir,'frames.csv',512*1024)?.toString();
    const device=read('device.txt',4096);
    const issues=read('issues.txt')?.match(/^(\d+),(\d+)$/);
    if (!csv || !device || !issues) throw new Error('Нет подтверждённого отчёта Unity Player.');
    const trace=capture && read('capture.txt')==='0' ? path.join(dir,'Frame.gputrace') : null;
    return {...GPU.summarize(csv,device,config),errors:Number(issues[1]),transitions:Number(issues[2]),csv,trace};
  }
  const normal=await pass(false);
  const direct=await pass(true);
  const report=await GPU.saveProfile(profileRoot,normal,direct,config,signal);
  onProfile?.(report);
  return report.text+'\nЛокальный отчёт: '+report.id;
}

// Match snapshot's replacement/merge rules before asking for approval. A scoped
// workspace can contain just ProjectVersion.txt and no Assets directory.
function snapshotVersion({ scoped, deliverables }, initial) {
  const root = scoped?.root || deliverables;
  if (!root) return initial;
  if (fs.realpathSync.native(root) !== root) throw new Error('Изменилась рабочая папка карточки Unity.');
  const marker = path.join(root, 'ProjectSettings/ProjectVersion.txt');
  const replaces = scoped ? scoped.paths.some(p => inside(path.join(root, p.rel), marker)) : fs.existsSync(marker);
  if (!replaces) return initial;
  const version = readVersionMarker(root);
  if (!version) throw new Error('Не удалось прочитать ProjectSettings/ProjectVersion.txt в изменениях карточки.');
  return version;
}

async function runCopy(options) {
  const { project, args, signal, onApproval, onStart } = options;
  const { operation, scene, testFilter, assembly } = args;
  const initial = editorVersion(project);
  if (!initial) throw new Error('Не найден проект Unity.');
  const effective = snapshotVersion(options, initial);
  const version = args.version || effective;
  const profile=operation==='GPUProfile' ? {scene,version,warmup:args.warmup??90,samples:args.samples??180,
    resolution:args.resolution||'1920x1080',capture:args.capture===true,cardId:options.cardId} : null;
  if (profile && (!options.profileRoot || !path.isAbsolute(options.profileRoot)))
    throw new Error('Не задана папка локальных профилей Unity.');
  const { binary, stamp } = await resolveEditor(version, signal);
  signal?.throwIfAborted();
  if (options.fullAccess !== true || options.approvalMode !== 'auto') {
    const prompt = ['Запустить Unity в сеансе macOS?', 'Редактор: ' + binary, 'Проект: ' + project,
      'Проверка: ' + [operation, scene, testFilter, assembly].filter(Boolean).join(' · '),
      effective !== initial ? 'Версия в изменениях карточки: ' + initial + ' → ' + effective : '',
      version !== effective ? 'Миграция временной копии: ' + effective + ' → ' + version : '',
      profile ? 'Сборка macOS Development Player и два запуска игры в окне ('+profile.resolution+', прогрев '+profile.warmup+
        ', замеров '+profile.samples+' на проход). Сцена: '+(scene||'первая в настройках сборки')+'. Игра может обращаться к сети и данным пользователя.' : '',
      profile?.capture ? 'Кадр Metal и ресурсы сцены сохранятся локально в трассе для Xcode. Файл может занять много места.' : '',
      operation === 'ProjectCheck' ? 'Метод проекта: MinionHub.ProjectCheck.Run' : '',
      'Редактор выполнит код проекта и изменения карточки с правами вашей учётной записи, вне песочницы агента. Разрешайте только доверенный код.',
      profile ? 'Временная копия и сборка будут удалены. Отчёт и CSV останутся в MinionHub. Агент получит сводку, если запуск начат из карточки.' :
      'Папка проверки будет удалена. Диагностика, метрики и снимок могут быть переданы агенту.'].filter(Boolean).join('\n');
    // Only the verified runner, never card text, identifies the requested permission.
    const request = {kind:'unity',operation,version,versionChanged:initial!==effective || version!==effective};
    if (typeof onApproval !== 'function' || await waitForSignal(Promise.resolve(onApproval(prompt,request)), signal) !== true)
      throw Object.assign(new Error('Пользователь отклонил проверку Unity.'), { code: 'UNITY_DENIED' });
  }
  signal?.throwIfAborted();
  onStart?.('Подготовка копии Unity');
  const temp = await fsp.mkdtemp(path.join(fs.realpathSync.native(os.tmpdir()), 'MinionHub-Unity-'));
  const copy = path.join(temp, 'Project'), output = path.join(temp, 'Output');
  try {
    await snapshot(options, copy);
    await fsp.mkdir(output);
    if (scene && !fs.statSync(path.join(copy, scene), { throwIfNoEntry: false })?.isFile())
      throw new Error('В копии нет сцены ' + scene);
    if (editorVersion(project) !== initial || editorVersion(copy) !== effective)
      throw new Error('Перед запуском изменилась версия проекта Unity.');
    const log = path.join(output, 'editor.log');
    const argv = ['-batchmode', '-projectPath', copy, '-logFile', log, '-force-metal'];
    if (version !== initial || version !== effective) argv.push('-accept-apiupdate');
    const tests = operation === 'EditMode' || operation === 'PlayMode';
    if (tests) {
      argv.push('-runTests', '-testPlatform', operation, '-testResults', path.join(output, 'results.xml'));
      if (testFilter) argv.push('-testFilter', testFilter);
      if (assembly) argv.push('-assemblyNames', assembly);
    } else if (profile) {
      await installProfiler(copy,profile.capture);
      argv.push('-buildTarget','StandaloneOSX','-executeMethod','MinionHub.ProfileBuild.Run','-quit');
    } else if (operation === 'ProjectCheck') {
      argv.push('-executeMethod', 'MinionHub.ProjectCheck.Run');
    } else {
      const editor = path.join(copy, 'Assets/Editor');
      await fsp.mkdir(editor, { recursive: true });
      await fsp.copyFile(path.join(__dirname, 'UnityCheck.cs'), path.join(editor, 'MinionHubEditorCheck.cs'), fs.constants.COPYFILE_EXCL);
      argv.push('-executeMethod', 'MinionHub.EditorCheck.' + operation, '-quit');
    }
    if (editorStamp(binary) !== stamp) throw new Error('Изменился файл редактора Unity.');
    signal?.throwIfAborted();
    onStart?.(profile?'Unity · сборка macOS Development Player':'Unity · ' + operation);
    const profileId=profile && require('node:crypto').createHash('sha256').update(options.profileRoot).digest('hex').slice(0,16);
    const code = await launch(binary, argv, copy, output, scene, signal, null, profileId);
    signal?.throwIfAborted();
    const detail = diagnostics(output, code);
    const current = editorVersion(copy);
    const versionText = initial === current ? current : initial + ' → ' + current;
    let text = 'Unity ' + versionText + ' · ' + operation + ' · временная копия. ';
    try {
      if (tests) {
        if (!artifact(output, 'results.xml', 1024, true)) throw new Error('Нет отчёта тестов Unity.');
        text += readReport(path.join(output, 'results.xml'), code);
      } else {
        if (code !== 0 || artifact(output, profile?'build.txt':'success.txt', 128)?.toString().trim() !== version)
          throw new Error('Выполнение не подтверждено. Код выхода: ' + code + '.');
        text += 'Проверка выполнена.';
      }
      if (current !== version) throw new Error('Версия копии после проверки не совпадает с выбранной.');
      if (/\berror CS\d+|shader error in|Scripts have compiler errors/i.test(detail)) throw new Error('Ошибки компиляции Unity.');
    } catch (err) {
      throw new Error(['Unity ' + versionText + ' · ' + operation, err.message, detail].filter(Boolean).join('\n'));
    }
    if (profile) return versionText+' · временная копия.\n'+await runPlayers(output,profile,options);
    if (detail) text += '\n' + detail;
    const metrics = artifact(output, 'metrics.csv', 16384)?.toString();
    const png = artifact(output, 'preview.png', 4 * 1024 * 1024);
    if (operation === 'Graphics' && (!metrics || !png)) throw new Error('Нет снимка или метрик Metal.');
    if (metrics) text += '\n' + metrics;
    if (!png) return text;
    if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('Unity вернула некорректный PNG.');
    return { text, image: 'data:image/png;base64,' + png.toString('base64') };
  } finally {
    await fsp.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}

// One Editor at a time across cards, including the licensing handshake.
let queue = Promise.resolve();
async function runMacUnity(options) {
  if (process.platform !== 'darwin') throw new Error('Эта проверка доступна в macOS.');
  const args = { ...options.args };
  validate(args);
  let started = false;
  const run = queue.then(() => {
    options.signal?.throwIfAborted();
    started = true;
    return runCopy({ ...options, args });
  });
  queue = run.catch(() => {});
  return waitForSignal(run, options.signal, () => !started);
}

module.exports = { unityMacTool, runMacUnity, snapshot };
