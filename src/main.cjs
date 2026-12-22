const { app, BrowserWindow, Menu, Notification, dialog, shell, clipboard, nativeImage, nativeTheme, session, protocol, crashReporter } = require('electron');
const { OfficeNotifications } = require('./notifications.cjs');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { createHash } = require('node:crypto');
const { attachChatFile, getChatFile, chatFileContext } = require('./chat-files.cjs');
const { startTaskAdvice } = require('./task-advice.cjs');
const { chatProjectTools, readMaterial } = require('./chat-project-tools.cjs');
const { downloadDroppedImage, imageExtensions, maxBytes } = require('./dropped-image.cjs');
const { pathToFileURL } = require('node:url');
const { Store, required, CLARIFICATION, materialCategories, isProtectedTag, agentInstructionLimit } = require('./store.cjs');
const { resultVersions } = require('./results.cjs');
const ProjectGit = require('./project-git.cjs');
const { Scheduler } = require('./scheduler.cjs');
const { TripoBridge } = require('./tripo-bridge.cjs');
const { createComputerUse } = require('./computer-use.cjs');
const macDesktop = process.platform === 'darwin' ? require('./computer-mac.cjs') : null;
const { CodexBridge } = require('./codex.cjs');
const { privateHome, desktopHome } = require('./codex-home.cjs');
const { base,resolveExecution } = require('./execution.cjs');
const { renderLocalImage, downloadLocalImage } = require('./render-local-image.cjs');
const { extractVideoFrames } = require('./video-frames.cjs');
const { ChatAccounts, primaryId } = require('./chat-accounts.cjs');
const { imageResponse, markupSource } = require('./media.cjs');
const { createReferenceLibrary } = require('./reference-library.cjs');
const { createReferenceView } = require('./reference-view.cjs');
const { draftDeletion } = require('./admin-draft-deletion.cjs');
const { adminChatSchema, createChatCards, editChatDrafts } = require('./admin-chat-cards.cjs');

protocol.registerSchemesAsPrivileged([{ scheme: 'minion-media', privileges: { standard: true, secure: true } }]);

const isMac = process.platform === 'darwin';
const {GpuProjects,profileInfo,reportFolder}=require('./gpu-project.cjs');
const {reportRoot}=require('./gpu-report.cjs');
const {editorVersion}=require('./unity.cjs');
const gpuProjects=new GpuProjects(changed);
const portableRoot = app.isPackaged ? (isMac ? path.resolve(process.resourcesPath, '../..') : path.dirname(process.execPath)) : path.resolve(__dirname, '..');
const appData = isMac ? app.getPath('appData') : process.env.LOCALAPPDATA || path.join(app.getPath('appData'), '..', 'Local');
const localRoot = process.env.MINION_HUB_LOCAL || path.join(appData, 'MinionHub');
const dataRoot = process.env.MINION_HUB_DATA || path.join(isMac && app.isPackaged ? localRoot : portableRoot, 'data');
const page = pathToFileURL(path.join(__dirname, 'ui', 'index.html')).href;
const chatPage = page + '?detachedChat=1';
const projectWindows = new Map();
const visibleViews = new WeakMap();
const notifications = new OfficeNotifications({
  Notification,
  failed:kind=>processEvent('notification-failed',{kind}),
  visible(target) {
    const focused=BrowserWindow.getFocusedWindow();
    const view=visibleViews.get(focused);
    if (!view || view.officeId!==target.officeId || !focused.isVisible() || focused.isMinimized()) return false;
    if (target.kind==='chat') return view.chatIds.includes(target.chatId);
    if (target.kind==='advice' || target.kind==='discussion')
      return view.taskId===target.taskId && view.conversation===target.kind;
    return false;
  },
  open(target) {
    if (quitting) return;
    const windows=[...projectWindows.keys()].filter(w=>!w.isDestroyed());
    const win=windows.find(w=>w.id===target.windowId) ||
      windows.find(w=>visibleViews.get(w)?.officeId===target.officeId) || windows[0];
    if (!win) return;
    const panel=target.kind==='chat' && projectWindows.get(win).chatFor(target.officeId);
    const destination=panel || win;
    show(destination);
    destination.webContents.send('office:notification-open',target);
  }
});
const icon = path.join(__dirname, 'office.png');
const checkComputer = isMac && process.argv.includes('--check-computer-access');
const rendererProfile = checkComputer ? fs.mkdtempSync(path.join(os.tmpdir(),'minionhub-screen-check-')) : path.resolve(localRoot, 'desktop');
const referenceLibrary = createReferenceLibrary({ root: path.join(localRoot, 'reference-boards'),
  legacySettings: path.join(app.getPath('appData'), 'RefDi', 'settings.json'),
  legacyDefault: path.join(app.getPath('documents'), 'RefDi Projects'),
  onChange: (...args) => { for (const workspace of projectWindows.values()) workspace.editor.publish(...args); } });
fs.mkdirSync(rendererProfile, { recursive: true });
app.setName('Minion hub');
app.setPath('userData', rendererProfile);
if (process.platform === 'win32') app.setAppUserModelId('MinionHub.Desktop');
const single = app.requestSingleInstanceLock();
if (!single) app.quit();

let store, accounts, scheduler, accountTimer, changeTimer;
let quitting = false, stopped = false;
let restartTimer;
let restartPending = false, restartAcknowledged = false;
let relaunchOnQuit = false;
const diagnostics = path.join(localRoot, 'process-events.log');
function processEvent(event, fields = {}) {
  try {
    if ((fs.statSync(diagnostics, { throwIfNoEntry:false })?.size || 0) >= 256 * 1024) {
      fs.renameSync(diagnostics, diagnostics + '.previous');
    }
    fs.appendFileSync(diagnostics, JSON.stringify({time:new Date().toISOString(),pid:process.pid,event,...fields})+'\n');
  } catch (error) { console.warn('Cannot write process diagnostics:', error.code); }
}
function watchBrowserProcesses() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const monitor = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(__dirname, 'browser-process-watch.ps1'), '-OwnerProcessId', String(process.pid)],
    {windowsHide:true,stdio:['ignore','pipe','ignore']});
  const lines = readline.createInterface({input:monitor.stdout,crlfDelay:Infinity});
  lines.on('line', line => {
    try {
      const {event,...fields}=JSON.parse(line);
      if (['browser-watch-ready','browser-process-seen','browser-process-gone'].includes(event)) processEvent(event,fields);
    } catch {}
  });
  monitor.on('error', error=>processEvent('browser-watch-error',{code:error.code}));
  monitor.on('exit', code=>{if(!quitting) processEvent('browser-watch-exit',{code});});
  app.once('will-quit', ()=>monitor.kill());
}
function openBrowser(url, source) {
  processEvent('external-browser-request',{source});
  return shell.openExternal(url).catch(error=>{
    processEvent('external-browser-failed',{source,code:error.code});
    throw error;
  });
}
// Keep restart markers outside the signed application bundle on macOS.
const updateSignal = path.join(isMac ? localRoot : path.join(__dirname,'..'), '.restart-request');
function updateRequest() {
  try { return fs.readFileSync(updateSignal, 'utf8').trim(); }
  catch (error) {
    if (error.code !== 'ENOENT') console.warn('Cannot read MinionHub restart request:', error.code);
    return '';
  }
}
const startingRequest = app.isPackaged ? updateRequest() : '';
const quickChatRuns = new Map();
function restartWhenIdle() {
  clearTimeout(restartTimer);
  if (quitting) return;
  if (gpuProjects.jobs.size || scheduler.running.size || scheduler.accepting.size || scheduler.deleting.size || quickChatRuns.size) {
    restartTimer = setTimeout(restartWhenIdle, 1000);
    return;
  }
  relaunchOnQuit = true;
  app.quit();
}
function acknowledgePreview() {
  if (!startingRequest || restartAcknowledged) return;
  const ready = path.join(path.dirname(updateSignal), '.restart-ready');
  const temporary = ready + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify({ request: startingRequest, pid: process.pid }));
    fs.renameSync(temporary, ready);
    restartAcknowledged = true;
  } catch (error) { console.warn('Cannot confirm MinionHub startup:', error.code); }
}
function changed() {
  if (quitting) return;
  if (!changeTimer) changeTimer = setTimeout(() => {
    changeTimer = null;
    if (quitting) return;
    if (scheduler) notifications.sync(store.state.offices,scheduler.approvals);
    for (const workspace of projectWindows.values()) workspace.notify();
  }, 70);
}
function show(win = projectWindows.keys().next().value) {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function appTheme() { return store.state.theme === 'light' ? 'light' : 'dark'; }
function windowBackground() { return appTheme() === 'dark' ? '#12151b' : '#f8f7f3'; }
function addSpellingMenu(window) {
  const contents = window.webContents;
  contents.on('context-menu', (_event, params) => {
    if (!params.isEditable || !params.misspelledWord) return;
    const suggestions = params.dictionarySuggestions.map(word=>({
      label:word, click:()=>contents.replaceMisspelling(word)
    }));
    Menu.buildFromTemplate([
      ...suggestions,
      ...(suggestions.length?[{type:'separator'}]:[]),
      {label:'Добавить в словарь', click:()=>contents.session.addWordToSpellCheckerDictionary(params.misspelledWord)}
    ]).popup({window});
  });
}
function snapshot() {
  return { base, computerUseAvailable: !!macDesktop, version: app.getVersion(), theme: appTheme(), userAvatar: store.state.userAvatar, accounts: accounts.snapshot(), approvals: scheduler.approvals,
    participants: scheduler.participants, activeModelRuns: scheduler.activeModelRuns, skills: store.state.skills,
    offices: store.state.offices.map(office => ({ ...office, duty:scheduler.duty.config(office),tripo:scheduler.tripo.info(office),
      gpuAvailable:isMac && !!editorVersion(store.project(office.id)),gpuProgress:gpuProjects.jobs.get(office.id)?.progress,
      agents:office.agents.map(agent=>({...agent,roleSkills:require('./role-skills.cjs').roleSkills(agent).map(s=>s.name)})),
      agentCapacity:Object.fromEntries(scheduler.agentCapacity(office)), projectPath: store.project(office.id), accountReady: !!accounts.forOffice(office),
      removableTags: office.tags.filter(tag => !isProtectedTag(tag)),
      followUpBatches: store.followUpSummary(office),
      tasks: office.tasks.map(task => ({ ...task, runPhase:scheduler.running.get(office.id+'/'+task.id)?.phase, adviceBusy:quickChatRuns.has(office.id+'/'+task.id+'/advice'), versions: resultVersions(task) })) })) };
}
function officeBusy(id) {
  return gpuProjects.jobs.has(id) || store.office(id).tasks.some(t=>scheduler.accepting.has(t)) || [...scheduler.running.values()].some(job => job.office.id === id) ||
    [...quickChatRuns.values()].some(run => run.officeId === id);
}
function chatUsingProject(project,except) {
  return [...quickChatRuns.values()].some(run=>run.controller!==except && store.project(run.officeId)===project);
}
function refreshAccounts() {
  for (const session of accounts.sessions.values()) void accounts.refresh(session);
}
function assertCanBind(office) {
  if (ProjectGit.busy(store.project(office.id)) || scheduler.deleting.has(office.id) || officeBusy(office.id) || office.tasks.some(t => t.activeAgentId)) {
    throw new Error('Дождитесь завершения текущей работы в проекте и повторите выбор папки.');
  }
}
async function pickProjectFolder(win, title, defaultPath) {
  const choice = await dialog.showOpenDialog(win, { title, defaultPath, properties: ['openDirectory', 'createDirectory'] });
  return choice.canceled ? null : { path: choice.filePaths[0] };
}
async function attachmentPreview(file) {
  const extension = path.extname(file).toLowerCase();
  const text = /^\.(txt|md|markdown|csv|tsv|json|xml|yaml|yml|log|ini|js|ts|py|c|cpp|cs|html|css|sql)$/.test(extension);
  const image = /^\.(png|jpe?g|webp|gif|bmp|avif|svg|tiff?|ico)$/.test(extension);
  const document = /^\.(pdf|docx?|odt|xlsx?|ods|pptx?|odp|rtf)$/.test(extension);
  if (!text && !image && !document) return null;
  try {
    const info = await fs.promises.lstat(file);
    if (!info.isFile()) return null;
    if (text) {
      const descriptor = await fs.promises.open(file, 'r');
      try {
        const buffer = Buffer.alloc(1024);
        const { bytesRead } = await descriptor.read(buffer, 0, buffer.length, 0);
        return { text: buffer.subarray(0, bytesRead).toString('utf8').replace(/\s+/g, ' ').trim().slice(0, 320) };
      } finally { await descriptor.close(); }
    }
    let thumbnail;
    try { thumbnail = await nativeImage.createThumbnailFromPath(file, { width: 224, height: 144 }); }
    catch {
      if (image && info.size <= 8 * 1024 * 1024) thumbnail = nativeImage.createFromPath(file);
    }
    if (thumbnail && !thumbnail.isEmpty()) {
      const { width, height } = thumbnail.getSize();
      const ratio = Math.min(1, 224 / width, 144 / height);
      return { image: thumbnail.resize({ width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) }).toDataURL() };
    }
    if (extension === '.svg' && info.size <= 1024 * 1024) {
      return { image: 'data:image/svg+xml;base64,' + (await fs.promises.readFile(file)).toString('base64') };
    }
  } catch { return null; }
  return null;
}

async function pickAvatar(win, title) {
  const choice = await dialog.showOpenDialog(win, { title, properties: ['openFile'],
    filters: [{ name: 'Изображения', extensions: ['png', 'jpg', 'jpeg'] }] });
  if (choice.canceled || !choice.filePaths.length) return null;
  const file = choice.filePaths[0];
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 20 * 1024 * 1024 || !/\.(png|jpe?g)$/i.test(file)) {
    throw new Error('Выберите PNG или JPEG размером до 20 МБ.');
  }
  const image = nativeImage.createFromPath(file);
  const { width, height } = image.getSize();
  if (image.isEmpty() || !width || !height) throw new Error('Не удалось открыть изображение.');
  const resize = Math.max(width,height)>1400 ? (width>=height?{width:1400}:{height:1400}) : null;
  return (resize?image.resize({...resize,quality:'best'}):image).toDataURL();
}
function createCodexBridge(id, onRateLimits) {
  const primary = id === primaryId;
  const home = primary ? privateHome(undefined,localRoot) : path.resolve(localRoot, 'chat-accounts', id);
  fs.mkdirSync(home,{recursive:true, mode:0o700});
  const executable = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const bundled = path.join(process.resourcesPath,'codex','bin',executable);
  return new CodexBridge({binary:fs.existsSync(bundled)?bundled:executable,home,renderImage:renderLocalImage,downloadImage:downloadLocalImage,extractVideo:extractVideoFrames,
    onRateLimits,
    onProtocolError:fields=>processEvent('codex-invalid-frame',fields)});
}

async function pickAgentInstructions(win) {
  const choice = await dialog.showOpenDialog(win, { title: 'Выбрать файл инструкции агента', properties: ['openFile'],
    filters: [{ name: 'Текст и Markdown', extensions: ['txt', 'md', 'markdown'] }] });
  const file = choice.filePaths[0];
  if (choice.canceled || !file) return null;
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile() || stat.size > 64 * 1024 || !/\.(txt|md|markdown)$/i.test(file)) {
    throw new Error('Выберите обычный текстовый файл или Markdown до 64 КБ.');
  }
  const data = await fs.promises.readFile(file);
  if (data.length > 64 * 1024) throw new Error('Выберите текстовый файл до 64 КБ.');
  const encoding = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' :
    data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8';
  let text;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(data).trim(); }
  catch { throw new Error('Сохраните файл инструкции в кодировке UTF-8 или UTF-16.'); }
  if (!text || text.includes('\0')) throw new Error('Файл должен содержать текст инструкции.');
  if (text.length > agentInstructionLimit) throw new Error('Инструкция агента должна быть не длиннее 12 000 символов.');
  return { name: path.basename(file), text };
}

async function action(win, referenceEditor, name, data = {}) {
  if (name === 'snapshot') return snapshot();
  if (quitting) throw new Error('Офис завершает работу.');
  if (macDesktop && name === 'computer.testCapture') {
    if (!macDesktop.status().screen) throw new Error('Запущенному MinionHub требуется разрешение на запись экрана.');
    const { frame } = await macDesktop.capture();
    return { width:frame.width, height:frame.height };
  }
  if (macDesktop && name === 'computer.status') return macDesktop.status();
  if (macDesktop && name === 'computer.request') return macDesktop.request();
  if (macDesktop && name === 'computer.settings') return macDesktop.settings(data.kind);
  if (['image.saveViewed','image.boardViewed'].includes(name)) {
    const root=await fs.promises.realpath(path.join(localRoot,'dropped-images'));
    const source=await fs.promises.realpath(data.path);
    const relative=path.relative(root,source);
    if(relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Изображение недоступно.');
    if(name==='image.boardViewed') {
      const office=store.office(data.officeId);
      referenceLibrary.board(office,data.projectId);
      return referenceEditor.exportImage(office,data.projectId,source,path.basename(source));
    }
    const choice=await dialog.showSaveDialog(win,{title:'Сохранить изображение',defaultPath:path.join(app.getPath('downloads'),path.basename(source))});
    if(!choice.canceled && choice.filePath) await fs.promises.copyFile(source,choice.filePath);
    return;
  }
  if (name === 'image.stageDrop') {
    const ext = Object.hasOwn(imageExtensions, data.type) && imageExtensions[data.type];
    const bytes = Buffer.from(data.bytes);
    if (!ext || !bytes.length || bytes.length > maxBytes) throw new Error('Выберите изображение размером до 18 МБ.');
    const stem = path.parse(path.basename(String(data.name))).name.replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 80);
    const filename = (stem || 'Изображение') + '.' + ext;
    const folder = path.join(localRoot, 'dropped-images', createHash('sha256').update(bytes).digest('hex'));
    fs.mkdirSync(folder, { recursive: true });
    const target = path.join(folder, filename);
    if (!fs.existsSync(target)) fs.writeFileSync(target, bytes, { flag: 'wx' });
    return { path: target, name: filename };
  }
  if (name === 'chat.stop') {
    quickChatRuns.get(data.runId)?.controller.abort();
    return;
  }
  if (name === 'chat.ask') {
    const office = store.state.offices.find(item => item.id === data.officeId);
    if (!office || scheduler.deleting.has(office.id)) throw new Error('Проект чата больше недоступен.');
    const root=store.project(office.id);
    if (ProjectGit.busy(root)) throw new Error('В проекте выполняется операция Git. Повторите запрос после её завершения.');
    const bridge = accounts.runner(office);
    if (!bridge) throw new Error('В настройках проекта выберите авторизованный аккаунт ChatGPT.');
    const { models } = accounts.forOffice(office);
    const prompt = typeof data.prompt === 'string' ? data.prompt.trim() : '';
    if (!prompt || prompt.length > 100000) throw new Error('Введите сообщение длиной до 100 000 символов.');
    const runId = data.runId;
    if (typeof runId !== 'string' || !/^[a-f0-9-]{36}$/.test(runId) || quickChatRuns.has(runId)) {
      throw new Error('Неверный идентификатор запроса.');
    }
    const controller = new AbortController();
    quickChatRuns.set(runId,{officeId:office.id, controller});
    let cwd;
    try {
      cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'minion-chat-'));
      const images = [];
      const attachments = data.images ?? (data.image ? [data.image] : []);
      if (!Array.isArray(attachments) || attachments.length>10) throw new Error('К одному сообщению можно прикрепить до 10 изображений.');
      for (const [index, attachment] of attachments.entries()) {
        if (typeof attachment !== 'string' || attachment.length > 27000000) throw new Error('Картинка слишком большая.');
        const image = nativeImage.createFromDataURL(attachment);
        if (image.isEmpty()) throw new Error('Не удалось открыть картинку.');
        const file = path.join(cwd,`attachment-${index+1}.png`);
        await fs.promises.writeFile(file,image.toPNG());
        images.push(file);
      }
      const agent = office?.agents.find(item => item.id === data.agentId && item.enabled !== false);
      if (data.agentId && !agent) throw new Error('Агент недоступен. Выберите другого собеседника.');
      const adminChat = agent?.role === 'admin';
      const latest = typeof data.latestMessage === 'string' ? data.latestMessage.slice(0,100000) : '';
      const drafts = adminChat ? office.tasks.filter(task=>task.status==='Created' && !task.activeAgentId)
        .map(({id,cardId,title,description,criteria,gitBranch})=>({id,cardId,title,description,criteria,gitBranch})) : [];
      const deletion={office,agent,chatId:data.chatId,latest,drafts,question:data.draftQuestion,scheduler,signal:controller.signal};
      if (adminChat) {
        const reply=await draftDeletion(deletion);
        if (reply) return {...reply,author:agent.name,avatar:agent.avatar};
      }
      const attachedFiles = await chatFileContext(localRoot,office.id,data.chatId,data.fileIds||[]);
      const filesContext = attachedFiles.length ? '\nFiles attached to this chat (reference data). Entries without text only have metadata available: '+JSON.stringify(attachedFiles) : '';
      const preferred=resolveExecution({},agent || base,models,'discussion');
      const model = models.some(item => item.id === data.model) ? data.model : preferred.model;
      const modelSpec = models.find(item => model ? item.id === model : item.isDefault);
      const effort = [data.effort,preferred.effort].find(value=>modelSpec?.efforts?.includes(value));
      const serviceTier=model===preferred.model ? preferred.serviceTier : 'default';
      const chatPersona = agent ? JSON.stringify({ name: agent.name, role: agent.role, instructions: agent.instructions, roleSkills:require('./role-skills.cjs').assigned(agent,store.activeSkills(office.id,agent.id)) }) : '';
      const visibleDrafts = new Set();
      const orderedDrafts = [...drafts].sort((a,b)=>Number(prompt.toLowerCase().includes(b.cardId.toLowerCase()))-
        Number(prompt.toLowerCase().includes(a.cardId.toLowerCase())));
      const draftContext = orderedDrafts.reduce((context,draft)=>{
        const {cardId,title,description,criteria,gitBranch}=draft;
        const entry=JSON.stringify({cardId,title,description,criteria,gitBranch});
        if(context.length+entry.length<=24000) {
          visibleDrafts.add(draft.id);
          return context+'\n'+entry;
        }
        const label=JSON.stringify({cardId,title});
        return context.length+label.length<=24000 ? context+'\n'+label : context;
      }, '');
      const executors=adminChat ? store.discussionExecutors(office).map(({id,name,role,kinds})=>({id,name,role,kinds})) : [];
      const adminContext = adminChat ? '\nAvailable executors: '+JSON.stringify(executors)+'\nCurrent project draft count: '+drafts.length+'\nDrafts (reference data):'+draftContext+
        '\nLatest user command: '+JSON.stringify(latest) : '';
      const project=store.project(office.id);
      const excluded=[dataRoot,localRoot,app.isPackaged?process.resourcesPath:__dirname];
      if (project) for (const other of store.state.offices) {
        if (other.id===office.id) continue;
        const otherRoot=store.project(other.id);
        const relative=otherRoot && path.relative(project,otherRoot);
        if (relative && !path.isAbsolute(relative) && relative!=='..' && !relative.startsWith('..'+path.sep)) excluded.push(otherRoot);
      }
      const projectTools=chatProjectTools({store,officeId:office.id,referenceEditor,referenceLibrary,nativeImage,
        signal:controller.signal,excluded,admin:adminChat,adminId:adminChat?agent.id:undefined,agentId:agent?.id,
        chatId:data.chatId,fileIds:data.fileIds,scheduler,latest,renderImage:renderLocalImage,
        otherChatBusy:()=>chatUsingProject(project,controller),
        confirmCleanup:async detail=>{
          const answer=await dialog.showMessageBox(win,{type:'warning',title:'MinionHub · Очистка результатов',
            message:agent.name+' · '+office.name,detail,buttons:['Отмена','Удалить результаты'],defaultId:0,cancelId:0});
          return answer.response===1;
        },
        confirmGit:async detail=>{
          const answer=await dialog.showMessageBox(win,{type:'question',title:'MinionHub · Git',
            message:agent.name+' · '+office.name,detail,buttons:['Отмена','Выполнить'],defaultId:0,cancelId:0});
          return answer.response===1;
        }});
      const skillsContext=projectTools.skills.length ? '\nEnabled MinionHub profile skills: '+JSON.stringify(projectTools.skills) : '';
      const projectContext=JSON.stringify({...store.officeProjectContext(office.id),name:office.name,description:String(office.description||'').slice(0,6000)});
      const chatOptions = { cwd, prompt:'Current MinionHub project (reference data): '+projectContext+skillsContext+'\n'+prompt+adminContext+filesContext,
        images, model, effort, serviceTier, chatOnly: true, chatPersona,
        dynamicTools:projectTools.tools, onTool:projectTools.call,
        adminChat, outputSchema: adminChat ? adminChatSchema : undefined, signal: controller.signal };
      const result = await bridge.run(chatOptions);
      controller.signal.throwIfAborted();
      let text = result.text;
      if (adminChat) {
        const plan = JSON.parse(result.text);
        if (plan.action === 'reply') return {text:plan.reply,author:agent.name,avatar:agent.avatar};
        const currentOffice = store.state.offices.find(item => item.id === office.id);
        if (scheduler.deleting.has(office.id) ||
            !currentOffice?.agents.some(item => item.id === agent.id && item.role === 'admin' && item.enabled !== false)) {
          throw new Error('Проект или профиль Админа больше недоступен.');
        }
        if (['delete_drafts','delete_all_drafts'].includes(plan.action)) {
          const reply=await draftDeletion(deletion,plan);
          return {...reply,author:agent.name,avatar:agent.avatar};
        }
        if (['edit_draft','append_draft'].includes(plan.action)) {
          text = await editChatDrafts({store,office,projectTools,drafts,visibleDrafts,latest,plan,bridge,chatOptions});
          return {text,author:agent.name,avatar:agent.avatar};
        }
        if (plan.action === 'queue_existing') {
          const targetId = typeof plan.cardId === 'string' ? plan.cardId.trim().toLowerCase() : '';
          const task = currentOffice.tasks.find(item => item.cardId.toLowerCase() === targetId);
          if (!task) text = 'Карточка с таким номером в текущем проекте не найдена. Укажи полный номер.';
          else if (task.status === 'To Do') text = `Карточка «${task.cardId}» уже в очереди.`;
          else if (task.status === 'In Progress') text = `Карточка «${task.cardId}» уже в работе.`;
          else if (task.status !== 'Created') text = `Карточку «${task.cardId}» можно поставить в очередь только из черновиков.`;
          else {
            store.updateTaskMessages(task, () => store.queueTask(task,agent.name));
            text = `Поставил карточку «${task.cardId}» в очередь.`;
          }
          return {text,author:agent.name,avatar:agent.avatar};
        }
        text = await createChatCards({store,office,projectTools,referenceEditor,chatId:data.chatId,latest,
          plan,bridge,chatOptions});
      }
      return {text,author:agent?.name||'MinionHub',avatar:agent?.avatar};
    } catch(error) {
      if (controller.signal.aborted) return {stopped:true};
      throw error;
    } finally {
      if(cwd) await fs.promises.rm(cwd,{recursive:true,force:true}).catch(()=>{});
      quickChatRuns.delete(runId);
    }
  }
  if (name === 'refdi.embed' && !data.officeId) return referenceEditor.set(null);
  if (name === 'app.openExternal') {
    const url = typeof data.url === 'string' ? URL.parse(data.url) : null;
    if (!url || !['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
      throw new Error('Поддерживаются только ссылки на веб-страницы.');
    }
    return openBrowser(url.href,'app-link');
  }
  if (name === 'profile.chooseAvatar') return pickAvatar(win, 'Аватарка профиля');
  if (name === 'profile.setAvatar') return store.setUserAvatar(data.avatar);
  if (name === 'profile.clearAvatar') return store.setUserAvatar('');
  if (name === 'agent.pickAvatar') return pickAvatar(win, 'Аватарка агента');
  if (name === 'agent.pickInstructions') return pickAgentInstructions(win);
  if (name === 'app.theme') {
    if (!['light', 'dark'].includes(data.theme)) throw new Error('Выберите светлую или тёмную тему.');
    store.state.theme = data.theme;
    store.save();
    nativeTheme.themeSource = appTheme();
    win.setBackgroundColor(windowBackground());
    return;
  }
  if (name === 'account.add') return accounts.add().id;
  if (['account.refresh', 'account.login', 'account.copyLogin', 'account.logout'].includes(name)) {
    const session = accounts.get(data.accountId);
    if (name === 'account.refresh') return accounts.refresh(session, true);
    if (store.state.offices.some(o => (o.chatAccount?.id || primaryId) === session.id && officeBusy(o.id))) {
      throw new Error('Дождитесь завершения задач и чатов, использующих этот аккаунт.');
    }
    if (name === 'account.copyLogin') {
      if (session.loginUrl) return clipboard.writeText(session.loginUrl);
      return accounts.login(session, url => clipboard.writeText(url));
    }
    if (name === 'account.login') return accounts.login(session, url => openBrowser(url,'account-sign-in'));
    return accounts.logout(session);
  }
  if (name === 'approval') {
    if (!scheduler.decideApproval(data.id, data.allow === true)) throw new Error('Запрос уже закрыт.');
    return;
  }
  if (name === 'office.pickFolder') return pickProjectFolder(win, 'Выберите папку проекта для нового офиса');
  if (name === 'office.create') {
    return store.createOffice(data.name, required(data.projectPath, 'Папка проекта'), data.description,
      data.accountId ? accounts.binding(data.accountId, data.email) : undefined);
  }
  if (name === 'skill.save') return store.saveSkill(data.skill);
  if (name === 'skill.remove') return store.removeSkill(data.skillId);
  if (name === 'skill.import') {
    const skillDirectory = path.join(process.env.CODEX_HOME || path.join(app.getPath('home'), '.codex'), 'skills');
    const choice = await dialog.showOpenDialog(win, { title: 'Импортировать навык из SKILL.md',
      properties: ['openFile'], filters: [{ name: 'SKILL.md', extensions: ['md'] }],
      defaultPath: fs.existsSync(skillDirectory) ? skillDirectory : undefined });
    if (!choice.canceled) return store.importSkill(choice.filePaths[0]);
    return;
  }
  const office = store.office(data.officeId);
  if (scheduler.deleting.has(office.id)) throw new Error('Дождитесь завершения удаления в этом офисе.');
  if (isMac && name.startsWith('gpu.')) {
    if (name==='gpu.stop') return gpuProjects.stop(office.id);
    const project=store.materialProject(office.id);
    const root=reportRoot(localRoot,office.id,project);
    if (name==='gpu.info') return profileInfo(project,root);
    if (name==='gpu.show') {
      const error=await shell.openPath(reportFolder(root,data.id));
      if (error) throw new Error(error);
      return;
    }
    if (name==='gpu.start') {
      return gpuProjects.start(store,office,data.args,async detail=>{
        const choice=await dialog.showMessageBox(win,{type:'question',title:'Unity · GPU',message:'Запустить профилирование на этом Mac?',
          detail,buttons:['Отмена','Собрать и запустить'],cancelId:0,defaultId:0});
        return choice.response===1;
      });
    }
  }
  if (name === 'office.account') {
    if (officeBusy(office.id)) throw new Error('Дождитесь завершения задач и чатов этого проекта перед сменой аккаунта.');
    store.saveFields(office, { chatAccount: accounts.binding(data.accountId, data.email) });
    return;
  }
  if (name === 'refdi.embed') return referenceEditor.set({
    officeId: office.id, theme: appTheme(), canAttach: data.canAttach === true, visible: data.visible === true, bounds: data.bounds
  });
  if (name === 'refdi.boards') return referenceLibrary.info(office);
  if (name === 'refdi.addImages') return referenceEditor.act(office, 'addImages');
  if (name === 'refdi.paste') return referenceEditor.act(office, 'paste');
  if (name === 'refdi.home') return referenceEditor.act(office, 'home');
  if (name === 'refdi.create') return referenceEditor.act(office, 'create');
  if (name === 'refdi.selectedImage') {
    const { projectId, layers } = await referenceEditor.act(office, 'selection') || {};
    if (!projectId || layers?.length !== 1 || layers[0].type !== 'image') throw new Error('Выберите один слой с изображением на доске.');
    return { projectId, layerId: layers[0].id, name: layers[0].name };
  }
  if (name === 'refdi.stageSelection') {
    const selection=await referenceEditor.act(office,'selection');
    if(!selection?.layers?.length) throw new Error('Выделите изображения или другие элементы на доске.');
    const folder=await fs.promises.mkdtemp(path.join(localRoot,'reference-selection-'));
    const files=[];
    if(selection.snapshot) {
      const filename=path.join(folder,'Выделенное.png');
      await fs.promises.writeFile(filename,Buffer.from(selection.snapshot.image.data,'base64'));
      files.push({path:filename,name:'Выделенное.png'});
    } else {
      for(const layer of selection.layers) {
        await referenceEditor.attachImage(office,selection.projectId,layer.id,async(source,name)=>{
          const filename=path.join(folder,String(files.length+1)+'-'+name);
          await fs.promises.copyFile(source,filename);
          files.push({path:filename,name});
        });
      }
    }
    return files;
  }
  if (name.startsWith('refdi.')) {
    if (name === 'refdi.export') {
      const projectId = data.projectId || referenceLibrary.info(office).active;
      if (!projectId) throw new Error('Сначала создайте доску на вкладке «Референсы».');
      const task = store.task(office.id, data.taskId);
      const file = task.outputs.find(output => output.id === data.fileId);
      if (!file) throw new Error('Изображение не найдено.');
      return referenceEditor.exportImage(office, projectId, store.file(office.id, task.id, file.id, 'output'), file.name);
    }
    if (name === 'refdi.attach') {
      const task = store.task(office.id, data.taskId);
      if (!['Created', CLARIFICATION].includes(task.status)) throw new Error('Выберите черновик или задачу с уточнением.');
      return referenceEditor.attachImage(office, data.projectId, data.layerId, (file, filename) => {
        if (scheduler.deleting.has(office.id)) throw new Error('Проект удаляется.');
        return store.addFile(office.id, task.id, file, filename, false);
      });
    }
    throw new Error('Неизвестное действие RefDi.');
  }
  if (name === 'office.delete') {
    if (gpuProjects.jobs.has(office.id)) throw new Error('Сначала остановите профилирование проекта.');
    return scheduler.remove(office.id);
  }
  if (name === 'office.tagColor') return store.setTagColor(office.id, data.tag, data.color);
  if (name === 'office.profile') return store.saveOfficeProfile(office.id, data);
  if (name.startsWith('git.')) {
    const root=store.materialProject(office.id);
    ProjectGit.repository(root);
    if (name==='git.branches') return ProjectGit.branches(root);
    if (name==='git.inspect') return ProjectGit.inspect(root);
    if (name==='git.read') return ProjectGit.read(root,data.operation);
    scheduler.assertProjectIdle(root);
    if (chatUsingProject(root)) throw new Error('Дождитесь завершения работы в основной папке проекта.');
    if (name==='git.create' || name==='git.switch') return ProjectGit.checkout(root,data.branch,name==='git.create');
    if (name==='git.stage') return ProjectGit.stage(root,data.file,data.expectedBranch);
    if (name==='git.commit') return ProjectGit.commit(root,data.message,data.expectedBranch);
    throw new Error('Неизвестная операция Git.');
  }
  if (name === 'office.materials') return store.listProjectMaterials(office.id);
  if (name === 'office.openMaterial') {
    const file = store.projectMaterialFile(office.id, data.category, data.filename);
    if (/\.(md|markdown|txt)$/i.test(file) && fs.statSync(file).size <= 4 * 1024 * 1024) return fs.readFileSync(file, 'utf8');
    shell.showItemInFolder(file);
    return null;
  }
  if (name === 'office.uploadMaterials') {
    const category = materialCategories.find(item => item.id === data.category);
    if (!category) throw new Error('Неизвестная папка материалов.');
    if (!store.project(office.id)) throw new Error('Привяжите папку проекта.');
    const choice = data.droppedPaths ? { filePaths: data.droppedPaths } : await dialog.showOpenDialog(win, { title: 'Добавить файлы в «' + category.name + '»',
      properties: ['openFile', 'multiSelections'] });
    if (choice.canceled) return;
    if (scheduler.deleting.has(office.id)) throw new Error('Дождитесь завершения удаления в этом офисе.');
    return store.uploadProjectMaterials(office.id, category.id, choice.filePaths);
  }
  if (name === 'office.clearAvatar') return store.setOfficeAvatar(office.id, '');
  if (name === 'office.chooseAvatar') return pickAvatar(win, 'Картинка офиса');
  if (name === 'office.setAvatar') return store.setOfficeAvatar(office.id,data.avatar);
  if (name === 'office.folder') {
    assertCanBind(office);
    const choice = await pickProjectFolder(win, 'Корневая папка проекта «' + office.name + '»', store.project(office.id) || undefined);
    if (!choice) return false;
    assertCanBind(office);
    store.bind(office.id, choice.path);
    return true;
  }
  if (name === 'office.duty') return scheduler.duty.configure(office,data);
  if (name === 'tripo.reuse') {
    const source=office.tasks.find(t=>t.id===data.taskId);
    if(!source || !scheduler.tripo.info(office).gallery.some(item=>item.taskId===source.id && item.status==='success'))
      throw Error('Нет готовой генерации Tripo у исходной карточки.');
    return require('./tripo-reuse.cjs').apply(scheduler,office,source,data.cardIds);
  }
  if (name === 'tripo.thumbnail') return scheduler.tripo.gallery.thumbnail(office,data.id);
  if (name === 'tripo.preview') {
    const bytes=await scheduler.tripo.gallery.load(office,data.id,'model');
    if (bytes.length>48*1024*1024) throw Error('Модель больше 48 МБ. Скачайте GLB для просмотра в редакторе.');
    return bytes;
  }
  if (name === 'tripo.cost') return scheduler.tripo.gallery.setCost(office,data.id,data.cost);
  if (name === 'tripo.status') return scheduler.tripo.gallery.load(office,data.id,'refresh');
  if (name === 'tripo.download') {
    const {row}=scheduler.tripo.gallery.locate(office,data.id);
    const format=data.format;
    if (!['glb','fbx'].includes(format)) throw Error('Выберите GLB или FBX.');
    const stem=String(row.cardId).replace(/[^a-zA-Z0-9а-яА-Я_-]/g,'_')+'-Tripo-'+data.id.slice(0,8);
    const result=await dialog.showSaveDialog(win,{title:'Сохранить модель Tripo',
      defaultPath:path.join(app.getPath('downloads'),stem+'.'+format),
      filters:[{name:format.toUpperCase(),extensions:[format]}]});
    if (result.canceled || !result.filePath) return false;
    await scheduler.tripo.gallery.save(office,data.id,format,result.filePath);
    return true;
  }
  if (name === 'tripo.cancel') return scheduler.tripo.cancelLogin(office);
  if (name === 'tripo.configure') return scheduler.tripo.configure(office,data);
  if (name === 'tripo.balance') return scheduler.tripo.refresh(office);
  if (name === 'tripo.disconnect') return scheduler.tripo.forget(office,data.mode);
  if (name === 'office.pause') {
    office.paused = data.paused === true;
    delete office.pauseReason;
    store.save();
    return;
  }
  if (name === 'tag.add') return store.addTag(office.id, data.name);
  if (name === 'tag.remove') return store.removeTag(office.id, data.tag);
  if (name === 'skill.setEnabled') return store.setSkillEnabled(office.id, data.skillId, data.enabled);
  // A limit affects future dispatch only. Keep other profile edits locked during a run.
  if (name === 'agent.limit') return store.setAgentTaskLimit(office.id, data.agentId, data.maxParallelTasks);
  if (name === 'agent.save' || name === 'agent.remove') {
    const id = name === 'agent.save' ? data.agent.id : data.agentId;
    if (id && office.tasks.some(t => t.activeAgentId === id)) throw new Error('Сначала дождитесь завершения работы агента.');
    if (name === 'agent.save') return store.saveAgent(office.id, data.agent);
    if (office.tasks.some(t => t.workerId === id && ['In Progress', 'Review / Testing'].includes(t.status))) {
      throw new Error('У исполнителя есть незавершённая карточка. Верните её в Created или дождитесь проверки.');
    }
    office.agents = office.agents.filter(a => a.id !== id);
    store.save();
    return;
  }
  if (name === 'task.save') return store.saveTask(office.id, data.task);
  if (name === 'task.acceptanceTemplates') return store.editAcceptanceTemplates(office.id, data);
  if (name === 'task.pickAttachments') {
    const result = await dialog.showOpenDialog(win, { title: 'Выбрать вложения', properties: ['openFile', 'multiSelections'] });
    return result.canceled ? [] : result.filePaths.map(file => ({path:file,name:path.basename(file)}));
  }
  if (name === 'task.attachmentPreview') {
    const file = data.id ? store.file(office.id, data.taskId, data.id, 'input') : data.path;
    if (typeof file !== 'string' || !path.isAbsolute(file)) return null;
    return attachmentPreview(file);
  }
  if (name === 'followUp.archive' || name === 'followUp.restore') {
    return store.setFollowUpDrafts(office.id, data.batchId, name === 'followUp.restore');
  }
  const task = store.task(office.id, data.taskId);
  if (name==='task.resetContext') {
    return scheduler.resetContext(office,task,data.agentId);
  }
  if (name==='task.advice') {
    startTaskAdvice({store,scheduler,office,task,bridge:accounts.runner(office),runs:quickChatRuns,
      changed,referenceEditor,referenceLibrary,nativeImage},data).catch(error=>console.error('Task consultation:',error.message));
    return;
  }
  if (!['task.accept','task.retryGitHandoff'].includes(name) && scheduler.accepting.has(task)) throw new Error('Дождитесь сохранения принятого результата.');
  if (name === 'task.openWorktree') {
    const folder=await scheduler.taskWorkspace(office,task);
    const error=await shell.openPath(folder);
    if (error) throw new Error(error);
    return;
  }
  if (name === 'task.copyComment') {
    const comment = task.comments.find(item=>item.id===data.id);
    const question = task.comments.flatMap(item=>item.questions||[]).find(item=>item.id===data.id);
    const text = comment?.text || comment?.questions?.[0]?.text || question?.text;
    if (!text) throw new Error('Текст сообщения не найден.');
    clipboard.writeText(text);
    return;
  }
  if (name === 'task.markupSource') return markupSource(store,office.id,task.id,data.id,data.kind);
  if (name === 'task.sendMarkup') return store.sendMarkupFeedback(office.id,task,data.text,data.images);
  if (name === 'task.sendDiscussionFiles') return store.sendDiscussionFiles(office.id,task,{ ...data, discuss: true });
  if (name === 'task.accept') return scheduler.acceptResult(office, task, data.versionId);
  if (name === 'task.selectReferences') {
    if (!Array.isArray(data.fileIds) || !data.fileIds.length) throw Error('Выберите хотя бы один файл.');
    return store.selectReferences(office,task,data.versionId,data.fileIds);
  }
  if (name === 'task.retryGitHandoff') return scheduler.retryGitHandoff(office,task);
  if (name === 'task.reviseImage') return store.requestImageRevision(office.id,task,data);
  if (name === 'task.previewModel') {
    const record = task.outputs.find(item => item.id === data.id);
    if (!record || !/\.(glb|gltf|obj|stl)$/i.test(record.name)) throw new Error('Формат модели не поддерживается для предпросмотра.');
    const file = store.file(office.id,task.id,record.id,'output');
    const expected = path.join(fs.realpathSync.native(store.dataRoot),path.relative(store.dataRoot,file));
    const info = fs.lstatSync(file);
    if (!info.isFile() || path.relative(expected,fs.realpathSync.native(file)) || info.size > 48 * 1024 * 1024) {
      throw new Error('Предпросмотр модели недоступен.');
    }
    return fs.promises.readFile(file);
  }
  if (name === 'task.matchResultFiles') return store.compareResultFiles(office.id,task,data.pairs);
  if (name === 'followUp.plan') return store.followUpPlan(office.id, task, data.versionId);
  if (name === 'followUp.create') return store.createFollowUps(office.id, task, data);
  if (name === 'task.sendMessage') return data.questionId
    ? store.answerClarification(task, data.questionId, data.text)
    : store.sendFeedback(office.id, task, data.text);
  if (name === 'task.reviseFromComment') return store.requestRevision(office.id, task, '', [], [], undefined, data.sourceId);
  if (name === 'task.comment') {
    return scheduler.sendComment(office, task, data);
  }
  if (name === 'task.readResult') {
    if (data.preview && !['project', 'output'].includes(data.kind)) return null;
    const file = data.kind === 'project' ? store.projectResultFile(office.id, task, data.id, false,
      task.branchWorkspace ? await scheduler.taskWorkspace(office,task) : undefined)
      : store.file(office.id, task.id, data.id, data.kind);
    if (!fs.existsSync(file)) throw new Error('Файл результата отсутствует.');
    const readable = /\.(md|markdown|txt|[cm]?[jt]sx?|py|cs|c|cpp|h|hpp|java|kt|swift|rs|go|lua|gd|shader|hlsl|glsl|css|html?|xml|json|ya?ml|toml|sql|ps1|sh|rb|php|ini|cfg|vue|svelte)$/i.test(file);
    if (data.preview) {
      if (!readable || !fs.statSync(file).isFile()) return null;
      if (data.kind === 'output') {
        const expected = path.join(fs.realpathSync.native(store.dataRoot), path.relative(store.dataRoot, file));
        if (path.relative(expected, fs.realpathSync.native(file))) return null;
      }
      const fd = fs.openSync(file, 'r');
      try {
        const bytes = Buffer.alloc(65536);
        const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
        return bytes.subarray(0, count).toString('utf8');
      } finally { fs.closeSync(fd); }
    }
    if (!readable || fs.statSync(file).size > 4 * 1024 * 1024) {
      shell.showItemInFolder(file);
      return null;
    }
    return fs.readFileSync(file, 'utf8');
  }
  if (name === 'task.assignAdmin') return store.assignAdmin(office,task,data.agentId);
  if (name === 'task.delete') return scheduler.remove(office.id, task.id);
  if (name === 'task.route' || name === 'task.move') {
    if (quickChatRuns.has(office.id+'/'+task.id+'/advice')) quickChatRuns.get(office.id+'/'+task.id+'/advice').controller.abort();
    return scheduler.route(office,task,{status:data.status,pause:data.pause===true,resume:data.resume===true,agentId:data.agentId,versionId:data.versionId});
  }
  if (name === 'task.attach') {
    const result = data.droppedPaths ? { filePaths: data.droppedPaths } : await dialog.showOpenDialog(win, { title: 'Прикрепить материалы задачи', properties: ['openFile', 'multiSelections'] });
    if (!result.canceled) for (const f of result.filePaths) store.addFile(office.id, task.id, f, path.basename(f), false);
    return;
  }
  if (name === 'task.open') {
    const file = store.file(office.id, task.id, data.id, data.kind);
    if (!fs.existsSync(file)) throw new Error('Файл отсутствует в папке данных офиса.');
    if (/\.(png|jpe?g|gif|webp|avif|bmp|pdf|txt|mp[34]|wav|mov|webm)$/i.test(file)) {
      const error = await shell.openPath(file);
      if (error) throw new Error(error);
    } else shell.showItemInFolder(file);
    return;
  }
  if (name === 'task.saveResultFile') {
    const kind = data.kind === 'input' ? 'input' : 'output';
    const record = (kind === 'input' ? task.attachments : task.outputs).find(file => file.id === data.id);
    const source = store.file(office.id, task.id, data.id, kind);
    if (!fs.existsSync(source)) throw new Error('Файл результата отсутствует.');
    const result = await dialog.showSaveDialog(win, { title: 'Сохранить файл результата',
      defaultPath: path.join(app.getPath('downloads'), path.basename(record.name)) });
    if (!result.canceled && result.filePath) await fs.promises.copyFile(source, result.filePath);
    return;
  }
  if (name === 'task.export') {
    const result = await dialog.showOpenDialog(win, { title: 'Куда сохранить результат задачи?', properties: ['openDirectory', 'createDirectory'] });
    if (result.canceled) return;
    const folder = store.exportBatch(office.id, task.id, data.id, result.filePaths[0]);
    shell.showItemInFolder(folder);
    return { folder };
  }
  throw new Error('Неизвестное действие.');
}

async function boot() {
  store = new Store(dataRoot, localRoot);
  protocol.handle('minion-media', request => imageResponse(store, request));
  nativeTheme.themeSource = appTheme();
  accounts = new ChatAccounts({localRoot, createBridge:createCodexBridge, onChange:changed});
  scheduler = new Scheduler({ store, getBridge:office => accounts.runner(office),
    tripo:new TripoBridge({store,openBrowser:url=>openBrowser(url,'tripo-login'),safeStorage:require('electron').safeStorage,onChange:changed}),
    adviceBusy:(office,task)=>quickChatRuns.has(office.id+'/'+task.id+'/advice'),
    getModels:office => accounts.forOffice(office)?.models || [], onChange: changed,
    getAccount:office => {
      const session=accounts.forOffice(office);
      if (!session) return;
      const {id,account,bridge}=session;
      const legacyHome=id===primaryId && bridge.home===path.resolve(localRoot,'codex') &&
        !fs.existsSync(path.join(localRoot,'separate-account')) ? desktopHome() : undefined;
      return {id,email:account.email?.toLowerCase(),home:bridge.home,legacyHome};
    },
    computerUse: macDesktop && createComputerUse(macDesktop),
    readResultFile: (file,name,args,signal) => readMaterial(file,name,args,nativeImage,signal),
    runtimeRoot: app.isPackaged ? portableRoot : undefined,
    referenceTools: (...args) => projectWindows.values().next().value.editor.agentTool(...args) });
  scheduler.recover();
  notifications.sync(store.state.offices,scheduler.approvals);
  // Release bindings left by earlier builds or an interrupted process before any window can dispatch work.
  for (const root of new Set(store.state.offices.map(office=>store.project(office.id)))) {
    await ProjectGit.releaseIdleWorktrees(root,localRoot).catch(error=>console.warn('Git worktrees:',error.message));
  }
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setSpellCheckerEnabled(true);
  const spellingLanguages = ['ru','en-US'].filter(language=>session.defaultSession.availableSpellCheckerLanguages.includes(language));
  if (spellingLanguages.length) session.defaultSession.setSpellCheckerLanguages(spellingLanguages);
  await openProjectWindow();
  if (app.isPackaged) {
    const checkUpdate = () => {
      const requested = updateRequest();
      if (!requested || requested === startingRequest || restartPending) return;
      restartPending = true;
      scheduler.pauseDispatch();
      restartWhenIdle();
    };
    fs.watchFile(updateSignal, { interval: 750, persistent: false }, checkUpdate);
    checkUpdate();
  }
  scheduler.start();
  refreshAccounts();
  accountTimer = setInterval(refreshAccounts, 60_000);
  accountTimer.unref();
}

async function openProjectWindow(projectId) {
  if (quitting) throw new Error('MinionHub завершает работу.');
  const windowPage = projectId ? page + '?project=' + encodeURIComponent(projectId) : page;
  let chatWindow, chatWindowState;
  const win = new BrowserWindow({ title: 'Minion hub', width: 1450, height: 900, minWidth: 860, minHeight: 600,
    show: false, backgroundColor: windowBackground(), icon,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const referenceEditor = createReferenceView(win, referenceLibrary, id => store.office(id), officeId => {
    if (!win.isDestroyed()) win.webContents.send('office:refdi-detached', officeId);
  }, () => store.state.userAvatar, url => openBrowser(url,'reference-board-link'));
  let viewsClosed = false;
  let closingViews;
  const closeViews = () => closingViews ??= (async () => {
    const panel = chatWindow;
    if (panel && !panel.isDestroyed()) {
      await new Promise(resolve => {
        panel.once('closed', resolve);
        panel.close();
      });
    }
    try { await referenceEditor.close(); }
    finally { viewsClosed = true; }
  })();
  projectWindows.set(win, {editor:referenceEditor, closeViews,
    chatFor:id=>chatWindowState?.officeId===id && chatWindow && !chatWindow.isDestroyed() && chatWindow,
    notify() {
      if (!win.isDestroyed()) win.webContents.send('office:changed');
      if (chatWindow && !chatWindow.isDestroyed()) chatWindow.webContents.send('office:changed');
    }
  });
  win.once('closed', () => projectWindows.delete(win));
  win.on('close', event => {
    if (viewsClosed) return;
    event.preventDefault();
    if (projectWindows.size === 1) app.quit();
    else void closeViews().finally(() => { if (!win.isDestroyed()) win.close(); });
  });
  let lastRendererRecovery = 0;
  win.webContents.on('render-process-gone', (_event, details) => {
    if (quitting || details.reason === 'clean-exit' || Date.now()-lastRendererRecovery<30000) return;
    lastRendererRecovery=Date.now();
    processEvent('main-renderer-reload');
    win.webContents.reload();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => { if (url !== windowPage) event.preventDefault(); });
  addSpellingMenu(win);
  function rememberView(event,view) {
    const source=BrowserWindow.fromWebContents(event.sender);
    if ((source===win || source===chatWindow) && Array.isArray(view?.chatIds)) visibleViews.set(source,view);
  }
  win.webContents.ipc.on('office:visible-view',rememberView);
  async function handleAction(event, name, data) {
    const detached = event.sender === chatWindow?.webContents && event.senderFrame?.url === chatPage;
    if (!detached && (event.sender !== win.webContents || event.senderFrame?.url !== windowPage)) throw new Error('Неизвестное окно.');
    if (name === 'image.downloadDrop') return downloadDroppedImage(data.url);
    if (name === 'image.stageDrop' && !detached) return action(win, referenceEditor, name, data);
    if (['chat.file.attach','chat.file.save'].includes(name)) {
      if (detached && data?.officeId!==chatWindowState?.officeId) throw new Error('Выбран другой проект чата.');
      const office=store.office(data.officeId);
      if (name==='chat.file.attach') return attachChatFile(localRoot,office.id,data.chatId,data.path);
      const file=await getChatFile(localRoot,office.id,data.chatId,data.fileId);
      const choice=await dialog.showSaveDialog(detached?chatWindow:win,{defaultPath:path.join(app.getPath('downloads'),file.name)});
      if (!choice.canceled && choice.filePath) await fs.promises.copyFile(file.filename,choice.filePath);
      return;
    }
    if (detached && !['snapshot','chat.ask','chat.stop','chat.window.state','chat.window.mode','chat.window.return','chat.window.close'].includes(name)) {
      throw new Error('Это действие доступно в основном окне.');
    }
    if (name === 'office.contextMenu') {
      store.office(data.officeId);
      return new Promise(resolve => {
        const menu = Menu.buildFromTemplate([
          {label:'Открыть в новом окне', click:() => resolve('open')},
          {type:'separator'},
          {label:'Редактировать проект', click:() => resolve('edit')},
          {label:'Удалить проект…', click:() => resolve('delete')}
        ]);
        menu.popup({window:win, callback:() => setImmediate(() => resolve(null))});
      });
    }
    if (name === 'office.openWindow') return openProjectWindow(store.office(data.officeId).id);
    if (name === 'chat.window.open' && !detached) {
      if (chatWindow && !chatWindow.isDestroyed()) { chatWindow.focus(); return; }
      if (quitting) throw new Error('MinionHub завершает работу.');
      if (!store.state.offices.some(office=>office.id===data?.officeId)) throw new Error('Выберите проект для чата.');
      const inside=data?.windowMode==='float';
      const panel = new BrowserWindow({title:'Чат MinionHub',width:390,height:660,minWidth:320,minHeight:300,
        frame:false,parent:inside?win:undefined,alwaysOnTop:!inside,skipTaskbar:inside,show:false,backgroundColor:windowBackground(),
        webPreferences:{preload:path.join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
      chatWindow=panel;
      panel.webContents.ipc.on('office:visible-view',rememberView);
      panel.webContents.ipc.handle('office:action', handleAction);
      addSpellingMenu(panel);
      chatWindowState={...data,windowMode:inside?'float':'detach'};
      const keepInside=()=>{
        if (panel.isDestroyed() || win.isDestroyed() || chatWindowState?.windowMode!=='float') return;
        const area=win.getContentBounds(), bounds=panel.getBounds();
        const width=Math.min(bounds.width,area.width);
        const height=Math.min(bounds.height,area.height);
        const x=Math.max(area.x,Math.min(bounds.x,area.x+area.width-width));
        const y=Math.max(area.y,Math.min(bounds.y,area.y+area.height-height));
        if(x!==bounds.x || y!==bounds.y || width!==bounds.width || height!==bounds.height) panel.setBounds({x,y,width,height});
      };
      if(inside) {
        const area=win.getContentBounds(), zoom=win.webContents.getZoomFactor();
        const {x,y}=data.position||{};
        panel.setPosition(Number.isFinite(x)?Math.round(area.x+x*zoom):area.x+area.width-405,
          Number.isFinite(y)?Math.round(area.y+y*zoom):area.y+72);
        keepInside();
      }
      panel.on('move',keepInside);
      panel.on('resize',keepInside);
      win.on('resize',keepInside);
      win.on('move',keepInside);
      panel.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      panel.webContents.on('will-navigate',(event,url)=>{if(url!==chatPage) event.preventDefault();});
      panel.once('closed',()=>{
        win.removeListener('resize',keepInside);
        win.removeListener('move',keepInside);
        chatWindow=null;
        chatWindowState=null;
        if(!quitting && !win.isDestroyed()) win.webContents.send('office:chat-window-closed');
      });
      panel.once('ready-to-show',()=>panel.show());
      try { await panel.loadURL(chatPage); }
      catch(error) { if(!panel.isDestroyed()) panel.destroy(); throw error; }
      return;
    }
    if (name === 'chat.window.state' && detached) return chatWindowState;
    if (name === 'chat.window.mode' && detached) {
      if (!['float','detach'].includes(data.mode)) throw new Error('Неизвестный режим чата.');
      const inside=data.mode==='float';
      chatWindowState.windowMode=data.mode;
      chatWindow.setAlwaysOnTop(!inside);
      chatWindow.setParentWindow(inside?win:null);
      chatWindow.setSkipTaskbar(inside);
      if(inside) chatWindow.emit('move');
      return;
    }
    if (name === 'chat.window.return' && detached) {
      if(!['dock','float','full','close'].includes(data?.mode)) throw new Error('Неизвестный режим чата.');
      win.webContents.send('office:chat-window-return',{...data,officeId:chatWindowState.officeId});
      chatWindow.close();
      if(data.mode!=='close') show(win);
      return;
    }
    if (name === 'chat.window.close' && detached) {
      chatWindow.close();
      return;
    }
    if (name === 'preview.ready') return acknowledgePreview();
    if (name === 'chat.ask' && detached && data?.officeId!==chatWindowState?.officeId) throw new Error('Выбран другой проект чата.');
    try {
      const result=await action(win,referenceEditor,name,data);
      if (name==='chat.ask' && !quitting)
        notifications.chat(store.state.offices.find(o=>o.id===data.officeId),data.chatId,result,win.id);
      return result;
    } finally { if (!['snapshot','tripo.thumbnail','tripo.preview','tripo.download', 'computer.testCapture', 'computer.status', 'computer.request', 'computer.settings', 'app.openExternal', 'task.copyComment', 'task.readResult', 'task.previewModel', 'task.matchResultFiles', 'task.markupSource', 'task.pickAttachments', 'task.attachmentPreview', 'office.materials', 'git.inspect', 'git.branches', 'git.read', 'office.openMaterial', 'followUp.plan', 'refdi.embed', 'refdi.selectedImage', 'refdi.boards', 'refdi.home', 'refdi.create'].includes(name)) changed(); }
  }
  win.webContents.ipc.handle('office:action', handleAction);
  win.once('ready-to-show', () => {
    if (!projectId && process.argv.includes('--background')) win.showInactive();
    else show(win);
  });
  try { await win.loadURL(windowPage); }
  catch (error) { win.close(); throw error; }

}

if (single && checkComputer) {
  // Probe this signed executable without starting the scheduler or opening the user's board.
  app.whenReady().then(async()=>{
    const permissions=process.argv.includes('--request-access') ? macDesktop.request() : macDesktop.status();
    const frame=permissions.screen ? (await macDesktop.capture()).frame : null;
    console.log(JSON.stringify({ ...permissions, capture:frame && {width:frame.width,height:frame.height} }));
  }).catch(error=>console.error(error.message)).finally(()=>app.quit());
  app.once('quit',()=>fs.rmSync(rendererProfile,{recursive:true,force:true}));
} else if (single) {
  try { crashReporter.start({uploadToServer:false}); }
  catch (error) { processEvent('crash-reporter-unavailable',{code:error.code}); }
  processEvent('start',{electron:process.versions.electron});
  watchBrowserProcesses();
  app.on('render-process-gone', (_event, contents, {reason,exitCode}) => {
    if(reason!=='clean-exit') processEvent('renderer-exit',{contentsId:contents.id,reason,exitCode,quitting});
  });
  app.on('child-process-gone', (_event, {type,reason,exitCode}) => {
    if(reason!=='clean-exit') processEvent('child-exit',{type,reason,exitCode,quitting});
  });
  app.on('second-instance', () => show());
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (stopped) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    processEvent('quit-start',{relaunch:relaunchOnQuit});
    scheduler?.tripo.close();
    clearTimeout(restartTimer);
    fs.unwatchFile(updateSignal);
    clearInterval(accountTimer);
    clearTimeout(changeTimer);
    for (const run of quickChatRuns.values()) run.controller.abort();
    Promise.allSettled([gpuProjects.stopAll(),scheduler?.stop(), ...[...projectWindows.values()].map(workspace => workspace.closeViews())]).finally(() => {
      accounts?.close();
      if (relaunchOnQuit) {
        const args = process.argv.slice(1).filter(arg=>arg!=='--background');
        app.relaunch({args:[...args,'--background']});
      }
      processEvent('quit-ready',{relaunch:relaunchOnQuit});
      stopped = true;
      app.quit();
    });
  });
  app.whenReady().then(boot).catch(error => {
    dialog.showErrorBox('Minion hub', error.message);
    app.quit();
  });
}
