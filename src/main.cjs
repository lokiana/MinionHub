const { app, BrowserWindow, Menu, ipcMain, dialog, shell, clipboard, nativeImage, nativeTheme, session, protocol } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Store, required, CLARIFICATION, materialCategories, isProtectedTag, agentInstructionLimit } = require('./store.cjs');
const { resultVersions } = require('./results.cjs');
const { Scheduler } = require('./scheduler.cjs');
const { CodexBridge, normalizeWeeklyLimit } = require('./codex.cjs');
const { imageResponse, markupSource } = require('./media.cjs');
const { createReferenceLibrary } = require('./reference-library.cjs');
const { createReferenceView } = require('./reference-view.cjs');

protocol.registerSchemesAsPrivileged([{ scheme: 'minion-media', privileges: { standard: true, secure: true } }]);

const portableRoot = app.isPackaged ? path.dirname(process.execPath) : path.resolve(__dirname, '..');
const localRoot = process.env.MINION_HUB_LOCAL || path.join(process.env.LOCALAPPDATA || path.join(app.getPath('appData'), '..', 'Local'), 'MinionHub');
const dataRoot = process.env.MINION_HUB_DATA || path.join(portableRoot, 'data');
const page = pathToFileURL(path.join(__dirname, 'ui', 'index.html')).href;
const icon = path.join(__dirname, 'office.png');
const rendererProfile = path.resolve(localRoot, 'desktop');
const ownCodexHome = path.resolve(localRoot, 'codex');
const ownAccountMarker = path.join(localRoot, 'separate-account');
let referenceEditor;
const referenceLibrary = createReferenceLibrary({ root: path.join(localRoot, 'reference-boards'),
  legacySettings: path.join(app.getPath('appData'), 'RefDi', 'settings.json'),
  legacyDefault: path.join(app.getPath('documents'), 'RefDi Projects'),
  onChange: (...args) => referenceEditor?.publish(...args) });
let usingSharedAccount;
fs.mkdirSync(rendererProfile, { recursive: true });
app.setName('Minion hub');
app.setPath('userData', rendererProfile);
app.setAppUserModelId('MinionHub.Desktop');
const single = app.requestSingleInstanceLock();
if (!single) app.quit();

let win, store, bridge, scheduler, accountTimer, changeTimer, refreshPromise;
let limitTimer, limitRequest, weeklyLimit = null, limitRevision = 0;
let quitting = false, stopped = false, modelStamp = 0;
let restartTimer;
let restartPending = false, restartAcknowledged = false;
const updateSignal = path.join(__dirname, '..', '.restart-request');
function updateRequest() {
  try { return fs.readFileSync(updateSignal, 'utf8').trim(); }
  catch (error) {
    if (error.code !== 'ENOENT') console.warn('Cannot read MinionHub restart request:', error.code);
    return '';
  }
}
const startingRequest = app.isPackaged ? updateRequest() : '';
function restartWhenIdle() {
  clearTimeout(restartTimer);
  if (quitting) return;
  if (scheduler.running.size || scheduler.deleting.size) {
    restartTimer = setTimeout(restartWhenIdle, 1000);
    return;
  }
  const args = process.argv.slice(1).filter(arg=>arg!=='--background');
  app.relaunch({ args: [...args, '--background'] });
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
let account = { signedIn: false, plan: null, authMode: null }, models = [];
function changed() {
  if (!changeTimer) changeTimer = setTimeout(() => {
    changeTimer = null;
    if (win && !win.isDestroyed()) win.webContents.send('office:changed');
  }, 70);
}
function show() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function appTheme() { return store.state.theme === 'light' ? 'light' : 'dark'; }
function windowBackground() { return appTheme() === 'dark' ? '#12151b' : '#f8f7f3'; }
function snapshot() {
  const limit = account.signedIn && weeklyLimit && (!weeklyLimit.resetsAt || Date.parse(weeklyLimit.resetsAt) > Date.now())
    ? weeklyLimit : null;
  return { theme: appTheme(), userAvatar: store.state.userAvatar, account: { ...account, weeklyLimit: limit }, models, approvals: scheduler.approvals,
    participants: scheduler.participants, activeModelRuns: scheduler.activeModelRuns, skills: store.state.skills,
    offices: store.state.offices.map(office => ({ ...office, projectPath: store.project(office.id),
      removableTags: office.tags.filter(tag => !isProtectedTag(tag)),
      followUpBatches: store.followUpSummary(office),
      tasks: office.tasks.map(task => ({ ...task, versions: resultVersions(task) })) })) };
}
function receiveLimits(raw) {
  if (!account.signedIn || quitting) return;
  const value = normalizeWeeklyLimit(raw);
  if (value) {
    ++limitRevision;
    weeklyLimit = value;
    changed();
  }
}
function refreshLimits() {
  if (!account.signedIn || quitting) return;
  if (limitRequest) return limitRequest;
  const revision = limitRevision;
  limitRequest = bridge.rateLimits().then(raw => {
    if (revision === limitRevision && account.signedIn) weeklyLimit = normalizeWeeklyLimit(raw);
  }, () => {
    if (revision === limitRevision) weeklyLimit = null;
  }).finally(() => { limitRequest = null; if (!quitting) changed(); });
  return limitRequest;
}
function refreshAccount(forceModels = false) {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const previous = account.signedIn;
      account = await bridge.account();
      if (quitting) return;
      if (account.signedIn) {
        if (!previous || forceModels) void refreshLimits();
        if (!previous || forceModels || Date.now() - modelStamp > 15 * 60_000) {
          try { models = await bridge.models(); modelStamp = Date.now(); }
          catch (e) { account.error = 'Список моделей недоступен. ' + e.message; }
        }
        if (!quitting && !restartPending) scheduler.start();
      } else {
        ++limitRevision;
        weeklyLimit = null;
        models = [];
        if (previous) await scheduler.stop();
      }
    } catch (e) {
      account = { ...account, error: e.message, signedIn: false };
      ++limitRevision;
      weeklyLimit = null;
      models = [];
      if (!quitting) await scheduler.stop();
    } finally { refreshPromise = null; changed(); }
  })();
  return refreshPromise;
}
function assertCanBind(office) {
  if (store.project(office.id)) throw new Error('Папка проекта уже привязана к этому офису.');
  if (office.tasks.some(t => t.activeAgentId)) {
    throw new Error('Сначала завершите активную работу или верните её карточку в Created.');
  }
}
async function pickProjectFolder(title) {
  const choice = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] });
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

async function pickAvatar(title) {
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
function createCodexBridge() {
  usingSharedAccount = !process.env.MINION_HUB_CODEX_HOME && !fs.existsSync(ownAccountMarker);
  const home = path.resolve(process.env.MINION_HUB_CODEX_HOME || (usingSharedAccount ?
    process.env.CODEX_HOME || path.join(app.getPath('home'), '.codex') : ownCodexHome));
  fs.mkdirSync(home,{recursive:true});
  const bundled = path.join(process.resourcesPath,'codex','bin','codex.exe');
  return new CodexBridge({binary:fs.existsSync(bundled)?bundled:'codex.exe',home,
    fileAuth:home===ownCodexHome,onRateLimits:receiveLimits});
}

async function pickAgentInstructions() {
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

async function action(name, data = {}) {
  if (name === 'snapshot') return snapshot();
  if (quitting) throw new Error('Офис завершает работу.');
  if (name === 'refdi.embed' && !data.officeId) return referenceEditor.set(null);
  if (name === 'app.openExternal') {
    const url = typeof data.url === 'string' ? URL.parse(data.url) : null;
    if (!url || !['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
      throw new Error('Поддерживаются только ссылки на веб-страницы.');
    }
    return shell.openExternal(url.href);
  }
  if (name === 'profile.chooseAvatar') return pickAvatar('Аватарка профиля');
  if (name === 'profile.setAvatar') return store.setUserAvatar(data.avatar);
  if (name === 'profile.clearAvatar') return store.setUserAvatar('');
  if (name === 'agent.pickAvatar') return pickAvatar('Аватарка агента');
  if (name === 'agent.pickInstructions') return pickAgentInstructions();
  if (name === 'app.theme') {
    if (!['light', 'dark'].includes(data.theme)) throw new Error('Выберите светлую или тёмную тему.');
    store.state.theme = data.theme;
    store.save();
    nativeTheme.themeSource = appTheme();
    win.setBackgroundColor(windowBackground());
    return;
  }
  if (name === 'account.refresh') { await refreshAccount(true); if (limitRequest) await limitRequest; return; }
  if (name === 'account.logout') {
    if (refreshPromise) await refreshPromise;
    if (scheduler.running.size) throw new Error('Дождитесь завершения текущей работы агентов, чтобы сменить аккаунт.');
    scheduler.pauseDispatch();
    try {
      if (usingSharedAccount) {
        fs.mkdirSync(ownCodexHome,{recursive:true});
        fs.writeFileSync(ownAccountMarker,'MinionHub uses its own sign-in.',{flag:'wx'});
        const previous=bridge;
        bridge=createCodexBridge();
        scheduler.bridge=bridge;
        previous.shutdown();
      } else await bridge.logout();
    } catch (error) {
      if (account.signedIn) scheduler.start();
      throw error;
    }
    clearInterval(accountTimer);
    accountTimer=null;
    ++limitRevision;
    weeklyLimit=null;
    modelStamp=0;
    models=[];
    account={signedIn:false,authMode:null,plan:null,email:null};
    await scheduler.stop();
    return;
  }
  if (name === 'account.login') {
    const { url } = await bridge.login();
    const auth = new URL(url);
    if (auth.protocol !== 'https:' || !/(^|\.)(openai\.com|chatgpt\.com)$/i.test(auth.hostname)) throw new Error('Неизвестный адрес страницы входа.');
    await shell.openExternal(auth.href);
    clearInterval(accountTimer);
    let checks = 0;
    accountTimer = setInterval(async () => {
      await refreshAccount();
      if (account.signedIn || ++checks >= 120) { clearInterval(accountTimer); accountTimer = null; }
    }, 4000);
    return;
  }
  if (name === 'approval') {
    if (!scheduler.decideApproval(data.id, data.allow === true)) throw new Error('Запрос уже закрыт.');
    return;
  }
  if (name === 'office.pickFolder') return pickProjectFolder('Выберите папку проекта для нового офиса');
  if (name === 'office.create') {
    return store.createOffice(data.name, required(data.projectPath, 'Папка проекта'), data.description);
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
  if (name === 'refdi.embed') return referenceEditor.set({
    officeId: office.id, theme: appTheme(), canAttach: data.canAttach === true, visible: data.visible === true, bounds: data.bounds
  });
  if (name === 'refdi.boards') return referenceLibrary.info(office);
  if (name === 'refdi.addImages') return referenceEditor.act(office, 'addImages');
  if (name === 'refdi.home') return referenceEditor.act(office, 'home');
  if (name === 'refdi.create') return referenceEditor.act(office, 'create');
  if (name === 'refdi.selectedImage') {
    const { projectId, layers } = await referenceEditor.act(office, 'selection') || {};
    if (!projectId || layers?.length !== 1 || layers[0].type !== 'image') throw new Error('Выберите один слой с изображением на доске.');
    return { projectId, layerId: layers[0].id, name: layers[0].name };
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
  if (name === 'office.delete') return scheduler.remove(office.id);
  if (name === 'office.tagColor') return store.setTagColor(office.id, data.tag, data.color);
  if (name === 'office.profile') return store.saveOfficeProfile(office.id, data);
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
    const choice = await dialog.showOpenDialog(win, { title: 'Добавить файлы в «' + category.name + '»',
      properties: ['openFile', 'multiSelections'] });
    if (choice.canceled) return;
    if (scheduler.deleting.has(office.id)) throw new Error('Дождитесь завершения удаления в этом офисе.');
    return store.uploadProjectMaterials(office.id, category.id, choice.filePaths);
  }
  if (name === 'office.clearAvatar') return store.setOfficeAvatar(office.id, '');
  if (name === 'office.chooseAvatar') return pickAvatar('Картинка офиса');
  if (name === 'office.setAvatar') return store.setOfficeAvatar(office.id,data.avatar);
  if (name === 'office.folder') {
    assertCanBind(office);
    const choice = await pickProjectFolder('Папка проекта для «' + office.name + '»');
    if (choice) { assertCanBind(office); store.bind(office.id, choice.path); }
    return;
  }
  if (name === 'office.pause') {
    office.paused = data.paused === true;
    delete office.pauseReason;
    store.save();
    return;
  }
  if (name === 'tag.add') return store.addTag(office.id, data.name);
  if (name === 'tag.remove') return store.removeTag(office.id, data.tag);
  if (name === 'skill.setEnabled') return store.setSkillEnabled(office.id, data.skillId, data.enabled);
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
  if (name === 'task.comment') {
    return store.sendComment(task, { ...data, discuss: true });
  }
  if (name === 'task.readResult') {
    if (data.preview && !['project', 'output'].includes(data.kind)) return null;
    const file = data.kind === 'project' ? store.projectResultFile(office.id, task, data.id)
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
  if (name === 'task.delete') return scheduler.remove(office.id, task.id);
  if (name === 'task.move') {
    if (task.status === CLARIFICATION) throw new Error('Ответьте на все вопросы, чтобы продолжить работу.');
    if (data.status === 'Created') { await scheduler.cancelTask(office.id, task.id); return; }
    if (data.status === 'To Do' && (task.status === 'Created' || (task.status === 'Review / Testing' && !task.activeAgentId && task.blocked))) {
      if (task.status !== 'Created') await scheduler.cancelTask(office.id, task.id);
      task.status = 'To Do';
      task.queuedAt = new Date().toISOString();
      task.blocked = '';
      task.attempts = 0;
      delete task.humanDecision;
      delete task.needsDecision;
      delete task.reworkPending;
      delete task.projectLock;
      store.addComment(task, 'Вы', 'Отправлено в To Do.');
      store.save();
      return;
    }
    throw new Error('Переместите карточку из Created в To Do или верните её в Created.');
  }
  if (name === 'task.attach') {
    const result = await dialog.showOpenDialog(win, { title: 'Прикрепить материалы задачи', properties: ['openFile', 'multiSelections'] });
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
  bridge = createCodexBridge();
  scheduler = new Scheduler({ store, bridge, getModels: () => models, onChange: changed,
    runtimeRoot: app.isPackaged ? portableRoot : undefined,
    referenceTools: (...args) => referenceEditor.agentTool(...args) });
  scheduler.recover();
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({ title: 'Minion hub', width: 1450, height: 900, minWidth: 860, minHeight: 600,
    show: false, backgroundColor: windowBackground(), icon,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  referenceEditor = createReferenceView(win, referenceLibrary, id => store.office(id), officeId => {
    if (!win.isDestroyed()) win.webContents.send('office:refdi-detached', officeId);
  }, () => store.state.userAvatar);
  let closing = false;
  win.on('close', event => {
    if (closing || !referenceEditor.busy()) return;
    event.preventDefault();
    closing = true;
    referenceEditor.close().catch(console.error).finally(() => { if (!win.isDestroyed()) win.close(); });
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => { if (url !== page) event.preventDefault(); });
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ipcMain.handle('office:action', async (event, name, data) => {
    if (event.sender !== win.webContents || event.senderFrame?.url !== page) throw new Error('Неизвестное окно.');
    if (name === 'preview.ready') return acknowledgePreview();
    try { return await action(name, data); } finally { if (!['snapshot', 'app.openExternal', 'task.copyComment', 'task.readResult', 'task.previewModel', 'task.matchResultFiles', 'task.markupSource', 'task.pickAttachments', 'task.attachmentPreview', 'office.materials', 'office.openMaterial', 'followUp.plan', 'refdi.embed', 'refdi.selectedImage', 'refdi.boards', 'refdi.home', 'refdi.create'].includes(name)) changed(); }
  });
  win.once('ready-to-show', () => {
    if (process.argv.includes('--background')) win.showInactive();
    else show();
  });
  await win.loadURL(page);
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
  void refreshAccount();
  limitTimer = setInterval(refreshLimits, 60_000);
  limitTimer.unref();
}

if (single) {
  app.on('second-instance', show);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (stopped) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    clearTimeout(restartTimer);
    fs.unwatchFile(updateSignal);
    clearInterval(accountTimer);
    clearInterval(limitTimer);
    Promise.allSettled([scheduler?.stop(), referenceEditor?.close()]).finally(() => {
      bridge?.shutdown();
      stopped = true;
      app.quit();
    });
  });
  app.whenReady().then(boot).catch(error => {
    dialog.showErrorBox('Minion hub', error.message);
    app.quit();
  });
}
