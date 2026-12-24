const {cardsPerMessage}=require('./admin-limits.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const ReviewQueue = require('./review-queue.cjs');
const References = require('./reference-selection.cjs');
const { resultVersions, followUpItems } = require('./results.cjs');
const ProjectGit = require('./project-git.cjs');
const Execution = require('./execution.cjs');
const { projectContext } = require('./project-context.cjs');
const TaskRequirements = require('./ui/task-requirements.js');
const { readDefinition, copyTree, writeDefinition } = require('./skills.cjs');

const contextTag = 'Контекст';
const CLARIFICATION = 'Clarification';
const AWAITING_APPROVAL = 'Awaiting Approval';
const materialCategories = [
  { id: 'instructions', name: 'Инструкции' },
  { id: 'references', name: 'Референсы' },
  { id: 'materials', name: 'Материалы' }
];
const tags = ['Код', 'Текст', 'Изображения', 'FX', '3D', contextTag];
const kinds = ['code', 'text', 'image', 'fx', '3d'];
const followUpTags = { code: 'Код', text: 'Текст', image: 'Изображения', fx: 'FX', '3d': '3D' };
const maxFollowUps = 50;
const agentInstructionLimit = 12000;
const isUnstartedDraft = task => task.status === 'Created' && !task.activeAgentId && !task.queuedAt && !task.outputs?.length;
function resultRelativePath(file) {
  const relative = file.relativePath || file.name;
  if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/).some(part => !part || part === '..' || part === '.' || /[:\x00]/.test(part))) {
    throw new Error('Недопустимый путь результата.');
  }
  return relative.replaceAll('\\', '/');
}
const newId = () => randomUUID();
const stamp = () => new Date().toISOString();
function contextMarker(task) {
  return {
    id:newId(),time:stamp(),comment:task.comments.at(-1)?.id,advice:task.advice?.at(-1)?.id,modelRuns:task.modelRuns?.at(-1)?.id
  };
}
function resetAgentFields(task,agentId) {
  return {contextResets:{...task.contextResets,[agentId]:contextMarker(task)}};
}
function releaseDraftWorkspace(task) {
  const fields={};
  for (const key of ['gitBase','worktreeBranch','branchWorkspace','managedWorktreeId']) {
    if (Object.hasOwn(task,key)) fields[key]='';
  }
  // The next run must not replay a prompt containing the old checkout's paths.
  if (task.workerId && (task.managedWorktreeId || task.branchWorkspace || task.worktreeBranch)) {
    Object.assign(fields,resetAgentFields(task,task.workerId));
  }
  return fields;
}
function checkDraftWorkspace(task) {
  if (task.status!=='Created' || task.activeAgentId || task.contextTarget || task.gitHandoff ||
      task.pendingFeedback || task.needsDecision || task.outputs?.length || task.comments.some(c=>c.result)) {
    throw new Error('Для смены рабочей папки нужен свободный черновик без результата и привязки к другой задаче. Проверьте '+task.cardId+'.');
  }
}
const clean = value => typeof value === 'string' ? value.trim() : '';
function required(value, label) {
  const text = clean(value);
  if (!text) throw new Error('Заполните поле «' + label + '».');
  return text;
}
function fileDigest(file) {
  const digest=createHash('sha256'),buffer=Buffer.allocUnsafe(128*1024);
  const fd=fs.openSync(file,'r');
  try {
    let count;
    while ((count=fs.readSync(fd,buffer))>0) digest.update(buffer.subarray(0,count));
    return digest.digest('hex');
  } finally { fs.closeSync(fd); }
}
function fileRecord(source, name) {
  const info = fs.lstatSync(source);
  if (!info.isFile()) throw new Error('Выберите обычный файл.');
  const ext = path.extname(name);
  return { id: newId() + (/^\.[a-z0-9_-]{1,20}$/i.test(ext) ? ext : ''), name: path.basename(name), size: info.size };
}
function checkedTaskLimit(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('Укажите целое число параллельных задач от 1.');
  return value;
}
function agent(title, role, selected, writable) {
  return { id: newId(), name: title, role, tags: selected, model: '', effort: '',
    writable, fullAccess: false, computerUse: false, approvalMode: 'auto', shared: false, enabled: true, skillIds: [], allowSubagents: false, subagentModel: '' };
}
function defaults(name) {
  return { id: newId(), name, nextTaskNumber: 1, cardIdPrefixes: [], tags: [...tags], tagColors: {}, enabledSkillIds: [], agents: [
    agent('Редактор текста', 'worker', ['Текст'], true),
    agent('Ревьюер', 'reviewer', [...tags], false),
    agent('Генератор изображений', 'worker', ['Изображения'], true),
    agent('Редактор контекста', 'worker', [contextTag], false),
    agent('Разработчик', 'worker', ['Код'], true),
    agent('Художник FX', 'worker', ['FX'], true),
    agent('3D-моделлер', 'worker', ['3D'], true),
    agent('Админ', 'admin', [], false)
  ], tasks: [], paused: false, discussionAdminReady: true };
}
const normalized = value => clean(value).normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase();
const protectedTags = new Set(tags.map(normalized));
const isProtectedTag = tag => protectedTags.has(normalized(tag));
const officeName = value => required(value, 'Название офиса').replace(/\s+/gu, ' ');

function publicIdParts(value) {
  const match = /^(.*)-([1-9]\d*)$/u.exec(clean(value));
  if (!match || !match[1] || !Number.isSafeInteger(Number(match[2]))) return null;
  return { prefix: match[1], number: Number(match[2]) };
}
function projectDirectory(root) {
  const resolved = fs.realpathSync.native(root);
  if (!fs.statSync(resolved).isDirectory()) throw new Error('Выберите папку проекта.');
  return resolved;
}
function rememberPrefix(office, prefix) {
  if (!office.cardIdPrefixes.some(value => normalized(value) === normalized(prefix))) office.cardIdPrefixes.push(prefix);
}
function nextCardId(office) {
  const n = office.nextTaskNumber;
  if (!Number.isSafeInteger(n) || n < 1 || n >= Number.MAX_SAFE_INTEGER) throw new Error('Исчерпаны номера карточек офиса.');
  rememberPrefix(office, office.name);
  office.nextTaskNumber++;
  return office.name + '-' + n;
}

function installContextRouting(office) {
  // Preserve custom agents and their assignments. Only extend the original
  // all-purpose reviewer when its tag selection still matches the factory list.
  for (const entry of [office, ...office.agents, ...office.tasks]) {
    if (entry.tags?.some(tag => normalized(tag) === normalized(contextTag))) {
      entry.tags = [...new Set(entry.tags.map(tag => normalized(tag) === normalized(contextTag) ? contextTag : tag))];
    }
  }
  if (!office.tags.includes(contextTag)) office.tags.push(contextTag);
  if (!office.agents.some(a => a.role === 'worker' && a.tags.includes(contextTag))) {
    office.agents.push(agent('Редактор контекста', 'worker', [contextTag], false));
  }
  if (!office.agents.some(a => a.role === 'reviewer' && a.tags.includes(contextTag))) {
    const original = office.agents.find(a => a.role === 'reviewer' && a.name === 'Ревьюер' &&
      a.tags.length === tags.length - 1 && tags.slice(0, -1).every(tag => a.tags.includes(tag)));
    if (original) original.tags.push(contextTag);
    else office.agents.push(agent('Ревьюер контекста', 'reviewer', [contextTag], false));
  }
}

// Match an instruction and its immediately following public ID. A bare reference
// elsewhere on the card remains an ordinary mention. Longest match handles
// office names containing spaces, hyphens, numbers, and regex punctuation.
function contextMention(title, description, offices) {
  const phrase = /(?:^|[^\p{L}\p{N}_])(?:дополни(?:ть|те)?|обнови(?:ть|те)?|уточни(?:ть|те)?|расширь(?:те)?|расширить)\s+(?:описание|контекст)\s+(?:задачи|карточки)(?=$|[\s:«"'#№])/giu;
  const mentions = [];
  const fields = [title || '', description || ''];
  const endOfId = suffix => !/^[\p{L}\p{N}_-]|^\.\d/u.test(suffix);
  let inventory;
  for (const text of fields) {
    for (const match of text.matchAll(phrase)) {
      const tail = text.slice(match.index + match[0].length).trimStart()
        .replace(/^(?:(?:с\s+)?ID(?=[\s:#№«"'(])\s*)?[:=#№]?\s*/iu, '');
      const reference = normalized(tail);
      inventory ??= offices.flatMap(o => o.tasks.map(t => t.cardId)).filter(Boolean)
        .sort((a, b) => b.length - a.length).map(id => ({ id, key: normalized(id) }));
      const variants = [reference, reference.replace(/^[«"'(<\[`]+\s*/u, '')];
      const found = inventory.find(item => variants.some(value => value.startsWith(item.key) &&
        endOfId(value.slice(item.key.length))));
      const unknown = tail.replace(/^[«"'(<\[`]+\s*/u, '').match(/^([^\r\n.,;!?]{1,150}?-\d+[\p{L}\p{N}_-]*(?:\.\d+[\p{L}\p{N}_-]*)*)/u)?.[1];
      if (found || unknown) mentions.push(found?.id || unknown);
    }
  }
  if (!inventory) return ''; // No instruction to edit another card.
  if (!mentions.length) {
    for (const field of fields) {
      const value = normalized(field), occupied = [];
      for (const item of inventory) {
        let at = -1;
        while ((at = value.indexOf(item.key, at + 1)) !== -1) {
          const end = at + item.key.length;
          if (/[\p{L}\p{N}_-]$/u.test(value.slice(0, at)) || !endOfId(value.slice(end))) continue;
          if (!occupied.some(range => at >= range[0] && end <= range[1])) {
            occupied.push([at, end]);
            mentions.push(item.id);
          }
        }
      }
    }
  }
  const distinct = [...new Set(mentions.map(normalized))];
  if (distinct.length > 1) throw new Error('Укажите одну целевую карточку для дополнения описания.');
  return mentions[0] || '?';
}

function contextFields(office, taskId, publicId) {
  if (!publicId) return { contextTarget: '', contextTargetId: '' };
  if (publicId === '?') throw new Error('Укажите ID целевой карточки для дополнения описания.');
  const target = office.tasks.find(t => normalized(t.cardId) === normalized(publicId));
  if (!target) throw new Error('В этом офисе нет карточки с ID «' + publicId + '».');
  if (target.id === taskId) throw new Error('Карточка не может дополнять собственное описание.');
  return { contextTarget: target.cardId, contextTargetId: target.id };
}

function migrateOffices(state) {
  const offices = state.offices;
  const reserved = new Map();
  const taken = new Set();
  const originalNames = new Set(offices.map(o => normalized(o.name)));
  const ids = new Set();
  const highest = new Map();
  for (const office of offices) {
    office.skills ??= [];
    office.cardIdPrefixes ??= [];
    for (const a of office.agents) a.skillIds ??= [];
    for (const task of office.tasks) {
      const parts = publicIdParts(task.cardId);
      if (!parts || ids.has(normalized(task.cardId))) {
        delete task.cardId;
        continue;
      }
      ids.add(normalized(task.cardId));
      highest.set(normalized(parts.prefix), Math.max(parts.number, highest.get(normalized(parts.prefix)) || 0));
      rememberPrefix(office, parts.prefix);
      office.nextTaskNumber = Math.max(office.nextTaskNumber || 1, parts.number + 1);
    }
    for (const prefix of office.cardIdPrefixes) {
      if (!reserved.has(normalized(prefix))) reserved.set(normalized(prefix), office.id);
    }
  }
  for (const office of offices) {
    const base = clean(office.name) || 'Офис';
    let name = base, suffix = 2;
    const unavailable = value => taken.has(normalized(value)) ||
      (reserved.has(normalized(value)) && reserved.get(normalized(value)) !== office.id);
    if (unavailable(name)) {
      do { name = base + ' (' + suffix++ + ')'; } while (unavailable(name) || originalNames.has(normalized(name)));
    }
    office.name = name;
    taken.add(normalized(name));
    if (!Number.isSafeInteger(office.nextTaskNumber) || office.nextTaskNumber < 1) office.nextTaskNumber = 1;
    office.nextTaskNumber = Math.max(office.nextTaskNumber, (highest.get(normalized(name)) || 0) + 1);
    const ordered = office.tasks.slice().sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));
    for (const task of ordered) {
      if (!task.cardId) task.cardId = nextCardId(office);
    }
    installContextRouting(office);
  }
  // IDs for every office must exist before resolving natural-language links.
  for (const office of offices) for (const task of office.tasks) {
    let requested = clean(task.contextTarget);
    try {
      requested ||= contextMention(task.title, task.description, offices);
      if (!requested) continue;
      Object.assign(task, contextFields(office, task.id, requested));
    } catch {
      task.contextTarget = requested || '?';
      task.contextTargetId = '';
    }
    task.kind = 'text';
    if (!task.tags.includes(contextTag)) task.tags.push(contextTag);
  }
  state.version = 2;
}
function ensure(dir) { fs.mkdirSync(dir, { recursive: true }); return dir; }
function saveJSON(file, value, replacer = null) {
  const temp = file + '.' + newId() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(value, replacer, 2), { flag: 'wx', flush: true });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}
function readJSON(file, initial) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) {
    if (err.code === 'ENOENT') return initial();
    throw new Error('Не удалось прочитать ' + file + '. ' + err.message);
  }
}
function key(value) {
  if (typeof value !== 'string' || !/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)?$/i.test(value)) {
    throw new Error('Недопустимый идентификатор.');
  }
  return value;
}
function ownedDirectory(root, ...parts) {
  const base = fs.realpathSync.native(root);
  let current = root;
  for (const part of parts) {
    current = path.join(current, key(part));
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink() || !stat.isDirectory() ||
        path.relative(path.join(base, path.relative(root, current)), fs.realpathSync.native(current))) {
      throw new Error('Недопустимая служебная папка Minion hub.');
    }
  }
  return current;
}
function removeOwnedDirectory(root,...parts) {
  const current=ownedDirectory(root,...parts);
  if (current) fs.rmSync(current, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
function selection(value, allowed) {
  if (!Array.isArray(value)) return [];
  if (value.some(item => !allowed.includes(item))) throw new Error('Неизвестное значение в списке.');
  return [...new Set(value)];
}
function avatarValue(value) {
  if (value === '') return value;
  if (typeof value !== 'string' || value.length > 100000 ||
      !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new Error('Не удалось сохранить аватарку.');
  }
  return value;
}
function isUnder(root, candidate) {
  const rel = path.relative(root, candidate);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
function normalizeRef(ref, root, alias) {
  const value = clean(ref).replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\(?=[a-z]:\\)/i, '');
  if (/^https?:\/\//i.test(value)) {
    const url = new URL(value);
    if (url.username || url.password) throw new Error('Используйте ссылку без пароля.');
    return url.href;
  }
  if (!value || /^(?:file:|[a-z]+:\/\/)|[\x00-\x1f]/i.test(value)) throw new Error('Укажите файл проекта или ссылку HTTP(S).');
  const absolute = path.isAbsolute(value);
  if (absolute && !root) throw new Error('Сначала привяжите папку проекта.');
  const base = root || path.resolve('.');
  let resolved = path.resolve(base, value);
  // A reference may name a future file. Verify the selected project directory
  // itself before rebasing its suffix, even if the link has since been moved.
  if (absolute && alias && !isUnder(base, resolved) && isUnder(alias, resolved)) {
    if (fs.realpathSync.native(alias) === base) resolved = path.join(base, path.relative(alias, resolved));
  }
  if (!isUnder(base, resolved) || resolved === base) throw new Error('Файл вне проекта можно добавить как вложение.');
  return path.relative(base, resolved).split(path.sep).join('/') + (/[\\/]$/.test(value) ? '/' : '');
}

class Store {
  constructor(dataRoot, localRoot) {
    this.dataRoot = ensure(path.resolve(dataRoot));
    this.localRoot = ensure(path.resolve(localRoot));
    this.stateFile = path.join(this.dataRoot, 'office.json');
    this.mapFile = path.join(this.localRoot, 'projects.json');
    this.state = readJSON(this.stateFile, () => ({ version: 2, offices: [defaults('Мой офис')] }));
    if (![1, 2].includes(this.state.version) || !Array.isArray(this.state.offices)) throw new Error('Неизвестный формат базы офиса.');
    const legacy = this.state.version === 1;
    if (legacy) migrateOffices(this.state);
    let migratedBranches=false;
    for (const office of this.state.offices) for (const task of office.tasks) {
      if (task.fxBranchWorkspace) task.branchWorkspace ??= task.fxBranchWorkspace;
      delete task.fxBranchWorkspace;
      if (task.status==='Created' && task.contextDisabled && !task.contextTarget && !task.activeAgentId &&
          !Object.hasOwn(task,'gitBranch') && !task.managedWorktreeId && !task.comments?.some(c=>c.result)) {
        let fields;
        try { fields=ProjectGit.draftFields(task.description||''); }
        catch { continue; } // Invalid legacy text must never prevent opening an office.
        if (fields.gitBranch) {
          Object.assign(task,fields,{gitCreate:false});
          if (task.blocked==='Локальная ветка не найдена: '+task.gitBranch) task.blocked='';
          migratedBranches=true;
        }
      }
    }
    let convertedImageProfiles = false;
    for (const office of this.state.offices) for (const agent of office.agents) {
      if (agent.role === 'image') {
        agent.role = 'worker';
        agent.shared = false;
        convertedImageProfiles = true;
      }
      agent.subagentModel = clean(agent.subagentModel);
      agent.allowSubagents = agent.allowSubagents === true && !!agent.subagentModel;
    }
    this.map = readJSON(this.mapFile, () => ({}));
    this.projectAliases = new Map();
    for (const office of this.state.offices) office.tagColors ??= {};
    const migratedSkills = this.migrateOfficeSkills();
    const migratedReviews = this.migrateReviewStatus();
    const migratedAdmin = this.migrateDiscussionAdmin();
    for (const office of this.state.offices) {
      const selected=office.tasks.filter(task=>References.migrate(task));
      const stale=office.tasks.filter(task=>!task.activeAgentId && task.attachments?.some(file=>file.reviewSource));
      if (selected.length || stale.length) this.syncReferenceFiles(office,selected,stale);
    }
    if (legacy || migratedBranches || convertedImageProfiles || migratedSkills || migratedReviews || migratedAdmin || !fs.existsSync(this.stateFile)) this.save();
    for (const entry of [...(this.state.pendingDeletes || [])]) this.finishDeletion(entry);
  }
  migrateDiscussionAdmin() {
    let changed = false;
    for (const office of this.state.offices) {
      if (office.discussionAdminReady) continue;
      const previous = office.agents.find(item => normalized(item.name) === 'координатор');
      const admin = office.agents.find(item => item.role === 'admin' || normalized(item.name) === 'админ');
      if (admin) admin.role = 'admin';
      else if (previous) Object.assign(previous, { name: 'Админ', role: 'admin' });
      else office.agents.push(agent('Админ', 'admin', [], false));
      office.discussionAdminReady = true;
      changed = true;
    }
    return changed;
  }
  migrateReviewStatus() {
    let changed = false;
    for (const { tasks } of this.state.offices) for (const task of tasks) {
      if (task.status !== 'Done' || task.contextApplied || task.progress !== 'Проверено. Ожидает вашего рассмотрения') continue;
      const latest = resultVersions(task).at(-1);
      if (!latest || task.humanDecision?.versionId === latest.id) continue;
      task.status = AWAITING_APPROVAL;
      task.progress = 'Ожидает вашего решения';
      changed = true;
    }
    return changed;
  }
  migrateOfficeSkills() {
    this.state.skills ??= [];
    const used = new Set(this.state.skills.map(skill => skill.id));
    let changed = false;
    for (const office of this.state.offices) {
      office.enabledSkillIds ??= [];
      if (!Array.isArray(office.skills)) continue;
      changed = true;
      const ids = new Map();
      for (const { enabled, ...legacy } of office.skills) {
        const id = used.has(legacy.id) ? newId() : legacy.id;
        used.add(id);
        ids.set(legacy.id, id);
        this.state.skills.push({ ...legacy, id, ...(legacy.source === 'folder' && { legacyPackage: [office.id, legacy.id] }) });
        if (enabled !== false) office.enabledSkillIds.push(id);
      }
      for (const agent of office.agents) agent.skillIds = (agent.skillIds || []).map(id => ids.get(id) || id);
      delete office.skills;
    }
    // Update only shipped guides from before the Unity status tool. Preserve edits.
    const unityGuide = this.state.skills.find(skill => skill.source === 'builtin' && skill.name === 'unity-cli-minionhub');
    if (unityGuide && [
      '8050420573329f4fb8c19705e77d84a21f24087e87abe0029c500fb8e5175bc9',
      'c52b84c136ecd0780d208cca28c297e0a828465a6e04b6397d4469e89186f6b1',
      '541487666d5a4e9bed25d2006f3128806723c9fad238f621c0ff4c13b0424412'
    ].includes(createHash('sha256').update(unityGuide.body).digest('hex'))) {
      unityGuide.body = readDefinition(path.join(__dirname, 'skills', unityGuide.name, 'SKILL.md')).body;
      changed = true;
    }
    // Seed once, after migration. Renames and deletions in a portable library must survive upgrades.
    this.state.seededSkills ??= [];
    for (const name of ['unity-cli-minionhub', 'blender-cli', 'notion-cli', 'figma-cli']) {
      if (this.state.seededSkills.includes(name)) continue;
      const definition = readDefinition(path.join(__dirname, 'skills', name, 'SKILL.md'));
      // Upgrade only the known inline Unity guide. Keep its ID and all office/agent bindings.
      const previous = name === 'unity-cli-minionhub' && this.state.skills.find(skill =>
        skill.source === 'inline' && skill.name === 'unity-cli' &&
        createHash('sha256').update(skill.body).digest('hex') === '6daca4ad48ad3b1eb7e25ef281c944f12c49c0e8246c94b603a5d1d93de76ac1');
      if (previous) Object.assign(previous, definition, { source: 'builtin' });
      else if (!this.state.skills.some(skill => normalized(skill.name) === name)) {
        this.state.skills.push({ id: newId(), source: 'builtin', ...definition });
      }
      this.state.seededSkills.push(name);
      changed = true;
    }
    return changed;
  }
  save() {
    // Agent diagnostics can quote a machine-local working directory in a comment.
    // Keep those references portable too. Relative material links retain their names.
    const roots = [...Object.values(this.map), ...this.projectAliases.values(), this.localRoot, this.dataRoot].filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .map(root => new RegExp(root.split(/[\\/]/).map(s => s.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')).join('[\\\\/]') + '(?=[\\\\/\\s"\\x27)]|$)', 'gi'));
    saveJSON(this.stateFile, this.state, (_key, value) => {
      if (typeof value !== 'string') return value;
      for (const pattern of roots) value = value.replace(pattern, '.');
      return value;
    });
  }
  office(id) {
    const office = this.state.offices.find(o => o.id === id);
    if (!office) throw new Error('Офис не найден.');
    return office;
  }
  task(officeId, id) {
    const task = this.office(officeId).tasks.find(t => t.id === id);
    if (!task) throw new Error('Карточка не найдена.');
    return task;
  }
  uniqueOfficeName(value, ownerId) {
    const name = officeName(value);
    const key = normalized(name);
    for (const office of this.state.offices) {
      if (office.id === ownerId) continue;
      if (normalized(office.name) === key) throw new Error('Офис с таким названием уже существует.');
      if (office.cardIdPrefixes.some(prefix => normalized(prefix) === key)) {
        throw new Error('Это название уже используется в ID карточек другого офиса. Выберите другое название.');
      }
    }
    return name;
  }
  renameOffice(id, name) {
    return this.saveOfficeProfile(id, { name });
  }
  saveOfficeProfile(id, input) {
    const office = this.office(id);
    this.saveFields(office, { name: this.uniqueOfficeName(input.name, id),
      ...(Object.hasOwn(input, 'description') && { description: clean(input.description) }) });
    return { id };
  }
  saveFields(record, fields) {
    const before = { ...record };
    Object.assign(record, fields);
    try { this.save(); }
    catch (error) {
      for (const field of Object.keys(fields)) if (!Object.hasOwn(before, field)) delete record[field];
      Object.assign(record, before);
      throw error;
    }
  }
  setOfficeAvatar(id, avatar) {
    this.saveFields(this.office(id), { avatar });
  }
  setUserAvatar(avatar) {
    this.saveFields(this.state, { userAvatar: avatarValue(avatar) });
  }
  createOffice(name, projectPath, description = '', chatAccount) {
    const office = defaults(this.uniqueOfficeName(name));
    office.description = clean(description);
    if (chatAccount) office.chatAccount = chatAccount;
    const previousMap = this.map;
    let undoPreparation;
    if (projectPath !== undefined) {
      const project = this.projectDirectory(projectPath);
      undoPreparation = this.prepareOfficeFolder(project);
      const mapped = { ...previousMap, [office.id]: project };
      // Commit the local binding first. The portable board becomes visible only
      // after both writes succeed. An interruption here leaves no partial office.
      try { saveJSON(this.mapFile, mapped); }
      catch (error) { undoPreparation(); throw error; }
      this.map = mapped;
      if (path.resolve(projectPath) !== project) this.projectAliases.set(office.id, path.resolve(projectPath));
    }
    this.state.offices.push(office);
    try { this.save(); }
    catch (error) {
      this.state.offices.pop();
      this.projectAliases.delete(office.id);
      undoPreparation?.();
      if (this.map !== previousMap) {
        this.map = previousMap;
        saveJSON(this.mapFile, previousMap);
      }
      throw error;
    }
    return { id: office.id };
  }
  project(officeId) {
    const root = this.map[officeId];
    try { return root && fs.statSync(root).isDirectory() ? root : ''; }
    catch { return ''; }
  }
  remove(officeId, taskId) {
    const office = this.office(officeId);
    const ids = taskId === undefined ? null : new Set([taskId].flat());
    if (ids) for (const id of ids) this.task(officeId, id);
    const entries = ids ? [...ids].map(id => ({ officeId, taskId:id })) : [{ officeId }];
    const oldTasks = office.tasks;
    const oldLog = office.dutyLog;
    const oldOffices = this.state.offices;
    const related = [];
    if (ids) {
      office.tasks = oldTasks.filter(t => !ids.has(t.id));
      if (oldLog) office.dutyLog = oldLog.filter(row=>!ids.has(row.taskId));
      for (const t of office.tasks) if (t.relatedIds?.some(id => ids.has(id))) {
        related.push([t, t.relatedIds]);
        t.relatedIds = t.relatedIds.filter(id => !ids.has(id));
      }
    } else this.state.offices = oldOffices.filter(o => o !== office);
    (this.state.pendingDeletes ??= []).push(...entries);
    try { this.save(); }
    catch (error) {
      this.state.pendingDeletes.splice(this.state.pendingDeletes.length - entries.length);
      this.state.offices = oldOffices;
      office.tasks = oldTasks;
      if (oldLog) office.dutyLog = oldLog;
      for (const [t, ids] of related) t.relatedIds = ids;
      throw error;
    }
    return { cleanupPending: entries.map(entry => this.finishDeletion(entry)).includes(false) };
  }
  finishDeletion(entry) {
    // Committing the board first lets the next launch finish interrupted cleanup.
    // Derive each target from a service root and IDs, never from a project binding.
    try {
      const officeId = key(entry.officeId);
      const office = this.state.offices.find(o => o.id === officeId);
      const parts = [officeId];
      if (Object.hasOwn(entry, 'taskId')) {
        parts.push(key(entry.taskId));
        if (office?.tasks.some(t => t.id === entry.taskId)) throw new Error('Карточка ещё есть на доске.');
      } else {
        if (office) throw new Error('Офис ещё есть на доске.');
        if (Object.hasOwn(this.map, officeId)) {
          const mapped = { ...this.map };
          delete mapped[officeId];
          saveJSON(this.mapFile, mapped);
          this.map = mapped;
          this.projectAliases.delete(officeId);
        }
        if (!this.state.skills.some(skill => skill.legacyPackage?.[0] === officeId)) {
          removeOwnedDirectory(this.dataRoot, 'skills', officeId);
        }
      }
      removeOwnedDirectory(this.dataRoot, 'files', ...parts);
      removeOwnedDirectory(this.localRoot, 'work', ...parts);
      this.state.pendingDeletes = this.state.pendingDeletes.filter(item => item !== entry);
      this.save();
      return true;
    } catch (error) {
      console.warn('Очистка удалённых данных офиса отложена:', error.message);
      return false;
    }
  }
  projectDirectory(root) {
    const dir = projectDirectory(root);
    if ([this.dataRoot, this.localRoot].some(r => isUnder(fs.realpathSync.native(r), dir))) {
      throw new Error('Выберите папку проекта вне служебных данных Minion hub.');
    }
    return dir;
  }
  bind(officeId, root) {
    this.office(officeId);
    const project = this.projectDirectory(root);
    const undoPreparation = this.prepareOfficeFolder(project);
    const mapped = { ...this.map, [officeId]: project };
    try { saveJSON(this.mapFile, mapped); }
    catch (error) { undoPreparation(); throw error; }
    this.map = mapped;
    if (path.resolve(root) !== project) this.projectAliases.set(officeId, path.resolve(root));
    else this.projectAliases.delete(officeId);
  }
  projectMaterialPath(project, category) {
    const folder = path.join(project, category.name);
    const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(folder, fs.realpathSync.native(folder)))) {
      throw new Error('Выберите обычную папку проекта для «' + category.name + '».');
    }
    if ([this.dataRoot, this.localRoot].some(root => isUnder(fs.realpathSync.native(root), folder))) {
      throw new Error('Папка материалов пересекается со служебными данными Minion hub.');
    }
    return { folder, exists: Boolean(stat) };
  }
  describeProject(project, saveGuide=false, extraExcluded=[]) {
    const excluded = new Set([this.dataRoot,this.localRoot,process.resourcesPath,...extraExcluded,...Object.values(this.map)]
      .filter(root=>root && path.relative(project,root)));
    return projectContext(project,excluded,materialCategories.map(category=>category.name),saveGuide);
  }
  officeProjectContext(officeId, extraExcluded=[]) {
    const project=this.materialProject(officeId);
    if (!project) return {};
    return this.describeProject(project,false,extraExcluded).context;
  }
  prepareOfficeFolder(project) {
    const folders=this.prepareProjectMaterials(project);
    let guide;
    try { guide=this.describeProject(project,true).created; }
    catch (error) { this.removeEmptyFolders(folders); throw error; }
    return ()=>{
      if (guide && fs.lstatSync(guide.file,{throwIfNoEntry:false})?.isFile() &&
          !path.relative(guide.file,fs.realpathSync.native(guide.file)) &&
          fs.readFileSync(guide.file,'utf8')===guide.text) fs.unlinkSync(guide.file);
      this.removeEmptyFolders(folders);
    };
  }
  prepareProjectMaterials(project) {
    const created = [];
    try {
      for (const category of materialCategories) {
        const { folder, exists } = this.projectMaterialPath(project, category);
        if (!exists) { fs.mkdirSync(folder); created.push(folder); }
      }
      return created;
    } catch (error) { this.removeEmptyFolders(created); throw error; }
  }
  removeEmptyFolders(folders) {
    for (const folder of folders) {
      try { if (fs.lstatSync(folder).isDirectory() && !path.relative(folder, fs.realpathSync.native(folder))) fs.rmdirSync(folder); }
      catch { /* A folder can already contain user files. */ }
    }
  }
  materialProject(officeId) {
    const binding = this.project(officeId);
    if (!binding) return '';
    const project = this.projectDirectory(binding);
    if (path.relative(binding, project)) throw new Error('Путь привязанной папки проекта изменился.');
    return project;
  }
  listProjectMaterials(officeId) {
    const project = this.materialProject(officeId);
    return materialCategories.map(category => {
      if (!project) return { ...category, files: [] };
      try {
        const { folder, exists } = this.projectMaterialPath(project, category);
        const entries = exists ? fs.readdirSync(folder, { withFileTypes: true }) : [];
        const files = entries.filter(entry => entry.isFile()).map(entry => entry.name).sort((a,b) => a.localeCompare(b, 'ru'));
        return { ...category, files, hasContent: entries.some(entry => entry.isFile() || entry.isDirectory()) };
      } catch { return { ...category, files: [], unavailable: true }; }
    });
  }
  projectMaterialFile(officeId, categoryId, name) {
    this.office(officeId);
    const category = materialCategories.find(item => item.id === categoryId);
    if (!category || typeof name !== 'string' || !name || /[\\/:\x00-\x1f]/.test(name) || name === '.' || name === '..') {
      throw new Error('Файл материалов не найден.');
    }
    const project = this.materialProject(officeId);
    if (!project) throw new Error('Привяжите папку проекта.');
    const { folder } = this.projectMaterialPath(project, category);
    const file = path.join(folder, name);
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() || path.relative(file, fs.realpathSync.native(file))) {
      throw new Error('Файл материалов не найден.');
    }
    return file;
  }
  async uploadProjectMaterials(officeId, categoryId, sources) {
    this.office(officeId);
    const category = materialCategories.find(item => item.id === categoryId);
    if (!category) throw new Error('Неизвестная папка материалов.');
    const project = this.materialProject(officeId);
    if (!project) throw new Error('Привяжите папку проекта.');
    for (const source of sources) {
      if (!fs.lstatSync(source).isFile()) throw new Error('Выберите обычные файлы.');
    }
    this.prepareProjectMaterials(project);
    const copied = [];
    try {
      for (const source of sources) {
        const { folder } = this.projectMaterialPath(project, category);
        const { name, ext } = path.parse(source);
        for (let index = 1; ; index++) {
          const target = path.join(folder, name + (index === 1 ? '' : ' (' + index + ')') + ext);
          try { await fs.promises.copyFile(source, target, fs.constants.COPYFILE_EXCL); copied.push(target); break; }
          catch (error) { if (error.code !== 'EEXIST') throw error; }
        }
      }
    } catch (error) {
      for (const file of copied) {
        try {
          const { folder } = this.projectMaterialPath(project, category);
          if (path.dirname(file) === folder && fs.lstatSync(file).isFile()) fs.unlinkSync(file);
        } catch { /* Preserve files when the folder was changed after copying. */ }
      }
      throw error;
    }
    return { count: copied.length, groups: this.listProjectMaterials(officeId) };
  }
  taskDir(officeId, taskId) {
    return ensure(path.join(this.dataRoot, 'files', key(officeId), key(taskId)));
  }
  workDir(officeId, taskId) {
    return ensure(path.join(this.localRoot, 'work', key(officeId), key(taskId)));
  }
  addComment(task, author, text, markupIds = [], attachmentIds = []) {
    const comment = { id: newId(), time: stamp(), author,
      text: attachmentIds.length || markupIds.length ? clean(text) : required(text, 'Сообщение') };
    if (markupIds.length) comment.markupIds = markupIds;
    if (attachmentIds.length) comment.attachmentIds = attachmentIds;
    task.comments.push(comment);
    return comment;
  }
  addInstruction(task, text, {agent, operation, changes} = {}, markupIds = [], attachmentIds = []) {
    const comment = this.addComment(task, agent?.name || 'Вы', text, markupIds, attachmentIds);
    if (agent) {
      Object.assign(comment, {agentId:agent.id, source:'admin-chat', operation});
      if (changes) {
        Object.assign(task, changes);
        comment.changedFields = Object.keys(changes);
      }
    }
    return comment;
  }
  updateTaskMessages(task, update) {
    this.updateMessageBatch([task], update);
  }
  updateMessageBatch(tasks, update) {
    const snapshots = tasks.map(task => [task, { ...task }]);
    try {
      for (const task of tasks) task.comments = task.comments.slice();
      update();
      this.save();
    } catch (error) {
      for (const [task, before] of snapshots) {
        for (const field of Object.keys(task)) if (!Object.hasOwn(before, field)) delete task[field];
        Object.assign(task, before);
      }
      throw error;
    }
  }
  markDiscussionRead(task, messageIds) {
    const ids = new Set(messageIds);
    const unread = comment => comment.author === 'Вы' && !comment.readAt && ids.has(comment.id);
    if (!task.comments.some(unread)) return false;
    const readAt = stamp();
    this.updateTaskMessages(task, () => {
      task.comments = task.comments.map(comment=>unread(comment)?{...comment,readAt}:comment);
    });
    return true;
  }
  // Only copied inputs move out of the agent's material set. Original outputs
  // and manually imported source files stay intact. Roll back with office.json.
  syncReferenceFiles(office,sources,targets,update,detach) {
    const removals=new Map(), moved=[];
    for (const task of targets) {
      const ids=new Set(detach || []);
      for (const file of task.attachments || []) {
        const origin=file.reviewSource;
        if (!origin) continue;
        const source=office.tasks.find(t=>t.id===origin.id);
        if (source && !References.permitted(source,task,origin.versionId,origin.fileId)) ids.add(file.id);
      }
      if (!ids.size) continue;
      let size;
      do {
        size=ids.size;
        for (const file of task.attachments) if (ids.has(file.markupOf)) ids.add(file.id);
      } while (size!==ids.size);
      removals.set(task,ids);
    }
    if (!sources.length && !removals.size) return [];
    try {
      this.updateMessageBatch([...new Set([...sources,...removals.keys()])],()=>{
        update?.();
        for (const [task,ids] of removals) {
          const removed=task.attachments.filter(file=>ids.has(file.id));
          for (const file of removed) {
            const input=this.ownedCardFile(office.id,task.id,file,'input');
            if (!input) continue;
            const destination=path.join(path.dirname(path.dirname(input)),'detached-'+newId()+'-'+file.id);
            fs.renameSync(input,destination);
            moved.push({input,destination});
          }
          task.attachments=task.attachments.filter(file=>!ids.has(file.id));
          if (detach) task.excludedReviewFiles=[...(task.excludedReviewFiles || []),...removed.flatMap(f=>f.reviewSource?[f.reviewSource]:[])];
          task.referenceEpoch=newId();
        }
      });
    } catch (error) {
      for (const {input,destination} of moved.reverse()) fs.renameSync(destination,input);
      throw error;
    }
    return [...removals].map(([task,ids])=>({cardId:task.cardId,detached:ids.size}));
  }
  selectReferences(office,task,versionId,fileIds,update) {
    const updated={...task};
    References.apply(updated,versionId,fileIds);
    const targets=office.tasks.filter(t=>!t.activeAgentId && t.attachments?.some(f=>f.reviewSource?.id===task.id &&
      f.reviewSource.versionId===versionId));
    // Validate dependent copies against the proposed version before saving it.
    const proposed={...office,tasks:office.tasks.map(t=>t===task?updated:t)};
    return this.syncReferenceFiles(proposed,[task],targets,()=>{
      task.comments=updated.comments;
      update?.();
    });
  }
  detachInputs(office,task,ids,agent) {
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size!==ids.length ||
        ids.some(id=>!task.attachments.some(f=>f.id===id))) throw Error('Укажите актуальные ID входных вложений этой карточки.');
    const names=task.attachments.filter(f=>ids.includes(f.id)).map(f=>f.name);
    return this.syncReferenceFiles(office,[task],[task],()=>{
      this.addInstruction(task,'Откреплены вложения · '+names.join(', '),{agent,operation:'detach_inputs'});
    },ids);
  }
  sendComment(task, { text, replyToId, discuss = false }, markupIds = [], attachmentIds = []) {
    let target;
    if (replyToId) {
      target = task.comments.find(comment => (comment.agentId || !['Вы', 'Офис'].includes(comment.author)) &&
        (comment.id === replyToId || comment.questions?.some(question => question.id === replyToId)));
      if (!target) throw new Error('Сообщение для ответа не найдено.');
    } else if (task.status === CLARIFICATION || task.clarificationCheck) {
      throw new Error('Сначала ответьте на текущий вопрос.');
    }
    const selection=References.fromMessage(task,{author:'Вы',text});
    const office=this.state.offices.find(item=>item.tasks.includes(task));
    const append=()=>{
      const comment = this.addComment(task, 'Вы', text, markupIds, attachmentIds);
      if (selection) comment.referenceSelection=selection;
      if (replyToId) comment.replyToId = replyToId;
      if (discuss) {
        const recipients = this.discussionRecipients(office, task, comment.text, target);
        if (recipients.length) comment.discussionPending = recipients;
      }
    };
    if (selection) return this.selectReferences(office,task,selection.versionId,selection.fileIds,append);
    this.updateTaskMessages(task,append);
  }
  discussionRecipients(office, task, text, target) {
    const agents = [...(office?.agents || [])].sort((a,b)=>b.name.length-a.name.length);
    const mentions = new Set();
    const lowered = text.toLowerCase();
    const starts = /(^|[\s([{,;])@(?=[\p{L}\p{N}])/gu;
    let explicit = false;
    for (const match of lowered.matchAll(starts)) {
      explicit = true;
      const tail = lowered.slice(match.index + match[0].length);
      const agent = agents.find(item => tail.startsWith(item.name.toLowerCase()) &&
        !/^[\p{L}\p{N}_-]/u.test(tail.slice(item.name.length)));
      if (agent && agent.enabled !== false) mentions.add(agent.id);
    }
    if (explicit) return [...mentions];
    const lastExchange = task.comments.findLast(comment=>comment.discussionPending?.length || (comment.source==='discussion' && !comment.failed));
    const candidates = target ? [target.agentId || agents.find(item=>item.name===target.author)?.id] : [
      lastExchange?.discussionPending?.[0] || lastExchange?.agentId,
      task.assignedAgentId, task.workerId
    ];
    const selected = candidates.find(id=>agents.some(item=>item.id===id && item.enabled!==false));
    return selected ? [selected] : [];
  }
  discussionExecutors(office) {
    return office.agents.filter(TaskRequirements.canAssign).map(agent=>({
      id:agent.id, name:agent.name, role:agent.role, kinds:TaskRequirements.assignedKinds(agent).filter(kind=>kinds.includes(kind)),
      tags:agent.tags, instructions:clean(agent.instructions).slice(0,500)
    })).filter(agent=>agent.kinds.length);
  }
  discussionDraftMaterials(office, task) {
    const latest = resultVersions(task).at(-1);
    const candidates = [
      ...(latest?.files || []).filter(file=>ReviewQueue.canTransfer(task,file)).map(file=>({file,kind:'output'})),
      ...(latest?.referenceFileIds!=null ? [] : task.attachments || []).map(file=>({file,kind:'input'}))
    ];
    const materials = [];
    let total = 0;
    for (const {file,kind} of candidates) {
      if (materials.length===10) break;
      if (!/\.(?:md|markdown|txt|pdf|docx|png|jpe?g|webp|gif)$/i.test(file.name)) continue;
      const source=this.file(office.id,task.id,file.id,kind);
      const stat=fs.lstatSync(source,{throwIfNoEntry:false});
      if (!stat?.isFile() || total+stat.size>32*1024*1024 ||
          materials.some(item=>item.file.name===file.name && item.file.size===file.size)) continue;
      materials.push({file,kind,source});
      total+=stat.size;
    }
    return materials;
  }
  adminDraftInput(task, item, executors, instruction=task.description) {
    if (!kinds.includes(item?.kind)) throw new Error('Неизвестный тип черновика.');
    const compatible = executors.filter(executor=>executor.kinds.includes(item.kind));
    const workers = compatible.filter(executor=>executor.role==='worker');
    const selected = compatible.find(executor=>executor.id===item.assignedAgentId) || (workers.length===1 ? workers[0] : null);
    const criteria = Array.isArray(item.criteria) ? [...new Set(item.criteria.flatMap(TaskRequirements.criterionLines))].slice(0,5) : [];
    if (!criteria.length) throw new Error('Укажите критерии приёмки для каждого черновика.');
    return { title: required(item.title, 'Название задачи').slice(0,180),execution:{mode:'base'},
      ...ProjectGit.draftFields(required(item.description, 'Задание').slice(0,5000),item.gitBranch,instruction), kind: item.kind,
      assignedAgentId: selected?.id || '', criteria:criteria.join('\n'),
      refs:(Array.isArray(item.referenceUrls)?item.referenceUrls:[]).filter(value=>{
        const url=typeof value==='string' && URL.parse(value);
        return url && ['https:','http:'].includes(url.protocol) && !url.username && !url.password;
      }).slice(0,12),
      ...(item.kind==='text' && { parameters:{ audience:item.audience, format:item.textFormat } }),
      tags: [followUpTags[item.kind]], relatedIds: [task.id], contextDisabled: true };
  }
  createAssignedDraft(office, source, agent, item) {
    if (!office.tasks.includes(source) || source.status!=='In Progress' || source.activeAgentId!==agent.id ||
        source.assignedAgentId!==agent.id || !office.agents.some(a=>a.id===agent.id && a.role==='admin' && a.enabled!==false)) {
      throw new Error('Создание карточек доступно назначенному Админу во время выполнения поручения.');
    }
    const executors = this.discussionExecutors(office);
    if (item?.assignedAgentId && !executors.some(a=>a.id===item.assignedAgentId && a.kinds.includes(item.kind))) {
      throw new Error('Выберите доступного исполнителя для этого типа карточки.');
    }
    const input = this.adminDraftInput(source,item,executors);
    const key = normalized(input.title);
    const previous = office.tasks.find(t=>t.adminOrigin?.sourceId===source.id && t.adminOrigin.key===key);
    if (previous) return { id:previous.id, cardId:previous.cardId, title:previous.title };
    const materials = this.discussionDraftMaterials(office,source);
    input.refs = [...new Set([...(source.refs || []), ...input.refs])];
    const number = office.nextTaskNumber;
    const prefixes = office.cardIdPrefixes.slice();
    const draft = this.saveTask(office.id,input,false);
    try {
      this.task(office.id,draft.id).adminOrigin = {sourceId:source.id, key};
      for (const material of materials) this.addFile(office.id,draft.id,material.source,material.file.name,false,false);
      this.updateTaskMessages(source, () => {
        source.relatedIds = [...(source.relatedIds || []),draft.id];
        const comment = this.addComment(source,agent.name,'Создан черновик «'+draft.cardId+' · '+input.title+'».');
        comment.agentId = agent.id;
      });
      return {...draft,title:input.title};
    } catch (error) {
      office.tasks.pop();
      office.nextTaskNumber = number;
      office.cardIdPrefixes = prefixes;
      removeOwnedDirectory(this.dataRoot,'files',office.id,draft.id);
      throw error;
    }
  }
  // The caller owns the state transaction and removes copied files on rollback.
  copyAdminInputs(office,target,materials,copied) {
    if (!office.tasks.includes(target) || target.activeAgentId) throw Error('Карточка занята или больше недоступна.');
    const existing=[...(target.attachments || [])],added=[];
    for (const {origin,file,versionId,source,name} of materials) {
      let input=source,displayName=name,reviewSource;
      if (origin) {
        if (origin===target || !office.tasks.includes(origin) || !origin.outputs.some(f=>f.id===file.id) ||
            resultVersions(origin).at(-1)?.id!==versionId || !ReviewQueue.canTransfer(origin,file,target))
          throw Error('Версия результата или разрешение на передачу изменились.');
        input=this.ownedCardFile(office.id,origin.id,file,'output');
        displayName=file.name;
        reviewSource={id:origin.id,cardId:origin.cardId,versionId,fileId:file.id,manual:true};
      }
      if (!input || !fs.lstatSync(input).isFile()) throw Error('Исходный файл недоступен.');
      const size=fs.statSync(input).size;
      const matching=existing.filter(f=>f.name===displayName && f.size===size);
      const sha256=file?.sha256 || (matching.length && fileDigest(input));
      if (matching.some(f=>{
        const local=this.ownedCardFile(office.id,target.id,f,'input');
        return local && fileDigest(local)===sha256;
      })) continue;
      const {record,destination}=this.copyCardFile(office.id,target.id,input,displayName,false);
      copied.push(destination);
      if (reviewSource) {
        const hash=fileDigest(destination);
        if (record.size!==file.size || (file.sha256 && hash!==file.sha256)) throw Error('Изменился исходный файл '+displayName+'.');
        Object.assign(record,{reviewSource,relativePath:resultRelativePath(file),sha256:hash});
      }
      existing.push(record);
      added.push(record);
    }
    target.attachments=existing;
    return added;
  }
  attachAdminInputs(office,target,materials) {
    if (!target.held && !['Created',CLARIFICATION].includes(target.status)) throw Error('Сначала поставьте карточку на паузу.');
    const copied=[];
    let added;
    try {
      this.updateTaskMessages(target,()=>{ added=this.copyAdminInputs(office,target,materials,copied); });
      return added;
    } catch (error) {
      for (const destination of copied) fs.rmSync(destination,{force:true});
      throw error;
    }
  }
  finishDiscussion(office, task, message, agent, response, drafts = [], failed = false, {attachment,requestId,attachmentClarification}={}) {
    const index = task.comments.findIndex(comment=>comment.id===message.id);
    message = task.comments[index];
    if (!message?.discussionPending?.includes(agent.id)) return;
    if ((drafts.length || attachment) && agent.role!=='admin') throw new Error('Это действие доступно Админу.');
    if (drafts.length > cardsPerMessage) throw new Error('Можно создать до '+cardsPerMessage+' черновиков за сообщение.');
    const executors = drafts.length ? this.discussionExecutors(office) : [];
    const materials = drafts.length ? this.discussionDraftMaterials(office,task) : [];
    const inputs = drafts.map(item => ({...this.adminDraftInput(task,item,executors,message.text), referenceFiles:item.referenceFiles || []}));
    const length = office.tasks.length;
    const number = office.nextTaskNumber;
    const prefixes = office.cardIdPrefixes.slice();
    const createdIds = [];
    const target=attachment?.target;
    const oldAttachments=target?.attachments;
    const copied=[];
    try {
      this.updateTaskMessages(task, () => {
        const added=target?this.copyAdminInputs(office,target,attachment.materials,copied):[];
        const created = inputs.map(input=>{
          const draft=this.saveTask(office.id,input,false);
          createdIds.push(draft.id);
          for (const {file,source} of materials) this.addFile(office.id,draft.id,source,file.name,false,false);
          for (const {name,source} of input.referenceFiles) this.addFile(office.id,draft.id,source,name,false,false);
          return draft;
        });
        const suffix = created.length && created.length<=4 ? '\n\nЧерновики:\n' + created.map((item,i)=>{
          const input=inputs[i];
          const executor=executors.find(candidate=>candidate.id===input.assignedAgentId);
          const draft=this.task(office.id,item.id);
          const images=draft.attachments.filter(file=>/\.(png|jpe?g|webp|gif)$/i.test(file.name)).length;
          const visual = /\.(?:png|jpe?g|webp|gif)\b|фото|изображени|визуальн|скриншот|референс/i.test(input.description);
          return '- '+item.cardId+' · '+input.title+' · '+(executor?.name || 'нужно выбрать исполнителя')+
            (images?' · Приложены изображения ('+images+')':visual?' · Изображения не найдены':'');
        }).join('\n') : '';
        const missingExecutors=inputs.filter(input=>!input.assignedAgentId).length;
        const confirmation=created.length?'Черновики созданы ('+created.length+').'+
          (missingExecutors?' Нужно выбрать исполнителя ('+missingExecutors+').':'') :
          target ? (added.length?'Вложения добавлены в «'+target.cardId+'» ('+added.length+').':
            attachment.materials.length?'Все найденные материалы уже в «'+target.cardId+'».':
              'Для «'+target.cardId+'» не нашлось доступных материалов.') : response;
        const comment = this.addComment(task, agent.name, confirmation + suffix);
        Object.assign(comment, { agentId: agent.id, source: 'discussion', replyToId: message.id, ...(failed && { failed }),
          ...(attachmentClarification && {attachmentClarification:true}),
          ...((created.length || (target && attachment.materials.length)) && { adminAction:{requestId} }),
          ...(target===task && added.length && { attachmentIds:added.map(file=>file.id) }) });
        task.comments[index] = { ...message, discussionPending: message.discussionPending.filter(id=>id!==agent.id) };
      });
    } catch (error) {
      office.tasks.length = length;
      office.nextTaskNumber = number;
      office.cardIdPrefixes = prefixes;
      if (target) target.attachments=oldAttachments;
      for (const destination of copied) fs.rmSync(destination,{force:true});
      for (const id of createdIds) {
        try { removeOwnedDirectory(this.dataRoot,'files',office.id,id); }
        catch (cleanup) { console.warn('Не удалось убрать незаписанные вложения:',cleanup.message); }
      }
      throw error;
    }
  }
  askClarification(task, comment, questions, resume, attempts) {
    comment.questions = questions.map(question => ({ id: newId(), ...question }));
    task.clarification = { commentId: comment.id, resume };
    delete task.clarificationCheck;
    if (task.projectLock) task.resumeProject = task.projectLock;
    delete task.projectLock;
    Object.assign(task, { status: CLARIFICATION, attempts, blocked: '', progress: '' });
  }
  answerClarification(task, questionId, text, attachmentIds = [], markupIds = [], directive) {
    if (task.status !== CLARIFICATION || !task.clarification || task.activeAgentId) {
      throw new Error('Сейчас карточка не ожидает ответа.');
    }
    const round = task.clarification;
    const index = task.comments.findIndex(c => c.id === round.commentId);
    const comment = task.comments[index];
    const current = comment?.questions?.find(q => !q.answerId);
    if (!current || current.id !== questionId) throw new Error('Вопрос уже изменился. Проверьте обсуждение.');
    const answerText = attachmentIds.length || markupIds.length ? clean(text) : required(text, 'Ответ');
    this.updateTaskMessages(task, () => {
      const answer = this.addInstruction(task, answerText, directive, markupIds, attachmentIds);
      answer.questionId = questionId;
      const questions = comment.questions.map(q => q === current ? { ...q, answerId: answer.id } : q);
      task.comments[index] = { ...comment, questions };
      const resume = task.contextTarget && (attachmentIds.length || markupIds.length) ? 'To Do' : round.resume;
      if (questions.some(q => !q.answerId)) {
        if (resume !== round.resume) task.clarification = { ...round, resume };
        return;
      }
      delete task.clarification;
      const answers = new Map(task.comments.map(entry => [entry.id, entry.text]));
      if (comment.checkAfterAnswer || questions.some(q => !q.options?.includes(answers.get(q.answerId)))) task.clarificationCheck = comment.id;
      task.status = resume;
      if (task.status === 'In Progress') task.reworkPending = true;
      task.progress = task.clarificationCheck ? 'Ожидает проверки ответов' :
        task.status === 'Review / Testing' ? 'Ожидает продолжения проверки' : 'Ожидает продолжения работы';
      this.addComment(task, 'Офис', task.clarificationCheck ? 'Ответы переданы агенту для уточнения требований.' : 'Получены ответы на все вопросы.');
      this.applyPendingFeedback(task);
    });
  }
  queueRevision(task, requestId) {
    delete task.held;
    delete task.manualStart;
    delete task.reviewProgress;
    task.revisionRequest = requestId;
    this.addComment(task, 'Офис', 'Отправлено на доработку.');
    Object.assign(task, { status: 'To Do', queuedAt: stamp(), attempts: 0, blocked: '', progress: '' });
    delete task.needsDecision;
    delete task.requestedReviewerId;
    delete task.gitHandoff;
    delete task.reworkPending;
    delete task.projectLock;
    delete task.resumeProject;
    delete task.humanDecision;
  }
  applyPendingFeedback(task) {
    if (!task.pendingFeedback || task.status === CLARIFICATION) return;
    const requestId = task.pendingFeedback;
    delete task.pendingFeedback;
    this.queueRevision(task, requestId);
  }
  sendFeedback(officeId, task, text, markupIds = [], attachmentIds = [], directive) {
    const feedback = required(text, 'Что нужно изменить?');
    if (task.status === CLARIFICATION) throw new Error('Сначала ответьте на текущий вопрос.');
    if ((['Done', AWAITING_APPROVAL].includes(task.status) || task.gitHandoff) && !task.activeAgentId) {
      return this.requestRevision(officeId, task, feedback, markupIds, attachmentIds, undefined, undefined, directive);
    }
    this.updateTaskMessages(task, () => {
      const comment = this.addInstruction(task, feedback, directive, markupIds, attachmentIds);
      task.pendingFeedback = comment.id;
      if (!task.activeAgentId) this.applyPendingFeedback(task);
    });
  }
  sendMarkupFeedback(officeId, task, text, images) {
    if (!Array.isArray(images) || !images.length) throw new Error('Добавьте изображение с пометками.');
    return this.sendDiscussionFiles(officeId, task, { text, images, revision: true });
  }
  sendDiscussionFiles(officeId, task, { text, questionId, replyToId, revision, discuss, files = [], images = [] }) {
    if (!replyToId && (task.clarificationCheck || (task.status === CLARIFICATION && !questionId))) {
      throw new Error('Сначала ответьте на текущий вопрос.');
    }
    if (!Array.isArray(files) || !Array.isArray(images) || (!files.length && !images.length)) throw new Error('Добавьте файлы к сообщению.');
    if (images.length > 6) throw new Error('Можно отправить до шести изображений с пометками.');
    const picked = new Map();
    for (const { id, path: source } of files) {
      if (typeof id !== 'string' || !id || picked.has(id) || typeof source !== 'string' || !path.isAbsolute(source)) {
        throw new Error('Выберите локальный файл.');
      }
      picked.set(id, source);
    }
    const replaced = new Set();
    const versions = images.length ? resultVersions(task) : [];
    const signature = Buffer.from([137,80,78,71,13,10,26,10]);
    const markups = images.map(({sourceId, png, notes = []}) => {
      const output = task.outputs.find(file => file.id === sourceId);
      const source = output || task.attachments?.find(file => file.id === sourceId);
      const pending = picked.get(sourceId);
      if ((!source && !pending) || !ArrayBuffer.isView(png) || png.byteLength < 33 || png.byteLength > 17 * 1024 * 1024) {
        throw new Error('Не удалось прочитать изображение с разметкой.');
      }
      const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
      const dimensions = [bytes.readUInt32BE(16),bytes.readUInt32BE(20)];
      if (!bytes.subarray(0,8).equals(signature) || bytes.toString('ascii',12,16) !== 'IHDR' ||
          dimensions.some(side => side < 1 || side > 2048)) throw new Error('Разметка должна быть изображением PNG до 2048 пикселей.');
      const version = versions.findIndex(item => item.files.some(file => file.id === sourceId));
      const label = version < 0 ? 'Разметка' : 'Разметка v' + (version + 1);
      const name = label + ' - ' + path.parse(source?.relativePath || source?.name || pending).name.slice(0,100) + '.png';
      if (!Array.isArray(notes) || notes.length > 12 ||
          notes.some(note => !Number.isSafeInteger(note?.number) || note.number < 1 || !clean(note.text) || note.text.length > 300)) {
        throw new Error('Не удалось прочитать комментарии на изображении.');
      }
      if (pending) replaced.add(sourceId);
      const record = { id: newId() + '.png', name, size: bytes.length };
      if (source) record.markupOf = source.id;
      return { bytes, notes, output, record };
    });
    const originals = [...picked].filter(([id])=>!replaced.has(id))
      .map(([,source])=>({ source, record: fileRecord(source, path.basename(source)) }));
    const entries = [...originals, ...markups];
    const previous = task.attachments;
    const folder = ensure(path.join(this.taskDir(officeId,task.id),'inputs'));
    const created = [];
    try {
      for (const {source,bytes,record} of entries) {
        const file = path.join(folder,record.id);
        if (source) {
          fs.copyFileSync(source,file,fs.constants.COPYFILE_EXCL);
          created.push(file);
        } else {
          const descriptor = fs.openSync(file,'wx');
          created.push(file);
          try { fs.writeFileSync(descriptor,bytes); }
          finally { fs.closeSync(descriptor); }
        }
      }
      const attachmentIds = originals.map(entry => entry.record.id);
      const markupIds = markups.map(entry => entry.record.id);
      task.attachments = [...(previous || []),...entries.map(entry => entry.record)];
      if (questionId) return this.answerClarification(task, questionId, text, attachmentIds, markupIds);
      const notes = markups.filter(entry=>entry.notes.length)
        .map(({record,notes})=>'Пометки к «'+record.name+'»\n'+notes.map(note=>note.number+'. '+clean(note.text)).join('\n')).join('\n\n');
      const feedback = [clean(text),notes].filter(Boolean).join('\n\n');
      if (replyToId) return this.sendComment(task, { text: feedback, replyToId, discuss }, markupIds, attachmentIds);
      if (revision ?? markups.some(entry=>entry.output)) {
        const fallback = markups.length ? 'Внеси правки по пометкам на приложенных изображениях.' : 'Учти приложенные материалы при доработке.';
        return this.sendFeedback(officeId,task,feedback || fallback,markupIds,attachmentIds);
      }
      return this.sendComment(task, { text: feedback, discuss }, markupIds, attachmentIds);
    } catch (error) {
      task.attachments = previous;
      for (const file of created) fs.rmSync(file,{force:true});
      throw error;
    }
  }
  projectResultFile(officeId, task, relative, skipMissing = false, checkout) {
    if (!task.codeFiles?.includes(relative) || path.isAbsolute(relative) ||
        relative.split(/[\\/]/).some(part => !part || part === '..' || part === '.' || part.includes(':') || part.toLowerCase() === '.git')) {
      throw new Error('Файл не указан в результатах этой карточки.');
    }
    const binding = this.materialProject(officeId);
    if (!binding) throw new Error('Привяжите папку проекта.');
    const root = checkout || (task.worktreeBranch ? ProjectGit.cardDirectory(binding,this.localRoot,officeId,task.id,task.worktreeBranch) : binding);
    const base = fs.realpathSync.native(root);
    if (path.relative(root,base)) throw new Error('Рабочая папка карточки изменилась.');
    const file = path.resolve(base, relative);
    if (!isUnder(base, file)) throw new Error('Путь выходит за пределы проекта.');
    if (!fs.existsSync(file)) {
      if (skipMissing) return null;
      throw new Error('Файл отсутствует в папке проекта.');
    }
    const real = fs.realpathSync.native(file);
    if (path.relative(file, real) || !fs.statSync(real).isFile()) throw new Error('Путь не указывает на обычный файл проекта.');
    return real;
  }
  requestImageRevision(officeId, task, { text, versionId, fileId }) {
    if (task.pendingFeedback || task.clarificationCheck) throw new Error('Дождитесь завершения текущей доработки.');
    const versions = resultVersions(task);
    const index = versions.findIndex(version => version.id === versionId);
    const pictures = versions[index]?.files.filter(file => /\.(png|jpe?g|gif|webp|avif|bmp|svg|tiff?)$/i.test(file.relativePath || file.name));
    const variant = pictures?.findIndex(file => file.id === fileId);
    if (task.kind !== 'image' || !(variant >= 0)) throw new Error('Выбранное изображение недоступно.');
    return this.requestRevision(officeId, task, required(text, 'Что нужно изменить?'), [], [],
      { versionId, fileId, number: index + 1, variant: variant + 1 });
  }
  requestRevision(officeId, task, text, markupIds = [], attachmentIds = [], imageBase, sourceId, directive) {
    if ((!['Done', AWAITING_APPROVAL].includes(task.status) && !task.gitHandoff) || task.activeAgentId) {
      throw new Error('Дождитесь результата, чтобы отправить его на доработку.');
    }
    const last = task.comments.at(-1);
    const source = sourceId ? task.comments.find(c=>c.id===sourceId) : last;
    if (!clean(text) && (source?.author !== 'Вы' || source.questionId || source.text === 'Отправлено в To Do.')) {
      throw new Error('Напишите, что нужно доработать.');
    }
    if (sourceId) {
      const delivery = resultVersions(task).at(-1);
      const deliveryIndex = task.comments.findIndex(c=>c.id===delivery?.commentId);
      if (!delivery || deliveryIndex<0 || task.comments.indexOf(source)<=deliveryIndex) {
        throw new Error('Это сообщение относится к предыдущей версии. Напишите новые правки.');
      }
    }
    const original = { ...task, comments: task.comments.slice(), outputs: task.outputs.slice() };
    const copies = [];
    try {
      // A legacy project link points at a live file. Preserve its current bytes
      // before queuing the first revision that could overwrite them.
      if (task.codeFiles?.length && !task.comments.some(c => c.result)) {
        const batchId = newId();
        for (const relative of new Set(task.codeFiles)) {
          const file = this.projectResultFile(officeId, task, relative, true);
          if (!file) continue;
          const record = this.addFile(officeId, task.id, file, path.basename(relative), true, false);
          copies.push(this.file(officeId, task.id, record.id, 'output'));
          Object.assign(record, { batchId, relativePath: relative });
        }
        const lastDelivery = resultVersions(original).at(-1);
        if (copies.length && lastDelivery?.commentId) {
          task.comments = task.comments.map(c => c.id === lastDelivery.commentId
            ? { ...c, result: { body: c.text, batchId, capturedAt: stamp() } } : c);
        }
        if (copies.length) task.latestBatch = batchId;
      }
      if (clean(text)) {
        const comment = this.addInstruction(task, text, directive, markupIds, attachmentIds);
        if (imageBase) comment.imageBase = imageBase;
      }
      this.queueRevision(task, clean(text) ? task.comments.at(-1).id : source.id);
      this.save();
    } catch (error) {
      for (const key of Object.keys(task)) if (!Object.hasOwn(original, key)) delete task[key];
      Object.assign(task, original);
      for (const copy of copies) fs.rmSync(copy, { force: true });
      throw error;
    }
  }
  addTag(officeId, value) {
    const office = this.office(officeId);
    const name = required(value, 'Название тега');
    if (office.tags.some(tag => tag.toLowerCase() === name.toLowerCase())) return;
    office.tags.push(name);
    this.save();
  }
  setTagColor(officeId, tag, color) {
    const office = this.office(officeId);
    if (!office.tags.includes(tag)) throw new Error('Тег не найден.');
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Выберите цвет тега.');
    const before = office.tagColors;
    office.tagColors = { ...before, [tag]: color.toLowerCase() };
    try { this.save(); }
    catch (error) { office.tagColors = before; throw error; }
  }
  removeTag(officeId, tag) {
    const office = this.office(officeId);
    if (isProtectedTag(tag)) throw new Error('Системный тег нельзя удалить.');
    if (!office.tags.includes(tag)) return;
    const archived = (office.followUpBatches || []).flatMap(batch => batch.drafts || []);
    const affected = [...new Set([...office.agents, ...office.tasks, ...archived])]
      .filter(record => record.tags?.includes(tag)).map(record => [record, record.tags]);
    const tagColors = { ...office.tagColors };
    delete tagColors[tag];
    for (const [record, assigned] of affected) record.tags = assigned.filter(value => value !== tag);
    try {
      this.saveFields(office, { tags: office.tags.filter(value => value !== tag), tagColors });
    } catch (error) {
      for (const [record, assigned] of affected) record.tags = assigned;
      throw error;
    }
  }
  skillRoot(skill) {
    const parts = skill.legacyPackage || ['library', skill.id];
    return path.join(this.dataRoot, 'skills', ...parts.map(key));
  }
  saveSkill(input) {
    const existing = input.id && this.state.skills.find(s => s.id === input.id);
    if (input.id && !existing) throw new Error('Навык не найден.');
    const values = { name: required(input.name, 'Название навыка'), description: clean(input.description),
      body: required(input.body, 'Инструкции навыка') };
    if (existing) {
      this.saveFields(existing, values);
      return { id: existing.id };
    }
    const skill = { id: newId(), source: 'inline', ...values };
    this.saveFields(this.state, { skills: [...this.state.skills, skill] });
    return { id: skill.id };
  }
  installChatSkill(officeId, adminId, targetId, definition) {
    const office = this.office(officeId);
    const admin = office.agents.find(a=>a.id===adminId && a.enabled!==false && a.role==='admin');
    if (!admin) throw new Error('Для установки нужен включённый Админ этого офиса.');
    const agent = office.agents.find(a=>a.id===targetId && a.enabled!==false);
    if (!agent) throw new Error('Выберите включённого агента текущего офиса.');
    const library = this.state.skills;
    let skill;
    if (definition.id) {
      skill = library.find(item=>item.id===definition.id);
      if (!skill) throw new Error('Навык не найден в библиотеке.');
    } else {
      const name = required(definition.name,'Название навыка');
      const body = required(definition.body,'Инструкции навыка');
      const matches = library.filter(item=>normalized(item.name)===normalized(name));
      if (matches.length>1 || (matches.length && matches[0].body!==body)) {
        throw new Error('В библиотеке уже есть другой навык с этим именем. Выберите его по ID или задайте новое имя.');
      }
      skill = matches[0] || {id:newId(),source:'inline',name,description:clean(definition.description),body};
    }
    const enabled = office.enabledSkillIds;
    const assigned = agent.skillIds || [];
    const created = !library.includes(skill);
    const active = enabled.includes(skill.id) && assigned.includes(skill.id);
    // Publish the definition and both switches in one board write.
    if (!active) {
      if (created) this.state.skills = [...library, skill];
      if (!enabled.includes(skill.id)) office.enabledSkillIds = [...enabled, skill.id];
      if (!assigned.includes(skill.id)) agent.skillIds = [...assigned, skill.id];
      try { this.save(); }
      catch (error) {
        this.state.skills = library;
        office.enabledSkillIds = enabled;
        agent.skillIds = assigned;
        throw error;
      }
    }
    return {skillId:skill.id,name:skill.name,created,alreadyActive:active,office:office.name,agentId:agent.id,agent:agent.name};
  }
  importSkill(file) {
    const skill = { id: newId(), source: 'folder', ...readDefinition(file) };
    const destination = this.skillRoot(skill);
    try {
      copyTree(path.dirname(file), destination);
      this.saveFields(this.state, { skills: [...this.state.skills, skill] });
    } catch (e) {
      removeOwnedDirectory(this.dataRoot, 'skills', 'library', skill.id);
      throw e;
    }
    return { id: skill.id };
  }
  removeSkill(id) {
    const skill = this.state.skills.find(s => s.id === id);
    if (!skill) throw new Error('Навык не найден.');
    const previous = this.state.skills;
    const assignments = this.state.offices.flatMap(office => [[office, 'enabledSkillIds', office.enabledSkillIds],
      ...office.agents.map(agent => [agent, 'skillIds', agent.skillIds])]);
    this.state.skills = previous.filter(s => s !== skill);
    for (const [record, field, ids] of assignments) record[field] = (ids || []).filter(value => value !== id);
    try { this.save(); }
    catch (error) {
      this.state.skills = previous;
      for (const [record, field, ids] of assignments) record[field] = ids;
      throw error;
    }
    if (skill.source === 'folder') {
      try { removeOwnedDirectory(this.dataRoot, 'skills', ...(skill.legacyPackage || ['library', skill.id])); }
      catch (error) { console.warn('Не удалось очистить файлы навыка:', error.message); }
    }
  }
  setSkillEnabled(officeId, id, enabled) {
    const office = this.office(officeId);
    if (!this.state.skills.some(item => item.id === id)) throw new Error('Навык не найден.');
    if (typeof enabled !== 'boolean') throw new Error('Укажите состояние навыка.');
    const ids = office.enabledSkillIds;
    if (ids.includes(id) === enabled) return;
    this.saveFields(office, { enabledSkillIds: enabled ? [...ids, id] : ids.filter(value => value !== id) });
  }
  activeSkills(officeId, agentId) {
    const office = this.office(officeId);
    const agent = office.agents.find(a => a.id === agentId);
    if (!agent) throw new Error('Агент не найден.');
    if (agent.enabled === false) return [];
    return [...new Set(agent.skillIds || [])].filter(id => office.enabledSkillIds.includes(id)).map(id => {
      const skill = this.state.skills.find(s => s.id === id);
      if (!skill) throw new Error('Назначенный навык не найден.');
      return skill;
    });
  }
  stageSkills(officeId, agentId, targetDirectory) {
    return this.activeSkills(officeId, agentId).map((skill, index) => {
      const dir = path.join(targetDirectory, 'skill-' + (index + 1));
      if (skill.source === 'folder') copyTree(this.skillRoot(skill), dir);
      writeDefinition(dir, skill);
      return { name: skill.name, description: skill.description, instructions: skill.body, path: dir };
    });
  }
  setAgentTaskLimit(officeId, id, maxParallelTasks) {
    const agent = this.office(officeId).agents.find(a => a.id === id);
    if (!agent) throw new Error('Агент не найден.');
    this.saveFields(agent, { maxParallelTasks: checkedTaskLimit(maxParallelTasks) });
    return { id, maxParallelTasks };
  }
  saveAgent(officeId, input) {
    const office = this.office(officeId);
    const existing = input.id && office.agents.find(a => a.id === input.id);
    if (input.id && !existing) throw new Error('Агент не найден.');
    if (!['worker', 'reviewer', 'admin'].includes(input.role)) throw new Error('Выберите роль агента.');
    const allowSubagents = (input.allowSubagents ?? existing?.allowSubagents) === true;
    const subagentModel = clean(input.subagentModel ?? existing?.subagentModel);
    if (allowSubagents && !subagentModel) throw new Error('Выберите модель субагентов.');
    const requestedSkills = selection(input.skillIds ?? existing?.skillIds, this.state.skills.map(s => s.id));
    const skillIds = this.state.skills.filter(skill => office.enabledSkillIds.includes(skill.id)
      ? requestedSkills.includes(skill.id) : existing?.skillIds?.includes(skill.id)).map(skill => skill.id);
    const instructions = clean(input.instructions ?? existing?.instructions);
    if (instructions.length > agentInstructionLimit) throw new Error('Инструкция агента должна быть не длиннее 12 000 символов.');
    const agent = { id: existing?.id || newId(), name: required(input.name, 'Имя агента'), instructions,
      role: input.role, tags: selection(input.tags, office.tags), skillIds, model: clean(input.model),
      effort: clean(input.effort), serviceTier: Execution.option(input.serviceTier ?? existing?.serviceTier) || 'default', writable: input.writable === true, allowSubagents, subagentModel,
      ...(input.maxParallelTasks !== undefined && { maxParallelTasks: checkedTaskLimit(input.maxParallelTasks) }),
      tripoOnly: input.role==='worker' && input.tags?.includes('3D') && (input.tripoOnly ?? existing?.tripoOnly)===true,
      ...(input.role==='worker' && input.tags?.includes('3D') && {
        tripoFormat:(input.tripoFormat ?? existing?.tripoFormat)==='glb'?'glb':'both',
        tripoBlender:(input.tripoBlender ?? existing?.tripoBlender)!==false,
        tripoUnity:(input.tripoUnity ?? existing?.tripoUnity)!==false,
        tripoKeepOriginal:(input.tripoKeepOriginal ?? existing?.tripoKeepOriginal)!==false
      }),
      fullAccess: input.writable === true && (input.fullAccess ?? existing?.fullAccess) === true,
      computerUse: input.role !== 'admin' && (input.computerUse ?? existing?.computerUse) === true,
      approvalMode: input.approvalMode === 'ask' ? 'ask' : 'auto',
      ...((input.runLimits || existing?.runLimits) && {runLimits:require('./card-control.cjs').limits(input.runLimits || existing.runLimits)}),
      ...((input.useRoleSkills ?? existing?.useRoleSkills)===false && {useRoleSkills:false}),
      autoRework: (input.autoRework ?? existing?.autoRework) !== false,
      ...(Object.hasOwn(input, 'avatar') && { avatar: avatarValue(input.avatar) }),
      shared: input.shared === true, enabled: input.enabled !== false };
    if (existing && input.useRoleSkills===true) agent.useRoleSkills=true;
    if (existing) this.saveFields(existing, agent);
    else this.saveFields(office, { agents: [...office.agents, agent] });
    return { id: agent.id, skillIds: agent.skillIds };
  }
  editAcceptanceTemplates(officeId, {kind, operation, text, id}) {
    const office = this.office(officeId);
    if (kind !== 'context' && !kinds.includes(kind)) throw new Error('Неизвестный тип работы.');
    const current = TaskRequirements.templates(kind, office.acceptanceTemplates);
    let updated;
    if (operation === 'add') {
      const known = new Set(current.map(template=>TaskRequirements.criterionKey(template.text)));
      const additions = [];
      for (const line of TaskRequirements.criterionLines(text)) {
        const key = TaskRequirements.criterionKey(line);
        if (known.has(key)) continue;
        known.add(key);
        additions.push({id:newId(),text:line});
      }
      if (!additions.length) return current;
      updated = [...current,...additions];
    } else if (operation === 'remove') {
      updated = current.filter(template=>template.id!==id);
      if (updated.length===current.length) return current;
    } else throw new Error('Неизвестное действие с шаблоном.');
    this.saveFields(office,{acceptanceTemplates:{...office.acceptanceTemplates,[kind]:updated}});
    return updated;
  }
  editDrafts(officeId, edits) {
    const records=edits.map(({before,changes})=>{
      const task=this.task(officeId,before.id);
      if (task.status!=='Created' || task.activeAgentId ||
          ['cardId','title','description','criteria','gitBranch'].some(field=>task[field]!==before[field])) {
        throw new Error('Карточка «'+before.cardId+'» изменилась. Правки серии не сохранены. Повторите запрос.');
      }
      if (changes.gitBranch && changes.gitBranch!==task.gitBranch) {
        ProjectGit.checkName(changes.gitBranch);
        checkDraftWorkspace(task);
        changes={...changes,...releaseDraftWorkspace(task)};
      }
      return {task,changes,original:{...task}};
    }).filter(({changes})=>Object.keys(changes).length);
    if (!records.length) return;
    try {
      for (const {task,changes} of records) Object.assign(task,changes);
      this.save();
    } catch (error) {
      for (const {task,changes,original} of records) {
        for (const field of Object.keys(changes)) if (!Object.hasOwn(original,field)) delete task[field];
        Object.assign(task,original);
      }
      throw error;
    }
  }
  assignAdmin(office, task, agentId) {
    const admin = office.agents.find(a=>a.id===agentId && a.role==='admin' && a.enabled!==false);
    if (!admin) throw new Error('Выберите включённого Админа этого проекта.');
    if (task.status!==CLARIFICATION || task.activeAgentId) throw new Error('Карточка больше не ожидает уточнения.');
    this.updateTaskMessages(task, () => {
      task.assignedAgentId = admin.id;
      delete task.clarification;
      delete task.clarificationCheck;
      this.addComment(task,'Вы','Передаю карточку агенту «'+admin.name+'». Используй подготовленный контекст и обсуждение.');
      this.queueTask(task,'Вы');
    });
  }
  queueTask(task, author) {
    delete task.held;
    delete task.manualStart;
    delete task.reviewProgress;
    Object.assign(task, { status: 'To Do', queuedAt: stamp(), blocked: '', attempts: 0 });
    delete task.humanDecision;
    delete task.needsDecision;
    delete task.requestedReviewerId;
    delete task.gitHandoff;
    delete task.reworkPending;
    delete task.projectLock;
    this.addComment(task, author, 'Отправлено в To Do.');
  }
  createChatCards(office, inputs, {chatId,queueAuthor}) {
    if (inputs.length>cardsPerMessage) throw Error('Можно создать до '+cardsPerMessage+' карточек за сообщение.');
    const length=office.tasks.length;
    const previous=office.tasks.slice();
    const number=office.nextTaskNumber;
    const prefixes=office.cardIdPrefixes.slice();
    const results=[];
    try {
      for (const input of inputs) {
        const existing=previous.find(task=>task.kind===input.kind &&
          (!input.gitBranch || !task.gitBranch || task.gitBranch===input.gitBranch) &&
          ((chatId && task.originChatId===chatId) || (inputs.length>1 && task.status==='Created')) &&
          (normalized(task.title)===normalized(input.title) ||
            (input.referenceKey && (task.attachments?.some(file=>normalized(file.name)===input.referenceKey) ||
              normalized(task.description).includes(input.referenceKey)))));
        if (existing) {
          if (results.some(row=>row.task===existing)) throw new Error('Несколько заданий совпали с карточкой '+existing.cardId+'. Уточните названия.');
          results.push({task:existing,created:false});
          continue;
        }
        const {id}=this.saveTask(office.id,input,false);
        const task=this.task(office.id,id);
        if (task.kind!==input.kind) throw new Error('Тип работы исполнителя изменился. Повторите запрос.');
        if (chatId) task.originChatId=chatId;
        if (task.gitCreate) task.gitCreateIfMissing=true;
        for (const file of input.attachments) this.addFile(office.id,id,file.source,file.name,false,false);
        if (queueAuthor) this.queueTask(task,queueAuthor);
        results.push({task,created:true});
      }
      const batch=results.map(row=>row.task);
      for (const [i,{task,created}] of results.entries()) {
        if (created && (inputs[i].afterReview?.length || inputs[i].requireAcceptance?.length)) {
          ReviewQueue.setDependencies(office,task,inputs[i].afterReview,batch,inputs[i].requireAcceptance);
          if (queueAuthor) task.blocked=ReviewQueue.readiness(office,task).reason;
        }
      }
      if (office.tasks.length!==length) this.save();
      return results;
    } catch (error) {
      const removed=office.tasks.splice(length);
      office.nextTaskNumber=number;
      office.cardIdPrefixes=prefixes;
      for (const task of removed) removeOwnedDirectory(this.dataRoot,'files',office.id,task.id);
      throw error;
    }
  }
  saveTask(officeId, input, persist = true, { queueAuthor } = {}) {
    const office = this.office(officeId);
    const existing = input.id && this.task(officeId, input.id);
    if (existing && existing.status !== 'Created') throw new Error('Для редактирования верните карточку в Created.');
    if (existing && Object.hasOwn(input, 'expectedDescription') && input.expectedDescription !== (existing.description || '')) {
      throw new Error('Описание карточки изменилось после открытия. Сверьте актуальный текст и сохраните правки ещё раз.');
    }
    if (input.kind && !kinds.includes(input.kind)) throw new Error('Неизвестный тип работы.');
    const assignedAgentId = clean(input.assignedAgentId ?? existing?.assignedAgentId);
    const executor = assignedAgentId && office.agents.find(agent =>
      agent.id === assignedAgentId && TaskRequirements.canAssign(agent));
    const sameExecutor = assignedAgentId && assignedAgentId === existing?.assignedAgentId;
    if (assignedAgentId && !executor && !sameExecutor) throw new Error('Выберите доступного исполнителя проекта.');
    const availableKinds = executor ? TaskRequirements.assignedKinds(executor) : [];
    const title = required(input.title, 'Название задачи');
    const description = clean(input.description);
    const explicit = clean(input.contextTarget);
    const hasContext = explicit || (!Object.hasOwn(input, 'contextTarget') && existing?.contextTarget);
    const requestedKind = hasContext ? 'context' : input.kind || availableKinds[0] || 'text';
    const retainedKind = sameExecutor && requestedKind === (existing.contextTarget ? 'context' : existing.kind);
    const type = availableKinds.length === 1 && !retainedKind && !explicit ? availableKinds[0] : requestedKind;
    if (availableKinds.length && !availableKinds.includes(type) && !retainedKind) {
      throw new Error('Выберите тип работы, доступный этому исполнителю.');
    }
    const kind = type === 'context' ? 'text' : type;
    const contextDisabled = !explicit && (Boolean(assignedAgentId && type !== 'context') ||
      input.contextDisabled === true || existing?.contextDisabled === true);
    const mentioned = contextDisabled ? '' : contextMention(title, description, this.state.offices);
    if (explicit && mentioned && mentioned !== '?' && normalized(explicit) !== normalized(mentioned)) {
      throw new Error('Выбранная цель и ID в тексте задачи различаются. Укажите одну целевую карточку.');
    }
    const requested = contextDisabled ? '' : explicit || mentioned || (Object.hasOwn(input, 'contextTarget') ? '' : existing?.contextTarget);
    const context = contextFields(office, existing?.id, requested);
    if (assignedAgentId && type === 'context' && !context.contextTarget) {
      throw new Error('Выберите карточку, описание которой нужно дополнить.');
    }
    const effectiveKind = context.contextTarget ? 'text' : kind;
    const requirements = TaskRequirements.normalize(effectiveKind,
      input.parameters ?? (existing?.kind === effectiveKind ? existing.parameters : null),
      input.suggestedCriteria ?? (existing?.kind === effectiveKind ? existing.suggestedCriteria : null));
    const gitBranch = !context.contextTarget && clean(input.gitBranch ?? existing?.gitBranch);
    if (gitBranch) ProjectGit.checkName(gitBranch);
    const values = { title, description, ...context, contextDisabled,
      ...(input.execution!==undefined && {execution:Execution.profile(input.execution)}),
      ...(gitBranch || existing?.gitBranch ? {gitBranch:gitBranch || '', gitCreate:!!gitBranch && (input.gitCreate ?? existing?.gitCreate)===true} : {}),
      contextOriginalKind: context.contextTarget ? (kinds.includes(input.contextOriginalKind) ? input.contextOriginalKind :
        existing?.contextOriginalKind || input.kind || kind) : '',
      criteria: clean(input.criteria), kind: effectiveKind, ...requirements,
      ...(assignedAgentId || existing?.assignedAgentId ? { assignedAgentId } : {}),
      tags: selection(assignedAgentId ? [context.contextTarget ? contextTag : TaskRequirements.definition(effectiveKind).tag] : input.tags, office.tags),
      refs: [...new Set((input.refs || []).filter(clean).map(ref => normalizeRef(ref, this.project(officeId), this.projectAliases.get(officeId))))],
      relatedIds: selection(input.relatedIds, office.tasks.filter(t => t !== existing).map(t => t.id)) };
    if (existing?.gitCreateIfMissing && (gitBranch!==existing.gitBranch || !values.gitCreate)) values.gitCreateIfMissing=false;
    if (existing && (gitBranch!==existing.gitBranch || values.gitCreate)) Object.assign(values,releaseDraftWorkspace(existing));
    const task = existing || { id: newId(), status: 'Created', createdAt: stamp(),
      attempts: 0, attachments: [], outputs: [], comments: [] };
    if (context.contextTarget) {
      if (!values.tags.includes(contextTag)) values.tags.push(contextTag);
    }
    const before = existing && { ...existing };
    const previousNumber = office.nextTaskNumber;
    const previousPrefixes = [...office.cardIdPrefixes];
    Object.assign(task, values);
    if (!existing) {
      task.cardId = nextCardId(office);
      office.tasks.push(task);
    }
    const added = [];
    const attachments = task.attachments;
    try {
      if (Array.isArray(input.pickedFiles) && input.pickedFiles.length) {
        task.attachments = [...attachments];
        for (const filename of new Set(input.pickedFiles)) {
          if (typeof filename !== 'string' || !path.isAbsolute(filename)) throw new Error('Выберите локальный файл.');
          const file = this.addFile(officeId,task.id,filename,path.basename(filename),false,false);
          added.push(this.file(officeId,task.id,file.id,'input'));
        }
      }
      if (!existing && queueAuthor) this.queueTask(task, queueAuthor);
      if (persist) this.save();
    }
    catch (error) {
      for (const relative of added) fs.rmSync(relative,{force:true});
      if (existing) {
        for (const field of Object.keys(values)) if (!Object.hasOwn(before, field)) delete task[field];
        Object.assign(task, before);
      } else {
        office.tasks.pop();
        office.nextTaskNumber = previousNumber;
        office.cardIdPrefixes = previousPrefixes;
      }
      throw error;
    }
    return { id: task.id, cardId: task.cardId };
  }
  currentResult(task, versionId, statuses) {
    const versions = resultVersions(task);
    const version = versions.at(-1);
    if (!statuses.includes(task.status) || task.activeAgentId || task.pendingFeedback || !version || version.id !== versionId) {
      throw new Error('Результат изменился. Откройте текущую проверенную версию.');
    }
    return { version, number: versions.length };
  }
  followUpResult(task, versionId) {
    const {version,number}=this.currentResult(task, versionId, ['Done']);
    return {version:References.forTransfer(version),number};
  }
  acceptResult(task, versionId, gitCommit) {
    this.currentResult(task, versionId, [AWAITING_APPROVAL, 'Done']);
    if (task.status === 'Done' && task.humanDecision?.versionId === versionId) return;
    this.saveFields(task, { status: 'Done', held: false, blocked: '', revisionRequest:undefined, progress: 'Результат принят', humanDecision: { versionId, acceptedAt: stamp(), ...(gitCommit && {gitCommit}) } });
  }
  async compareResultFiles(officeId, task, pairs) {
    if (!Array.isArray(pairs) || pairs.length > 120) throw new Error('Слишком много файлов для сравнения.');
    const hashes = new Map();
    const hash = id => {
      if (!hashes.has(id)) hashes.set(id,(async () => {
        const file = this.file(officeId,task.id,id,'output');
        const expected = path.join(fs.realpathSync.native(this.dataRoot),path.relative(this.dataRoot,file));
        if (path.relative(expected,fs.realpathSync.native(file)) || !fs.lstatSync(file).isFile()) throw new Error('Результат недоступен.');
        const digest = createHash('sha256');
        for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
        return digest.digest('hex');
      })());
      return hashes.get(id);
    };
    const changed = [];
    for (const [before, after] of pairs) {
      if (!before || before === after) { changed.push(!before); continue; }
      try { changed.push((await hash(before)) !== (await hash(after))); }
      catch { changed.push(null); }
    }
    return changed;
  }
  followUpPlan(officeId, task, versionId) {
    const { version, number } = this.followUpResult(task, versionId);
    let body = version.summaryOnly ? '' : version.body;
    if (!body) {
      const doc = version.files.find(item => /\.(md|markdown|txt)$/i.test(item.name));
      if (doc) {
        const file = this.file(officeId, task.id, doc.id, 'output');
        const stat = fs.lstatSync(file, { throwIfNoEntry: false });
        if (stat?.isFile() && stat.size <= 2 * 1024 * 1024) body = fs.readFileSync(file, 'utf8');
      }
    }
    return { number, items: followUpItems(body).slice(0, maxFollowUps), files: version.files.length };
  }
  createFollowUps(officeId, task, data) {
    const office = this.office(officeId);
    const requestId = required(data.requestId, 'ID операции');
    const batches = office.followUpBatches || [];
    const existing = batches.find(batch => batch.id === requestId && batch.source.taskId === task.id);
    if (existing) return { count: existing.taskIds.length };
    if (batches.some(batch => batch.id === requestId)) throw new Error('Этот запрос уже обработан.');
    const { version, number } = this.followUpResult(task, data.versionId);
    if (!Array.isArray(data.items) || !data.items.length || data.items.length > maxFollowUps) {
      throw new Error('Укажите от 1 до 50 задач.');
    }
    const inputs = data.items.map(item => {
      if (!kinds.includes(item?.kind)) throw new Error('Выберите тип каждой задачи.');
      return { title: required(item.title, 'Название задачи'), execution:{mode:'base'}, description: required(item.description, 'Задание'),
        criteria: clean(item.criteria), kind: item.kind, tags: [followUpTags[item.kind]], contextDisabled: true, relatedIds: [task.id] };
    });
    const batch = { id: requestId, source: { taskId: task.id, cardId: task.cardId, title: task.title,
      versionId: version.id, number, body: version.body || '' }, taskIds: [], approvedAt: stamp() };
    const previousLength = office.tasks.length;
    const previousNumber = office.nextTaskNumber;
    const previousPrefixes = office.cardIdPrefixes.slice();
    try {
      for (const input of inputs) {
        const { id } = this.saveTask(officeId, input, false);
        batch.taskIds.push(id);
        const draft = this.task(officeId, id);
        draft.followUpBatchId = batch.id;
        if (data.includeFiles === true) for (const file of version.files) {
          const relative = resultRelativePath(file);
          const input = this.addFile(officeId, id, this.file(officeId, task.id, file.id, 'output'), file.name, false, false);
          input.followUpPath = relative;
        }
      }
      this.saveFields(office, { followUpBatches: [...batches, batch] });
    } catch (error) {
      office.tasks.length = previousLength;
      office.nextTaskNumber = previousNumber;
      office.cardIdPrefixes = previousPrefixes;
      for (const id of batch.taskIds) {
        try { removeOwnedDirectory(this.dataRoot, 'files', officeId, id); }
        catch (cleanup) { console.warn('Не удалось убрать незаписанные вложения:', cleanup.message); }
      }
      throw error;
    }
    return { count: batch.taskIds.length };
  }
  setFollowUpDrafts(officeId, batchId, restore) {
    const office = this.office(officeId);
    const batches = office.followUpBatches || [];
    const batch = batches.find(item => item.id === batchId);
    if (!batch) throw new Error('Группа задач не найдена.');
    if (restore !== Boolean(batch.drafts)) return;
    if (restore) {
      const { drafts, ...active } = batch;
      this.saveFields(office, { tasks: [...office.tasks, ...drafts], followUpBatches: batches.map(b => b === batch ? active : b) });
      return;
    }
    const drafts = office.tasks.filter(task => task.followUpBatchId === batchId);
    if (!drafts.length || !drafts.every(isUnstartedDraft)) {
      throw new Error('Можно убрать только группу черновиков, которые ещё не запускались.');
    }
    const archived = { ...batch, drafts };
    this.saveFields(office, { tasks: office.tasks.filter(task => task.followUpBatchId !== batchId),
      followUpBatches: batches.map(b => b === batch ? archived : b) });
  }
  followUpSummary(office) {
    const cards = new Map(office.tasks.map(task => [task.id, task]));
    return (office.followUpBatches || []).map(({ id, source: { body, ...source }, taskIds, drafts }) => {
      const active = taskIds.map(id => cards.get(id)).filter(Boolean);
      return { id, source, taskIds: active.map(task => task.id), archived: drafts?.length || 0,
        canUndo: active.length > 0 && active.every(isUnstartedDraft) };
    });
  }
  // Pin files on the receiving card. A new dispatch replaces only generated inputs,
  // while rework and review reuse the exact same attachment IDs and contents.
  attachReviewInputs(office,task,inputs) {
    const current=task.attachments || [];
    const attachments=current.filter(file=>!file.reviewSource || file.reviewSource.manual);
    const previous=new Map(current.filter(file=>file.reviewSource && !file.reviewSource.manual).map(file=>{
      const {id,versionId,fileId}=file.reviewSource;
      return [JSON.stringify([id,versionId,fileId]),file];
    }));
    const created=[];
    const folder=ensure(path.join(this.taskDir(office.id,task.id),'inputs'));
    try {
      for (const {source,version} of ReviewQueue.deliveries(office,{reviewInputs:inputs,excludedReviewFiles:task.excludedReviewFiles})) {
        const files=version.files.length ? version.files : version.body && !version.summaryOnly
          ? [{name:'Результат '+source.cardId+'.md',id:null}] : [];
        for (const file of files) {
          const identity=JSON.stringify([source.id,version.id,file.id]);
          if (attachments.some(f=>f.reviewSource?.manual && f.reviewSource.id===source.id &&
              f.reviewSource.versionId===version.id && f.reviewSource.fileId===file.id)) continue;
          const prior=previous.get(identity);
          if (prior && fs.lstatSync(path.join(folder,key(prior.id)),{throwIfNoEntry:false})?.isFile()) {
            attachments.push(prior);
            previous.delete(identity);
            continue;
          }
          const relativePath=resultRelativePath(file);
          let record;
          if (file.id===null) {
            record={id:newId()+'.md',name:file.name,size:Buffer.byteLength(version.body)};
            const destination=path.join(folder,record.id);
            fs.writeFileSync(destination,version.body,{flag:'wx'});
            created.push(destination);
          } else {
            const original=this.file(office.id,source.id,file.id,'output');
            const copy=this.copyCardFile(office.id,task.id,original,file.name,false);
            created.push(copy.destination);
            record=copy.record;
            if (record.size!==file.size) throw new Error('Изменился результат '+source.cardId+' — '+file.name);
          }
          attachments.push({...record,relativePath,sha256:file.sha256,
            reviewSource:{id:source.id,cardId:source.cardId,versionId:version.id,fileId:file.id}});
        }
      }
      if (created.length || previous.size || inputs!==task.reviewInputs) this.saveFields(task,{attachments,reviewInputs:inputs});
    } catch (error) {
      for (const file of created) fs.rmSync(file,{force:true});
      throw error;
    }
    for (const file of previous.values()) {
      try { fs.rmSync(path.join(folder,key(file.id)),{force:true}); }
      catch (error) { console.warn('Не удалось убрать прежнюю копию вложения:',error.message); }
    }
  }
  addFile(officeId, taskId, source, name, output, persist = true) {
    const task = this.task(officeId, taskId);
    if (!output && !['Created', CLARIFICATION].includes(task.status)) throw new Error('Добавлять вложения можно в Created или при уточнении.');
    const {record,destination} = this.copyCardFile(officeId,taskId,source,name,output);
    const list = output ? task.outputs : task.attachments;
    list.push(record);
    const round = !output && task.contextTarget && task.clarification;
    const previousResume = round?.resume;
    if (round) round.resume = 'To Do';
    try { if (persist) this.save(); }
    catch (error) {
      if (round) round.resume = previousResume;
      list.pop(); fs.rmSync(destination, { force: true }); throw error;
    }
    return record;
  }
  // Resolve only recorded files in a real card directory. Never traverse a link
  // supplied by an imported office when removing a delivery.
  ownedCardFile(officeId,taskId,record,kind) {
    const cache=kind==='cache';
    if (cache && !['worker-context.json','codex-threads.json'].includes(record.id)) throw Error('Неизвестный файл контекста.');
    const folder=cache ? ownedDirectory(this.localRoot,'work',officeId,taskId)
      : ownedDirectory(this.dataRoot,'files',officeId,taskId,kind==='output'?'outputs':'inputs');
    if (!folder) return;
    const file=path.join(folder,key(record.id));
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if (stat && !stat.isFile()) throw Error('Недопустимый файл карточки.');
    if (stat) return file;
  }
  copyCardFile(officeId,taskId,source,name,output) {
    const record = fileRecord(source,name);
    const folder = ensure(path.join(this.taskDir(officeId,taskId),output?'outputs':'inputs'));
    const destination = path.join(folder,record.id);
    fs.copyFileSync(source,destination,fs.constants.COPYFILE_EXCL);
    return {record,destination};
  }
  addOutput(officeId, taskId, srcPath, name, persist = true) { return this.addFile(officeId, taskId, srcPath, name, true, persist); }
  file(officeId, taskId, id, kind) {
    const task = this.task(officeId, taskId);
    const output = kind === 'output';
    const record = (output ? task.outputs : task.attachments).find(x => x.id === id);
    if (!record) throw new Error('Вложение не найдено.');
    return path.join(this.taskDir(officeId, taskId), output ? 'outputs' : 'inputs', key(record.id));
  }
  exportBatch(officeId, taskId, id, parent) {
    const task = this.task(officeId, taskId);
    const selected = task.outputs.find(o => o.id === id);
    if (!selected) throw new Error('Результат не найден.');
    const files = selected.batchId ? task.outputs.filter(o => o.batchId === selected.batchId) : [selected];
    const title = task.title.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 75).trimEnd();
    const folder = fs.mkdtempSync(path.join(parent, 'Minion hub - ' + title + ' - '));
    try {
      for (const file of files) {
        const relative = resultRelativePath(file);
        const target = path.join(folder, relative);
        if (!isUnder(folder, target)) throw new Error('Недопустимый путь результата.');
        ensure(path.dirname(target));
        fs.copyFileSync(this.file(officeId, taskId, file.id, 'output'), target, fs.constants.COPYFILE_EXCL);
      }
      return folder;
    } catch (e) {
      // Only this newly allocated export folder belongs to the failed operation.
      if (path.dirname(path.resolve(folder)) === path.resolve(parent)) fs.rmSync(folder, { recursive: true, force: true });
      throw e;
    }
  }
}
module.exports = { Store, readJSON, saveJSON, required, isUnder, normalizeRef, CLARIFICATION, AWAITING_APPROVAL, materialCategories, isProtectedTag, agentInstructionLimit,
  contextMarker,resetAgentFields,releaseDraftWorkspace,checkDraftWorkspace };
