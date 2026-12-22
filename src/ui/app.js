'use strict';
const $ = (selector, parent = document) => parent.querySelector(selector);
const $$ = (selector, parent = document) => [...parent.querySelectorAll(selector)];
const sidebar = $('#sidebar');
const main = $('#main');
const dialog = $('#dialog');
const imageViewer = $('#image-viewer');
const imageReader = createImageViewer(imageViewer,exportViewedImage);
async function exportViewedImage(action,blob,name) {
  const targetOffice=officeId;
  const staged=await invoke('image.stageDrop',{name:name.replace(/\.[^.]+$/,'')+'.png',type:blob.type,bytes:await blob.arrayBuffer()});
  if(action==='download') {
    await invoke('image.saveViewed',{...staged,officeId:targetOffice});
  } else if(action==='board') {
    const {active,boards}=await invoke('refdi.boards',{officeId:targetOffice});
    if(!boards.length) throw new Error('Сначала создайте доску на вкладке «Референсы».');
    const projectId=boards.length===1?boards[0].id:await pickReferenceBoard(boards,active);
    if(!projectId) return;
    await invoke('image.boardViewed',{...staged,officeId:targetOffice,projectId});
    message('Изображение добавлено на доску');
  } else {
    imageViewer.close();
    showDialog({type:'task-new'});
    mode.pickedFiles.push(staged);
    renderPickedFiles();
    saveTaskDraft();
  }
}
const markupDrafts = new Map();
const fileDrafts = new Map();
const discussionKey = taskId => JSON.stringify([officeId,taskId]);
const taskMarkup = taskId => markupDrafts.get(discussionKey(taskId));
const taskFiles = taskId => fileDrafts.get(discussionKey(taskId));
const modelViewer = $('#model-viewer');
const toast = $('#toast');
const clarificationStage = 'Clarification';
const approvalStage = 'Awaiting Approval';
const internalReviewStage = 'Review / Testing';
const boardStage = status => status;
const stages = [
  { id:'Created', label:'Черновики' },
  { id:clarificationStage, label:'Уточнение', icon:'chat', empty:'Здесь карточки ждут ваших ответов' },
  { id:'To Do', label:'В очереди', icon:'queue', empty:'Перенесите сюда готовую к работе карточку' },
  { id:'In Progress', label:'В работе', icon:'clock', empty:'Здесь агенты выполняют задачи' },
  { id:internalReviewStage, label:'Ревьюер', icon:'checklist', empty:'Здесь агент проверяет результат' },
  { id:approvalStage, label:'На проверке', icon:'checklist', empty:'Здесь результаты ждут твоего решения' },
  { id:'Done', label:'Готово', icon:'check', empty:'Здесь будут принятые результаты' }
];
const kinds = {code: 'Код', text: 'Текст', image: 'Изображение', fx: 'FX', '3d': '3D-модель'};
const roles = {worker: 'Исполнитель', reviewer: 'Ревьюер', admin: 'Админ'};
const kindIcons = {code: 'code', text: 'text', image: 'image', fx: 'spark', '3d': 'cube'};
const roleIcons = {worker: 'code', reviewer: 'checklist', admin: 'office'};
const stageLabel = status => stages.find(stage=>stage.id===boardStage(status))?.label || status;
const localizeBoardMessage = text => typeof text==='string' ?
  text.replace(/^Одинаковая ошибка дважды \(([^)]+)\)\..*$/, 'Предыдущий запуск остановился после двух ошибок ($1). Теперь агент может продолжить другим способом.')
    .replace(/из Created\b/g,'из черновиков').replace(/в Created\b/g,'в черновики').replace(/в To Do\b/g,'в очередь') : text;
const symbols = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  board: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m6-16v16"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m1-15a3 3 0 0 1 0 6m2 2a5 5 0 0 1 3 5v2"/>',
  user: '<circle cx="12" cy="8" r="3"/><path d="M5 20v-2a7 7 0 0 1 14 0v2"/>',
  sliders: '<path d="M3 7h6m5 0h7M3 17h10m5 0h3"/><circle cx="11.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>',
  settings: '<path d="M9.5 4.3 10 2h4l.5 2.3 1.9 1.1 2.2-.7 2 3.5-1.7 1.6V12l1.7 1.6-2 3.5-2.2-.7-1.9 1.1-.5 2.3h-4l-.5-2.3-1.9-1.1-2.2.7-2-3.5L5.1 12V9.8L3.4 8.2l2-3.5 2.2.7Z" transform="translate(0 1.1)"/><circle cx="12" cy="12" r="3"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  folder: '<path d="M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
  office: '<path d="M4 21V5l11-2v18m0-13h5v13M2 21h20M8 8h3M8 12h3M8 16h3"/>',
  arrow: '<path d="m9 5 7 7-7 7"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5m4-1v5l4 2"/>',
  expand: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  detach: '<path d="M13 4h7v7m0-7-9 9m6 0v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h6"/>',
  pause: '<path d="M8 5v14m8-14v14" stroke-width="3"/>',
  play: '<path d="m8 5 11 7-11 7V5Z"/>',
  text: '<path d="M4 5h16M4 10h16M4 15h11m-11 4h8"/>',
  bold: '<path d="M7 4h6a4 4 0 0 1 0 8H7m6 0h1a4 4 0 0 1 0 8H7V4"/>',
  bullets: '<path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  numbers: '<path d="M9 6h12M9 12h12M9 18h12M3 4l1-1v5m-1 3a1.5 1.5 0 1 1 2 2l-2 2h3m-3 3h2l-1 2c2 0 2 2 0 2H3"/>',
  code: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-14-2 18"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1.3"/><path d="m5 19 6-7 3 3 3-4 4 5"/>',
  spark: '<path d="m12 3 1.7 6.3L20 11l-6.3 1.7L12 19l-1.7-6.3L4 11l6.3-1.7L12 3Zm6 13v5m-2.5-2.5h5"/>',
  cube: '<path d="m12 2 9 5v10l-9 5-9-5V7l9-5Zm0 10 9-5M3 7l9 5v10"/>',
  checklist: '<path d="m3 6 2 2 3-4m2 3h11M3 14l2 2 3-4m2 3h11"/>',
  circle: '<circle cx="12" cy="12" r="8"/>',
  queue: '<path d="M4 5h16M4 10h12M4 15h8m3 3h6m-3-3 3 3-3 3"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  'double-check': '<path d="m2 12 5 5L18 6m-7 11L22 6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  chat: '<path d="M4 4h16v12H9l-5 4V4Z"/>',
  reply: '<path d="m9 5-5 5 5 5m-5-5h8a7 7 0 0 1 7 7v2"/>',
  chatDockRight: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M15 5h4a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-4z" class="quick-chat-dock-edge"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  clip: '<path d="m8 14 8-8a3 3 0 0 1 4 4l-10 10a5 5 0 0 1-7-7L13 3"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  unlock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 7.7-1.5M12 15v2"/>',
  edit: '<path d="m14 5 5 5L8 21l-6 1 1-6L14 5Zm2-2a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3"/>',
  camera: '<path d="M4 6h4l2-3h4l2 3h4a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="4"/>',
  trash: '<path d="M3 6h18M9 6V4h6v2m-10 0 1 14h12l1-14M10 10v6m4-6v6"/>',
  shield: '<path d="m12 3 8 3v5c0 5-3 8-8 11-5-3-8-6-8-11V6l8-3Z"/><path d="m8 12 3 3 5-6"/>',
  warn: '<path d="m12 3 10 17H2L12 3Z"/><path d="M12 9v5m0 2v1"/>',
  login: '<path d="M13 3h7v18h-7M2 12h13m-5-5 5 5-5 5"/>',
  send: '<path d="m21 3-7 18-3.5-7.5L3 10l18-7Zm0 0L10.5 13.5"/>',
  more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',
  file: '<path d="M5 3h9l5 5v13H5V3Zm9 0v6h5"/>',
  'file-plus': '<path d="M12 21H5V3h9l5 5v3M14 3v6h5m-6 8h8m-4-4v8"/>',
  reload: '<path d="M20 11a8 8 0 1 0-2 7m2-14v6h-6"/>',
  link: '<path d="m9 15 6-6m-6 3-3 3a3 3 0 0 0 4 4l4-4m-4-6 4-4a3 3 0 0 1 4 4l-3 3"/>',
  book: '<path d="M3 4h5a5 5 0 0 1 4 2 5 5 0 0 1 4-2h5v15h-5a5 5 0 0 0-4 2 5 5 0 0 0-4-2H3V4Zm9 2v15"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  moon: '<path d="M20 15.5A8.5 8.5 0 0 1 8.5 4a8.5 8.5 0 1 0 11.5 11.5Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>'
};
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
const icon = (name) => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${symbols[name] || symbols.circle}</svg>`;
const attrs = (data) => Object.entries(data).map(([key, value]) => `data-${key}="${esc(value)}"`).join(' ');
const button = (label, action, mark = '', cls = '', data = {}) => `<button type="button" class="btn ${cls}" ${attrs({action, ...data})}>${mark ? icon(mark) : ''}${esc(label)}</button>`;
const submitButton = (label, action='') => `<button type="submit" class="btn primary" ${action ? attrs({submit:action}) : ''}>${esc(label)}</button>`;
const iconButton = (label, action, mark, cls='icon-btn', data={}) => `<button type="button" class="${cls}" title="${esc(label)}" aria-label="${esc(label)}" ${attrs({action,...data})}>${icon(mark)}</button>`;
const tagPalette=['#4c8469','#437ba1','#ad6b3d','#8867a7','#368784','#a85f74','#8c8139','#586cab'];
function tagColor(tag) {
  const office=selectedOffice();
  const saved=office?.tagColors?.[tag];
  if(typeof saved==='string' && /^#[0-9a-f]{6}$/i.test(saved)) return saved;
  const index=office?.tags.indexOf(tag)??-1;
  return tagPalette[Math.max(0,index)%tagPalette.length];
}
const tagChip = tag => `<span class="tag" data-color="${tagColor(tag)}">${esc(tag)}</span>`;
const tagsView = values => `<div class="tags">${(values || []).map(tagChip).join('')}</div>`;
const textField = (name, title, value='', required=false, placeholder='') => `<label class="field">${esc(title)}<input name="${name}" value="${esc(value)}" placeholder="${esc(placeholder)}" ${required ? 'required' : ''} autocomplete="off"></label>`;
const {listPrefix}=RichText;
function formatEditor(textarea,{label='',disabled=false,listMode='',mention=false,chatActions}={}) {
  const tools=[
    ['bold','Полужирный','bold'],['bullets','Маркированный список','bullets'],['numbers','Нумерованный список','numbers']
  ];
  const toolbar=listMode==='literal'?'':`<div class="format-tools" role="group" aria-label="Форматирование текста">${tools.map(([action,title,mark])=>`<button type="button" class="format-button" data-format="${action}" title="${title}" aria-label="${title}" aria-pressed="false" ${disabled?'disabled':''}>${icon(mark)}</button>`).join('')}${mention?'<button type="button" class="format-button mention-trigger" data-action="chat-mention" aria-label="Позвать агента" title="Позвать агента" aria-controls="chat-mentions" aria-expanded="false">@</button>':''}</div>`;
  const input=`${textarea}<div class="rich-input" ${listMode?attrs({'list-mode':listMode}):''}></div>`;
  return `<div class="format-editor${label?' field':''}${chatActions?' chat-composer':''}">
    ${label?`<span>${esc(label)}</span>`:''}
    ${chatActions?`${input}<div class="chat-composer-tools">${chatActions.attach}${toolbar}${chatActions.send}</div>`:toolbar+input}
  </div>`;
}
function areaField(name,title,value='',placeholder='',{listMode=''}={}) {
  return formatEditor(`<textarea name="${name}" aria-label="${esc(title)}" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`,{label:title,listMode});
}
function nextListPrefix(list) {
  return list[1]+(list[3]?String(Number(list[3])+1)+list[4]:list[2])+' ';
}
const choices = (name, entries, value) => entries.map(([key,title]) => `<option value="${esc(key)}" ${key === value ? 'selected' : ''}>${esc(title)}</option>`).join('');
const selectField = (name,title,entries,value,helpId) => `<label class="field">${esc(title)}<select name="${name}"${helpId?` aria-describedby="${esc(helpId)}"`:''}>${choices(name,entries,value)}</select></label>`;
const checkField = (name,title,checked,disabled=false) => `<label class="check-line"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>${esc(title)}</label>`;
const multiField = (name,title,entries,values=[],empty='') => `<fieldset><legend>${esc(title)}</legend>${entries.length ? `<div class="checks">${entries.map(([id,label,hint,disabled]) => `<label class="choice"${hint?` title="${esc(hint)}"`:''}><input type="checkbox" name="${name}" value="${esc(id)}" ${values.includes(id) ? 'checked' : ''} ${disabled?'disabled':''}>${name==='tags'?tagChip(label):esc(label)}</label>`).join('')}</div>` : `<p class="help">${esc(empty)}</p>`}</fieldset>`;
const pill = (label,waiting=false) => `<span class="pill ${waiting?'wait':''}"><i class="dot"></i>${esc(label)}</span>`;
const names = {board:'Доска задач',settings:'Настройки проекта'};
const profileSections = [['account','Аккаунт','user'],['appearance','Оформление','moon'],['skills','Навыки','book'],['integrations','Интеграции','link']];
const profileSkills = {type:'account',section:'skills'};
const officeMaterials = new Map();
const projectGit = new Map();
const officeDrafts = new Map();
const dutyDrafts = new Map();
const settingsSections = [['profile','Профиль'],['agents','Агенты и теги'],['duty','Дежурный админ'],['api','API Usage'],['files','Файлы'],['git','Git'],['gpu','GPU · Unity'],['skills','Навыки']];
let settingsSection = 'profile';
let materialCategory = 'references';
let state = {offices:[], skills:[], accounts:[], approvals:[], participants:[]};
let participantsByTask=new Map();
let officeId = '';
const windowProject = new URLSearchParams(location.search).get('project');
let theme='dark';
let sidebarCollapsed=true;
try {
  officeId = sessionStorage.getItem('agent-office.active') || windowProject || localStorage.getItem('agent-office.active') || '';
  if(localStorage.getItem('minion-hub.theme')==='light') theme='light';
  sidebarCollapsed=localStorage.getItem('minion-hub.sidebar')!=='expanded';
} catch {}
document.documentElement.dataset.theme=theme;
function applyTheme(value) {
  if(value!=='dark' && value!=='light') return;
  theme=value;
  document.documentElement.dataset.theme=value;
  try { localStorage.setItem('minion-hub.theme',value); } catch {}
}
let view = 'board';
let settingsReturnView = 'board';
let mode = null;
let loadId = 0;
let refreshScheduled=false;
let refreshRequested=false;
let toastTimer;
let inFlight = false;
let dragTask = '';
let mainSignature = '';
let dialogSignature = '';
function selectedOffice() { return state.offices.find(o => o.id === officeId); }
function projectAccount(o = selectedOffice()) {
  const account = state.accounts.find(a => a.id === (o?.chatAccount?.id || 'default'));
  if (!o || o.accountReady) return account || {};
  return { id:o.chatAccount?.id || 'default', email:o.chatAccount?.email || account?.email, signedIn:false, models:[] };
}
function profileAccount() {
  const id = mode?.accountId || projectAccount().id;
  return state.accounts.find(a => a.id === id) || state.accounts[0] || {};
}
function accountLabel(a) {
  return a.email || (a.id === 'default' ? 'Основной аккаунт' : 'Аккаунт ' + (state.accounts.indexOf(a) + 1));
}
function projectAccountSelect(o) {
  const id = o?.chatAccount?.id || 'default';
  const options = state.accounts.filter(a => a.signedIn && a.email);
  const selected = options.find(a => a.id === id && (!o?.chatAccount || o.accountReady));
  const placeholder = o?.chatAccount ? o.chatAccount.email + ' · требуется вход' : 'Выбрать позже';
  return `<label class="field">Аккаунт ChatGPT<select name="accountId">
    ${!selected ? `<option value="" selected>${esc(placeholder)}</option>` : ''}
    ${options.map(a => `<option value="${esc(a.id)}" data-email="${esc(a.email)}" ${selected?.id===a.id?'selected':''}>${esc(accountLabel(a))}</option>`).join('')}
  </select></label>`;
}
function cardLabel(t) { return t.cardId ? t.cardId+' · '+t.title : t.title; }
function cardCode(t) { return t.cardId?`<span class="card-id">${esc(t.cardId)}</span>`:''; }
function taskBy(id) { return selectedOffice()?.tasks.find(t => t.id === id); }
function taskApprovals(task) { return (state.approvals || []).filter(a => a.officeId === officeId && a.taskId === task.id); }
function useOffice(id) {
  officeId = id;
  try {
    sessionStorage.setItem('agent-office.active',id);
    if (!windowProject && !detachedQuickChat) localStorage.setItem('agent-office.active',id);
  } catch {}
}
function message(text, error=false) {
  if (dialog.open && error) {
    const f = $('.error-msg',dialog) || Object.assign(document.createElement('p'), {className:'error-msg'});
    f.setAttribute('role','alert');
    f.textContent = text;
    $('.dialog-head', dialog)?.after(f);
    f.scrollIntoView({block:'nearest'});
    return;
  }
  toast.textContent = text;
  toast.className = 'visible';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.className=''; }, error?7500:3200);
}
function shortError(err) {
  return localizeBoardMessage(String(err?.message || err).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, ''));
}
let previewReady = false;
async function refresh() {
  const current = ++loadId;
  try {
    const next = await window.office.invoke('snapshot');
    if (current !== loadId) return;
    state = next;
    participantsByTask=Map.groupBy(state.participants||[],p=>p.officeId+'\0'+p.taskId);
    applyTheme(state.theme);
    if (!selectedOffice() && !detachedQuickChat) {
      if(mode) closeDialog();
      view='board';
      useOffice(state.offices[0]?.id || '');
    }
    if(!detachedQuickChat) document.title=selectedOffice()?.name ? selectedOffice().name+' · MinionHub' : 'MinionHub';
    render(true);
    if (!previewReady && !detachedQuickChat) {
      previewReady = true;
      window.office.invoke('preview.ready').catch(console.error);
    }
  } catch (err) { if(current===loadId) message(shortError(err),true); }
}
function scheduleRefresh() {
  refreshRequested=true;
  if(refreshScheduled) return;
  refreshScheduled=true;
  setTimeout(async()=>{
    refreshRequested=false;
    try { await refresh(); }
    finally {
      refreshScheduled=false;
      if(refreshRequested) scheduleRefresh();
    }
  },65);
}
const taskDraftStorage='minion-hub.task-drafts';
let taskDrafts=new Map();
try { taskDrafts=new Map(JSON.parse(localStorage.getItem(taskDraftStorage)||'[]')); } catch {}
const taskDraftKey=(office,source='')=>JSON.stringify([office,source]);
const formDraftKey=session=>session.type==='task-edit' ? JSON.stringify([session.officeId,'edit',session.id]) : taskDraftKey(session.officeId,session.sourceTaskId);
const latestTaskDraft=office=>[...taskDrafts.values()].findLast(draft=>draft?.officeId===office && !draft.editTaskId);
function writeTaskDrafts(key) {
  try {
    const merged=new Map(JSON.parse(localStorage.getItem(taskDraftStorage)||'[]'));
    merged.delete(key);
    if(taskDrafts.has(key)) merged.set(key,taskDrafts.get(key));
    localStorage.setItem(taskDraftStorage,JSON.stringify([...merged]));
    taskDrafts=merged;
  } catch {}
}
function taskDraftFields(form) {
  return [...form.elements].filter(field=>field.name && field.matches('input,textarea,select')).map(field=>{
    const choice=field.type==='radio' || field.type==='checkbox';
    const kind=field.closest('fieldset[data-kind]')?.dataset.kind||'';
    return [JSON.stringify([kind,field.name,choice?field.value:'']),field,choice];
  });
}
function snapshotTaskDraft(form,session) {
  return {
    officeId:session.officeId, sourceTaskId:session.sourceTaskId||'',
    fields:Object.fromEntries(taskDraftFields(form).map(([key,field,choice])=>[key,choice?field.checked:field.value])),
    square:$('[data-action="task-toggle-size-lock"]',form).getAttribute('aria-pressed')==='true',
    relatedIds:[...session.relatedIds], contextTarget:session.contextTarget,
    contextDisabled:Boolean(session.contextDisabled), previousKind:session.previousKind,
    pickedFiles:session.pickedFiles.map(({path,name})=>({path,name}))
  };
}
function saveTaskDraft() {
  if(!['task-new','task-edit'].includes(mode?.type) || mode.submitted || !mode.initialDraft) return;
  const form=$('[data-form="task"]',dialog);
  if(!form) return;
  const snapshot=snapshotTaskDraft(form,mode);
  const key=formDraftKey(mode);
  let draft;
  if(mode.type==='task-edit') {
    // Restore only the user's edits over the latest saved card.
    const fields=Object.fromEntries(Object.entries(snapshot.fields).filter(([k,v])=>v!==mode.initialDraft.fields[k]));
    const changes=Object.fromEntries(Object.entries(snapshot).filter(([k,v])=>k!=='fields' && JSON.stringify(v)!==JSON.stringify(mode.initialDraft[k])));
    if(Object.keys(fields).length || Object.keys(changes).length) {
      draft={officeId:mode.officeId,editTaskId:mode.id,...changes,fields};
      if(form.elements.description.value!==mode.initialDraft.fields[JSON.stringify(['','description',''])]) draft.originalDescription=mode.originalDescription;
    }
  } else if(JSON.stringify(snapshot)!==JSON.stringify(mode.initialDraft)) draft=snapshot;
  if(JSON.stringify(draft)===JSON.stringify(taskDrafts.get(key))) return;
  taskDrafts.delete(key);
  if(draft) taskDrafts.set(key,draft);
  writeTaskDrafts(key);
}
function restoreTaskDraft(form) {
  mode.initialDraft=snapshotTaskDraft(form,mode);
  const saved=taskDrafts.get(formDraftKey(mode));
  if(!saved) return;
  const draft={...mode.initialDraft,...saved};
  if(saved.originalDescription!==undefined) mode.originalDescription=saved.originalDescription;
  for(const [key,field,choice] of taskDraftFields(form)) {
    if(!Object.hasOwn(draft.fields,key)) continue;
    if(field.name==='executionModel') {
      const id=draft.fields[key];
      if(id && ![...field.options].some(o=>o.value===id)) field.add(new Option(id,id));
      updateExecutionModel(form,id);
    }
    if(choice) field.checked=draft.fields[key];
    else {
      const value=draft.fields[key];
      if(field.name==='executorId' && value && ![...field.options].some(option=>option.value===value)) {
        field.add(new Option('Исполнитель недоступен',value));
      }
      field.value=value;
    }
  }
  const lock=$('[data-action="task-toggle-size-lock"]',form);
  setTaskSizeLock(lock,draft.square);
  mode.relatedIds=new Set(draft.relatedIds.filter(id=>mode.taskChoiceById.has(id)));
  mode.contextTarget=draft.contextTarget;
  mode.contextDisabled=draft.contextDisabled;
  mode.previousKind=draft.previousKind;
  mode.currentKind=form.elements.kind.value||mode.originalKind;
  if(!form.elements.kind.value) form.elements.kind.value=mode.originalKind;
  mode.pickedFiles=draft.pickedFiles.map(file=>({...file}));
}
function commentStorageKey(office,task) {
  return 'minion-hub.comment-draft.'+JSON.stringify([office,task]);
}
function readCommentDrafts(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {texts:{}}; } catch { return {texts:{}}; }
}
function writeCommentDrafts(key,drafts) {
  try {
    if(Object.keys(drafts.texts).length) localStorage.setItem(key,JSON.stringify(drafts));
    else localStorage.removeItem(key);
  } catch {}
}
function commentContext(form) {
  if(form.dataset.form==='task-advice') return 'advice';
  const {reply,question,revision,revisionVersion}=form.dataset;
  if(reply) return 'reply/'+reply;
  if(question) return 'question/'+question;
  if(revision) return 'revision/'+revisionVersion;
  return 'message';
}
function saveCommentDraft() {
  const input=$('[name="comment"]',dialog);
  if(mode?.type!=='task' || !input) return;
  const key=commentStorageKey(mode.officeId,mode.id), drafts=readCommentDrafts(key);
  const context=commentContext(input.form);
  if(input.value) drafts.texts[context]=input.value;
  else delete drafts.texts[context];
  drafts.active=input.value ? context : 'message';
  drafts.revisionSource=input.form.dataset.revisionSource || '';
  writeCommentDrafts(key,drafts);
}
function saveDialogDrafts() {
  saveTaskDraft();
  saveCommentDraft();
}
function closeDialog() {
  flushAgentProfile();
  saveDialogDrafts();
  const model=$('[data-model]',dialog);
  if(model) TaskModelViewer.dispose(model);
  if(modelViewer.open) modelViewer.close();
  mode=null;
  dialogSignature='';
  if(dialog.open) dialog.close();
  if(dialog.firstChild) dialog.replaceChildren();
  reportVisibleView();
}
function dismissDialog() {
  const linkedDraft=mode?.type==='task-new' && mode.sourceTaskId;
  const composing=mode?.type==='task-new';
  if((['confirm','image-revision','result-references','skill-edit','skill-new'].includes(mode?.type) || composing) && inFlight) return;
  if((['confirm','image-revision','result-references'].includes(mode?.type) && mode.back) || (linkedDraft && mode.back && taskBy(mode.back.id))) {
    showDialog(mode.back);
  } else if(mode?.type==='participant' && mode.fromTask && taskBy(mode.taskId)) {
    showDialog({type:'task',id:mode.taskId});
  } else if(['skill-edit','skill-new'].includes(mode?.type)) {
    showDialog(profileSkills);
  } else closeDialog();
  if(composing) render();
}
function showDialog(next) {
  flushAgentProfile();
  saveDialogDrafts();
  if(next.type==='task-new' && !next.sourceTaskId) {
    const draft=latestTaskDraft(officeId);
    if(draft?.sourceTaskId) next={...next,sourceTaskId:draft.sourceTaskId};
  }
  mode = {...next,officeId};
  if(mode.type==='task') {
    const drafts=readCommentDrafts(commentStorageKey(officeId,mode.id));
    const task=taskBy(mode.id);
    const active=drafts.active||'';
    if(active==='advice' && next.adviceOpen===undefined) mode.adviceOpen=true;
    const reply=active.startsWith('reply/') && active.slice(6);
    if(reply && task && discussionReplyTarget(task,reply)) mode.replyToId=reply;
    if(task && active==='revision/'+task.versions.at(-1)?.id && canReviseResult(task)) {
      mode.reviseDiscussion=true;
      mode.reviseSourceId=drafts.revisionSource;
    }
  }
  dialogSignature='';
  renderDialog(true);
  if(!dialog.open) dialog.showModal();
  reportVisibleView();
  if(['agent','agent-new'].includes(next.type)) void updateDesktopPermissions();
  if (['task-new','task-edit'].includes(next.type) && selectedOffice()?.projectPath) {
    const list=$('#task-git-branches',dialog);
    void invoke('git.branches',{officeId}).then(names=>{
      if (list?.isConnected) list.replaceChildren(...names.map(name=>new Option(name,name)));
    }).catch(()=>{});
  }
  const focusTarget = $(next.type==='task-new' && next.sourceTaskId?'[name="description"]':'input:not([type="checkbox"]),textarea,select',dialog);
  if(next.type!=='task' && focusTarget) RichText.visible(focusTarget).focus();
  if(next.type==='task') $('.task-header-actions [data-action="close"]',dialog)?.focus({preventScroll:true});
  if(next.type==='participant') $('.dialog-head button',dialog)?.focus({preventScroll:true});
  const chat=$('.chat-log',dialog);
  if(chat) { scrollDiscussion(chat); markDiscussionSeen(); }
}
function scrollDiscussion(chat) {
  chat.scrollTop=chat.scrollHeight;
  const question=$('#active-question',chat)?.closest('.chat-question');
  if(!question) return;
  const offset=question.getBoundingClientRect().top-chat.getBoundingClientRect().top;
  if(offset<0) chat.scrollTop+=offset-8;
}
function selectDiscussionReply(id) {
  const input=$('[name="comment"]',dialog);
  if(!input || !mode || (mode.replyToId||'')===id) return input;
  if(id) delete mode.reviseDiscussion;
  mode.replyToId=id;
  renderDialog();
  return $('[name="comment"]',dialog);
}
function weeklyAllowance(account, compact) {
  if(!account.signedIn) return '';
  const limit=account.weeklyLimit;
  const amount=limit?.remainingPercent;
  if(!Number.isFinite(amount) || amount<0 || amount>100) {
    return compact?'<span class="quota-missing">Недельный лимит недоступен</span>':'<p class="subtle">Данные о недельном лимите пока недоступны.</p>';
  }
  const when=limit.resetsAt && new Date(limit.resetsAt);
  const resetText=when && Number.isFinite(when.getTime()) ? when.toLocaleString('ru-RU',compact
    ?{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}
    :{day:'numeric',month:'long',year:'numeric',hour:'2-digit',minute:'2-digit',timeZoneName:'short'}) : '';
  const pct=amount.toLocaleString('ru-RU',{maximumFractionDigits:1})+' %';
  return `<span class="quota ${compact?'compact':'full'}"><span class="quota-value"><span>Остаток на неделю</span><b>${esc(pct)}</b></span>
    <progress value="${amount}" max="100" aria-label="Остаток недельного лимита" aria-valuetext="${esc(pct)}"></progress>
    <span class="quota-reset">${resetText?'Сброс · '+esc(resetText):'Время сброса недоступно'}</span></span>`;
}
function officeIcon(office, large=false) {
  const avatar=/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(office.avatar||'')?office.avatar:'';
  return `<span class="office-icon${large?' large':''}" aria-hidden="true">${avatar?`<img src="${esc(avatar)}" alt="">`:esc(Array.from(office.name||'О')[0]?.toLocaleUpperCase())}</span>`;
}
function messageAvatar(avatar, mark, css='') {
  const image=typeof avatar==='string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(avatar)?avatar:'';
  return `<span class="message-avatar ${css}" aria-hidden="true">${image?`<img src="${esc(image)}" alt="">`:icon(mark)}</span>`;
}
function avatarPicker(avatar, scope, mark) {
  return `${messageAvatar(avatar,mark,'avatar-preview')}<div class="actions">
    ${button(avatar?'Заменить аватарку':'Добавить аватарку',scope+'-avatar','image','small')}
    ${avatar?iconButton('Убрать аватарку',scope+'-avatar-clear','close'):''}</div>`;
}
function initNavigation() {
  sidebar.innerHTML=`<div class="brand" aria-label="Minion hub"><span class="brandmark" aria-hidden="true"><b></b><b></b><b></b></span><span class="brand-label">Minion hub <small class="brand-version"></small></span></div>
    <button type="button" class="sidebar-toggle" data-action="sidebar-toggle" aria-controls="sidebar-content"></button>
    <section id="sidebar-content" class="side-group project-group" aria-label="Проекты">
      <div class="side-label"><span id="projects-label">Проекты</span>${iconButton('Создать проект','office-new','plus','side-icon')}</div>
      <label class="project-search">${icon('search')}<input type="search" id="project-search" aria-label="Поиск проектов" placeholder="Найти проект" autocomplete="off"></label>
      ${iconButton('Найти проект','sidebar-search','search','side-icon sidebar-search-trigger')}
      <div id="project-list" class="project-list"></div>
    </section>
    <div class="side-foot"><button type="button" class="account" data-action="account" aria-haspopup="dialog" title="Профиль и настройки"></button></div>`;
  $('#project-search',sidebar).addEventListener('input',renderProjects);
  setSidebarCollapsed(sidebarCollapsed);
  bindSidebarResize();
}
function setSidebarCollapsed(collapsed) {
  sidebarCollapsed=collapsed;
  $('#layout').toggleAttribute('data-sidebar-collapsed',collapsed);
  const toggle=$('.sidebar-toggle',sidebar);
  const label=collapsed?'Развернуть меню':'Свернуть меню';
  toggle.title=label;
  toggle.setAttribute('aria-label',label);
  toggle.setAttribute('aria-expanded',String(!collapsed));
  toggle.innerHTML=icon(collapsed?'arrow':'back')+`<span>${label}</span>`;
  const handle=$('#sidebar-resize');
  handle.setAttribute('aria-valuenow',collapsed?'0':'1');
  handle.setAttribute('aria-valuetext',collapsed?'Свёрнуто':'Развёрнуто');
  try { localStorage.setItem('minion-hub.sidebar',collapsed?'collapsed':'expanded'); } catch {}
  renderProjects();
}
function bindSidebarResize() {
  const layout=$('#layout'), handle=$('#sidebar-resize');
  const style=getComputedStyle(layout);
  const min=parseInt(style.getPropertyValue('--sidebar-collapsed'),10);
  const max=parseInt(style.getPropertyValue('--sidebar-expanded'),10);
  const midpoint=(min+max)/2;
  let drag=null;
  handle.addEventListener('pointerdown',event=>{
    if(event.button!==0 || drag) return;
    handle.setPointerCapture(event.pointerId);
    drag={id:event.pointerId,x:event.clientX,width:sidebar.getBoundingClientRect().width};
    layout.setAttribute('data-sidebar-resizing','');
    event.preventDefault();
  });
  function widthAt(event) {
    return Math.max(min,Math.min(max,drag.width+event.clientX-drag.x));
  }
  window.addEventListener('pointermove',event=>{
    if(drag?.id!==event.pointerId) return;
    const width=widthAt(event);
    layout.style.setProperty('--sidebar-width',width+'px');
    layout.toggleAttribute('data-sidebar-collapsed',width<midpoint);
  });
  function finish(event) {
    if(drag?.id!==event.pointerId) return;
    const collapsed=event.type==='pointerup'?widthAt(event)<midpoint:sidebarCollapsed;
    drag=null;
    layout.removeAttribute('data-sidebar-resizing');
    layout.style.removeProperty('--sidebar-width');
    setSidebarCollapsed(collapsed);
  }
  window.addEventListener('pointerup',finish);
  window.addEventListener('pointercancel',finish);
  handle.addEventListener('lostpointercapture',finish);
  handle.addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    setSidebarCollapsed(event.key==='ArrowLeft'||event.key==='Home');
  });
}
sidebar.addEventListener('contextmenu',async event=>{
  const row=event.target.closest('.project-row');
  if(!row) return;
  event.preventDefault();
  const id=row.querySelector('[data-action="office"]').dataset.id;
  try {
    const choice=await invoke('office.contextMenu',{officeId:id});
    if(choice==='open') await invoke('office.openWindow',{officeId:id});
    if(choice==='edit') {
      settingsSection='profile';
      await doAction({dataset:{action:'office-settings',id}});
    }
    if(choice==='delete') await doAction({dataset:{action:'office-delete',id}});
  } catch(error) { message(shortError(error),true); }
});
function renderProjects() {
  const list=$('#project-list',sidebar);
  const query=sidebarCollapsed?'':$('#project-search',sidebar).value.trim().toLocaleLowerCase('ru');
  const projects=state.offices.filter(o=>o.name.toLocaleLowerCase('ru').includes(query));
  const html=projects.map(o=>{
    const pending=o.tasks.some(task=>unreadDiscussion(task,taskCommentGroups(o,task).discussion,o.id)
      .some(comment=>Date.parse(comment.time)>projectNotificationsSince &&
        (comment.text?.trim() || comment.questions?.length || comment.attachmentIds?.length || comment.markupIds?.length)));
    const label=o.name+(pending?' · Есть новые сообщения, вопрос или результат':'');
    return `<div class="project-row${pending?' project-has-updates':''}">
      <button type="button" class="navline" ${attrs({action:'office',id:o.id})} title="${esc(label)}" aria-label="${esc(label)}">${officeIcon(o)}<span>${esc(o.name)}</span></button>
      ${iconButton(`${names.settings} «${o.name}»`,'office-settings','settings','side-icon project-settings',{id:o.id})}
    </div>`;
  }).join('') || (query?'<p class="project-empty" role="status">Проекты не найдены</p>':'');
  if(list.dataset.signature!==html) {
    const active=document.activeElement;
    const focused=list.contains(active) && active.matches(':focus-visible')?active.dataset:null;
    list.innerHTML=html;
    list.dataset.signature=html;
    if(focused) $$('button',list).find(b=>b.dataset.action===focused.action && b.dataset.id===focused.id)?.focus({preventScroll:true});
  }
  const current=$('.navline[aria-current="true"]',list);
  if(current?.dataset.id===officeId) return;
  current?.removeAttribute('aria-current');
  $$('.navline',list).find(b=>b.dataset.id===officeId)?.setAttribute('aria-current','true');
}
function renderNav() {
  renderProjects();
  const a=projectAccount();
  const account=$('.account',sidebar);
  const html=`<span class="account-identity">${messageAvatar(state.userAvatar,'user','account-avatar')}<span>ChatGPT<small>${esc(a.signedIn ? a.email || a.plan || 'Подключён' : 'Вход в аккаунт')}</small></span></span>${weeklyAllowance(a,true)}`;
  if(account.dataset.signature!==html) {
    account.innerHTML=html;
    account.dataset.signature=html;
  }
}
function queueLabel(o) {
  if (o.paused) return 'Очередь на паузе';
  if (!o.projectPath) return 'Не выбрана папка';
  if (!o.accountReady) return 'Требуется вход';
  return 'Очередь работает';
}
function projectTabs() {
  return `<nav class="project-tabs" aria-label="Разделы проекта">
    <button type="button" data-action="view" data-id="board"${view==='board'?' aria-current="page"':''}>${icon('board')}${names.board}</button>
    <button type="button" data-action="view" data-id="references"${view==='references'?' aria-current="page"':''}>${icon('image')}Референсы</button>
    <button type="button" data-action="view" data-id="tripo"${view==='tripo'?' aria-current="page"':''}>${icon('cube')}Tripo</button>
    <button type="button" data-action="quick-chat"${view==='chat'?' aria-current="page"':''}>${icon('chat')}Чат</button></nav>`;
}
function hasDutyAlert(t) {
  return t.dutyAlert && t.dutyAlert.status===t.status && t.dutyAlert.blocked===t.blocked;
}
function dutyStatus(o) {
  if(!o.duty?.enabled) return 'Выключен';
  if(o.paused) return 'Пауза';
  if(!o.agents.some(a=>a.role==='admin' && a.enabled!==false && a.id===o.duty.adminId)) return 'Выберите админа';
  if(!o.accountReady) return 'Нужен вход';
  return 'На связи';
}
function projectToolbar(o) {
  const settingsOpen=view==='settings';
  const toolbarView=settingsOpen?settingsReturnView:view;
  const queueWaiting=o.paused||!o.projectPath||!o.accountReady;
  const queue=`<div class="queue-control"${o.pauseReason?` title="${esc(o.pauseReason)}"`:''}>
    <span class="queue-state${queueWaiting?' queue-waiting':''}"><span class="dot" aria-hidden="true"></span>${queueLabel(o)}</span>
    ${iconButton(o.paused?'Возобновить очередь':'Приостановить очередь','pause',o.paused?'play':'pause')}</div>`;
  return `<header class="topbar project-toolbar"${settingsOpen?' data-settings-open':''}><div class="project-toolbar-start">
    <strong class="toolbar-project-name" title="${esc(o.name)}">${esc(o.name)}</strong>
    <button class="icon-btn project-settings-toggle" type="button" data-action="project-settings-toggle" data-id="${esc(o.id)}"
      aria-label="Настройки проекта" aria-pressed="${settingsOpen}" title="${settingsOpen?'Закрыть настройки проекта':names.settings}">${icon('settings')}</button>
    ${projectTabs()}</div>
    ${toolbarView==='board'?`<div class="project-toolbar-actions">${o.projectPath?'':button('Привязать папку проекта','folder','folder','small')}${button(o.duty?.enabled?'Дежурный админ · '+dutyStatus(o):'Дежурный админ','duty-settings','shield','small'+(dutyStatus(o)==='На связи'?' duty-on':''))}${queue}</div>`:''}</header>`;
}
function renderProject(o) {
  const topbar=projectToolbar(o);
  if(view==='settings') return `${topbar}<div class="workspace">
    <header class="workspace-head settings-workspace-head"><h1>${names.settings}</h1>
      ${button(settingsReturnView==='chat'?'Назад к чату':settingsReturnView==='references'?'Назад к референсам':settingsReturnView==='tripo'?'Назад к галерее':'Назад к доске','view','back','small',{id:settingsReturnView})}</header>
    ${renderSettings(o)}</div>`;
  if(view==='tripo') return topbar+TripoGalleryUI.render(o);
  if(view==='references') return `${topbar}<div class="project-workspace references-workspace">${renderReferences(o)}</div>`;
  return `${topbar}<div class="project-workspace board-workspace">${renderBoard(o)}</div>`;
}
const editableField='textarea, input:not([type]):not([readonly]), input:is([type="text"],[type="search"],[type="email"],[type="number"],[type="url"],[type="password"]):not([readonly]), [contenteditable="true"]';
let workspaceRefreshPending=false;
main.addEventListener('focusout',event=>{
  if(!workspaceRefreshPending || !event.target.matches(editableField)) return;
  setTimeout(()=>{ if(workspaceRefreshPending) render(true); },150);
});
function render(background=false) {
  renderNav();
  const o=selectedOffice();
  selectQuickChatProject(o?.id || '');
  $('.brand-version',sidebar).textContent=state.version||'';
  const content=detachedQuickChat?renderFloatingChat():view==='chat'?renderQuickChat(o):(o?renderProject(o):`<div class="workspace"><div class="welcome"><h1>Проекты</h1><p>Создайте проект, выберите его папку и передайте первую карточку агенту.</p>${button('Создать проект','office-new','plus','primary')}</div></div>`)+renderFloatingChat();
  const preserveEditor=background && main.dataset.office===officeId &&
    main.contains(document.activeElement) && document.activeElement.matches(editableField);
  workspaceRefreshPending=preserveEditor && content!==mainSignature;
  if(content !== mainSignature && !dragTask && !preserveEditor) {
    saveQuickChatScroll();
    const sameOffice=main.dataset.office===officeId;
    const galleryTop=sameOffice?$('.tg-page',main)?.scrollTop || 0:0;
    const pos=sameOffice?$('.board-scroll',main)?.scrollLeft || 0:0;
    const lanePositions=sameOffice?$$('.lane-list',main).map(list=>list.scrollTop):[];
    const input=$('form[data-form="tag"] input[name="name"]',main);
    const value=input?.value;
    const focused=input && document.activeElement===input;
    const focusedButton=main.contains(document.activeElement) && document.activeElement.closest('button[data-action]');
    const chatForm=sameOffice && main.contains(document.activeElement) &&
      document.activeElement.matches('.quick-chat-editor') && document.activeElement.closest('.quick-chat-composer');
    const chatInput=chatForm?.elements?.text;
    const chatSelection=chatInput && RichText.selection(chatInput);
    const selectedMessage=sameOffice && captureQuickChatSelection();
    main.innerHTML=content;
    main.dataset.office=officeId;
    RichText.mount(main);
    if(view==='chat' || floatingChatOpen) {
      restoreQuickChatChips();
      restoreQuickChatScroll();
      positionFloatingChat();
    }
    if(chatInput) {
      const matchingChat=$$('.quick-chat-composer',main).find(form=>form.dataset.id===chatForm.dataset.id);
      const replacementInput=matchingChat?.elements.text;
      if(replacementInput) {
        RichText.visible(replacementInput).focus({preventScroll:true});
        if(replacementInput.value===chatInput.value && chatSelection) RichText.restoreSelection(replacementInput,chatSelection);
        else RichText.end(replacementInput);
      }
    }
    observeRefdiHost();
    TripoGalleryUI.mount();
    if(galleryTop && $('.tg-page',main)) $('.tg-page',main).scrollTop=galleryTop;
    const scroller=$('.board-scroll',main);
    if(scroller) scroller.scrollLeft=pos;
    $$('.lane-list',main).forEach((list,index)=>{ list.scrollTop=lanePositions[index]||0; });
    const replacement=$('form[data-form="tag"] input[name="name"]',main);
    if(value && replacement) { replacement.value=value; if(focused) replacement.focus(); }
    if(focusedButton) {
      const replacementButton=$$('button[data-action]',main).find(b=>b.dataset.action===focusedButton.dataset.action &&
        b.dataset.id===focusedButton.dataset.id && b.dataset.task===focusedButton.dataset.task);
      replacementButton?.focus({preventScroll:true});
    }
    if(selectedMessage) restoreQuickChatSelection(selectedMessage);
    mainSignature=content;
  }
  if(modelViewer.open && modelViewer.dataset.gallery && (view!=='tripo' || modelViewer.dataset.gallery!==officeId)) modelViewer.close();
  if (mode && mode.officeId !== officeId && mode.type!=='office-new' && mode?.type!=='account') closeDialog();
  if(mode && dialog.open) renderDialog(false,true);
  if(imageViewer.open && (imageViewer.dataset.office!==officeId ||
      (imageViewer.dataset.task && !taskBy(imageViewer.dataset.task)))) imageViewer.close();
  floatChatAboveReferences();
  reportVisibleView();
}
function renderBoard(o) {
  const approvals=(state.approvals||[]).filter(a=>a.officeId===o.id);
  const alerts=o.duty?.enabled ? o.tasks.filter(hasDutyAlert) : [];
  return `${alerts.length?`<div class="banner"><span class="inline">${icon('shield')}Дежурный ждёт вашего решения · ${alerts.length}</span><div class="actions">${button('Журнал','duty-settings','clock','small')}${button(alerts[0].cardId,'task','arrow','small',{id:alerts[0].id})}</div></div>`:''}
    ${approvals.length ? `<div class="banner"><span class="inline">${icon('shield')}Ожидают разрешения на действие · ${approvals.length}</span>${button('Открыть карточку','task','arrow','small',{id:approvals[0].taskId})}</div>`:''}
    <div class="board-scroll"><div class="board">${stages.map(stage => {
      const tasks=o.tasks.filter(t=>boardStage(t.status)===stage.id), label=stageLabel(stage.id);
      const create=stage.id==='Created'
        ?`<button type="button" class="lane-add${tasks.length?'':' lane-add-empty'}" data-action="task-new">${icon('plus')}${latestTaskDraft(o.id)?'Продолжить черновик':'Создать карточку'}</button>`
        :!tasks.length?`<div class="lane-empty">${icon(stage.icon)}${stage.empty}</div>`:'';
      return `<section class="lane" data-status="${stage.id}" aria-label="${label}"><header class="lane-head"><div class="lane-title"><h3>${label}</h3></div><span class="count">${tasks.length}</span></header>
      ${create}<div class="lane-list">${tasks.map(task=>renderCard(o,task)).join('')}</div></section>`;
    }).join('')}</div></div>`;
}
function taskDisplayTags(task) {
  const kind=(kinds[task.kind]||task.kind||'').toLocaleLowerCase('ru');
  const routing=TaskRequirements.definition(task.kind).tag?.toLocaleLowerCase('ru');
  return (task.tags||[]).filter(tag=>{
    const name=tag.trim().toLocaleLowerCase('ru');
    return name!==kind && name!==routing;
  });
}
function taskExecutorName(task) {
  if(!task.assignedAgentId) return '';
  const executor=selectedOffice()?.agents.find(agent=>agent.id===task.assignedAgentId);
  if(!executor) return 'Исполнитель недоступен';
  return !TaskRequirements.canAssign(executor) ? executor.name+' · недоступен' : executor.name;
}
function taskCommentGroups(office,task) {
  const reviewers=new Set(office.agents.filter(agent=>agent.role==='reviewer').map(agent=>agent.id));
  if(task.reviewerId) reviewers.add(task.reviewerId);
  const events=[], discussion=[];
  for(const comment of task.comments||[]) {
    if(comment.source==='discussion') discussion.push(comment);
    else if(!comment.agentId && !comment.questions?.length && (comment.author==='Офис' ||
      (comment.author==='Вы' && comment.text==='Отправлено в To Do.'))) events.push(comment);
    else if((comment.source!=='review' && !reviewers.has(comment.agentId)) ||
      comment.questions?.length || comment.outcome==='changes' || comment.externalBlockers?.length) discussion.push(comment);
  }
  return {events,discussion,reviewers};
}
const activityPhases={worker:'Работа',review:'Проверка',clarification:'Уточнение',discussion:'Ответ в чате'};
function activityDuration(start,end) {
  const seconds=Math.max(0,Math.floor((Date.parse(end)-Date.parse(start))/1000));
  if(!Number.isFinite(seconds)) return '';
  const minutes=Math.floor(seconds/60);
  if(minutes>=60) return Math.floor(minutes/60)+' ч '+minutes%60+' мин';
  return (minutes?minutes+' мин ':'')+(seconds%60)+' с';
}
function taskActivityEntries(task,events) {
  const runs=[...(task.modelRuns||[]),...(state.activeModelRuns||[]).filter(run=>run.taskId===task.id)];
  const entries=runs.map(run=>({
    time:run.endedAt||run.startedAt,
    label:(activityPhases[run.phase]||'Работа')+' · '+run.name,
    details:[run.endedAt?activityDuration(run.startedAt,run.endedAt):'В процессе',
      run.status==='failed'?'Ошибка':run.status==='cancelled'?'Остановлено':'',...(run.models||[]),run.effort,
      run.serviceTier==='default'?'Standard':run.serviceTier==='priority'?'Fast':run.serviceTier,run.resumed===true?'Контекст восстановлен':run.resumed===false?'Новый диалог':'',
      ...(run.toolIssues||[]).map(issue=>issue.label+(issue.count>1?' × '+issue.count:'')),
      run.roleSkills?.length?'Навыки роли · '+run.roleSkills.join(', '):'',
      run.skillNames?.length?'Переданы навыки · '+run.skillNames.join(', '):'',
      run.usage?.totalTokens ? [
        (run.usage.requests?'Попытка':'Диалог')+' · '+run.usage.totalTokens.toLocaleString('ru-RU')+' токенов',
        run.usage.inputTokens!=null?'новый ввод '+Math.max(0,run.usage.inputTokens-(run.usage.cachedInputTokens||0)).toLocaleString('ru-RU'):'',
        'кеш '+(run.usage.cachedInputTokens||0).toLocaleString('ru-RU'),
        run.usage.outputTokens!=null?'генерация '+run.usage.outputTokens.toLocaleString('ru-RU'):'',
        run.usage.requests?'запросов '+run.usage.requests:''
      ].filter(Boolean).join(' · ') : ''].filter(Boolean)
  }));
  for(const run of runs) if(run.liveUpdate?.text) {
    entries.push({time:run.liveUpdate.time,label:run.name+' · '+run.liveUpdate.text,details:[]});
  }
  const starts=/^(Агент приступил к работе|Агент проверяет результат|Агент проверяет ответы): (.+)\.$/;
  const types={'Агент приступил к работе':'worker','Агент проверяет результат':'review','Агент проверяет ответы':'clarification'};
  for(const event of events) {
    const start=starts.exec(event.text);
    if(!start) {
      entries.push({time:event.time,label:localizeBoardMessage(event.text),details:[]});
      continue;
    }
    const [,kind,name]=start, phase=types[kind];
    if(runs.some(run=>run.phase===phase && run.name===name && Math.abs(Date.parse(run.startedAt)-Date.parse(event.time))<90000)) continue;
    const after=(task.comments||[]).slice(task.comments.indexOf(event)+1);
    const next=after.findIndex(comment=>comment.author==='Офис' && starts.test(comment.text));
    const end=(next===-1?after:after.slice(0,next)).find(comment=>comment.author===name && comment.outcome && comment.source!=='discussion');
    entries.push({time:end?.time||event.time,label:activityPhases[phase]+' · '+name,
      details:end?[activityDuration(event.time,end.time)].filter(Boolean):[]});
  }
  return entries.sort((a,b)=>Date.parse(a.time)-Date.parse(b.time));
}
function activityEntry(entry,chat=false) {
  const time=chat?new Date(entry.time).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}):dateLabel(entry.time);
  return `<div class="${chat?'chat-system-event':'task-activity-row'}"><time title="${esc(dateLabel(entry.time))}">${esc(time)}</time>
    <span>${esc([entry.label,...(chat?entry.details:[])].join(' · '))}</span>${!chat && entry.details.length?`<small>${esc(entry.details.join(' · '))}</small>`:''}</div>`;
}
const readDiscussionStorage='minion-hub.read-discussions';
const projectNotificationStartKey='minion-hub.project-notifications-since';
let projectNotificationsSince=Date.now();
try {
  const saved=Number(localStorage.getItem(projectNotificationStartKey));
  if(saved>0) projectNotificationsSince=saved;
  else localStorage.setItem(projectNotificationStartKey,String(projectNotificationsSince));
} catch {}
const seenProjectResultsStorage='minion-hub.seen-project-results';
let seenProjectResults=new Map();
try { seenProjectResults=new Map(JSON.parse(localStorage.getItem(seenProjectResultsStorage)||'[]')); } catch {}
const unreadCountFormat=new Intl.PluralRules('ru');
let readDiscussions=new Map();
try { readDiscussions=new Map(JSON.parse(localStorage.getItem(readDiscussionStorage)||'[]')); } catch {}
window.addEventListener('storage',event=>{
  if(event.key===taskDraftStorage) taskDrafts=new Map(JSON.parse(event.newValue||'[]'));
  if(event.key===readDiscussionStorage) readDiscussions=new Map(JSON.parse(event.newValue||'[]'));
  if(event.key===seenProjectResultsStorage) seenProjectResults=new Map(JSON.parse(event.newValue||'[]'));
  if([readDiscussionStorage,seenProjectResultsStorage].includes(event.key)) renderProjects();
});
function unreadDiscussion(task,comments,projectId=officeId) {
  const incoming=comments.filter(comment=>comment.author!=='Вы');
  const lastRead=readDiscussions.get(JSON.stringify([projectId,task.id]));
  return incoming.slice(incoming.findIndex(comment=>comment.id===lastRead)+1);
}
function markDiscussionSeen() {
  if(mode?.type!=='task' || mode.adviceOpen || !dialog.open) return;
  const task=taskBy(mode.id);
  if(task && ['Awaiting Approval','Done'].includes(task.status) && task.versions?.length &&
      (!mode.taskTab || mode.taskTab==='result')) {
    const key=JSON.stringify([officeId,task.id]), version=task.versions.at(-1).id;
    if(seenProjectResults.get(key)!==version) {
      try { seenProjectResults=new Map(JSON.parse(localStorage.getItem(seenProjectResultsStorage)||'[]')); } catch {}
      seenProjectResults.set(key,version);
      try { localStorage.setItem(seenProjectResultsStorage,JSON.stringify([...seenProjectResults])); } catch {}
      renderProjects();
    }
  }
  const chat=$('.chat-log',dialog);
  if(!task || !chat || chat.scrollHeight-chat.clientHeight-chat.scrollTop>40) return;
  const last=unreadDiscussion(task,taskCommentGroups(selectedOffice(),task).discussion).at(-1);
  if(!last) return;
  const key=discussionKey(task.id);
  try { readDiscussions=new Map(JSON.parse(localStorage.getItem(readDiscussionStorage)||'[]')); } catch {}
  readDiscussions.delete(key);
  readDiscussions.set(key,last.id);
  try { localStorage.setItem(readDiscussionStorage,JSON.stringify([...readDiscussions].slice(-1000))); } catch {}
  renderProjects();
  requestAnimationFrame(render);
}
function cardActivity(t) {
  if (t.held) return 'Без агента';
  if (t.gitHandoff) return 'Ожидает сохранения в Git';
  if (t.needsDecision) return 'Нужно ваше решение';
  if (taskApprovals(t).length) return 'Требуется разрешение';
  if (t.runPhase) {
    if (t.runPhase==='desktop_wait') return 'Ожидает доступа к экрану';
    if (participantsFor(t.id).some(p=>p.agentId===t.activeAgentId && !p.parentId && p.status==='running' && !p.endedAt && p.action==='wait')) return 'Ожидание';
    return ({worker:'Выполняет задачу',review:'Проверяет результат',clarification:'Проверяет ответы',
      git_wait:'Ожидает записи в Git',git_write:'Сохранение в Git',processing:'Обработка результата',
      preparing:t.status===internalReviewStage?'Подготовка к проверке':'Подготовка к запуску'})[t.runPhase];
  }
  if (t.status===internalReviewStage) return 'Ожидает ревьюера';
  if (t.reworkPending) return 'Ожидает доработки';
  return '';
}
function renderCard(office,t) {
  const team=participantTeam(t);
  const waiting=taskQuestions(t).some(question=>!question.answerId);
  const note=taskApprovals(t).length?'Требуется разрешение':t.blocked===true?'Нужно ваше решение':localizeBoardMessage(t.blocked);
  const discussion=taskCommentGroups(office,t).discussion;
  const unread=unreadDiscussion(t,discussion).length;
  const unreadLabel=unread?`${unread} ${unreadCountFormat.select(unread)==='one'?'новое':'новых'}`:'';
  const image=t.latestBatch?t.outputs?.find(f=>f.batchId===t.latestBatch && isImageFile(f)):t.outputs?.findLast(isImageFile);
  const tags=taskDisplayTags(t);
  const onReview=t.status===internalReviewStage;
  const agent=office.agents.find(item=>item.id===(t.runPhase?t.activeAgentId:onReview?t.requestedReviewerId:t.assignedAgentId||t.workerId));
  const agentName=t.runPhase || onReview ? agent?.name||'' : taskExecutorName(t)||agent?.name||'';
  const activity=note?'':cardActivity(t);
  const initials=agentName.trim().split(/\s+/).slice(0,2).map(word=>word[0]).join('').toUpperCase();
  const kindTag=t.contextTarget?'Контекст':TaskRequirements.definition(t.kind).tag||t.kind;
  const kindLabel=t.contextTarget?'Дополнить карточку':t.kind==='3d'?'3D':kinds[t.kind]||t.kind;
  const tone=tagColor(kindTag);
  const priorities=[cardLabel(t),agentName,activity,waiting?'Нужен ответ':'',unread?'Непрочитанных сообщений: '+unread:'',note];
  const card=`<button class="card${waiting?' card-waiting':unread?' card-unread':''}" type="button" ${attrs({action:'task',id:t.id,color:tone})} draggable="true" aria-label="${esc(priorities.filter(Boolean).join(' · '))}">
    <span class="card-top">
      <span class="card-content"><strong>${esc(t.title)}</strong>${cardCode(t)}</span>
      ${image?`<span class="card-cover">${previewImage(image,'output',t.id)}</span>`:''}
    </span>
    ${note?`<span class="alert-text">${esc(note)}</span>`:''}
    ${activity?`<span class="card-progress">${esc(activity)}</span>`:''}
    <span class="card-meta"><span class="card-labels">
      <span class="tag" data-color="${tone}">${esc(kindLabel)}</span>
      ${waiting?'<span class="card-signal card-question"><span aria-hidden="true">?</span>Нужен ответ</span>':''}
      ${unread?`<span class="card-signal card-new" title="Непрочитанных сообщений: ${unread}">${unreadLabel}</span>`:''}
      ${tags.filter(tag=>tag!==kindTag).map(tagChip).join('')}
      </span>${agentName?`<span class="card-assignee" data-color="${tone}" title="${esc(agentName)}">${agent?.avatar?messageAvatar(agent.avatar,'user'):esc(initials)}</span>`:''}
    </span></button>`;
  const actions=`<span class="board-card-actions">
    ${t.status==='Created'?iconButton('Изменить карточку','task-edit','edit','icon-btn',{id:t.id}):''}
    ${iconButton('Удалить карточку','task-delete','trash','icon-btn',{id:t.id})}</span>`;
  const surface=`<div class="board-card-shell">${card}${actions}</div>`;
  return team?`<article class="occupied-card">${surface}${team}</article>`:surface;
}
const participantStatuses = { running:'Работает', done:'Завершено', failed:'Ошибка', cancelled:'Остановлено' };
const activityNames = { read:'Чтение', work:'Выполнение задачи', write:'Запись', inspect:'Проверка', wait:'Ожидание' };
function participantsFor(taskId) {
  return participantsByTask.get(officeId+'\0'+taskId)||[];
}
function poseName(p) { return Object.hasOwn(activityNames,p.action)?p.action:'work'; }
function statusName(p) { if (p.status==='running' && p.action==='wait') return 'Ожидает'; return Object.hasOwn(participantStatuses,p.status)?participantStatuses[p.status]:'Статус недоступен'; }
function sprite(p) {
  const active=p.status==='running' && p.action!=='wait';
  const waiting=p.status==='running' && p.action==='wait';
  const reviewer=p.kind==='agent' && selectedOffice()?.agents.some(a=>a.id===p.agentId && a.role==='reviewer');
  return `<span class="minion-portrait ${active?'moving':waiting?'waiting':''}" data-pose="${poseName(p)}"${reviewer?' data-uniform="police"':''} aria-hidden="true"><span class="minion-sprite"></span></span>`;
}
function participantButton(p) {
  const child=p.kind==='subagent';
  const label=(child?'Субагент':'Агент')+' '+p.name+' · '+statusName(p);
  const activity=p.action==='wait' ? (p.activity?.startsWith('Ожид')?p.activity:'Ожидание') : p.activity||activityNames[poseName(p)];
  return `<button type="button" class="crew-person ${child?'crew-child':'crew-lead'}" ${attrs({action:'participant',id:p.id,task:p.taskId,status:p.status})} aria-label="${esc(label)}" title="${esc(label+' · '+activity)}">
    ${sprite(p)}<span class="crew-person-text"><b>${esc(p.name)}</b><small>${esc(p.status==='running'?activity:statusName(p))}</small></span></button>`;
}
function participantTeam(t) {
  const active=participantsFor(t.id).filter(p=>p.status==='running' && !p.endedAt);
  if(!active.length) return '';
  const ids=new Set(active.map(p=>p.id));
  const children=new Map();
  for(const p of active) {
    if(p.kind!=='subagent') continue;
    if(!children.has(p.parentId)) children.set(p.parentId,[]);
    children.get(p.parentId).push(p);
  }
  function branch(p) {
    const branches=(children.get(p.id)||[]).map(branch);
    return `<div class="crew-branch">${participantButton(p)}${branches.length?`<div class="crew-children" role="group" aria-label="Субагенты ${esc(p.name)}">${branches.join('')}</div>`:''}</div>`;
  }
  const groups=active.filter(p=>p.kind==='agent' || !ids.has(p.parentId)).map(branch);
  return `<div class="minion-team" role="group" aria-label="Участники задачи">${groups.join('')}</div>`;
}
function participantDialog(p, reported) {
  const t=taskBy(p.taskId);
  const parent=p.parentId && participantsFor(p.taskId).find(item=>item.id===p.parentId);
  const running=reported && p.status==='running';
  const status=!reported && p.status==='running'?'Обновления завершены':statusName(p);
  const current=reported?p:{...p,status:'cancelled'};
  return `${dialogHeader(p.name)}<div class="dialog-body participant-detail">
    <div class="participant-intro">${sprite(current)}<div><div class="type">${icon(p.kind==='subagent'?'users':'user')}${p.kind==='subagent'?'Субагент':'Агент офиса'}</div><p class="participant-model">${esc(p.model||'Модель не указана')}</p>
    <span class="run-status ${running?'live':''}">${esc(status)}</span></div></div>
    <section class="run-action"><h3>${running?'Текущее действие':'Последнее действие'}</h3><p aria-live="polite">${esc(p.activity||activityNames[poseName(p)])}</p></section>
    <dl class="run-facts">
      ${t?`<div><dt>Карточка</dt><dd>${button(cardLabel(t),'task','link','small',{id:t.id})}</dd></div>`:''}
      ${p.parentId?`<div><dt>Родитель</dt><dd>${parent?button(parent.name,'participant','user','small',{id:parent.id,task:p.taskId}):'Сведения недоступны'}</dd></div>`:''}
      ${p.startedAt?`<div><dt>Начало</dt><dd>${esc(dateLabel(p.startedAt))}</dd></div>`:''}
      ${p.updatedAt?`<div><dt>Обновлено</dt><dd>${esc(dateLabel(p.updatedAt))}</dd></div>`:''}
      ${p.endedAt?`<div><dt>Завершение</dt><dd>${esc(dateLabel(p.endedAt))}</dd></div>`:''}
    </dl></div>`;
}
function renderAgents(o) {
  return `<section class="office-settings-pane"><header class="office-pane-head"><h2>Агенты проекта</h2>${button('Добавить агента','agent-new','plus','primary')}</header>
    ${!o.agents.length?'<p class="subtle">Добавьте исполнителя и отдельного ревьюера для первого запуска.</p>':''}
    <div class="agent-grid">${o.agents.map(a=>{
    const skillNames=state.skills.filter(s=>o.enabledSkillIds.includes(s.id)&&a.skillIds?.includes(s.id)).map(s=>s.name);
    const capacity=o.agentCapacity[a.id];
    return `<button class="surface agent-card" data-action="agent" data-id="${esc(a.id)}">
    <span class="spread">${a.avatar?messageAvatar(a.avatar,roleIcons[a.role],'agent-card-avatar'):`<span class="role-icon">${icon(roleIcons[a.role])}</span>`}${pill(a.enabled===false?'Выключен':'Включён',a.enabled===false)}</span>
    <span class="subtle">${esc(roles[a.role]||a.role)}</span><h3>${esc(a.name)}</h3>
    <span class="subtle">${esc(a.model||'Модель по умолчанию')} · ${esc(a.effort||'Авто')}</span>
    <span class="subtle">Задач в работе · ${capacity.runningTasks} из ${capacity.maxParallelTasks}</span>
    ${a.computerUse && state.computerUseAvailable?'<span class="subtle">Управление компьютером</span>':''}
    ${a.allowSubagents?`<span class="subtle">Субагенты · ${esc(a.subagentModel||'Модель не выбрана')}</span>`:''}
    ${tagsView(a.tags)}${skillNames.length?`<span class="agent-skills">${icon('book')}${esc(skillNames.join(' · '))}</span>`:''}</button>`;
  }).join('')}</div></section>`;
}
function skillInfo(skill) {
  return `<span class="skill-mark">${icon('book')}</span><span class="skill-info"><b>${esc(skill.name)}</b>${skill.source==='builtin'?'<small>Предустановлен</small>':''}${skill.description?`<small>${esc(skill.description)}</small>`:''}</span>`;
}
function renderOfficeSkills(o) {
  return `<section class="office-settings-pane"><header class="office-pane-head"><div><h2>Навыки проекта</h2><p class="subtle">Включите навык здесь, затем назначьте его в профиле агента.</p></div>
    </header>${state.skills.length?`<div class="skill-list">${state.skills.map(s=>{
      const enabled=o.enabledSkillIds.includes(s.id);
      return `<div class="office-skill">${skillInfo(s)}<button class="skill-switch" type="button" ${attrs({action:'skill-toggle',id:s.id})} role="switch" aria-label="${esc(s.name)}" aria-checked="${enabled}"><span class="skill-switch-track" aria-hidden="true"></span><span aria-hidden="true">${enabled?'Включён':'Выключен'}</span></button></div>`;
    }).join('')}</div>`:`<p class="office-empty subtle">Общая библиотека пока пуста.</p>${button('Открыть библиотеку навыков','account','book','small',{section:'skills'})}`}</section>`;
}
function renderSkillLibrary() {
  return `<section class="account-panel"><header class="office-pane-head"><div><h3>Библиотека навыков</h3><p class="subtle">Включайте нужные навыки в настройках проекта.</p></div>
    <div class="actions">${button('Создать навык','skill-new','plus','small')}${button('Импортировать SKILL.md','skill-import','folder','small')}</div></header>
    ${state.skills.length?`<div class="skill-list">${state.skills.map(s=>`<button class="skill-row" type="button" ${attrs({action:'skill-edit',id:s.id})} aria-label="${esc('Редактировать навык «'+s.name+'»')}">${skillInfo(s)}${icon('edit')}</button>`).join('')}</div>`:'<p class="office-empty subtle">В библиотеке пока нет навыков.</p>'}</section>`;
}
function materialImageUrl(office,category,name) {
  return 'minion-media://material/'+[office,category,name].map(encodeURIComponent).join('/');
}
async function loadProjectGit(id) {
  try { projectGit.set(id,await invoke('git.inspect',{officeId:id})); }
  catch(error) { projectGit.set(id,{error:shortError(error)}); }
  if(officeId===id && view==='settings' && settingsSection==='git') render();
}
function renderProjectGit(o) {
  const git=projectGit.get(o.id);
  const header='<header class="office-pane-head"><h2>Git</h2>'+button('Обновить','git-refresh','reload','small')+'</header>';
  if(!git || git.error) return '<section class="office-settings-pane">'+header+'<p class="subtle">'+esc(git?.error || 'Читаем репозиторий…')+'</p></section>';
  const other=git.branches.filter(name=>name!==git.branch);
  const staged=git.changes.some(row=>![' ','?','!'].includes(row.code[0]));
  return `<section class="office-settings-pane git-settings">${header}
    <p>Текущая ветка <strong>${esc(git.branch || 'detached HEAD')}</strong></p>
    ${other.length?`<form data-form="git-switch">${selectField('branch','Перейти на ветку',other.map(n=>[n,n]),other[0])}${submitButton('Перейти')}</form>`:''}
    <form data-form="git-create">${textField('branch','Новая ветка','',true,'feature/search')}${submitButton('Создать и перейти')}</form>
    <h3>Изменения</h3>${git.changes.length?`<ul class="materials-documents">${git.changes.map(row=>`<li><code>${esc(row.code)} ${esc(row.file)}</code> ${row.code[1]!==' '?button('В индекс','git-stage','plus','small',{file:row.file}):''}</li>`).join('')}</ul>`:'<p class="subtle">Рабочая папка чистая.</p>'}
    ${staged?`<form data-form="git-commit">${textField('message','Сообщение коммита','',true)}${submitButton('Закоммитить индекс')}</form>`:''}
    <div class="actions">${[['diff','Рабочие изменения'],['staged','Изменения в индексе'],['history','История коммитов']].map(([id,label])=>button(label,'git-read','file','small',{id})).join('')}</div>
    ${git.output!==undefined?`<pre class="git-output">${esc(git.output || 'Изменений нет.')}</pre>`:''}</section>`;
}
function renderOfficeMaterials(o) {
  const groups=officeMaterials.get(o.id);
  if(!o.projectPath) return `<section class="office-settings-pane"><h2>Файлы проекта</h2><p class="office-empty subtle">Выберите рабочую папку для хранения материалов.</p>${button('Привязать папку','folder','folder','small')}</section>`;
  const header=`<header class="office-pane-head"><div><h2>Файлы проекта</h2><p class="local-path subtle">${esc(o.projectPath)}</p></div>
    ${button('Сменить корневую папку…','folder','folder','small')}</header>`;
  if(!groups?.length) return `<section class="office-settings-pane">${header}<p class="office-empty subtle">${groups===null?'Не удалось прочитать папки проекта.':'Читаем список файлов…'}</p></section>`;
  const group=groups.find(item=>item.id===materialCategory)||groups[0];
  const pictures=group.files.filter(name=>isImageFile({name}));
  const documents=group.files.filter(name=>!isImageFile({name}));
  return `<section class="office-settings-pane">${header}
    <div class="materials-toolbar"><nav aria-label="Папки проекта" class="materials-filter">${groups.map(item=>`<button type="button" ${attrs({action:'office-material-category',id:item.id})} aria-pressed="${item===group}">${esc(item.name)} <span>${item.files.length}</span></button>`).join('')}</nav>
    ${group.unavailable?'':button('Добавить файлы…','office-upload','plus','small primary',{id:group.id})}</div>
    ${group.unavailable?'<p class="office-empty subtle">Папка недоступна.</p>':!group.files.length?'<p class="office-empty subtle">В этой папке пока нет файлов.</p>':''}
    ${pictures.length?`<div class="materials-gallery">${pictures.map(name=>`<button type="button" class="material-thumbnail" ${attrs({action:'office-material',id:name,category:group.id})} title="${esc(name)}">
      <span class="thumb-frame"><img src="${esc(materialImageUrl(o.id,group.id,name))}" alt="" loading="lazy" decoding="async"><span class="thumb-error" hidden>${icon('image')}Превью недоступно</span></span><span>${esc(name)}</span></button>`).join('')}</div>`:''}
    ${documents.length?`<ul class="materials-documents">${documents.map(name=>`<li>${button(name,'office-material','file','material-file',{id:name,category:group.id})}</li>`).join('')}</ul>`:''}</section>`;
}
async function loadOfficeMaterials(id) {
  try { officeMaterials.set(id,await invoke('office.materials',{officeId:id})); }
  catch(error) { officeMaterials.set(id,null); throw error; }
  finally { if(view==='settings' && officeId===id) render(); }
}
function renderProfileAppearance() {
  return `<section class="account-panel"><h3>Тема приложения</h3><div class="theme-switch" role="group" aria-label="Тема приложения">
    ${[['light','Светлая','sun'],['dark','Тёмная','moon']].map(([id,title,mark])=>`<button type="button" data-action="theme" data-id="${id}" aria-pressed="${theme===id}">${icon(mark)}${title}</button>`).join('')}</div></section>`;
}
function renderAccountDetails(acct) {
  const nameKey=profileNameKey(acct);
  const name=localStorage.getItem(nameKey)||acct.email?.split('@')[0]||'Мой профиль';
  return `<section class="account-panel account-details">
    <div class="account-list">
      <h3>Аккаунты ChatGPT</h3>
      <div class="actions">${state.accounts.map(a=>`<button type="button" class="btn small" ${attrs({action:'account-view',id:a.id})} aria-pressed="${acct.id===a.id}">${esc(accountLabel(a))}${a.pendingLogin?' · ожидает входа':!a.signedIn?' · требуется вход':''}</button>`).join('')}</div>
      ${button('Добавить аккаунт','account-add','plus','small')}
    </div>
    <div class="profile-account-card profile-identity">
      <div class="profile-avatar-control">
        <details class="profile-account-menu">
          <summary aria-label="Настроить аватарку" title="Настроить аватарку">
            ${state.userAvatar?messageAvatar(state.userAvatar,'user','avatar-preview'):`<span class="message-avatar avatar-preview">${esc(Array.from(name)[0].toLocaleUpperCase())}</span>`}
            <span class="profile-avatar-camera">${icon('camera')}</span>
          </summary>
          <div class="profile-account-menu-items">
            ${button(state.userAvatar?'Заменить фото':'Добавить фото','profile-avatar','image')}
            ${state.userAvatar?button('Убрать фото','profile-avatar-clear','trash'):''}
          </div>
        </details>
      </div>
      <div class="profile-identity-text">
        ${mode.editProfileName?`<form class="profile-name-form" data-form="profile-name">
          <label>Имя в MinionHub <input name="name" required maxlength="80" value="${esc(name)}"></label>
          <div class="actions">${submitButton('Сохранить')}${button('Отмена','profile-name-cancel')}</div>
        </form>`:`<div class="profile-name-row"><h3>${esc(name)}</h3>${iconButton('Изменить имя','profile-name-edit','edit')}</div>`}
        <span class="subtle">${acct.signedIn?'<span class="profile-connected-dot" role="img" aria-label="Аккаунт подключён" title="Аккаунт подключён"></span>':''}${['ChatGPT',acct.email,acct.plan].filter(Boolean).map(esc).join(' · ')}${acct.signedIn?'':' · Требуется вход'}</span>
      </div>
      ${acct.signedIn?button('Выйти','account-logout','','small'):''}
    </div>
    ${acct.signedIn?`<div class="profile-account-card profile-limits">
      <h3>Лимиты</h3>
      ${weeklyAllowance(acct,false)}
      <div class="actions">
        ${button('Обновить данные','account-refresh','reload')}
        ${button('Управлять лимитами','open-external','','',{value:'https://chatgpt.com/codex/settings/usage'})}
      </div>
    </div>`:`<div class="actions">
      ${acct.pendingLogin ? button('Отменить вход','account-logout') : button('Войти через ChatGPT','login','login','primary')}
      ${button('Скопировать ссылку для входа','account-copy-login','link','small')}
      <p class="help">Для входа под другим пользователем откройте ссылку в его профиле браузера или в приватном окне.</p>
      ${button('Обновить статус','account-refresh','reload')}
    </div>`}
    ${acct.error?`<p class="alert-text" role="status">${esc(acct.error)}</p>`:''}
  </section>`;
}
function profileNameKey(account) {
  return 'minion-hub.profile-name:'+String(account?.email||'local').toLowerCase();
}
function renderProfile() {
  const section=mode.section||'account';
  const panels={
    account:()=>renderAccountDetails(profileAccount()),
    appearance:renderProfileAppearance,
    skills:renderSkillLibrary,
    integrations:()=>''
  };
  return `${dialogHeader('Профиль и настройки')}<nav class="office-settings-nav profile-nav" aria-label="Разделы профиля">
    ${profileSections.map(([id,label,mark])=>`<button type="button" ${attrs({action:'profile-section',id})} aria-pressed="${section===id}">${icon(mark)}${label}</button>`).join('')}
  </nav><div class="dialog-body profile-content">${panels[section]()}</div>`;
}
const gpuInfo=new Map();
const gpuChoices=new Map();
async function loadGPU(id) {
  try { gpuInfo.set(id,await invoke('gpu.info',{officeId:id})); }
  catch (error) { gpuInfo.set(id,{error:shortError(error)}); }
  if(id===officeId && view==='settings' && settingsSection==='gpu') render();
}
function gpuComparison(info,r) {
  if(!r.complete) return '';
  const keys=['version','scene','gpu','width','height','quality','threading','warmup','samples'];
  const matches=info.reports.filter(other=>other.id!==r.id && other.complete && keys.every(k=>r[k]===other[k]));
  if(!matches.length) return '';
  return selectField('gpu-compare','Сравнить медианы с другим замером',[['','Без сравнения'],
    ...matches.map(m=>[m.id,[dateLabel(m.created),m.cardId,m.label].filter(Boolean).join(' · ')])],'');
}
main.addEventListener('change',event=>{
  if(event.target.name!=='gpu-compare') return;
  const box=event.target.closest('.gpu-entry');
  const base=gpuInfo.get(officeId)?.reports.find(r=>r.id===event.target.value);
  const report=gpuInfo.get(officeId)?.reports.find(r=>r.id===box.dataset.report);
  for(const field of $$('[data-delta]',box)) {
    field.hidden=!base;
    const key=field.dataset.delta;
    if(!key||!base) continue;
    const before=base.metrics[key]?.p50, value=report?.metrics[key]?.p50;
    const change=before>0 && Number.isFinite(value)?(value/before-1)*100:null;
    field.textContent=change==null?'—':change.toLocaleString('ru-RU',{maximumFractionDigits:1,signDisplay:'exceptZero'})+' %';
  }
});
function renderGpuSettings(o) {
  const info=gpuInfo.get(o.id);
  const header='<header class="office-pane-head"><h2>Профилирование Unity · Metal</h2>'+button('Обновить','gpu-refresh','reload','small')+'</header>';
  if (!info || info.error) return '<section class="office-settings-pane">'+header+'<p class="subtle">'+esc(info?.error||'Ищем сцены и установленные редакторы…')+'</p></section>';
  const draft=gpuChoices.get(o.id)||{};
  const available=info.versions.includes(info.version);
  const versions=info.versions.map(v=>[v,v+(v===info.version?' · версия проекта':'')]);
  if (!available) versions.unshift(['','Выберите установленную версию']);
  const fields=o.gpuProgress?
    '<div class="actions"><span role="status">'+esc(o.gpuProgress)+'</span>'+button('Остановить','gpu-stop','pause','small danger')+'</div>':
    `<div class="gpu-options">
       ${selectField('scene','Начальная сцена',[['','Первая сцена сборки'],...info.scenes.map(path=>[path,path])],draft.scene||'')}
       <div class="form-row">${selectField('version','Редактор Unity',versions,draft.version||(available?info.version:''))}
       ${selectField('resolution','Разрешение окна',['1280x720','1920x1080','2560x1440'].map(v=>[v,v.replace('x',' × ')]),draft.resolution||'1920x1080')}</div>
       <div class="form-row"><label class="field">Прогрев, кадров<input type="number" name="warmup" required min="30" max="1800" value="${esc(draft.warmup??90)}"></label>
       <label class="field">Замеры за проход<input type="number" name="samples" required min="30" max="1200" value="${esc(draft.samples??180)}"></label></div>
       ${checkField('capture','Сохранить кадр Metal для Xcode (.gputrace, macOS 14+)',!!draft.capture)}
       <div class="actions">${button('Запустить профилирование','gpu-start','play','primary')}</div>
     </div>`;
  const metric=n=>Number.isFinite(n)?n.toLocaleString('ru-RU',{maximumFractionDigits:3}):'—';
  const history=info.reports.map((r,i)=>`<details class="gpu-entry" data-report="${esc(r.id)}" ${i===0?'open':''}>
    <summary>${esc([dateLabel(r.created),r.cardId,r.label,r.scene,r.complete?'Собрано':'Неполный профиль'].filter(Boolean).join(' · '))}</summary>
    <p class="subtle">${esc([r.gpu,r.version,r.width+'×'+r.height,r.quality,r.threading,'Прогрев '+r.warmup].join(' · '))}</p>
    ${(r.warnings||[]).map(w=>'<p class="banner">'+esc(w)+'</p>').join('')}
    ${gpuComparison(info,r)}
    <div class="gpu-table"><table><thead><tr><th>Показатель</th><th>Медиана</th><th>p95</th><th>Макс.</th><th>Замеры</th><th hidden data-delta="">Изменение</th></tr></thead>
      <tbody>${Object.entries(r.metrics).map(([key,m])=>`<tr><th>${esc(m.label)}</th><td>${metric(m.p50)}</td><td>${metric(m.p95)}</td><td>${metric(m.max)}</td><td>${esc(m.valid)}/${esc(r.samples)}</td><td hidden data-delta="${esc(key)}"></td></tr>`).join('')}</tbody></table></div>
    ${button(r.captured?'Показать CSV и кадр Metal в Finder':'Показать CSV в Finder','gpu-show','folder','small',{id:r.id})}</details>`).join('');
  return `<section class="office-settings-pane gpu-pane">${header}
    <p>Проект Unity ${esc(info.version)}. MinionHub соберёт временную копию и дважды запустит игру в окне. Первый проход измерит время GPU, CPU и память, второй — вызовы отрисовки в режиме Direct.</p>
    <p class="subtle">Выбирайте сцену с инициализацией игры. Смена версии затронет только копию. Для запуска агент не нужен.</p>
    ${fields}<h3>Последние измерения</h3>${history||'<p class="subtle">Здесь появятся замеры из настроек и карточек проекта.</p>'}</section>`;
}
function renderSettings(o) {
  if (!o.gpuAvailable && settingsSection==='gpu') settingsSection='profile';
  const sections={profile:renderOfficeProfile,agents:renderAgentSettings,duty:renderDutySettings,api:renderApiSettings,files:renderOfficeMaterials,git:renderProjectGit,gpu:renderGpuSettings,skills:renderOfficeSkills};
  return `<div class="office-settings"><nav class="office-settings-nav" aria-label="Разделы настроек проекта">${settingsSections.filter(([id])=>id!=='gpu'||o.gpuAvailable).map(([id,label])=>`<button type="button" ${attrs({action:'office-settings-section',id})} aria-pressed="${settingsSection===id}">${label}</button>`).join('')}</nav>
    ${sections[settingsSection](o)}</div>`;
}
const tripoTabs=new Map();
function renderApiSettings(o) {
  const info=o.tripo;
  const mode=tripoTabs.get(o.id) || info.mode;
  const studio=mode==='studio';
  const connected=studio?info.studioConnected:info.apiConnected;
  const agents=o.agents.filter(a=>a.role==='worker' && a.writable && a.tags.includes('3D') && a.enabled!==false).map(a=>[a.id,a.name]);
  const selected=agents.some(([id])=>id===info.agentId);
  if(!selected) agents.unshift(['','Выберите исполнителя']);
  const active=info.connected && info.enabled && selected && !info.signingIn;
  const labels={pending:'Проверить отправку',queued:'В очереди',running:'В работе',success:'Готово',failed:'Ошибка',cancelled:'Отменено',expired:'Срок истёк',banned:'Отклонено'};
  const current=info.mode==='studio'?'Studio MCP':'API v3';
  const submit=studio?(!connected?'Войти в Tripo Studio':mode!==info.mode?'Использовать Studio MCP':'Сохранить'):
    mode!==info.mode || !connected?'Использовать платный API':'Сохранить';
  return `<div class="duty-layout">
    <section class="office-settings-pane">
      <header class="office-pane-head"><h2>Tripo AI</h2>${pill(active?current+' · автодоступ включён':'Автодоступ выключен',!active)}</header>
      ${!o.projectPath?'<p class="subtle">Сначала привяжите папку проекта.</p>':info.signingIn?`
        <p>Подтвердите доступ MinionHub к личному аккаунту Tripo Studio в браузере.</p>
        <div class="actions">${button('Отменить вход','tripo-cancel')}</div>`:`
      <nav class="office-settings-nav" aria-label="Подключения Tripo">
        <button type="button" data-action="tripo-mode" data-id="studio" aria-pressed="${studio}">Studio MCP · подписка</button>
        <button type="button" data-action="tripo-mode" data-id="api" aria-pressed="${!studio}">API · отдельный баланс</button>
      </nav>
      <form class="duty-form" data-form="tripo" data-provider="${mode}">
        ${studio?`<p class="subtle">${connected?'Личный аккаунт Studio подключён.':'Войдите в личный аккаунт Studio через браузер. API-ключ не нужен.'} Генерация расходует кредиты подписки. При нехватке кредитов или ошибке MinionHub не переключится на API.</p>`:`
        <label class="field">API-ключ Tripo<input name="apiKey" type="password" maxlength="512" autocomplete="off" spellcheck="false"
          ${connected?'placeholder="Ключ сохранён. Оставьте пустым для сохранения"':'required placeholder="Введите ключ из Tripo API"'}></label>
        <p class="subtle"><a class="external-link" data-action="open-external" data-value="https://developers.tripo3d.ai/en/keys" href="https://developers.tripo3d.ai/en/keys">Создать ключ в Tripo</a>. После выбора API генерация оплачивается с отдельного баланса разработчика. Вкладка меняет режим только после сохранения.</p>`}
        ${selectField('agentId','Исполнитель 3D-карточек',agents,info.agentId)}
        ${agents.length===1 && !selected?'<p class="subtle">Включите исполнителя с тегом 3D и правом записи.</p>':''}
        ${checkField('enabled','Разрешать запросы к Tripo без подтверждения',info.enabled)}
        <p class="subtle">Со следующего запуска агент сможет передавать описание и выбранные изображения в Tripo. В профиле агента можно включить «Использовать только Tripo». Данные входа шифруются на этом компьютере.</p>
        <div class="actions">${submitButton(submit)}${connected?button('Отключить','tripo-disconnect','','',{id:mode}):''}
          ${studio && connected?button('Войти заново','tripo-login','','small'):''}</div>
      </form>`}
    </section>
    <section class="office-settings-pane">
      <header class="office-pane-head">
        <div><h2>${current} · ${info.connected?'подключено':'нет подключения'}</h2>
          <p class="subtle">${info.mode==='studio'?'Баланс и списания доступны в разделе Membership в Tripo Studio.':info.connected?esc(info.balance)+' кр. · '+esc(dateLabel(info.checkedAt)):'Для доступа нужен ключ API.'}</p>
        </div>${info.mode==='api' && info.connected?button('Обновить','tripo-balance','reload','small'):''}
      </header>
      <h2>Операции проекта</h2>
      <p class="subtle">Всего ${info.count}${info.mode==='api'?' · подтверждённый расход '+esc(info.credits)+' кр.':''} · последние 10 операций</p>
      ${info.recent.map(row=>`<article class="duty-entry"><b>${esc(row.cardId)}</b> · ${labels[row.status]||'Статус неизвестен'}${row.cost!=null?' · '+esc(row.cost)+' кр.':''}
        <p class="subtle">${esc(dateLabel(row.created))}</p></article>`).join('')}
    </section></div>`;
}
async function configureTripo(form,login=false) {
  const data=new FormData(form);
  const target=officeId;
  const provider=form.dataset.provider;
  if(form.elements.apiKey) form.elements.apiKey.value='';
  tripoTabs.delete(target);
  const buttons=$$('button',form);
  buttons.forEach(b=>b.disabled=true);
  try {
    await invoke('tripo.configure',{officeId:target,mode:provider,apiKey:String(data.get('apiKey')||'').trim(),
      agentId:data.get('agentId'),enabled:data.has('enabled'),login});
    message('Настройки Tripo сохранены.');
  } finally {
    buttons.forEach(b=>b.disabled=false);
    await refresh();
  }
}
function dutyValues(form) {
  const values=new FormData(form);
  return {enabled:values.has('enabled'),adminId:values.get('adminId'),actions:values.getAll('actions')};
}
function renderDutySettings(o) {
  const draft=dutyDrafts.get(o.id)||o.duty;
  const admins=o.agents.filter(a=>a.role==='admin' && a.enabled!==false).map(a=>[a.id,a.name]);
  const labels={limit:'Лимит',retry:'Повтор',help:'Помощь',allow:'Разрешено',user:'Нужно ваше решение'};
  const action=(key,title,description)=>`<label class="duty-action"><input type="checkbox" name="actions" value="${key}" ${draft.actions.includes(key)?'checked':''}>
      <span>${title}<small>${description}</small></span></label>`;
  const windows=navigator.platform.startsWith('Win');
  const log=(o.dutyLog||[]).slice().reverse();
  return `<div class="duty-layout">
    <section class="office-settings-pane">
      <header class="office-pane-head"><h2>Дежурный админ</h2>${pill(dutyStatus(o),dutyStatus(o)!=='На связи')}</header>
      <p class="subtle">Следит за активными карточками этого проекта, пока MinionHub открыт и очередь работает. Настройки действуют на этом компьютере.</p>
      <form class="duty-form" data-form="duty">
        ${checkField('enabled','Включить дежурство',draft.enabled)}
        ${admins.length?selectField('adminId','Дежурный агент',admins,draft.adminId):
          '<p class="subtle">Добавьте или включите Админа в разделе «Агенты и теги».</p>'}
        <h3>Разрешённые действия</h3>
        ${action('assist','Помогать исполнителям и ревьюерам','До двух консультаций за запуск. Через 5 минут тишины дежурный запросит отчёт о ходе работы.')}
        ${action('retry','Повторять запуск один раз','При сбое связи или после технического совета дежурного.')}
        ${action('context','Расширять доступный контекст','Удвоить каждый лимит токенов один раз. При переполнении окна продолжить в новом диалоге с историей карточки.')}
        ${action('time','Продлевать время','Удвоить время попытки один раз.')}
        ${action('location','Разрешать просмотр текущего пути',windows?'cmd /d /c cd':'pwd')}
        ${action('listing','Разрешать список файлов текущей папки',windows?'cmd /d /c dir':'ls без пути, в том числе с -l, -a, -la или -al')}
        <h3>Автоподтверждение Unity</h3>
        <p class="subtle">Только для доверенного проекта. Unity выполнит код проекта и изменения агента вне песочницы с правами вашей учётной записи. Сохранение разрешит и уже открытые запросы этого типа.</p>
        ${action('unityChecks','Обычные проверки Unity',windows?'EditMode и PlayMode в проекте.':'Import, Graphics, EditMode и PlayMode на временной копии.')}
        ${windows?'':action('unityProjectCheck','Unity ProjectCheck','Метод MinionHub.ProjectCheck.Run на временной копии.')}
        ${windows?'':action('unityGPUProfile','Unity GPUProfile','Разрешать сборку и два запуска игры на Mac по запросу карточки. Игра может обращаться к сети и данным пользователя.')}
        <p class="subtle">${windows?'':'Захват кадра Metal и смена версии Unity требуют отдельного подтверждения. '}Остальные запросы и приёмка остаются за вами. Дежурный расходует лимит аккаунта.</p>
        <div>${submitButton('Сохранить настройки')}</div>
      </form>
    </section>
    <section class="office-settings-pane"><h2>Журнал решений</h2>
      ${log.length?log.map(row=>`<article class="duty-entry">
        <div class="actions">${taskBy(row.taskId)?button(row.cardId,'task','arrow','small',{id:row.taskId}):esc(row.cardId)}
          <span class="subtle">${esc(dateLabel(row.time))} · ${esc(row.admin)}</span></div>
        <strong>${esc(labels[row.type])}</strong><p>${esc(row.text)}</p></article>`).join(''):
        '<p class="subtle">Здесь появятся разрешения, советы и вопросы, которые требуют вашего решения.</p>'}
    </section></div>`;
}
function renderOfficeProfile(o) {
  const draft=officeDrafts.get(o.id)||o;
  const archived=(o.followUpBatches||[]).filter(batch=>batch.archived);
  return `<section class="office-settings-pane"><h2>Профиль проекта</h2>
    <div class="office-profile">${officeIcon(o,true)}<div class="actions">${button(o.avatar?'Заменить картинку':'Добавить картинку','office-avatar','image','small')}${o.avatar?iconButton('Сбросить картинку','office-avatar-clear','reload'):''}</div></div>
    <form class="office-profile-form" data-form="office-profile">
      ${textField('name','Название проекта',draft.name,true)}
      ${areaField('description','Задачи и цели проекта',draft.description||'','Что нужно знать агентам об этом проекте?')}
      <button type="submit" class="btn primary" ${officeProfileChanged(o,draft.name,draft.description)?'':'disabled'}>Сохранить изменения</button>
    </form>
    <form class="office-profile-form project-account-form" data-form="project-account">
      ${projectAccountSelect(o)}
      <p class="help">Этот аккаунт используют чат и агенты проекта.</p>
      <div class="actions"><button type="submit" class="btn small" ${state.accounts.some(a=>a.signedIn && a.email)?'':'disabled'}>Назначить аккаунт</button>
        ${button('Управление аккаунтами','account','user','small')}</div>
    </form>
    ${archived.length?`<section class="office-management-row"><h2>Убранные группы задач</h2><ul class="follow-up-links">${archived.map(batch=>`<li><span>${esc(batch.source.title)} · ${batch.archived}</span>${button('Восстановить черновики','follow-up-restore','reload','small',{id:batch.id})}</li>`).join('')}</ul></section>`:''}
    <div class="office-management-row">${button('Удалить проект','office-delete','trash','small danger')}</div>
    </section>`;
}
function officeProfileChanged(office,name,description) {
  return name.trim()!==office.name || (description||'').trim()!==(office.description||'');
}
function renderAgentSettings(o) {
  return `<div class="office-agent-settings"><section class="office-settings-pane"><h2>Теги проекта</h2><p class="subtle">Нажмите на тег, чтобы изменить его цвет.</p>
    <div class="tag-editors">${o.tags.map(tag=>`<button type="button" class="tag-editor" ${attrs({action:'tag-color',id:tag})} aria-label="${esc('Настроить тег «'+tag+'»')}">${tagChip(tag)}${icon('edit')}</button>`).join('')}</div>
    <form class="inline-form" data-form="tag"><input aria-label="Новый тег" name="name" required placeholder="Название тега" autocomplete="off">${submitButton('Добавить')}</form>
    </section>${renderAgents(o)}</div>`;
}
function dateLabel(value) {
  if(!value) return '';
  const d = new Date(value);
  if(Number.isNaN(+d)) return '';
  return d.toLocaleString('ru-RU',{day:'2-digit', month:'short',hour:'2-digit',minute:'2-digit'});
}
function dialogHeader(title) { return `<header class="dialog-head"><h2 id="dialog-title">${esc(title)}</h2>${iconButton('Закрыть','close','close')}</header>`; }
function formDialog(title,type,fields,end,closeLabel='Отмена') { return `${dialogHeader(title)}<form data-form="${type}"><div class="dialog-body form-grid">${fields}</div><footer class="dialog-buttons">${button(closeLabel,'close')}${end}</footer></form>`; }
let discussionRefreshPending=false;
dialog.addEventListener('focusout',event=>{
  if(!discussionRefreshPending || !event.target.closest(editableField+', .comment-form') ||
      event.relatedTarget?.closest(editableField+', .comment-form')) return;
  setTimeout(()=>{
    if(discussionRefreshPending && dialog.open) renderDialog(false,true);
  },150);
});
let composingComment=null;
dialog.addEventListener('compositionstart',event=>{
  composingComment=event.target.closest('.comment-form .rich-input');
});
dialog.addEventListener('compositionend',()=>{
  composingComment=null;
  if(discussionRefreshPending && dialog.open) queueMicrotask(()=>renderDialog(false,true));
});
function renderDialog(force=false,background=false) {
  if(!mode) return;
  if(!force && !['task','account','participant'].includes(mode.type)) return;
  if(background && mode.type!=='task' && dialog.contains(document.activeElement) &&
      document.activeElement.closest(editableField+', .comment-form')) {
    discussionRefreshPending=true;
    return;
  }
  discussionRefreshPending=false;
  const o=selectedOffice();
  let text='';
  const t=taskBy(mode.id);
  const a=o?.agents.find(x=>x.id===mode.id);
  if(mode.type==='participant') {
    const live=participantsFor(mode.taskId).find(p=>p.id===mode.id);
    if(live) mode.lastRecord=live;
    if(!mode.lastRecord) { closeDialog(); return; }
    text=participantDialog(mode.lastRecord,Boolean(live));
  } else if(mode.type==='task') {
    if(!t) { closeDialog(); return; }
    text=taskDialog(o,t);
  } else if(mode.type==='tripo-reuse') {
    if(!t) { closeDialog(); return; }
    text=formDialog('Продолжить модель '+t.cardId,'tripo-reuse',
      `<p>В задание и контекст выбранных карточек добавится правило использовать проверенную модель ${esc(t.cardId)} и её доработки. Tripo сможет обрабатывать модель и создавать только недостающие детали. Повторная генерация персонажа по изображениям отключится.</p>
       <label>Номера зависимых 3D-карточек в очереди<textarea name="cards" rows="5" required placeholder="Полные номера через пробел или запятую"></textarea></label>
       <p class="subtle">До 100 карточек. Статусы, паузы и условия приёмки сохранятся. Модель будет доступна после проверки исходной версии. Обработка через Tripo может расходовать кредиты.</p>`,
      '<button class="btn primary" type="submit">Применить правило</button>');
  } else if(mode.type==='route') {
    if (!t) {closeDialog();return;}
    const status=mode.status;
    mode.versionId=t.versions?.at(-1)?.id;
    const review=status===internalReviewStage;
    const active=['To Do','In Progress',internalReviewStage].includes(status);
    const choices=o.agents.filter(a=>a.enabled!==false && (review ?
      a.role==='reviewer' && a.id!==t.workerId && (t.tags||[]).every(tag=>a.tags.includes(tag)) :
      TaskRequirements.canAssign(a) && TaskRequirements.assignedKinds(a).includes(t.contextTarget?'context':t.kind)));
    const agents=active?[['',review?'Ревьюер по тегам':'Исполнитель карточки'],...choices.map(a=>[a.id,a.name])]:[];
    text=formDialog('Переместить '+t.cardId,'route',
      selectField('destination','Колонка',stages.map(s=>[s.id,s.label]),status)+
      (status==='Done' ? `<p class="banner">${t.versions?.length?'Будет принята последняя сохранённая версия №'+t.versions.length+(t.gitBranch?' с записью изменений в ветку '+esc(t.gitBranch)+'.':'.'):'Нет сохранённой версии для приёмки.'}</p>` :
        selectField('assignee','Кто продолжит работу',[...agents,['pause','Никто · оставить на паузе']],active?'':'pause'))+
      '<p class="help">Текущий запуск остановится. История и сохранённые результаты останутся в карточке. Незавершённые файлы не входят в сдачу.</p>',
      status==='Done' && !t.versions?.length?'':submitButton(status==='Done'?(t.gitBranch?'Принять и сохранить в Git':'Принять результат'):'Переместить'));
  } else if(mode.type==='result-references') {
    const version=t?.versions.find(v=>v.id===mode.versionId);
    if(!version) { closeDialog(); return; }
    let variant=0;
    const rows=version.files.map(file=>{
      const picture=isImageFile(file);
      const selected=!version.referenceFileIds || version.referenceFileIds.includes(file.id);
      return `<label class="reference-choice"><input type="checkbox" name="files" value="${esc(file.id)}" ${selected?'checked':''}>
        ${picture?imageThumbFrame(file,'output',t.id):icon('file')}
        <span>${picture?'<strong>Вариант '+String(++variant).padStart(2,'0')+'</strong><br>':''}${esc(fileName(file))}</span></label>`;
    });
    text=formDialog('Референсы · версия '+(t.versions.indexOf(version)+1),mode.type,
      '<p class="help">В следующие карточки попадут только отмеченные файлы. Лишние автоматические копии будут откреплены у свободных карточек. Оригиналы останутся в этой версии.</p>'+
      '<div class="reference-choices">'+rows.join('')+'</div>',submitButton('Сохранить выбор'));
  } else if(mode.type==='image-revision') {
    const version=t?.versions.find(item=>item.id===mode.versionId);
    const file=version?.files.find(item=>item.id===mode.fileId);
    if(!file) { closeDialog(); return; }
    text=formDialog('Продолжить с этого варианта','image-revision',`
      <div class="image-revision-source">${imageThumbFrame(file,'output',t.id)}<div><strong>${esc(imageBaseLabel(mode.imageBase))}</strong>
        <p class="subtle">Результат сохранится новой версией в этой карточке.</p></div></div>
      ${formatEditor('<textarea name="revision" aria-label="Что изменить?" autofocus required placeholder="Опиши правки к этому изображению"></textarea>',{label:'Что изменить?'})}`,
      submitButton('Отправить в работу'));
  } else if(mode.type==='task-edit' || mode.type==='task-new') {
    if(mode.type==='task-edit' && (!t || t.status!=='Created')) { closeDialog(); return; }
    if(t) mode.originalDescription=t.description||'';
    text=taskForm(o,t);
  } else if(mode.type==='agent' || mode.type==='agent-new') {
    text=agentForm(o,a);
  } else if(mode.type==='tag-color') {
    if(!o?.tags.includes(mode.id)) { closeDialog(); return; }
    const color=mode.color||tagColor(mode.id);
    text=formDialog('Цвет тега «'+mode.id+'»','tag-color',`<div class="tag-color-line"><label class="color-field"><input type="color" name="color" aria-label="Цвет тега" value="${color}"><output>${color.toUpperCase()}</output></label>
      <div class="tag-preview"><span class="tag" data-color="${color}">${esc(mode.id)}</span></div></div>
      ${o.removableTags?.includes(mode.id)?`<div class="tag-color-delete">${button('Удалить тег','tag-remove','trash','small danger',{id:mode.id})}</div>`:''}`,submitButton('Сохранить'));
  } else if(mode.type==='skill-edit' || mode.type==='skill-new') {
    const skill=state.skills.find(s=>s.id===mode.id);
    if(mode.type==='skill-edit' && !skill) { closeDialog(); return; }
    text=skillForm(skill);
  } else if(mode.type==='office-new') {
    const name=textField('name','Название офиса','',true,'Например, Студия окружения');
    const pathField=`<div class="field"><label for="new-project-path">Локальная папка проекта</label><div class="folder-picker"><input id="new-project-path" name="projectPath" readonly placeholder="Папка не выбрана">${button('Обзор…','pick-folder','folder')}</div>
    <p class="help">В ней появятся папки «Инструкции», «Референсы» и «Материалы».</p></div>`;
    const description=areaField('description','Задачи и цели проекта','','Что должен знать каждый агент этого офиса');
    text=formDialog('Создать офис',mode.type,name+pathField+description+projectAccountSelect(),'<button type="submit" class="btn primary" disabled>Создать офис</button>');
  } else if(mode.type==='account') {
    text=renderProfile();
  } else if(mode.type==='confirm') {
    text=mode.operation==='quick-chat-delete'
      ? `<div class="quick-chat-confirm-title" id="quick-chat-confirm-title">Удалить чат?</div>
         <footer class="dialog-buttons">${button('Нет','confirm-back')}${button('Да','confirm-do','','primary')}</footer>`
      : `${dialogHeader(mode.title)}<div class="dialog-body"><p class="detail-text">${esc(mode.body)}</p></div><footer class="dialog-buttons">${button('Отмена','confirm-back')}${button(mode.caption,'confirm-do','','primary')}</footer>`;
  }
  if(text===dialogSignature && !force) return;
  const oldComment=$('[name="comment"]',dialog);
  const oldQuestion=oldComment?.form.dataset.question;
  const focusedButton=!force && dialog.contains(document.activeElement) && document.activeElement.closest('[data-action]');
  if(!force && oldComment) saveCommentDraft();
  const focused=oldComment && RichText.visible(oldComment)===document.activeElement;
  const selection=focused?RichText.selection(oldComment):null;
  const oldChat=$('.chat-log',dialog);
  const oldModel=$('[data-model]',dialog);
  const activeSearch=dialog.contains(document.activeElement)?document.activeElement.dataset.filterList:'';
  const oldBrief=$('.task-brief',dialog);
  const chatFocused=oldChat && oldChat===document.activeElement;
  const briefFocused=oldBrief && oldBrief===document.activeElement;
  const chatScroll=oldChat?.scrollTop||0;
  const briefScroll=oldBrief?.scrollTop||0;
  const followChat=force || !oldChat || oldChat.scrollHeight-oldChat.clientHeight-chatScroll<40;
  const scroll=force?0:dialog.scrollTop;
  const expanded=!force?$$('details.previous-result[open]',dialog).map(el=>el.dataset.batch):[];
  const expandedMessages=new Set(!force?$$('.agent-message[open]',dialog).map(el=>el.closest('[data-message]').dataset.message):[]);
  dialog.className={task:'task-window','task-new':'task-form-window','task-edit':'task-form-window','tag-color':'tag-color-window',account:'account-window'}[mode.type]||'';
  dialog.classList.toggle('quick-chat-confirm',mode.operation==='quick-chat-delete');
  CSS.highlights?.delete('chat-recipient');
  let preservedComment=false;
  if(!force && mode.type==='task' && oldComment) {
    const replacement=document.createElement('div');
    replacement.innerHTML=text;
    const oldForm=oldComment.form;
    const newForm=$('.comment-form',replacement);
    if(newForm && commentContext(oldForm)===commentContext(newForm) &&
        oldForm.dataset.revisionSource===newForm.dataset.revisionSource) {
      // Keep the live editor and its ancestors mounted so selection and IME
      // composition survive asynchronous result and discussion updates.
      for(const selector of ['.task-card-head','.task-left','.chat-head','.advice-agent','.chat-log']) {
        const previous=$(selector,dialog),next=$(selector,replacement);
        if(previous && next && previous.outerHTML!==next.outerHTML) previous.replaceWith(next);
      }
      const editor=$('.format-editor',oldForm);
      const newEditor=$('.format-editor',newForm);
      if(editor && newEditor) {
        for(const child of [...oldForm.children]) if(child!==editor) child.remove();
        let before=true;
        for(const child of [...newForm.children]) {
          if(child===newEditor) { before=false; continue; }
          if(before) oldForm.insertBefore(child,editor);
          else oldForm.append(child);
        }
        const tools=$('.chat-composer-tools',editor);
        const newTools=$('.chat-composer-tools',newEditor);
        if(tools && newTools && tools.outerHTML!==newTools.outerHTML) tools.replaceWith(newTools);
        const nextInput=$('[name="comment"]',newEditor);
        oldComment.disabled=nextInput.disabled;
        oldComment.placeholder=nextInput.placeholder;
        const surface=RichText.visible(oldComment);
        if(surface.contentEditable!==String(!oldComment.disabled)) surface.contentEditable=String(!oldComment.disabled);
        if(oldComment.disabled) surface.setAttribute('aria-disabled','true');
        else surface.removeAttribute('aria-disabled');
        surface.dataset.placeholder=nextInput.placeholder;
        surface.setAttribute('aria-label',nextInput.getAttribute('aria-label'));
        preservedComment=true;
      }
    } else if(background && composingComment?.isConnected && oldForm.contains(composingComment)) {
      // A new question needs a different draft. Finish the current IME input before swapping forms.
      discussionRefreshPending=true;
      return;
    }
  }
  if(!preservedComment) dialog.innerHTML=text;
  RichText.mount(dialog);
  const newModel=$('[data-model]',dialog);
  if(oldModel) {
    if(newModel && newModel.dataset.model===oldModel.dataset.model) newModel.replaceWith(oldModel);
    else TaskModelViewer.dispose(oldModel);
  }
  dialogSignature=text;
  reportVisibleView();
  if(mode.type==='task') loadTaskResult();
  if(activeSearch) $$( '[data-filter-list]',dialog).find(input=>input.dataset.filterList===activeSearch)?.focus({preventScroll:true});
  if(['task-new','task-edit'].includes(mode.type)) {
    const form=$('[data-form="task"]',dialog);
    restoreTaskDraft(form);
    updateTaskForm(form);
    setTaskCardPicker(form,'target',false);
    setTaskCardPicker(form,'related',false);
    renderTaskMaterialCards(form);
    renderPickedFiles();
  }
  for(const el of $$('details.previous-result',dialog)) if(expanded.includes(el.dataset.batch)) el.open=true;
  for(const el of $$('.agent-message',dialog)) if(expandedMessages.has(el.closest('[data-message]').dataset.message)) el.open=true;
  if(focusedButton) {
    const active=$$('[data-action]',dialog).find(el=>el.dataset.action===focusedButton.dataset.action &&
      el.dataset.id===focusedButton.dataset.id && el.dataset.version===focusedButton.dataset.version &&
      el.dataset.question===focusedButton.dataset.question && el.dataset.value===focusedButton.dataset.value);
    active?.focus({preventScroll:true});
  }
  const current=$('[name="comment"]',dialog);
  if(current && mode.type==='task') {
    const context=commentContext(current.form);
    if(!preservedComment) current.value=readCommentDrafts(commentStorageKey(mode.officeId,mode.id)).texts[context]||'';
    updateAnswerOptions(current);
    if(!force && focused && !current.disabled && !preservedComment) {
      RichText.visible(current).focus({preventScroll:true});
      if(oldComment && context===commentContext(oldComment.form)) RichText.restoreSelection(current,selection);
    }
  }
  const chat=$('.chat-log',dialog);
  if(chat) {
    if(chatFocused && !force) chat.focus({preventScroll:true});
    if(followChat || ($('#active-question',chat) && oldQuestion!==$('[name="comment"]',dialog)?.form.dataset.question)) scrollDiscussion(chat);
    else chat.scrollTop=chatScroll;
    if(!force && document.hasFocus() && document.visibilityState==='visible') markDiscussionSeen();
  }
  const brief=$('.task-brief',dialog);
  if(brief && !force) {
    if(briefFocused) brief.focus({preventScroll:true});
    brief.scrollTop=briefScroll;
  }
  dialog.scrollTop=scroll;
}
const taskPickerPage=30;
const taskRoutingTag=kind=>kind==='context'?'Контекст':TaskRequirements.definition(kind).tag;
function taskParameterSelect(key,label,options,value,customLabel) {
  const preset=options.find(option=>option.toLowerCase()===String(value).toLowerCase());
  const selected=preset??(value?'__other':'');
  const custom=selected==='__other';
  const entries=[['','Не задан'],...options.map(option=>[option,option]),['__other',customLabel+'…']];
  return `<div class="task-parameter-dropdown">
    <label class="field">${esc(label)}<span class="task-parameter-select">
      <select name="param-${key}">${choices(key,entries,selected)}</select>${icon('arrow')}
    </span></label>
    <label class="field" ${custom?'':'hidden'}>${esc(customLabel)}<input name="${key}-custom" data-custom-parameter="${key}"
      value="${esc(custom?value:'')}" maxlength="500" ${custom?'required':'disabled'}></label>
  </div>`;
}
function taskParameterInput(kind,key,label,example,numeric,values) {
  const {formats,backgrounds}=TaskRequirements.definition(kind);
  const value=values[key]??'';
  if(key==='format' && formats) {
    return taskParameterSelect(key,label,formats,kind==='image' && /^jpg$/i.test(value)?'JPEG':value,'Свой формат');
  }
  if(key==='background' && backgrounds) return taskParameterSelect(key,label,backgrounds,value,'Свой фон');
  if(key==='formats' && formats) {
    const saved=String(value).split(/[,;]\s*/).map(item=>item.trim()).filter(Boolean);
    const known=new Set(formats.map(option=>option.toLowerCase()));
    const custom=saved.filter(option=>!known.has(option.toLowerCase())).join(', ');
    return `<div class="task-export-formats"><span class="field-label">${esc(label)}</span><div class="task-format-choices">${formats.map(option=>
      `<label class="task-format-choice"><input type="checkbox" name="exportFormats" value="${esc(option)}" ${saved.some(item=>item.toLowerCase()===option.toLowerCase())?'checked':''}><span>${esc(option)}</span></label>`).join('')}</div>
      <details class="task-disclosure task-export-other" ${custom?'open':''}><summary>Другие форматы</summary>${textField('exportFormatCustom','Названия форматов',custom,false,'Например, PLY, 3MF')}</details></div>`;
  }
  if(kind==='image' && key==='width') {
    const locked=values.square===true;
    return `<div class="task-size-field"><span class="field-label">Размер, px</span><div class="task-size-controls">
      <input type="number" name="param-width" aria-label="Ширина, пиксели" min="1" step="1" inputmode="numeric" value="${esc(values.width)}" placeholder="Ширина">
      <button type="button" class="icon-btn task-size-lock" data-action="task-toggle-size-lock" aria-label="Связать ширину и высоту" aria-pressed="${locked}" title="${locked?'Разблокировать высоту':'Заблокировать высоту'}">${icon(locked?'lock':'unlock')}</button>
      <input type="number" name="param-height" aria-label="Высота, пиксели" min="1" step="1" inputmode="numeric" value="${esc(locked?values.width:values.height)}" placeholder="Высота" ${locked?'disabled':''}>
    </div></div>`;
  }
  return `<label class="field${key==='test'?' task-parameter-wide':''}">${esc(label)}<input name="param-${key}" ${numeric?'type="number" min="1" step="1" inputmode="numeric"':'maxlength="500"'} value="${esc(value)}" placeholder="${esc(example)}" autocomplete="off"></label>`;
}
function taskCardPicker(type,label,showLabel=true) {
  return `<div class="task-card-picker" ${attrs({picker:type})}>
    <label class="field">${showLabel?esc(label):''}<span class="task-card-input">${icon('search')}
      <input type="search" role="combobox" aria-autocomplete="list" aria-label="${esc(label)}" aria-controls="task-picker-${type}" aria-expanded="false" placeholder="Поиск по названию или номеру" autocomplete="off">${icon('arrow')}
    </span></label><div class="task-picker-menu" hidden>
    <div class="task-picker-results" id="task-picker-${type}" role="listbox" aria-label="${label}" ${type==='related'?'aria-multiselectable="true"':''}></div>
    <div class="task-picker-footer"></div></div></div>`;
}
function taskAcceptance(t) {
  return `<fieldset class="create-task-parameters task-acceptance">
    <legend>Приёмка</legend>
    ${formatEditor(`<textarea name="criteria" aria-label="Критерии приёмки" placeholder="По одному критерию на строку">${esc(TaskRequirements.editorCriteria(t||{}))}</textarea>`,{listMode:'criteria'})}
    <div class="task-acceptance-controls"><div class="task-criteria-picker">
      <button type="button" class="btn task-criteria-toggle" data-action="acceptance-menu" aria-expanded="false" aria-controls="task-criteria-menu">Шаблоны приёмки ${icon('arrow')}</button>
      <div class="task-criteria-menu task-picker-menu" id="task-criteria-menu" hidden></div>
    </div>${button('В шаблоны','acceptance-add','plus','task-criteria-add')}</div>
  </fieldset>`;
}
function speedEntries(model,current) {
  const spec=projectAccount().models?.find(m=>model?m.id===model:m.isDefault);
  const tiers=(spec?.serviceTiers||[]).filter(t=>t.id!=='default').map(t=>[t.id,t.name]);
  if(current && current!=='default' && !tiers.some(([id])=>id===current)) tiers.push([current,current+' · недоступно']);
  return [['default','Standard'],...tiers];
}
function executionLabel(settings) {
  if(!settings || settings.mode==='agent') return 'По профилю агента';
  const p=settings.mode==='base'?state.base:settings;
  return [settings.mode==='base'?'Base':'',p.model||'Модель Codex',p.effort==='adaptive'?'Адаптивный':p.effort||'Авто',
    speedEntries(p.model,p.serviceTier).find(([id])=>id===p.serviceTier)?.[1]||'Standard'].filter(Boolean).join(' · ');
}
function executionFields(task) {
  const saved=task?.execution||{mode:task?'agent':'base'};
  const custom=saved.mode==='custom'?saved:state.base;
  return `<fieldset class="create-task-parameters execution-fields">
    <legend>Настройки Codex</legend>
    <div class="form-row">
      ${selectField('executionMode','Профиль',[['base','Base · как в Codex Desktop'],['agent','Из профиля каждого агента'],['custom','Настроить для карточки']],saved.mode)}
      ${selectField('workspace','Рабочая среда',[['auto','Автоматически'],['project','Весь проект'],['isolated','Только выбранные пути']],saved.workspace||'auto')}
    </div>
    <p class="help" data-execution-info></p>
    <div data-execution-custom class="stack" hidden>
      ${selectField('executionModel','Модель',modelEntries(custom.model),custom.model)}
      <div class="form-row">
        ${selectField('executionEffort','Уровень размышления',effortEntries(custom.model,custom.effort),custom.effort)}
        ${selectField('executionSpeed','Скорость',speedEntries(custom.model,custom.serviceTier),custom.serviceTier)}
      </div>
      <p class="help">Ускорение расходует больше лимита. Список зависит от модели и аккаунта.</p>
    </div>
    <p class="help" data-workspace-info hidden></p>
    ${selectField('executionImages','Изображения в запросе',[['auto','Автоматически · большие наборы по запросу'],['all','Передавать все сразу']],saved.images||'auto')}
    <p class="help">В автоматическом режиме прилагается до 8 изображений общим размером до 8 МБ. Остальные агент может открыть по пути. Оригиналы сохраняются.</p>
  </fieldset>`;
}
function updateExecution(form) {
  const e=form.elements, mode=e.executionMode.value;
  const agent=selectedOffice()?.agents.find(a=>a.id===e.executorId.value);
  $('[data-execution-custom]',form).hidden=mode!=='custom';
  $('[data-execution-info]',form).textContent=mode==='agent'?
    (agent?'Исполнитель · '+executionLabel(agent)+'. Ревьюер использует свой профиль.':'У каждого агента своя модель, глубина размышления и скорость.'):
    (mode==='base'?executionLabel({mode})+'. ':'')+'Для исполнителя и ревьюера. Права остаются в профиле агента.';
  const hint=$('[data-workspace-info]',form);
  const kind=e.kind.value;
  const fixed=kind==='context'||(kind==='fx' && e.gitBranch.value.trim());
  e.workspace.disabled=!!fixed;
  hint.hidden=!fixed && e.workspace.value==='auto';
  hint.textContent=fixed?'Для этого задания среду определяет тип работы.':
    kind==='code'?(e.workspace.value==='project'?'Код меняется в рабочей папке проекта.':'Укажите пути к файлам или папкам кода. Агент работает с их копиями.'):
    (e.workspace.value==='project'?'Агент может читать проект через инструменты офиса.':'Доступны выбранные материалы и документы офиса.')+' Результат сохраняется отдельно.';
}
function updateExecutionModel(form,id) {
  form.elements.executionEffort.innerHTML=choices('executionEffort',effortEntries(id,''),'');
  form.elements.executionSpeed.innerHTML=choices('executionSpeed',speedEntries(id,''),'default');
}
function taskForm(o,t) {
  const source=taskBy(mode.sourceTaskId);
  const initialKind=t?.kind||'image';
  const selected=t?.contextTarget?'context':initialKind;
  const other=o.tasks.filter(card=>card.id!==t?.id).reverse();
  mode.relatedIds??=new Set(t?.relatedIds||(source?[source.id]:[]));
  mode.contextTarget??=t?.contextTarget||source?.cardId||'';
  mode.taskChoices=other;
  mode.taskChoiceById=new Map(other.map(card=>[card.id,card]));
  mode.pickerLimit??={};
  mode.pickedFiles??=[];
  mode.savedFiles=t?.attachments||[];
  mode.acceptanceTemplates=o.acceptanceTemplates||{};
  mode.originalKind=mode.currentKind=selected;
  mode.originalExecutorId=t?.assignedAgentId||'';
  mode.previousKind??=t?.contextOriginalKind||initialKind;
  const types=['image','3d','code','text','fx'].map(kind=>[kind,taskRoutingTag(kind)]);
  types.push(['context','Дополнить карточку']);
  const executors=[['','Подобрать автоматически'],...o.agents.filter(TaskRequirements.canAssign)
    .map(agent=>[agent.id,agent.name])];
  if(mode.originalExecutorId && !executors.some(([id])=>id===mode.originalExecutorId)) {
    const saved=o.agents.find(agent=>agent.id===mode.originalExecutorId);
    executors.push([mode.originalExecutorId,saved?saved.name+' · недоступен':'Исполнитель недоступен']);
  }
  const liveFields=Object.keys(kinds).map(kind=>{
    const schema=TaskRequirements.definition(kind);
    const values=kind===t?.kind?t.parameters||{}:schema.defaults;
    const skipped=kind==='image'?['height','accents']:[];
    return `<fieldset class="create-task-parameters" ${attrs({kind})} ${kind===selected?'':'hidden disabled'}>
      <legend>Параметры</legend><div class="create-parameter-grid">${schema.fields.filter(([key])=>!skipped.includes(key))
        .map(([key,label,example,numeric])=>taskParameterInput(kind,key,label,example,numeric,values)).join('')}</div></fieldset>`;
  }).join('');
  const refText=(t?.refs||[]).join('\n');
  return formDialog(t?'Изменить карточку'+(t.cardId?' · '+t.cardId:''):'Новая задача','task',`
    ${textField('title','Название',t?.title||'',!source,source?'Заполнится по описанию':'Что нужно сделать?')}
    ${selectField('executorId','Исполнитель',executors,mode.originalExecutorId)}
    ${executionFields(t)}
    <fieldset class="task-kind-options"><legend>Тип работы</legend><div class="task-kind-choices">${types.map(([kind,label])=>
      `<label class="task-kind-choice"><input type="radio" name="kind" value="${esc(kind)}" ${kind===selected?'checked':''}>
      <span class="tag" data-color="${tagColor(taskRoutingTag(kind))}">${esc(label)}</span></label>`).join('')}</div></fieldset>
    <p class="help" data-executor-hint hidden></p>
    <section id="task-context-target" ${selected==='context'?'':'hidden'}>
      ${taskCardPicker('target','Карточка для дополнения')}
    </section>
    <div data-task-git ${selected==='context'?'hidden':''}>
      <label class="field">Ветка Git<input name="gitBranch" list="task-git-branches" value="${esc(t?.gitBranch||'')}" placeholder="Автоматическая ветка карточки" autocomplete="off"></label>
      <datalist id="task-git-branches"></datalist>
      <p class="help">Агент работает в папке указанной ветки и видит местные правки. Следующая карточка той же ветки ждёт окончания работы и ревью. Если ветки нет, MinionHub создаст её и переключит на неё свободную основную папку.</p>
      <p class="help" data-fx-branch-hint ${selected==='fx'?'':'hidden'}>Если указать ветку, FX-агент будет редактировать файлы прямо в её рабочей папке. Ему будут видны и незакоммиченные изменения.</p>
      <label><input type="checkbox" name="gitCreate" ${t?.gitCreate?'checked':''}> ${t?.gitCreateIfMissing?'Создать ветку, если её ещё нет':'Создать новую ветку без переключения основной папки'}</label>
    </div>
    ${areaField('description','Описание',t?.description||'','Что должен сделать агент?')}
    <div class="description-conflict" hidden></div>
    ${liveFields}
    ${other.length?`<section class="task-related" ${selected==='context'?'hidden':''}><h3>Связанные карточки</h3>
      ${taskCardPicker('related','Связанные карточки',false)}
      <ul class="task-linked-cards" id="task-linked-cards" aria-label="Выбранные связанные карточки"></ul></section>`:''}
    ${taskAcceptance(t)}
    <fieldset class="create-task-parameters task-materials">
      <legend>Материалы</legend>
      <ul class="task-attachment-previews" id="task-picked-files" aria-label="Прикреплённые файлы">
        <li><button type="button" class="task-dropzone" data-action="task-pick-files"
          aria-label="Добавить файлы" title="Выбрать файлы или перетащить их сюда">${icon('clip')}<span>Добавить</span></button></li>
      </ul>
      ${areaField('refs','Ссылки и пути проекта',refText,'По одному адресу или пути на строку',{listMode:'literal'})}
    </fieldset>`,submitButton(t?'Сохранить':'Создать карточку'),'Свернуть');
}
function updateTaskForm(form) {
  const executorId=form.elements.executorId.value;
  const executor=selectedOffice()?.agents.find(agent=>agent.id===executorId && TaskRequirements.canAssign(agent));
  const supported=executor?TaskRequirements.assignedKinds(executor):[];
  const canUseContext=Boolean(mode.contextTarget||mode.taskChoices.some(card=>card.cardId));
  const allowed=supported.length?supported:[...Object.keys(kinds),...(canUseContext?['context']:[])];
  if(executorId && executorId===mode.originalExecutorId && !allowed.includes(mode.originalKind)) allowed.push(mode.originalKind);
  const options=$$('input[name="kind"]',form);
  for(const option of options) option.closest('label').hidden=option.disabled=!allowed.includes(option.value);
  if(!allowed.includes(form.elements.kind.value)) form.elements.kind.value=allowed[0];
  const hint=$('[data-executor-hint]',form);
  hint.textContent=executorId && !executor?'Исполнитель недоступен. Можно выбрать другого или вернуть автоматическое назначение.':
    executor?.role==='admin'?'Админ может создавать связанные карточки по этому поручению.':
    executor && !supported.length?'У агента нет тега с типом работы. Выберите тип для этой карточки.':'';
  hint.hidden=!hint.textContent;
  const kind=form.elements.kind.value;
  const context=kind==='context';
  const previous=mode.currentKind;
  for(const fieldset of $$('.create-task-parameters[data-kind]',form)) fieldset.hidden=fieldset.disabled=fieldset.dataset.kind!==kind;
  const parameters=$('.create-task-parameters[data-kind]:not([hidden])',form);
  for(const custom of parameters?$$('[data-custom-parameter]',parameters):[]) {
    const active=$('[name="param-'+custom.dataset.customParameter+'"]',parameters).value==='__other';
    custom.closest('label').hidden=custom.disabled=!active;
    custom.required=active;
  }
  const target=$('#task-context-target',form);
  target.hidden=!context;
  $('[data-task-git]',form).hidden=context;
  $('[data-fx-branch-hint]',form).hidden=kind!=='fx';
  const related=$('.task-related',form);
  if(related) related.hidden=context;
  if(previous!==kind) {
    if(context) setTaskCardPicker(form,'related',false);
    if(previous==='context') {
      mode.contextDisabled=true;
      setTaskCardPicker(form,'target',false);
    }
    if(!context) mode.previousKind=kind;
  }
  mode.currentKind=kind;
  updateExecution(form);
  renderAcceptanceTemplates(form);
}
function syncSquare(fieldset) {
  const height=$('[name="param-height"]',fieldset);
  if(!height.disabled) return;
  const width=$('[name="param-width"]',fieldset);
  height.value=width.value;
}
function setTaskSizeLock(button,locked) {
  const fieldset=button.closest('fieldset');
  button.setAttribute('aria-pressed',String(locked));
  button.title=locked?'Разблокировать высоту':'Заблокировать высоту';
  button.innerHTML=icon(locked?'lock':'unlock');
  $('[name="param-height"]',fieldset).disabled=locked;
  syncSquare(fieldset);
}
function renderTaskMaterialCards(form) {
  const list=$('#task-linked-cards',form);
  if(list) list.innerHTML=[...mode.relatedIds].map(id=>mode.taskChoiceById.get(id)).filter(Boolean).map(card=>
    `<li><span title="${esc(cardLabel(card))}">${esc(cardLabel(card))}</span>${iconButton('Отвязать '+cardLabel(card),'task-unlink-card','close','icon-btn',{id:card.id})}</li>`).join('');
  const target=$('[data-picker="target"] input',form);
  const card=mode.taskChoices.find(item=>item.cardId===mode.contextTarget);
  target.dataset.selectedLabel=card?cardLabel(card):mode.contextTarget;
  if(target.getAttribute('aria-expanded')==='false') target.value=target.dataset.selectedLabel;
}
function renderTaskCardPicker(picker) {
  const type=picker.dataset.picker;
  const query=$('input',picker).value.trim().toLocaleLowerCase('ru').split(/\s+/).filter(Boolean);
  const candidates=mode.taskChoices.filter(card=>{
    if(type==='target' && !card.cardId) return false;
    const label=cardLabel(card).toLocaleLowerCase('ru');
    return query.every(word=>label.includes(word));
  });
  const limit=mode.pickerLimit[type]||taskPickerPage;
  $('.task-picker-results',picker).innerHTML=candidates.slice(0,limit).map(card=>{
    const picked=type==='related'?mode.relatedIds.has(card.id):mode.contextTarget===card.cardId;
    return `<button type="button" class="task-picker-row" role="option" ${attrs({action:'task-select-card',id:card.id,'picker-type':type})} aria-selected="${picked}">
      <span><strong>${esc(card.title)}</strong><small>${esc([card.cardId,stageLabel(card.status)].filter(Boolean).join(' · '))}</small></span>${icon('check')}</button>`;
  }).join('')||'<p class="subtle task-picker-empty">Карточки не найдены.</p>';
  $('.task-picker-footer',picker).innerHTML=candidates.length>limit?`<span class="subtle">${limit} из ${candidates.length}</span>
    ${button('Показать ещё','task-picker-more','','small',{id:type})}`:'';
}
function positionTaskMenu(menu, anchor, form) {
  const {top,bottom}=anchor.getBoundingClientRect();
  const bounds=$('.dialog-body',form).getBoundingClientRect();
  const below=bounds.bottom-bottom;
  const above=top-bounds.top;
  const opensUp=below<236 && above>below;
  menu.classList.toggle('opens-up',opensUp);
  menu.style.setProperty('--task-menu-space',`${Math.max(40,(opensUp?above:below)-8)}px`);
}
function setTaskCardPicker(form,type,open) {
  const picker=$(`[data-picker="${type}"]`,form);
  if(!picker) return;
  const menu=$('.task-picker-menu',picker);
  if(menu.hidden===!open) return;
  const input=$('input',picker);
  menu.hidden=!open;
  input.setAttribute('aria-expanded',String(open));
  if(open) {
    setTaskCardPicker(form,type==='related'?'target':'related',false);
    if(type==='target' && input.value===input.dataset.selectedLabel) input.value='';
    renderTaskCardPicker(picker);
    positionTaskMenu(menu,input,form);
  } else if(type==='target') input.value=input.dataset.selectedLabel||'';
}
function renderAcceptanceTemplates(form) {
  const templates=TaskRequirements.templates(mode.currentKind,mode.acceptanceTemplates);
  const keys=new Set(templates.map(item=>TaskRequirements.criterionKey(item.text)));
  const written=TaskRequirements.criterionLines(form.elements.criteria.value);
  $('[data-action="acceptance-add"]',form).disabled=Boolean(mode.acceptanceBusy) ||
    !written.some(line=>!keys.has(TaskRequirements.criterionKey(line)));
  const menu=$('#task-criteria-menu',form);
  if(menu.hidden) return;
  const fields=$('.create-task-parameters[data-kind]:not([hidden])',form);
  menu.innerHTML=templates.length?templates.map(item=>{
    const enabled=!item.parameter || Boolean(fields && $(`[name="param-${item.parameter}"]`,fields)?.value.trim());
    return `<div class="task-criteria-row">
      <button type="button" class="task-criteria-item" ${attrs({action:'acceptance-use',id:item.id})} ${enabled?'':'disabled'}>${esc(item.text)}</button>
      ${iconButton('Удалить шаблон: '+item.text,'acceptance-remove','trash','icon-btn',{id:item.id})}</div>`;
  }).join(''):'<p class="subtle task-picker-empty">Шаблонов пока нет.</p>';
}
function setAcceptanceMenu(form, open) {
  const menu=$('#task-criteria-menu',form);
  const trigger=$('[data-action="acceptance-menu"]',form);
  menu.hidden=!open;
  trigger.setAttribute('aria-expanded',String(open));
  if(open) {
    renderAcceptanceTemplates(form);
    positionTaskMenu(menu,trigger,form);
  }
}
function addPickedFiles(picked) {
  const known=new Set(mode.pickedFiles.map(file=>file.path));
  for(const file of picked) if(!known.has(file.path)) {
    mode.pickedFiles.push(file);
    known.add(file.path);
  }
  renderPickedFiles();
  saveTaskDraft();
}
function renderPickedFiles() {
  const list=$('#task-picked-files',dialog);
  if(!list) return;
  const session=mode;
  const attachments=[...session.savedFiles,...session.pickedFiles];
  for(const tile of $$('.task-attachment',list)) tile.remove();
  list.insertAdjacentHTML('afterbegin',attachments.map((file,index)=>{
    const draft=!file.id;
    const name=fileName(file);
    const type=name.includes('.')?name.split('.').at(-1).toUpperCase():'Файл';
    const title=draft?`<span>${esc(name)}</span>`:button(name,isImageFile(file)?'image':'file','','asset-name',{id:file.id,task:session.id,kid:'input'});
    const control=draft?iconButton('Убрать '+name,'task-remove-picked','close','icon-btn',{id:index-session.savedFiles.length}):
      iconButton('Скачать '+name,'download-result','download','icon-btn',{id:file.id,task:session.id,kid:'input'});
    return `<li class="task-attachment" title="${esc(name)}"><div class="task-attachment-thumb" data-preview-index="${index}">
      ${icon(isImageFile(file)?'image':'file')}<small>${esc(type)}</small></div>
      <div class="task-attachment-label">${title}${control}</div></li>`;
  }).join(''));
  session.attachmentPreviews??=new Map();
  for(const tile of $$('[data-preview-index]',list)) {
    const file=attachments[Number(tile.dataset.previewIndex)];
    const key=file.id?'saved:'+file.id:'draft:'+file.path;
    if(!session.attachmentPreviews.has(key)) {
      const source=file.id?{taskId:session.id,id:file.id}:{path:file.path};
      session.attachmentPreviews.set(key,invoke('task.attachmentPreview',{officeId,...source}).catch(()=>null));
    }
    session.attachmentPreviews.get(key).then(preview=>{
      if(mode!==session || !tile.isConnected) return;
      if(preview?.image) {
        const img=document.createElement('img');
        img.alt='';
        img.hidden=true;
        const showImage=()=>{if(tile.isConnected) { img.hidden=false; tile.replaceChildren(img); }};
        img.addEventListener('load',showImage,{once:true});
        img.addEventListener('error',()=>img.remove(),{once:true});
        tile.append(img);
        img.src=preview.image;
        if(img.complete && img.naturalWidth) showImage();
      } else if(preview?.text) {
        const excerpt=document.createElement('p');
        excerpt.textContent=preview.text;
        tile.replaceChildren(excerpt);
      }
    });
  }
}
function isImageFile(file) { return /\.(png|jpe?g|webp|gif|bmp|avif|svg|tiff?)$/i.test(file.relativePath||file.name); }
function imageUrl(taskId,kind,id) {
  return 'minion-media://card/'+[officeId,taskId,kind,id].map(encodeURIComponent).join('/');
}
function previewImage(file,kind,taskId) {
  return `<img src="${esc(imageUrl(taskId,kind,file.id))}" alt="" loading="lazy" decoding="async" draggable="false">`;
}
function imageThumbFrame(file,kind,taskId) {
  return `<span class="thumb-frame">${previewImage(file,kind,taskId)}<span class="thumb-error" hidden>${icon('image')}Превью недоступно</span></span>`;
}
function imageButton(file,kind,taskId,variant='attachment',versionId) {
  const name=file.relativePath||file.name;
  return `<button type="button" class="image-thumb" ${attrs({action:'image',kid:kind,id:file.id,task:taskId,...(versionId && {version:versionId})})} aria-label="${esc('Развернуть '+name)}" title="${esc('Развернуть '+name)}">
    ${imageThumbFrame(file,kind,taskId)}
    ${variant==='attachment'?`<span class="thumb-name">${esc(name)}</span>`:''}</button>`;
}
function resultImage(file,taskId,versionId,variant,{changed,compare,continueImage}={}) {
  const name=fileName(file);
  const change=changed?'<span class="image-changed">Обновлён</span>':'';
  return `<figure class="result-image"><div class="result-preview">
    ${imageButton(file,'output',taskId,'result',versionId)}
    ${resultImageDownload(file,taskId,versionId)}
    ${/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name)?iconButton('На доску референсов','refdi-export','image','icon-btn result-download result-refdi',{id:file.id,task:taskId}):''}
    ${compare?iconButton('До и после','version-compare','history','icon-btn result-download result-compare',{id:file.id}):''}
    ${continueImage?iconButton('Продолжить с этого варианта','image-revision','edit','icon-btn result-download image-continue',{id:file.id,version:versionId}):''}
    </div><figcaption class="result-caption"><strong title="${esc(name)}">Вариант ${String(variant).padStart(2,'0')}</strong>${change}</figcaption></figure>`;
}
function resultImageDownload(file,taskId,versionId) {
  return iconButton('Скачать '+fileName(file),'download-result','download','icon-btn result-download',{id:file.id,task:taskId,version:versionId});
}
function files(list,kind,taskId,versionId) {
  const pictures=list.filter(isImageFile), others=list.filter(f=>!isImageFile(f));
  const version=versionId?{version:versionId}:{};
  return (pictures.length?`<div class="image-gallery">${pictures.map(f=>imageButton(f,kind,taskId,'attachment',versionId)).join('')}</div>`:'')+
    (others.length?`<ul class="resources">${others.map(f=>`<li class="file-row"><button type="button" class="file" ${attrs({action:'file',kid:kind,id:f.id,task:taskId,...version})}>${icon(kind==='output'?'file':'clip')}${esc(f.relativePath || f.name)}</button></li>`).join('')}</ul>`:'');
}
function showDescriptionConflict(current) {
  const slot=$('.description-conflict',dialog);
  if(!slot) return;
  mode.conflictDescription=current;
  slot.innerHTML=`<h3>Описание обновилось</h3><p>Ваш текст остался в поле «Описание». Сверьте его с актуальной версией, перенесите нужные изменения и подтвердите сверку.</p>
    <label class="field">Актуальная версия<textarea readonly>${esc(current)}</textarea></label>
    <div class="actions">${button('Сверка завершена','reconciled','check','small')}${button('Подставить актуальную версию','replace-draft','reload','small')}</div>`;
  slot.hidden=false;
  slot.scrollIntoView({block:'center'});
}
function followUpHistory(o,t) {
  return (o.followUpBatches||[]).filter(item=>item.source.taskId===t.id).map(batch=>{
    const cards=batch.taskIds.map(id=>o.tasks.find(task=>task.id===id)).filter(Boolean);
    if(!batch.archived && !cards.length) return '';
    return `<details class="previous-result" data-batch="${esc(batch.id)}"><summary>Версия ${batch.source.number} · ${batch.archived?'Убрано':'Карточки'} (${batch.archived||cards.length})</summary>
      ${cards.length?`<ul class="follow-up-links">${cards.map(card=>`<li>${button(cardLabel(card),'task','link','task-link',{id:card.id})}</li>`).join('')}</ul>`:''}
      ${batch.archived?button('Восстановить черновики','follow-up-restore','reload','small',{id:batch.id}):batch.canUndo?button('Отменить создание','follow-up-archive','reload','small',{id:batch.id}):''}
    </details>`;
  }).join('');
}
const codeFilePattern=/\.(?:[cm]?[jt]sx?|py|cs|c|cpp|h|hpp|java|kt|swift|rs|go|lua|gd|shader|hlsl|glsl|css|html?|xml|json|ya?ml|toml|sql|ps1|sh|rb|php|ini|cfg|vue|svelte)$/i;
const documentPattern=/\.(md|markdown|txt)$/i;
const modelPattern=/\.(glb|gltf|obj|stl)$/i;
const fileName=file=>(file.reviewSource ? file.reviewSource.cardId+' · ' : '')+(file.relativePath||file.name);
const fileFormat=file=>fileName(file).split('.').at(-1).toUpperCase();
function fileSize(file) {
  if(!Number.isFinite(file.size)) return '';
  const large=file.size>=1024**2;
  return (file.size/(large?1024**2:1024)).toLocaleString('ru',{maximumFractionDigits:1})+(large?' МБ':' КБ');
}
function resultList(files,kind,taskId) {
  return files.length?`<ul class="asset-list">${files.map(file=>{
    const name=fileName(file);
    const action=isImageFile(file)?'image':documentPattern.test(name)||codeFilePattern.test(name)?'read-result':'file';
    const type=isImageFile(file)?'Изображение':fileFormat(file);
    const data={id:file.id,task:taskId,kid:kind};
    return `<li ${attrs({filter:name+' '+type})}>${button(name,action,isImageFile(file)?'image':'file','asset-name',data)}<span class="subtle">${esc([type,fileSize(file)].filter(Boolean).join(' · '))}</span>${iconButton('Скачать '+name,'download-result','download','icon-btn',data)}</li>`;
  }).join('')}</ul>`:'';
}
function versionExport(task,files,pictures) {
  if(files.length<2) return '';
  return button(pictures.length===files.length?'Скачать серию':'Скачать комплект…','export','download','small',{id:files[0].id,task:task.id});
}
function canReviseResult(task) {
  return Boolean(task?.versions?.length && ([approvalStage,'Done'].includes(task.status) || task.gitHandoff) && !task.activeAgentId && !task.pendingFeedback);
}
function viewingOlderResult(task) {
  return mode.taskTab==='versions' && mode.versionId && mode.versionId!==task.versions?.at(-1)?.id;
}
const imageCountRules=new Intl.PluralRules('ru');
function imageCountLabel(count) {
  return count+' '+({one:'изображение',few:'изображения',many:'изображений'}[imageCountRules.select(count)]||'изображений');
}
function imageBaseLabel(base) {
  return 'На основе версии '+base.number+', вариант '+String(base.variant).padStart(2,'0');
}
function previousFile(previous,file) {
  return previous?.files.find(item=>fileName(item)===fileName(file));
}
function versionSummary(t,v) {
  return t.comments.find(comment=>comment.id===v.commentId)?.text||v.body?.split(/\r?\n/,1)[0]||'';
}
function resultFileRows(task,files,prior) {
  // Preserve the immediate preview for document and model deliverables.
  const initial=task.kind==='code'?null:(task.kind==='3d' && files.find(file=>modelPattern.test(fileName(file)))) ||
    files.find(file=>documentPattern.test(fileName(file)));
  const selected=mode.assetId??initial?.id;
  return `<ul class="result-files">${files.map((file,index)=>{
    const name=fileName(file);
    const open=file.id===selected;
    const panelId='result-file-panel-'+index;
    const row=`<button type="button" class="result-file-toggle" ${attrs({action:'result-asset',id:file.id})}
      aria-expanded="${open}" aria-controls="${panelId}">${icon('arrow')}<span>${esc(name)}</span></button>`;
    if(!open) return `<li>${row}<div id="${panelId}" hidden></div></li>`;
    const kind=file.project?'project':'output';
    const model=modelPattern.test(name);
    const code=codeFilePattern.test(name);
    const previous=code && !file.project && previousFile(prior,file);
    const diff=previous && mode.codeDiff!==false;
    const controls=`<div class="asset-view-tools actions">
      ${previous?button('Исходник','code-view','code',diff?'small':'small selected-control',{id:'source'})+
        button('Изменения','code-view','history',diff?'small selected-control':'small',{id:'diff'}):''}
      ${!file.project?iconButton('Скачать '+name,'download-result','download','icon-btn',{id:file.id,task:task.id}):''}
      ${button('Развернуть',model?'model-expand':'read-result','expand','small',{id:file.id,task:task.id,kid:kind})}</div>`;
    const content=model?`<div class="model-preview" ${attrs({model:file.id,name})}></div>`:
      `<div class="asset-content" ${attrs({preview:file.id,kind,task:task.id,format:code?'code':'text',previous:diff?previous.id:''})}><p class="subtle preview-message">Загрузка предпросмотра…</p></div>`;
    return `<li>${row}<div id="${panelId}">${controls}${content}</div></li>`;
  }).join('')}</ul>`;
}
function resultSections(t) {
  const versions=t.versions||[];
  const archive=mode.taskTab==='versions';
  const version=archive?versions.find(v=>v.id===mode.versionId):versions.at(-1);
  if(archive && !version) return renderVersionList(t,versions);
  const number=versions.indexOf(version)+1;
  const prior=versions[number-2];
  const saved=version?.files||[];
  const live=archive?[]:(t.codeFiles||[]).filter(name=>!saved.some(f=>fileName(f)===name));
  const pictures=saved.filter(isImageFile);
  const projectFiles=live.map(name=>({id:name,name,project:true}));
  const previewFiles=[...saved,...projectFiles].filter(file=>codeFilePattern.test(fileName(file)) ||
    documentPattern.test(fileName(file)) || (t.kind==='3d' && !file.project && modelPattern.test(fileName(file))));
  const reportBody=version?.body && !version.summaryOnly && (!version.legacy || /^#{1,6}\s+\S/m.test(version.body)) ? version.body:'';
  const matches=prior && pictures.length?mode.imageMatches?.get(version.id):null;
  const gallery=pictures.length?`${archive && prior?`<div class="actions version-filters">
      ${button('Вся серия · '+pictures.length,'version-images','image',mode.changedOnly?'small':'small selected-control',{id:'all'})}
      ${button('Изменённые'+(matches?' · '+matches.filter(result=>result===true).length:''),'version-images','history',mode.changedOnly?'small selected-control':'small',{id:'changed'})}
      </div>`:''}<div class="result-gallery${pictures.length>1?' series':''}" ${prior?attrs({match:version.id}):''}>${pictures.map((file,index)=>{
        if(archive && mode.changedOnly && matches && matches[index]!==true) return '';
        return resultImage(file,t.id,version.id,index+1,{
          compare:Boolean(archive && previousFile(prior,file) && matches?.[index]!==false),
          changed:matches?.[index]===true,
          continueImage:t.kind==='image' && [approvalStage,'Done'].includes(t.status) && !t.activeAgentId && !t.pendingFeedback
        });
      }).join('')}</div>${archive && mode.changedOnly && !matches?'<p class="subtle">Сравниваем изображения…</p>':''}${archive && mode.changedOnly && matches && !matches.some(result=>result===true)?`<p class="subtle">${matches.includes(null)?'Часть изображений недоступна для сравнения.':'Изменений в изображениях не найдено.'}</p>`:''}`:'';
  const preview=previewFiles.length?resultFileRows(t,previewFiles,prior):'';
  const report=reportBody && !previewFiles.some(file=>t.kind==='code' || documentPattern.test(fileName(file)) || modelPattern.test(fileName(file)))
    ? `<section class="asset-preview"><header class="asset-bar"><strong>${icon('file')}Текст результата</strong>
        ${button('Развернуть','read-result','expand','small',{id:version.id,task:t.id,kid:'report'})}</header>
        <div class="asset-content markdown-preview">${renderMarkdown(reportBody)}</div></section>`:'';
  const others=saved.filter(file=>!isImageFile(file) && !previewFiles.includes(file));
  const pendingId=!archive && (t.pendingFeedback||t.revisionRequest);
  const pending=t.comments.find(comment=>comment.id===pendingId && (comment.author==='Вы' || comment.source==='admin-chat'));
  const back=archive?`<div class="actions version-back">${button('К списку версий','version-back','back','small')}</div>`:'';
  const title=archive?'Версия '+number:'Результат';
  const summary=version && versionSummary(t,version);
  const changedImages=matches?.filter(match=>match===true).length;
  const galleryNote=pictures.length>1 && changedImages?`Обновлено ${changedImages} из ${pictures.length}.`:'';
  const summaryNote=summary!==reportBody?summary:'';
  const detail=version && (pictures.length
    ?imageCountLabel(pictures.length)+(archive?'':' · версия '+number)
    :[archive?'':'Версия '+number,dateLabel(version.time)].filter(Boolean).join(' · '));
  const checks=!archive && t.comments.filter(comment=>comment.source==='unity-test' && comment.queuedAt===(t.queuedAt||'')).slice(-1);
  const exportButton=versionExport(t,saved,pictures);
  const references=version?.commentId && pictures.length && saved.length>1 ? button(
    version.referenceFileIds?'Референсы · '+version.referenceFileIds.length+' из '+saved.length:'Выбрать референсы',
    'result-references','image','small',{version:version.id}):'';
  return `${back}<section class="task-result">
    <header class="result-heading"><div><h3 class="task-pane-title">${title}</h3>${detail?`<p class="subtle">${esc(detail)}</p>`:''}
      ${version?.imageBase?`<p class="subtle">${esc(imageBaseLabel(version.imageBase))}</p>`:''}</div>
      ${references || exportButton?`<div class="result-heading-actions">${references}${exportButton || ''}</div>`:''}</header>
    ${version?.referenceFileIds?.length===0?'<p class="banner">Передача приостановлена. Проверьте выбор референсов.</p>':''}
    ${pending?`<div class="result-pending"><strong>Запрошена доработка</strong>${pending.imageBase?`<p>${esc(imageBaseLabel(pending.imageBase))}</p>`:''}<div class="formatted-text">${renderMarkdown(pending.text)}</div></div>`:''}
    ${gallery}${preview}${report}${resultList(others,'output',t.id)}
    ${projectFiles.filter(file=>!previewFiles.includes(file)).map(file=>button(file.name,'read-result','file','file',{id:file.id,task:t.id,kid:'project'})).join('')}
    ${!version && !live.length?'<p class="subtle">Результат появится после работы агента.</p>':''}
    ${checks?.length?`<div class="result-check">${esc(checks[0].text)}${checks[0].profileId?button('Показать отчёт GPU','gpu-show','folder','small',{id:checks[0].profileId}):''}</div>`:''}
    ${galleryNote || summaryNote?`<footer class="result-note"><strong>${galleryNote || version.request?'Что изменилось':'Итог работы'}</strong>
      ${galleryNote?`<p>${galleryNote}</p>`:''}${summaryNote?`<p>${renderInline(summaryNote)}</p>`:''}</footer>`:''}
    </section>`;
}
function historyImageKey(version,file) {
  return JSON.stringify([version.id,file.id]);
}
function historyComparisonImages(versions,selected) {
  return versions.flatMap((version,index)=>version.files.filter(isImageFile).flatMap((file,variant)=>
    selected.has(historyImageKey(version,file))?[{file,versionId:version.id,number:index+1,variant:variant+1}]:[]));
}
function renderVersionList(t,versions) {
  const selected=mode.historyCompare?.selected;
  const size=selected?.size||0;
  const canCompare=versions.reduce((count,version)=>count+version.files.filter(isImageFile).length,0)>=2;
  return `<section class="version-history">
    <header class="version-history-head"><h3 class="task-pane-title">История версий</h3>
      ${selected?`<div class="history-compare-actions">
        <span class="subtle" aria-live="polite" data-compare-count>Выбрано ${size} из 2</span>
        ${button('Отмена','history-compare-cancel','','small')}
        <button type="button" class="btn small primary" data-action="history-compare-confirm" ${size===2?'':'disabled'}>ОК</button>
      </div>`:canCompare?button('Сравнить','history-compare-start','history','small'):''}
    </header>
    ${versions.length?`<label class="asset-search">${icon('search')}<input type="search" data-filter-list="version" aria-label="Поиск версий" placeholder="Номер версии или изменения" value="${esc(mode.versionSearch||'')}"></label>`:''}
    <ol class="version-list result-gallery series" data-list="version">${versions.map((v,index)=>{
      const pictures=v.files.filter(isImageFile);
      const summary=versionSummary(t,v);
      const request=t.comments.find(c=>c.id===v.request)?.text||'';
      const time=dateLabel(v.time);
      const label='Версия '+(index+1);
      const open=attrs({action:'version-open',id:v.id});
      const current=index===versions.length-1;
      const previews=selected && pictures.length?pictures:[pictures[0]||null];
      return previews.map((file,position)=>{
        const openLabel='Открыть версию '+(index+1)+(file?' · '+fileName(file):'');
        const key=file && historyImageKey(v,file);
        const checked=selected?.has(key);
        return `<li class="result-image version-card${current?' current-version':''}" ${attrs({filter:`${label} ${time} ${summary} ${request}`})}>
          <div class="result-preview">
            ${selected && file?`<label class="image-thumb comparison-pick">
              <input type="checkbox" class="comparison-check" ${attrs({'compare-key':key})} aria-label="${esc('Выбрать изображение · '+label+' · '+fileName(file))}"
                ${checked?'checked':size===2?'disabled':''}>
              ${imageThumbFrame(file,'output',t.id)}
            </label>`:`<button type="button" class="image-thumb version-thumb" ${open} aria-label="${esc(openLabel)}" title="${esc(openLabel)}">
              ${file?imageThumbFrame(file,'output',t.id):`<span class="thumb-frame version-file">${icon(kindIcons[t.kind]||'file')}</span>`}
            </button>`}
            ${file?resultImageDownload(file,t.id,v.id):''}
          </div>
          <div class="result-caption" title="${esc(time)}"><span class="version-caption"><strong>${label}</strong>
            ${pictures.length>1?`<small>${selected?'Вариант '+String(position+1).padStart(2,'0'):imageCountLabel(pictures.length)}</small>`:''}
            ${v.imageBase && !selected?`<small>${esc(imageBaseLabel(v.imageBase))}</small>`:''}</span>
            ${current && !position?'<span class="image-changed">Текущая</span>':''}</div>
        </li>`;
      }).join('');
    }).reverse().join('')}</ol><p class="subtle" data-no-matches="version" hidden>Версии не найдены.</p>
    ${!versions.length?'<p class="subtle">Сохранённых версий пока нет.</p>':''}</section>`;
}
function renderInline(text,{links=true,bold=true,mentions}={}) {
  const tokens=/`([^`\r\n]+)`|\[([^\]\r\n]+)\]\(<?(https?:\/\/(?:[^\s<>()]+|\([^\s<>()]*\))+)>?\)|\*\*([^*\r\n]+)\*\*|\b(https?:\/\/(?:[^\s<>()`*"\x27]+|\([^\s<>()]*\))+)/gi;
  let html='', end=0;
  for(const match of text.matchAll(tokens)) {
    const [token,code,label,namedUrl,strong,bareUrl]=match;
    html+=renderChatMentions(text.slice(end,match.index),mentions);
    end=match.index+token.length;
    if(code) { html+=`<code>${esc(code)}</code>`; continue; }
    if(strong) {
      html+=bold?`<strong>${renderInline(strong,{links,bold:false,mentions})}</strong>`:esc(token);
      continue;
    }
    const address=namedUrl||bareUrl.replace(/[.,!?;:…»]+$/u,'');
    let url;
    try { url=new URL(address); } catch { html+=esc(token); continue; }
    if(!url.hostname || url.username || url.password) { html+=esc(token); continue; }
    const path=url.pathname==='/'?'':url.pathname;
    const short=url.hostname.replace(/^www\./i,'')+path+(url.search||url.hash?'…':'');
    const display=esc(label||(short.length>48?short.slice(0,47)+'…':short));
    const href=esc(url.href);
    html+=(links?`<a class="external-link" data-action="open-external" data-value="${href}" href="${href}" title="${href}">${display}</a>`:display)
      +esc(bareUrl?.slice(address.length)||'');
  }
  return html+renderChatMentions(text.slice(end),mentions);
}
function markdownTableRow(line) {
  const value=line.trim();
  if(!value.includes('|')) return null;
  const cells=[];
  let cell='', end=0;
  for(const token of value.matchAll(/\\([\\|])|(`+)[^`]*?\2|\|/g)) {
    cell+=value.slice(end,token.index);
    end=token.index+token[0].length;
    if(token[0]==='|') {
      cells.push(cell.trim());
      cell='';
    } else cell+=token[1]??token[0].replace(/\\\|/g,'|');
  }
  if(!cells.length) return null;
  cells.push((cell+value.slice(end)).trim());
  if(value.startsWith('|')) cells.shift();
  if(value.endsWith('|') && !cells.at(-1)) cells.pop();
  return cells;
}
function markdownTable(lines, start, mentions) {
  const separator=lines[start+1];
  if(!separator || !/^[\s|:-]+$/.test(separator)) return null;
  const headings=markdownTableRow(lines[start]);
  const rules=markdownTableRow(separator);
  if(!headings?.length || rules?.length!==headings.length || !rules.every(rule=>/^:?-{3,}:?$/.test(rule))) return null;
  const alignment=rules.map(rule=>rule.endsWith(':')?(rule.startsWith(':')?'center':'right'):'left');
  const style=(index)=>alignment[index]==='left'?'':` data-align="${alignment[index]}"`;
  const header=headings.map((cell,index)=>`<th scope="col"${style(index)}>${renderInline(cell,{mentions})}</th>`).join('');
  const rows=[];
  let next=start+2;
  for(; next<lines.length; next++) {
    const cells=markdownTableRow(lines[next]);
    if(!cells) break;
    rows.push('<tr>'+headings.map((_,index)=>`<td${style(index)}>${renderInline(cells[index]||'',{mentions})}</td>`).join('')+'</tr>');
  }
  return {next, html:`<div class="markdown-table" role="group" aria-label="Таблица" tabindex="0"><table>
    <thead><tr>${header}</tr></thead>${rows.length?'<tbody>'+rows.join('')+'</tbody>':''}</table></div>`};
}
function renderMarkdown(text,mentions) {
  const lines=text.trim().split(/\r?\n/);
  const groups=[];
  for(let index=0; index<lines.length;) {
    const line=lines[index++];
    if(!line.trim()) continue;
    if(line.startsWith('```')) {
      const start=index;
      while(index<lines.length && !/^```+\s*$/.test(lines[index])) index++;
      groups.push('<pre>'+esc(lines.slice(start,index).join('\n'))+'</pre>');
      index++;
      continue;
    }
    const table=markdownTable(lines,index-1,mentions);
    if(table) {
      groups.push(table.html);
      index=table.next;
    } else if(listPrefix.test(line)) {
      const first=listPrefix.exec(line);
      const list=first[3]?'ol':'ul';
      const items=[line.slice(first[0].length)];
      while(index<lines.length) {
        const next=listPrefix.exec(lines[index]);
        if(!next || Boolean(next[3])!==Boolean(first[3])) break;
        items.push(lines[index++].slice(next[0].length));
      }
      const start=first[3] && Number(first[3])!==1?` start="${esc(first[3])}"`:'';
      groups.push(`<${list}${start}>${items.map(item=>'<li>'+renderInline(item,{mentions})+'</li>').join('')}</${list}>`);
    } else {
      const heading=/^(#{1,6})\s+(.*)$/.exec(line);
      const tag=heading?'h'+Math.min(heading[1].length+2,6):'p';
      groups.push(`<${tag}>${renderInline(heading?heading[2]:line,{mentions})}</${tag}>`);
    }
  }
  return groups.join('');
}
function highlightCode(text) {
  const token=/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/.*$|#\s.*$|\b(?:async|await|break|case|class|const|def|else|export|false|for|foreach|from|function|if|import|let|new|null|private|public|return|static|struct|switch|true|try|using|var|void|while|with|yield)\b|\b\d+(?:\.\d+)?\b)/g;
  let html='', end=0;
  for(const match of text.matchAll(token)) {
    const value=match[0];
    const style=/^["']/.test(value)?'string':/^(\/\/|#)/.test(value)?'comment':/^\d/.test(value)?'number':'keyword';
    html+=esc(text.slice(end,match.index))+`<span class="code-${style}">${esc(value)}</span>`;
    end=match.index+value.length;
  }
  return html+esc(text.slice(end));
}
function renderCode(text,previous) {
  const lines=text.replace(/\r\n/g,'\n').split('\n');
  const row=(line,index,type='')=>`<div class="code-line ${type}"><span aria-hidden="true">${type==='code-removed'?'− ':type==='code-added'?'+ ':''}${index}</span><code>${highlightCode(line)}</code></div>`;
  let body='';
  if(typeof previous==='string') {
    const old=previous.replace(/\r\n/g,'\n').split('\n');
    if(old.length>450 || lines.length>450) return '<p class="preview-message subtle">Файл слишком длинный для сравнения здесь. Исходники доступны в обеих версиях.</p>';
    const cells=Array.from({length:old.length+1},()=>new Uint16Array(lines.length+1));
    for(let i=old.length-1;i>=0;i--) for(let j=lines.length-1;j>=0;j--) {
      cells[i][j]=old[i]===lines[j]?1+cells[i+1][j+1]:Math.max(cells[i+1][j],cells[i][j+1]);
    }
    let i=0,j=0;
    while(i<old.length || j<lines.length) {
      if(i<old.length && j<lines.length && old[i]===lines[j]) { body+=row(lines[j],j+1); i++; j++; }
      else if(i<old.length && (j===lines.length || cells[i+1][j]>=cells[i][j+1])) { body+=row(old[i],i+1,'code-removed'); i++; }
      else { body+=row(lines[j],j+1,'code-added'); j++; }
    }
  } else body=lines.slice(0,2000).map((line,index)=>row(line,index+1)).join('');
  return `<div class="code-lines" tabindex="0" aria-label="Исходный код">${body}</div>${lines.length>2000?'<p class="subtle preview-message">Показаны первые 2 000 строк.</p>':''}`;
}
function filterTaskList(input) {
  const type=input.dataset.filterList;
  const query=input.value.trim().toLocaleLowerCase('ru');
  const rows=$$(`[data-list="${type}"] [data-filter]`,dialog);
  for(const row of rows) row.hidden=!row.dataset.filter.toLocaleLowerCase('ru').includes(query);
  const empty=$(`[data-no-matches="${type}"]`,dialog);
  if(empty) empty.hidden=!rows.length || rows.some(row=>!row.hidden);
}
function loadTaskResult() {
  for(const input of $$('[data-filter-list]',dialog)) filterTaskList(input);
  const session=mode;
  const target=$('.asset-content[data-preview]',dialog);
  if(target) {
    const {preview:id,kind,task:taskId,format,previous}=target.dataset;
    const key=JSON.stringify([id,kind,previous,format,taskBy(taskId)?.versions.at(-1)?.id]);
    session.previewCache??=new Map();
    if(!session.previewCache.has(key)) {
      const read=(file,source)=>invoke('task.readResult',{officeId,taskId,id:file,kind:source,preview:true});
      session.previewCache.set(key,Promise.all([read(id,kind),previous?read(previous,'output'):null]).then(([text,prior])=>{
        if(typeof text!=='string' || (previous && typeof prior!=='string')) throw new Error();
        if(format==='code') {
          if(previous && [text,prior].some(value=>new TextEncoder().encode(value).length>=65536)) {
            return '<p class="subtle preview-message">Файл слишком большой для сравнения здесь. Исходники доступны в обеих версиях.</p>';
          }
          return renderCode(text,prior)+(new TextEncoder().encode(text).length>=65536?'<p class="subtle preview-message">Показан фрагмент. Чтобы увидеть весь файл, разверните его.</p>':'');
        }
        return '<div class="markdown-preview">'+renderMarkdown(text)+'</div>';
      }).catch(()=>'<p class="subtle preview-message">Предпросмотр недоступен. Откройте или скачайте файл.</p>'));
    }
    session.previewCache.get(key).then(html=>{if(mode===session && target.isConnected) target.innerHTML=html;});
  }
  const model=$('[data-model]',dialog);
  if(model && !model.dataset.mounted) mountTaskModel(model,session.id);
  const gallery=$('[data-match]',dialog);
  if(!gallery) return;
  const t=taskBy(session.id);
  const index=t.versions.findIndex(v=>v.id===gallery.dataset.match);
  const version=t.versions[index];
  const prior=t.versions[index-1];
  session.imageMatches??=new Map();
  if(!prior || session.imageMatches.has(version.id)) return;
  session.imageMatches.set(version.id,null);
  const pairs=version.files.filter(isImageFile).map(file=>[previousFile(prior,file)?.id||null,file.id]);
  const requests=[];
  for(let i=0;i<pairs.length;i+=120) requests.push(invoke('task.matchResultFiles',{officeId,taskId:t.id,pairs:pairs.slice(i,i+120)}));
  Promise.all(requests).then(result=>{
    session.imageMatches.set(version.id,result.flat());
    if(mode===session && dialog.open) renderDialog(false,true);
  }).catch(()=>{
    session.imageMatches.set(version.id,pairs.map(()=>null));
    if(mode===session && dialog.open) renderDialog(false,true);
  });
}
function taskQuestions(task) {
  if(task.status!==clarificationStage || !task.clarification) return [];
  return task.comments.find(c=>c.id===task.clarification.commentId)?.questions || [];
}
function questionBlock(question,label,active) {
  const options=question.options||[];
  return `<div class="chat-question${active?' active':question.answerId?' answered':''}" ${attrs({question:question.id})}>
    <span class="question-label">${icon('chat')}${label}</span><p${active?' id="active-question"':''}>${renderInline(question.text)}</p>
    ${options.length?(active?`<div class="answer-options" role="group" aria-label="Варианты ответа">${options.map(option=>`<button class="answer-option" type="button" ${attrs({action:'answer-option',question:question.id,value:option})} aria-pressed="false">${esc(option)}</button>`).join('')}</div>`:
      `<details class="past-answer-options"><summary>Варианты ответа</summary><ul>${options.map(option=>`<li>${esc(option)}</li>`).join('')}</ul></details>`):''}</div>`;
}
function discussionReplyTarget(task,id) {
  if(!id) return;
  for(const comment of task.comments) {
    if(comment.id===id) return {author:comment.author,text:comment.text||comment.questions?.[0]?.text||'Вложение'};
    const question=comment.questions?.find(item=>item.id===id);
    if(question) return {author:comment.author,text:question.text};
  }
}
function replyExcerpt(text) {
  const line=text.replace(/\s+/g,' ').trim();
  return line.length>200?line.slice(0,197)+'…':line;
}
function commentBlock(comment,office,task,questions,clarification='',{replyId=comment.id,activeId}={}) {
  const agent=office.agents.find(a=>comment.agentId?a.id===comment.agentId:a.name===comment.author);
  let kind='agent', mark='users';
  if(!comment.agentId && comment.author==='Вы') { kind='human'; mark='user'; }
  else if(!comment.agentId && comment.author==='Офис') { kind='office'; mark='office'; }
  else if(comment.source==='review' || agent?.role==='reviewer' || (comment.agentId && comment.agentId===task.reviewerId)) { kind='review'; mark='checklist'; }
  const reviewChanges=kind==='review' && comment.outcome==='changes';
  const blockers=kind==='review' && comment.externalBlockers;
  const replyTo=questions.get(comment.questionId);
  const quoted=discussionReplyTarget(task,comment.replyToId);
  const avatar=kind==='human'?state.userAvatar:agent?.avatar;
  const attachments=[...(comment.attachmentIds||[]),...(comment.markupIds||[])]
    .map(id=>task.attachments?.find(file=>file.id===id)).filter(Boolean);
  const mentions=chatMentionPattern(office.agents);
  const body=comment.text?`<div class="formatted-text">${renderMarkdown(comment.text,mentions)}</div>`:'';
  const collapse=(kind==='agent'||kind==='review') && !comment.questions?.length &&
    (comment.text?.length>400 || comment.text?.split('\n',6).length>5);
  const canReply=kind==='agent'||kind==='review';
  const canCopy=Boolean(comment.text || comment.questions?.length || questions.has(replyId));
  const preparing=kind==='human' && (state.activeModelRuns||[]).some(run=>run.taskId===task.id && run.messageId===comment.id);
  const read=kind==='human' && (preparing || comment.readAt || task.comments.some(response=>
    response.source==='discussion' && response.replyToId===comment.id && !response.failed));
  const receipt=preparing?'ИИ готовит ответ':comment.steeredTo?'Передано в текущий запуск':read?'Прочитано агентом':'Отправлено';
  return `<article class="entry" data-author="${kind}" ${attrs({message:comment.id})}><header>${messageAvatar(avatar,mark)}<b class="comment-author">${esc(comment.author)}</b><time>${esc(dateLabel(comment.time))}</time>
    ${kind==='human'?`<span class="chat-receipt${read?' is-read':''}" role="img" aria-label="${receipt}" title="${receipt}">${icon(read?'double-check':'check')}</span>`:''}
    ${canCopy||canReply?`<span class="chat-message-actions">${canCopy?iconButton('Скопировать сообщение','chat-copy','copy','icon-btn',{id:replyId}):''}
      ${canReply?iconButton(activeId?'Ответить на вопрос':'Ответить на сообщение','chat-reply','reply','icon-btn',{id:replyId,question:activeId||''}):''}</span>`:''}</header>
    <div class="entry-bubble">
    ${reviewChanges?`<div class="review-changes-label">${icon('reply')} ${comment.manualDecision?'Замечания к результату':'На доработку'}</div>`:''}
    ${replyTo?`<blockquote>${renderInline(replyTo.text)}</blockquote>`:''}
    ${quoted?`<blockquote><b>${esc(quoted.author)}</b><br>${esc(replyExcerpt(quoted.text))}</blockquote>`:''}
    ${collapse?`<details class="agent-message"><summary><span class="agent-message-preview">${renderInline(comment.text,{links:false})}</span>
      <span class="agent-message-more">Читать полностью</span><span class="agent-message-less">Свернуть</span></summary>${body}</details>`:body}
    ${blockers?.length?`<blockquote><strong>Внешние ограничения проверки</strong>${blockers.map(text=>`<p>${esc(text)}</p>`).join('')}</blockquote>`:''}
    ${attachments.length?`<div class="chat-attachments chat-attachments-sent">${attachments.map(file=>isImageFile(file)
      ?imageButton(file,'input',task.id)
      :`<button type="button" class="chat-file" ${attrs({action:'file',id:file.id,task:task.id,kid:'input'})} title="${esc(file.name)}">${icon('file')}<span>${esc(file.name)}</span></button>`).join('')}</div>`:''}${clarification}
    </div></article>`;
}
function discussionMessages(comments,office,task,current,activity) {
  const questions=new Map(task.comments.flatMap(comment=>(comment.questions||[]).map(question=>[question.id,question])));
  const positions=new Map(comments.map((comment,index)=>[comment.id,index]));
  const followups=new Map();
  const messages=comments.map((comment,messageIndex)=>{
    const asked=comment.questions||[];
    const currentRound=asked.includes(current);
    let inlineActive;
    const inline=asked.map((question,index)=>{
      const active=question===current;
      if(currentRound && !active && !question.answerId) return '';
      const position=asked.length>1?`${index+1} из ${asked.length}`:'';
      const label=active?['Задача ждёт ответа',position].filter(Boolean).join(' · '):
        question.answerId?['Отвечено',position].filter(Boolean).join(' · '):position?`Вопрос ${position}`:'Уточнение';
      const block=questionBlock(question,label,active);
      const previousAnswer=asked[index-1]?.answerId;
      const after=previousAnswer?positions.get(previousAnswer):undefined;
      if(after===undefined || after<=messageIndex) {
        if(active) inlineActive=question.id;
        return block;
      }
      const followup={id:'question-'+question.id,author:comment.author,agentId:comment.agentId,time:comments[after].time};
      followups.set(after,(followups.get(after)||'')+commentBlock(followup,office,task,questions,block,{replyId:question.id,activeId:active?question.id:undefined}));
      return '';
    }).join('');
    return commentBlock(comment,office,task,questions,inline,{activeId:inlineActive});
  });
  let event=0;
  const rendered=messages.map((message,index)=>{
    let before='';
    while(event<activity.length && Date.parse(activity[event].time)<=Date.parse(comments[index].time)) before+=activityEntry(activity[event++],true);
    return before+message+(followups.get(index)||'');
  });
  return rendered.join('')+activity.slice(event).map(entry=>activityEntry(entry,true)).join('');
}
function discussionPreviews(taskId) {
  const files=taskFiles(taskId);
  const markup=taskMarkup(taskId);
  const picked=[...(files||[])].map(([id,item])=>{
    const name=esc(item.name);
    const url=markup?.get(id)?.url||item.url;
    const preview=url?`<button type="button" class="chat-attachment-thumb" ${attrs({action:'chat-draft-image',id})} aria-label="Развернуть ${name}" title="${name}"><img src="${esc(url)}" alt=""></button>`
      :`<span class="chat-file" title="${name}">${icon('file')}<span>${name}</span></span>`;
    return `<div class="chat-attachment-draft">${preview}${iconButton('Убрать '+item.name,'remove-chat-file','close','icon-btn',{id})}</div>`;
  });
  const marks=[...(markup||[])].filter(([id])=>!files?.has(id)).map(([id,item])=>`<div class="chat-attachment-draft">
    <button type="button" class="chat-attachment-thumb" ${attrs({action:'chat-draft-image',id})} aria-label="Открыть изображение с пометками"><img src="${esc(item.url)}" alt=""></button>
    ${iconButton('Убрать разметку','remove-chat-markup','close','icon-btn',{id})}</div>`);
  return [...picked,...marks].join('');
}
function conversationTabs(advice) {
  return `<nav class="conversation-tabs" aria-label="Чаты карточки">
    <button type="button" data-action="task-conversation" data-id="discussion" aria-pressed="${!advice}">Обсуждение</button>
    <button type="button" data-action="task-conversation" data-id="advice" aria-pressed="${advice}">Размышления</button>
  </nav>`;
}
function taskAdvice(office,task) {
  const agent=office.agents.find(a=>a.id===(task.assignedAgentId || task.workerId) && a.enabled!==false);
  const turns=task.advice || [];
  const disabled=!agent || task.adviceBusy;
  const bubble=(human,author,text,time)=>`<article class="entry" data-author="${human?'human':'agent'}">
    <header><b class="comment-author">${esc(author)}</b><time>${esc(dateLabel(time))}</time></header>
    <div class="entry-bubble"><div class="formatted-text">${renderMarkdown(text)}</div></div></article>`;
  const messages=turns.map((turn,index)=>{
    const question=bubble(true,'Вы',turn.question,turn.time);
    if(turn.answer) return question+bubble(false,turn.author,turn.answer,turn.answeredAt);
    const latest=index===turns.length-1;
    if(latest && task.adviceBusy) return question+`<p role="status" class="subtle">${esc(turn.author)} готовит ответ…</p>`;
    return question+`<div class="subtle">${esc(turn.error || 'Ответ прерван.')} ${latest && turn.agentId===agent?.id?button('Повторить','advice-retry','','small',{id:turn.id}):''}</div>`;
  }).join('');
  return `<section class="task-discussion" aria-label="Размышления">
    <header class="chat-head">${conversationTabs(true)}</header>
    <p class="advice-agent subtle">${agent?'Собеседник · '+esc(agent.name):'Назначьте исполнителя в карточке, чтобы начать чат.'}</p>
    <div class="chat-log" role="log" tabindex="0" aria-label="Переписка с исполнителем">${messages || '<p class="chat-empty subtle">Обсудите варианты реализации. Идеи из чата не меняют задание.</p>'}</div>
    <form class="comment-form" data-form="task-advice">
      ${formatEditor(`<textarea name="comment" aria-label="Вопрос исполнителю" placeholder="Как лучше реализовать…" ${disabled?'disabled':''}></textarea>`,
        {disabled,chatActions:{attach:'',send:`<button type="submit" class="btn primary send-comment" ${disabled?'disabled':''}>Спросить ${icon('send')}</button>`}})}
    </form></section>`;
}
function taskDiscussion(office,task,comments,activity) {
  const round=taskQuestions(task);
  const current=round.find(q=>!q.answerId);
  const replyToId=mode.replyToId;
  const reply=discussionReplyTarget(task,replyToId);
  const previews=discussionPreviews(task.id);
  const canRevise=!current && canReviseResult(task) && !viewingOlderResult(task);
  const revising=canRevise && !reply && Boolean(mode.reviseDiscussion);
  const revisionSource=revising && task.comments.find(comment=>comment.id===mode.reviseSourceId);
  const chatTitle=reply?'Ответ на сообщение':current?'Ответ на вопрос агента':revising?'Что нужно доработать?':'Сообщение или @имя агента';
  const sendLabel=reply||current?'Ответить':revising?'Отправить правки':'Отправить';
  const disabled=!reply && (Boolean(task.clarificationCheck) || (task.status===clarificationStage && (!current || task.activeAgentId)));
  const questionId=reply?'':current?.id||'';
  const typing=(state.activeModelRuns||[]).filter(run=>run.taskId===task.id && run.messageId).map(run=>{
    const agent=office.agents.find(item=>item.id===run.agentId) || office.agents.find(item=>item.name===run.name);
    return `<div class="chat-typing" role="status" aria-label="${esc(run.name+' печатает')}" title="${esc(run.name+' печатает')}">
      ${messageAvatar(agent?.avatar,roleIcons[agent?.role]||'users')}<span class="chat-typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>
    </div>`;
  }).join('');
  const chatActions={
    attach:`<button type="button" class="btn attach-comment" data-action="chat-pick-files" aria-label="Прикрепить файлы" title="Прикрепить файлы" ${disabled?'disabled':''}>${icon('clip')}</button>`,
    send:`${canRevise && !reply? `<button type="button" class="btn comment-revise-toggle" data-action="chat-revise-send" title="Отправить правки и поставить в очередь">${icon('reply')}На доработку</button>`:''}<button type="submit" class="btn primary send-comment" ${disabled?'disabled':''}>${esc(sendLabel)}${icon('send')}</button>`
  };
  return `<section class="task-discussion" aria-label="Обсуждение">
    <header class="chat-head">${conversationTabs(false)}${task.clarificationCheck?'<span class="subtle">Агент проверяет ответы</span>':!current && task.pendingFeedback?'<span class="subtle">Правка в очереди</span>':''}</header>
    <div class="chat-log" role="log" tabindex="0" aria-label="Сообщения">
      ${comments.length||activity.length?discussionMessages(comments,office,task,current,activity):typing?'':'<p class="chat-empty subtle">Здесь будут сообщения по карточке.</p>'}${typing}
    </div>
    <form class="comment-form" id="task-comment-form" data-form="comment" ${attrs({question:questionId,reply:reply?replyToId:'',revision:revising?'yes':'','revision-version':revising?task.versions.at(-1)?.id:'','revision-source':revisionSource?.id})}>
      ${revisionSource?`<div class="chat-reply-preview"><div><b>Правки из обсуждения</b><p>${esc(replyExcerpt(revisionSource.text))}</p></div>
        ${iconButton('Написать новые правки','chat-revise-clear-source','close')}</div>`:''}
      ${reply?`<div class="chat-reply-preview" id="chat-reply-preview"><div><b>${esc(reply.author)}</b><p>${esc(replyExcerpt(reply.text))}</p></div>
        ${iconButton('Отменить ответ','chat-reply-clear','close')}</div>`:''}
      ${previews?`<div class="chat-attachments chat-attachments-drafts" aria-label="Вложения к сообщению">${previews}</div>`:''}
      ${formatEditor(`<textarea name="comment" aria-label="${chatTitle}" ${reply?'aria-describedby="chat-reply-preview"':questionId?'aria-describedby="active-question"':''} placeholder="${revisionSource?'Или напишите новые правки…':chatTitle}" ${disabled?'disabled':''}></textarea>`,{disabled,mention:!disabled && !questionId && !revising,chatActions})}
      <p class="comment-input-error" role="alert" hidden>Напишите сообщение или прикрепите файл.</p>
      <div class="chat-mentions" id="chat-mentions" role="group" aria-label="Позвать агента" hidden></div>
    </form></section>`;
}
function renderChatMentions(text,pattern) {
  if(!pattern) return esc(text);
  let html='', end=0;
  for(const match of text.matchAll(pattern)) {
    const start=match.index+match[1].length;
    html+=esc(text.slice(end,start))+`<span class="chat-recipient">${esc(match[2])}</span>`;
    end=start+match[2].length;
  }
  return html+esc(text.slice(end));
}
function highlightChatMentions(input) {
  if(!CSS.highlights) return;
  const pattern=chatMentionPattern(selectedOffice()?.agents||[]);
  const surface=input && RichText.visible(input);
  const highlight=new Highlight();
  if(surface && pattern) {
    const walker=document.createTreeWalker(surface,NodeFilter.SHOW_TEXT);
    while(walker.nextNode()) for(const match of walker.currentNode.data.matchAll(pattern)) {
      const start=match.index+match[1].length;
      const range=document.createRange();
      range.setStart(walker.currentNode,start);
      range.setEnd(walker.currentNode,start+match[2].length);
      highlight.add(range);
    }
  }
  CSS.highlights.set('chat-recipient',highlight);
}
function activeMention(surface) {
  const selection=getSelection();
  const node=selection?.anchorNode;
  if(!selection?.isCollapsed || node?.nodeType!==Node.TEXT_NODE || !surface.contains(node)) return null;
  const offset=selection.anchorOffset;
  const match=/(?:^|[\s([{,;])@([^@\r\n!?;:,.()[\]{}]*)$/u.exec(node.data.slice(0,offset));
  return match?{node,offset,start:offset-match[1].length-1,query:match[1].trim().toLowerCase()}:null;
}
function renderAgentMentionRows(agents,action,chatId) {
  return agents.map(agent=>`<button type="button" class="agent-mention-row"
    ${attrs(chatId?{action,id:chatId,value:agent.id}:{action,id:agent.id})}>
    ${messageAvatar(agent.avatar,roleIcons[agent.role],'agent-mention-avatar')}
    <span>${esc(agent.name)}</span>
  </button>`).join('');
}
function showChatMentions(form,all=false) {
  const menu=$('.chat-mentions',form), trigger=$('[data-action="chat-mention"]',form);
  if(!trigger) return;
  const mention=activeMention(RichText.visible(form.elements.comment));
  const agents=(all || mention)?selectedOffice().agents.filter(agent=>agent.enabled!==false &&
    (all || agent.name.toLowerCase().includes(mention.query))).slice(0,12):[];
  menu.hidden=!agents.length;
  trigger.setAttribute('aria-expanded',String(!menu.hidden));
  menu.innerHTML=renderAgentMentionRows(agents,'chat-mention-agent');
}
function insertChatMention(form,agent) {
  const input=form.elements.comment;
  const surface=RichText.visible(input);
  surface.focus({preventScroll:true});
  const selection=getSelection();
  const mention=activeMention(surface);
  if(mention) {
    selection.setBaseAndExtent(mention.node,mention.start,mention.node,mention.offset);
  } else if(!surface.contains(selection.anchorNode)) RichText.end(input);
  const prefix=mention || !input.value || /\s$/.test(input.value)?'':' ';
  document.execCommand('insertText',false,prefix+'@'+agent.name+' ');
  $('.chat-mentions',form).hidden=true;
  $('[data-action="chat-mention"]',form).setAttribute('aria-expanded','false');
}
function updateAnswerOptions(input) {
  highlightChatMentions(input);
  for(const option of $$('[data-action="answer-option"]',dialog)) {
    option.setAttribute('aria-pressed',String(input.value.trim()===option.dataset.value));
  }
}
function taskParameterSummary(parameters) {
  return `<section><h4>Параметры</h4><dl class="task-parameter-grid">${parameters.map(([label,value])=>
    `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl></section>`;
}
function taskDialog(o,t) {
  const approvals=taskApprovals(t);
  const contextCard=t.contextTarget && o.tasks.find(x=>x.cardId===t.contextTarget);
  const source=(o.followUpBatches||[]).find(batch=>batch.id===t.followUpBatchId)?.source;
  const related=(t.relatedIds||[]).filter(id=>id!==source?.taskId && id!==contextCard?.id).map(id=>o.tasks.find(x=>x.id===id)).filter(Boolean);
  const team=participantTeam(t);
  const comments=t.comments||[];
  const {events,discussion,reviewers}=taskCommentGroups(o,t);
  const activityEntries=taskActivityEntries(t,events);
  const reviewIssue=t.needsDecision && comments.findLast(c=>reviewers.has(c.agentId) && c.outcome==='changes');
  const criteria=TaskRequirements.criteria(t);
  const parameters=TaskRequirements.entries(t);
  const checks=criteria.slice(parameters.length);
  const versions=t.versions||[];
  const count=(t.attachments?.length||0)+(t.refs?.length||0)+related.length+Number(Boolean(source))+Number(Boolean(t.contextTarget));
  mode.taskTab??=t.needsDecision?'activity':t.status===clarificationStage || (!versions.length && !t.codeFiles?.length)?'assignment':'result';
  mode.assignmentTab??='description';
  const tab=(id,label,mark,active,action,value)=>`<button type="button" ${attrs({action,id})} aria-pressed="${id===active}">${mark?icon(mark):''}${label}${value!==undefined?`<span>${value}</span>`:''}</button>`;
  const taskTabs=`<nav class="task-tabs" aria-label="Разделы карточки">
    ${tab('result','Результат','check',mode.taskTab,'task-tab')}
    ${tab('assignment','Задание','file',mode.taskTab,'task-tab')}
    ${tab('versions','Версии','history',mode.taskTab,'task-tab',versions.length||undefined)}
    ${tab('activity','Ход работы','clock',mode.taskTab,'task-tab')}
    </nav>`;
  const attachments=()=>{
    const attached=t.attachments||[];
    const pictures=attached.filter(isImageFile);
    const gallery=pictures.length?`<div class="image-gallery attachment-gallery" aria-label="Изображения">${pictures.map(file=>{
      const name=fileName(file);
      return `<figure ${attrs({filter:name+' изображение '+fileFormat(file)})}>${imageButton(file,'input',t.id,'result')}
        <figcaption><span title="${esc(name)}">${esc(name)}</span>${iconButton('Скачать '+name,'download-result','download','icon-btn',{id:file.id,task:t.id,kid:'input'})}</figcaption></figure>`;
    }).join('')}</div>`:'';
    const link=(title,action,id,caption)=>`<li ${attrs({filter:title+' '+caption})}>${id?button(title,action,'link','asset-name',{id}):`<span class="asset-static">${icon('link')}${caption==='Материал'?renderInline(title):esc(title)}</span>`}<span class="subtle">${esc(caption)}</span></li>`;
    const links=[
      source?link((source.cardId||source.title)+' · версия '+source.number,'task',o.tasks.some(card=>card.id===source.taskId)?source.taskId:'','Одобренный результат'):'',
      t.contextTarget?link(contextCard?cardLabel(contextCard):t.contextTarget,'task',contextCard?.id,'Дополнение для'):'',
      ...related.map(card=>link(cardLabel(card),'task',card.id,'Связанная задача')),
      ...(t.refs||[]).map(ref=>link(ref,'','','Материал'))
    ].filter(Boolean).join('');
    const history=followUpHistory(o,t);
    return `${count?`<label class="asset-search">${icon('search')}<input type="search" data-filter-list="attachments" aria-label="Поиск вложений" placeholder="Поиск по названию или типу" value="${esc(mode.attachmentSearch||'')}"></label>`:''}
      <div class="assignment-attachments" data-list="attachments">${gallery}${resultList(attached.filter(file=>!isImageFile(file)),'input',t.id)}${links?`<ul class="asset-list">${links}</ul>`:''}</div>
      <p class="subtle" data-no-matches="attachments" hidden>Вложения не найдены.</p>
      ${history}${!count && !history?'<p class="subtle">У карточки пока нет вложений.</p>':''}`;
  };
  const description=()=>`<section class="task-info-panel"><h4>Что нужно сделать</h4><div class="task-instructions formatted-text">${renderMarkdown(t.description||'Описание не указано')}</div></section>
    ${t.agentContext?`<section class="task-info-panel"><h4>Контекст для агентов</h4><div class="task-instructions formatted-text">${renderMarkdown(t.agentContext)}</div></section>`:''}
    ${parameters.length?taskParameterSummary(parameters):''}
    ${checks.length?`<section class="task-info-panel"><h4>Критерии готовности</h4><ul>${checks.slice(0,2).map(criterion=>`<li>${renderInline(criterion)}</li>`).join('')}</ul>
    ${checks.length>2?button('Все критерии · '+checks.length,'assignment-tab','arrow','small',{id:'criteria'}):''}</section>`:''}
    ${t.tags?.length?tagsView(t.tags):''}
    <p class="subtle">Codex · ${esc(executionLabel(t.execution))}</p>${button('Контекст агентов','task-tab','clock','small',{id:'activity'})}`;
  const acceptance=()=>criteria.length?`${parameters.length?taskParameterSummary(parameters):''}
    ${checks.length?`<section><h4>Проверить при приёмке</h4>
      <ul class="task-criteria">${checks.map(criterion=>`<li>${renderInline(criterion)}</li>`).join('')}</ul></section>`:''}`
    :'<p class="subtle">Критерии не заданы.</p>';
  const assignment=()=>`<section class="task-assignment">
    <h3 class="task-pane-title">Задание</h3>
    <nav class="assignment-tabs" aria-label="Детали задания">
      ${tab('description','Описание','',mode.assignmentTab,'assignment-tab')}
      ${tab('criteria','Критерии','',mode.assignmentTab,'assignment-tab',criteria.length)}
      ${tab('attachments','Вложения','',mode.assignmentTab,'assignment-tab',count)}
    </nav>
    ${mode.assignmentTab==='criteria'?acceptance():mode.assignmentTab==='attachments'?attachments():description()}
  </section>`;
  const contextIds=new Set([t.assignedAgentId,t.workerId,t.reviewerId,...(t.modelRuns||[]).map(run=>run.agentId),
    ...(t.advice||[]).map(item=>item.agentId),...(t.comments||[]).map(c=>c.agentId)]);
  const busy=t.activeAgentId || t.adviceBusy || state.activeModelRuns?.some(r=>r.taskId===t.id);
  const contexts=o.agents.filter(a=>contextIds.has(a.id)).map(agent=>{
    const reset=t.contextResets?.[agent.id] || t.cardReset;
    const fresh=reset && !(t.modelRuns||[]).some(run=>run.agentId===agent.id && run.startedAt>reset.time)
      && !(t.advice||[]).some(item=>item.agentId===agent.id && item.time>reset.time);
    return `<div class="session-row"><div>${esc(agent.name)}${fresh?'<div class="subtle">Контекст сброшен</div>':''}</div>
      <button type="button" class="btn small danger" data-action="reset-context" data-id="${esc(agent.id)}"
        aria-label="Сбросить контекст · ${esc(agent.name)}" ${busy?'disabled':''}>Сбросить контекст</button></div>`;
  }).join('');
  const activity=()=>`<section class="task-activity"><h3 class="task-pane-title">Ход работы</h3>
    <section class="session-list"><strong>${esc(executionLabel(t.execution))}</strong>
      <div class="subtle">Диалоги агентов сохраняются после перезапуска.${busy?' Сброс доступен после остановки работы.':''}</div>${contexts}</section>
    ${team}${t.progress?`<p class="detail-text">${esc(t.progress)}</p>`:''}
    ${reviewIssue?`<div class="formatted-text">${renderMarkdown(reviewIssue.text)}</div>`:''}
    ${activityEntries.length?`<div class="task-activity-list">${activityEntries.map(entry=>activityEntry(entry)).join('')}</div>`:''}
    ${!team && !t.progress && !activityEntries.length?'<p class="subtle">Здесь появятся события по карточке.</p>':''}
  </section>`;
  const adminActions=t.status===clarificationStage && !t.activeAgentId ? o.agents
    .filter(a=>a.role==='admin' && a.enabled!==false && a.id!==t.assignedAgentId)
    .map(a=>button(a.name==='Админ'?'Передать Админу':'Передать агенту «'+a.name+'»','assign-admin','user','small',{id:a.id})).join(''):'';
  const controls=['Created',clarificationStage].includes(t.status)?button('Приложить файл','attach','clip','small')+adminActions:
    [approvalStage,'Done'].includes(t.status)?'':`${t.status===internalReviewStage && !t.activeAgentId && t.needsDecision?button('Продолжить работу','to-do','play','small primary'):''}${button('Вернуть в черновики','return','reload','small')}`;
  const latestVersion=versions.at(-1);
  const canRevise=canReviseResult(t) && !viewingOlderResult(t);
  const canAccept=t.status===approvalStage && canRevise;
  const approved=t.humanDecision?.versionId && t.humanDecision.versionId===latestVersion?.id;
  const status=cardActivity(t) || (approved && t.status==='Done'?'Принято':t.status===clarificationStage?'Нужно уточнение':stageLabel(t.status));
  const executor=t.runPhase ? o.agents.find(a=>a.id===t.activeAgentId)?.name : taskExecutorName(t);
  return `<header class="dialog-head task-card-head">
    <div class="task-card-identity"><span class="task-kind-icon" data-kind="${esc(t.kind)}">${icon(kindIcons[t.kind]||'file')}</span>
      <div><h2 id="dialog-title">${esc(t.title)}</h2>
      <div class="task-header-meta">${cardCode(t)}<span class="subtle">${esc(kinds[t.kind]||t.kind)}</span>${approved && t.humanDecision.gitCommit?`<span class="subtle">Коммит <code>${esc(t.humanDecision.gitCommit.slice(0,12))}</code></span>`:''}${t.gitBranch?`<span class="subtle">Git · ${esc(t.gitBranch)}</span>`:''}
        ${executor?`<span class="task-executor">${icon('user')}${esc(executor)}</span>`:''}${pill(status,[clarificationStage,approvalStage].includes(t.status))}${(t.worktreeBranch || t.branchWorkspace) && (t.worktreeBranch || t.branchWorkspace)===t.gitBranch?button('Открыть папку ветки','task-worktree','folder','small',{id:t.id}):''}</div></div>
    </div><div class="task-header-actions">
      ${t.status==='Created'?`<button type="button" class="btn small primary task-draft-queue" data-action="to-do" data-close-on-queue="yes" title="Поставить в очередь" aria-label="Поставить в очередь">${icon('send')}<span>Поставить в очередь</span></button>`:''}
      ${canRevise?`<button type="button" class="btn small chat-revise" data-action="chat-revise" aria-pressed="${Boolean(mode.reviseDiscussion && !mode.replyToId)}" title="На доработку" aria-label="На доработку">${icon('reply')}<span>На доработку</span></button>`:''}
      ${t.gitHandoff && !t.activeAgentId?button('Повторить сохранение','retry-git-handoff','reload','small primary'):''}
      ${canAccept?`<button type="button" class="btn small primary task-result-accept" data-action="result-accept" data-version="${esc(latestVersion.id)}" title="${t.gitBranch && (latestVersion.files?.length || t.kind==='code' || t.branchWorkspace)?'Принять результат и сохранить изменения в ветке '+esc(t.gitBranch):'Принять текущий результат'}" aria-label="Принять результат">${icon('check')}<span>Принять результат</span></button>`:''}
      <button type="button" class="btn task-create-related" data-action="task-new-related" title="Создать связанную задачу на основе этой карточки" aria-label="Создать связанную задачу на основе этой карточки">${icon('clip')}<span>Создать задачу</span></button>
      ${t.status==='Created'?iconButton('Изменить карточку','task-edit','edit'):''}
      ${iconButton('Удалить карточку','task-delete','trash')}${iconButton('Закрыть','close','close')}
    </div></header>
    <div class="task-body"><div class="task-left">${taskTabs}<div class="task-brief" role="region" aria-label="Задача и результаты" tabindex="0">
      ${hasDutyAlert(t) && t.dutyAlert.text!==t.blocked?`<div class="banner"><span class="inline">${icon('shield')}Дежурный админ · ${esc(t.dutyAlert.text)}</span></div>`:''}
      ${t.blocked?`<div class="banner"><span class="inline">${icon('warn')}${esc(t.blocked===true?'Нужно ваше решение':localizeBoardMessage(t.blocked))}</span></div>`:''}
      <div class="actions task-actions">
        ${t.held && !busy && t.cardReset && !versions.length && [approvalStage,internalReviewStage].includes(t.status)?button('Начать заново','to-do','play','small primary'):
          t.held && !busy && !t.needsDecision && !t.gitHandoff && ['To Do','In Progress',internalReviewStage].includes(t.status)?button('Продолжить работу','task-resume','play','small primary',{status:t.status}):''}
        ${!t.held && (t.activeAgentId||t.runPhase||['To Do','In Progress',internalReviewStage].includes(t.status))?button('Остановить','task-pause','pause','small danger'):''}
        ${button('Переместить…','task-route','arrow','small')}${controls}
      </div>
      ${t.afterReview?.length?`<details class="task-dependencies"><summary>${t.afterReview.some(d=>d.requireAcceptance)?'Условия запуска':'Запуск после ревью или приёмки'} · ${t.afterReview.length}</summary>
        <ul class="follow-up-links">${t.afterReview.map(dep=>{
          const source=o.tasks.find(card=>card.id===dep.id);
          return `<li>${source?button(source.cardId+' · '+source.title,'task','link','task-link',{id:source.id}):esc(dep.cardId+' · удалена')}${dep.requireAcceptance?' · Только личная приёмка':' · Ревью или приёмка'}</li>`;
        }).join('')}</ul></details>`:''}
      ${t.reviewProgress?.count?`<p class="subtle">Последнее ревью · подтверждено ${t.reviewProgress.passed.length} из ${t.reviewProgress.count} критериев</p>`:''}
      ${approvals.length?`<section><h3 class="section-h">Разрешения на действия</h3>${approvals.map(req=>`<div class="surface panel"><strong>${esc(req.permission?.title||'Запрос агента')}</strong>
        ${req.permission?`<p class="subtle">${esc(req.permission.reason)}</p>`:''}<p class="detail-text">${esc(typeof req.detail==='string'?req.detail:JSON.stringify(req.detail))}</p><div class="actions">${button('Разрешить','approval','check','small',{id:req.id,allow:'yes'})}${button('Отклонить','approval','close','small danger',{id:req.id,allow:'no'})}
        ${req.permission?.setting?button('Настроить дежурство','duty-settings','shield','small'):''}</div></div>`).join('')}</section>`:''}
      ${mode.taskTab==='activity'?activity():mode.taskTab==='assignment'?assignment():resultSections(t)}
    </div></div>${mode.adviceOpen?taskAdvice(o,t):taskDiscussion(o,t,discussion,activityEntries)}</div>`;
}
function modelEntries(current) {
  const entries=(projectAccount().models||[]).map(m=>[m.id,m.name||m.id]);
  if(current && !entries.some(([id])=>id===current)) entries.push([current,current]);
  return [['','По умолчанию в Codex'],...entries];
}
function effortEntries(model,current) {
  const found=projectAccount().models?.find(x=>model ? x.id===model : x.isDefault);
  const values=[...(found?.efforts||[])];
  if(current && !values.includes(current)) values.push(current);
  return [['','По умолчанию в Codex'],['adaptive','Авто · High, для вопросов Medium'],...values.filter(s=>s!=='adaptive').map(s=>[s,s])];
}
function skillForm(skill) {
  const offices=skill?state.offices.filter(o=>o.enabledSkillIds.includes(skill.id)):[];
  return formDialog(skill?'Редактировать навык':'Новый навык','skill',`
    ${textField('name','Название',skill?.name||'',true,'Например, Проверка локализации')}
    ${areaField('description','Описание',skill?.description||'','Для каких задач используется навык')}
    ${formatEditor(`<textarea class="skill-body" aria-label="Инструкции навыка" aria-describedby="skill-help" name="body" required placeholder="Опишите порядок работы агента">${esc(skill?.body||'')}</textarea>`,{label:'Инструкции навыка'})}
    <p class="help" id="skill-help">${skill?.source==='folder'?'Импортирован из SKILL.md. При сохранении изменений дополнительные файлы навыка останутся доступны агентам.':'Эту инструкцию получат агенты, которым вы назначите навык.'}</p>
    ${offices.length?`<p class="subtle">Включён в офисах · ${esc(offices.map(o=>o.name).join(', '))}</p>`:''}
    ${skill?`<div>${button('Удалить навык','skill-remove','','small danger')}</div>`:''}`,submitButton('Сохранить навык'));
}
function agentForm(o,a) {
  const id=a?.model||'';
  const role=a?.role||'worker';
  const shared=a?.shared??false;
  const savedSubagentModel=a?.subagentModel||'';
  const submodels=(projectAccount().models||[]).map(m=>[m.id,m.name||m.id]);
  if(savedSubagentModel && !submodels.some(([value])=>value===savedSubagentModel)) submodels.push([savedSubagentModel,savedSubagentModel+' · сохранённая модель']);
  const skills=state.skills.filter(s=>o.enabledSkillIds.includes(s.id)||a?.skillIds?.includes(s.id)).map(s=>{
    const disabled=!o.enabledSkillIds.includes(s.id);
    return [s.id,s.name+(disabled?' · выключен в офисе':''),s.description,disabled];
  });
  return formDialog(a?'Профиль агента':'Добавить агента','agent',`
    <div class="profile-avatar-picker">${avatarPicker(mode.agentAvatar??a?.avatar,'agent',roleIcons[role])}</div>
    ${textField('name','Имя',a?.name||'',true,'Имя агента')}
    <div class="form-row">
      ${selectField('role','Роль',Object.entries(roles),role)}
      <label class="field">Параллельных задач
        <input type="number" name="maxParallelTasks" min="1" step="1" required
          value="${a?o.agentCapacity[a.id].maxParallelTasks:1}" aria-describedby="agent-limit-help">
      </label>
    </div>
    <p class="help" id="agent-limit-help">Сколько карточек агент может вести одновременно. Снижение лимита не прерывает начатые задачи.</p>
    <div id="reviewer-rework" ${role==='reviewer'?'':'hidden'}>
      <label class="skill-switch reviewer-rework-switch">
        <input type="checkbox" role="switch" name="autoRework" ${a?.autoRework!==false?'checked':''} aria-describedby="reviewer-rework-help">
        <span class="skill-switch-track" aria-hidden="true"></span><span>Автодоработки</span>
      </label>
      <p class="help" id="reviewer-rework-help">Если выключить, ревьюер оставит замечания, а результат будет ждать вашего решения.</p>
    </div>
    <section class="agent-instructions">
      ${formatEditor(`<textarea name="instructions" aria-label="Инструкции агента" maxlength="12000"
        placeholder="За что отвечает этот агент и как он должен работать?">${esc(a?.instructions||'')}</textarea>`,{label:'Инструкции агента'})}
      <div class="actions">${button('Добавить из файла','agent-pick-instructions','file-plus','small')}<output class="subtle" data-agent-import aria-live="polite"></output></div>
    </section>
    <fieldset class="form-grid"><legend>Лимиты на попытку</legend>
      ${[['minutes','Время, мин',30,1440],['tokens','Новый ввод и генерация',350000,50000000],['total','Всего с кешем',5000000,1000000000]].map(([name,label,value,max])=>
        `<label class="field">${label}<input type="number" name="cap-${name}" required min="1" max="${max}" value="${a?.runLimits?.[name]??value}"></label>`).join('')}
      <p class="help">При достижении любого лимита карточка останавливается. Ожидание разрешения не расходует время.</p>
    </fieldset>
    <label class="check"><input type="checkbox" name="useRoleSkills" ${a?.useRoleSkills===false?'':'checked'}> Навыки роли по умолчанию</label>
    <p class="help">${esc(a?.roleSkills?.join(' · ')||'Подбираются по роли и тегам агента.')}</p>
    ${multiField('skillIds','Навыки, доступные агенту',skills,a?.skillIds,'Включите нужные навыки во вкладке «Навыки» настроек проекта.')}
    <div class="form-row">${selectField('model','Модель',modelEntries(id),id)}${selectField('effort','Уровень размышления',effortEntries(id,a?.effort),a?.effort||'')}</div>
    ${selectField('serviceTier','Скорость Codex',speedEntries(id,a?.serviceTier),a?.serviceTier||'default')}
    <p class="help">Ускоренные режимы расходуют больше лимита. Карточка с собственными настройками имеет приоритет.</p>
    ${!projectAccount().models?.length?'<p class="help">После входа через ChatGPT здесь появятся доступные модели и их уровни размышления.</p>':''}
    ${multiField('tags','Теги агента',o.tags.map(t=>[t,t]),a?.tags,'Создайте теги в настройках офиса.')}
    <p class="help">При автоматическом назначении исполнитель берёт карточки с точно таким же набором тегов. Ревьюеру достаточно иметь все теги проверяемой карточки.</p>
    <section data-tripo-only ${role==='worker' && a?.tags.includes('3D')?'':'hidden'}>
      ${checkField('tripoOnly','Использовать только Tripo для генерации 3D',a?.tripoOnly===true)}
      <div data-tripo-options ${a?.tripoOnly?'':'hidden'}>
        ${selectField('tripoFormat','Формат результата',[['both','GLB + FBX'],['glb','GLB']],a?.tripoFormat||'both')}
        ${checkField('tripoKeepOriginal','Сохранять оригинал Tripo без изменений',a?.tripoKeepOriginal!==false)}
        ${checkField('tripoBlender','Разрешить постобработку в Blender',a?.tripoBlender!==false)}
        ${checkField('tripoUnity','Разрешить проверку в Unity',a?.tripoUnity!==false)}
        <p class="help">Сначала офис проверит GLB из Tripo и при выборе FBX экспортирует его через локальный Blender. Затем моделлер получит доступ к выбранным инструментам. Для постобработки доступны команды в рабочей папке. При ошибке карточка встанет на паузу.</p>
      </div>
    </section>
    ${selectField('writable','Доступ агента' ,[['no','Только чтение'],['yes','Чтение и запись в проекте'],['full','Полный доступ к компьютеру']],a?.writable && a.fullAccess?'full':(a?.writable??true)?'yes':'no')}
    <p class="help">При полном доступе команды могут работать с файлами за пределами проекта, сетью, локальными сервисами и подключёнными устройствами с правами текущего пользователя.</p>
    ${selectField('approvalMode','Выполнение команд',[['ask','Запрашивать разрешение'],['auto','Автоматически в разрешённой среде']],a?.approvalMode||'ask','approval-mode-help')}
    <p class="help" id="approval-mode-help">В автоматическом режиме разрешённые команды и тесты Unity в Windows выполняются без запроса. На macOS дежурный может подтвердить разрешённые проверки Unity. При полном доступе и автоматическом режиме агент запускает Unity без запроса. Редактор выполняет код проекта с правами пользователя.</p>
    ${state.computerUseAvailable ? `<section data-computer-section ${role==='admin'?'hidden':''}>
      ${checkField('computerUse','Разрешить управление компьютером (Computer Use)',a?.computerUse===true)}
      <div data-computer-permissions ${a?.computerUse?'':'hidden'}>
        <p class="help">Агент сначала проверяет, можно ли выполнить задачу в фоне через команды или API. Если для отдельного шага нужен экран, агент указывает причину в карточке и на время этого шага получает управление. В режиме «Запрашивать разрешение» первое обращение к экрану требует подтверждения.</p>
        <p class="help" data-computer-status aria-live="polite"></p>
        <div class="actions">
          ${button('Проверить снимок','computer-test-capture','','small')}
          ${button('Запись экрана','computer-settings','','small',{kind:'screen'})}
          ${button('Универсальный доступ','computer-settings','','small',{kind:'accessibility'})}
        </div>
      </div></section>` : ''}
    ${checkField('shared','Общий контекст',shared)}
    <p class="help" id="ctx-help">При включённом общем контексте агент может искать любые карточки этого офиса и обращаться к коллегам. При выключенном доступны текущая карточка и явно связанные с ней задачи, включая их обсуждения, вложения и все версии результатов.</p>
    <div class="context-option">
      ${checkField('allowSubagents','Разрешить запуск субагентов',!!a?.allowSubagents,!submodels.length&&!a?.allowSubagents)}
      <div id="subagent-settings" ${a?.allowSubagents?'':'hidden'}><label class="field">Модель субагентов<select name="subagentModel" ${a?.allowSubagents?'required':'disabled'}>
        ${choices('subagentModel',[['','Выберите модель'],...submodels],savedSubagentModel)}</select></label></div>
      ${submodels.length?'':'<p class="help">Войдите в ChatGPT и обновите список доступных моделей.</p>'}
    </div>
    ${checkField('enabled','Агент включён',a?.enabled!==false)}
    ${a?`<div>${button('Удалить профиль','agent-remove','','small danger')}</div>`:''}
    `,a?'<output class="subtle" data-agent-save-status aria-live="polite"></output>':submitButton('Создать'),a?'Готово':'Отмена');
}
function agentTaskLimit(form) {
  const limit=form.elements.maxParallelTasks.valueAsNumber;
  if(!Number.isSafeInteger(limit) || limit<1) throw new Error('Укажите целое число параллельных задач от 1.');
  return limit;
}
function agentProfileValues(form,session) {
  const data=new FormData(form);
  const str=key=>String(data.get(key)??'').trim();
  const role=str('role');
  const allowSubagents=data.has('allowSubagents');
  const subagentModel=form.elements.subagentModel.value;
  const models=projectAccount(state.offices.find(o=>o.id===session.officeId)).models||[];
  if(!str('name')) throw new Error('Введите имя агента.');
  if(allowSubagents && (!subagentModel || (models.length && !models.some(m=>m.id===subagentModel)))) {
    throw new Error('Выберите доступную модель для субагентов.');
  }
  return {
    ...(session.id && {id:session.id}),
    ...(session.agentAvatar!==undefined && {avatar:session.agentAvatar}),
    ...(role==='reviewer' && {autoRework:data.has('autoRework')}),
    ...(state.computerUseAvailable && {computerUse:data.has('computerUse')}),
    name:str('name'),role,instructions:str('instructions'),tags:data.getAll('tags'),maxParallelTasks:agentTaskLimit(form),
    useRoleSkills:data.has('useRoleSkills'),tripoOnly:data.has('tripoOnly'),
    tripoFormat:data.get('tripoFormat'),tripoKeepOriginal:data.has('tripoKeepOriginal'),
    tripoBlender:data.has('tripoBlender'),tripoUnity:data.has('tripoUnity'),
    runLimits:Object.fromEntries(['minutes','tokens','total'].map(key=>[key,Number(str('cap-'+key))])),
    skillIds:data.getAll('skillIds'),model:str('model'),effort:str('effort'),serviceTier:str('serviceTier'),
    writable:['yes','full'].includes(str('writable')),fullAccess:str('writable')==='full',
    approvalMode:str('approvalMode'),shared:data.has('shared'),
    enabled:data.has('enabled'),allowSubagents,subagentModel
  };
}
const agentProfileSaves=new Map();
function scheduleAgentProfile(form,delay=0,limitOnly=false) {
  if(mode?.type!=='agent' || !mode.id || !form) return;
  mode.limitOnly=limitOnly && (!mode.agentSaveTimer || mode.limitOnly);
  clearTimeout(mode.agentSaveTimer);
  mode.agentSaveTimer=setTimeout(flushAgentProfile,delay);
}
function flushAgentProfile() {
  const session=mode;
  if(!session?.agentSaveTimer) return;
  clearTimeout(session.agentSaveTimer);
  delete session.agentSaveTimer;
  const form=$('[data-form="agent"]',dialog);
  const status=$('[data-agent-save-status]',form);
  const limitOnly=session.limitOnly;
  let agent;
  try {
    agent=limitOnly ? {id:session.id,maxParallelTasks:agentTaskLimit(form)} : agentProfileValues(form,session);
  } catch(error) {
    status.textContent=error.message;
    if(!form.elements.maxParallelTasks.validity.valid) form.elements.maxParallelTasks.reportValidity();
    return;
  }
  const key=session.officeId+'/'+session.id;
  status.textContent='Сохраняется…';
  const previous=agentProfileSaves.get(key) || Promise.resolve();
  const save=previous.then(async()=>{
    if(limitOnly) {
      await invoke('agent.limit',{officeId:session.officeId,agentId:agent.id,maxParallelTasks:agent.maxParallelTasks});
    } else {
      const saved=await invoke('agent.save',{officeId:session.officeId,agent});
      if(agent.skillIds.some(id=>!saved.skillIds.includes(id))) throw new Error('Не все выбранные навыки сохранились.');
      agent.skillIds=saved.skillIds;
    }
    const office=state.offices.find(o=>o.id===session.officeId);
    const current=office?.agents.find(item=>item.id===agent.id);
    if(current) {
      Object.assign(current,agent);
      office.agentCapacity[agent.id].maxParallelTasks=agent.maxParallelTasks;
    }
    if(agentProfileSaves.get(key)===save && status.isConnected) status.textContent='Сохранено';
  }).catch(error=>{
    if(agentProfileSaves.get(key)!==save) return;
    const label='Не удалось сохранить профиль: '+shortError(error);
    if(status.isConnected) status.textContent=label;
    else message(label,true);
  }).finally(()=>{
    if(agentProfileSaves.get(key)===save) agentProfileSaves.delete(key);
  });
  agentProfileSaves.set(key,save);
}
async function updateDesktopPermissions(request=false) {
  const panel=$('[data-computer-permissions]',dialog);
  const toggle=$('[name="computerUse"]',dialog);
  if(!panel || !toggle) return;
  panel.hidden=!toggle.checked;
  if(panel.hidden) return;
  const output=$('[data-computer-status]',panel);
  try {
    const status=await invoke(request?'computer.request':'computer.status');
    output.textContent='Запись экрана — '+(status.screen?'разрешена':'требуется доступ')+' · Универсальный доступ — '+(status.accessibility?'разрешён':'требуется доступ');
    for(const button of $$('[data-action="computer-settings"]',panel)) button.hidden=status[button.dataset.kind];
  } catch(error) { output.textContent=shortError(error); }
}
async function invoke(action,payload={}) {
  return window.office.invoke(action,payload);
}
function showTextReader(title,text) {
  const reader=$('#result-reader');
  $('#result-title').textContent=title;
  const body=$('#result-body');
  const source=codeFilePattern.test(title);
  if(text.length>180000 || (source && text.split('\n',2001).length>2000)) {
    const plain=document.createElement('pre');
    plain.className='reader-plain';
    plain.textContent=text;
    body.replaceChildren(plain);
  } else body.innerHTML=source?renderCode(text):'<div class="markdown-preview">'+renderMarkdown(text)+'</div>';
  if(!reader.open) reader.showModal();
  reader.scrollTop=0;
}
function mountTaskModel(host,taskId) {
  const {model:id,name}=host.dataset;
  mode.modelLoads??=new Map();
  if(!mode.modelLoads.has(id)) mode.modelLoads.set(id,invoke('task.previewModel',{officeId,taskId,id}));
  host.dataset.mounted='true';
  TaskModelViewer.mount(host,mode.modelLoads.get(id),name);
}
function showImages(name,panels,taskId='',{sourceKind='output',draft,...navigation}={}) {
  const sourceOffice=officeId;
  imageViewer.dataset.office=officeId;
  imageViewer.dataset.task=taskId;
  imageReader.open(name,panels,{
    ...navigation,
    loadSource:async id=>draft?{type:draft.image.type,bytes:await draft.image.arrayBuffer()}
      :invoke('task.markupSource',{officeId:sourceOffice,taskId,id,kind:sourceKind}),
    apply(images,cleared) {
      if(officeId!==sourceOffice || !taskBy(taskId) || inFlight) throw new Error('Вернитесь к карточке и попробуйте ещё раз.');
      const drafts=taskMarkup(taskId)||new Map();
      if(new Set([...drafts.keys(),...images.map(image=>image.sourceId)]).size>6) {
        throw new Error('В одном сообщении можно приложить до шести изображений с пометками.');
      }
      const key=discussionKey(taskId);
      for(const {sourceId,blob,notes,marks} of images) {
        if(drafts.has(sourceId)) URL.revokeObjectURL(drafts.get(sourceId).url);
        drafts.set(sourceId,{blob,notes,kind:sourceKind,url:URL.createObjectURL(blob),marks});
      }
      markupDrafts.set(key,drafts);
      for(const id of cleared) removeDiscussionDraft(markupDrafts,key,id);
    },
    focusChat() {
      if(mode?.type==='task' && mode.id===taskId) renderDialog();
      else showDialog({type:'task',id:taskId});
      RichText.visible($('[name="comment"]',dialog))?.focus({preventScroll:true});
    }
  });
}
function showImageReader(name,url,taskId='',sourceId='',sourceKind='output') {
  showImages(name,[{url,sourceId}],taskId,{sourceKind});
}
function showImageSeries(node,task,sourceKind,file) {
  const gallery=node.closest('.result-gallery, .image-gallery, .asset-list, .chat-attachments-sent');
  const records=sourceKind==='output'?task.outputs:task.attachments;
  const byId=new Map(records.map(item=>[item.id,item]));
  const series=gallery?$$('[data-action="image"]',gallery)
    .filter(button=>!button.closest('[hidden]') && button.dataset.task===task.id && button.dataset.kid===sourceKind)
    .map(button=>byId.get(button.dataset.id)).filter(Boolean):[];
  const start=series.indexOf(file);
  if(series.length<2 || start<0) {
    showImageReader(fileName(file),imageUrl(task.id,sourceKind,file.id),task.id,file.id,sourceKind);
    return;
  }
  function open(index) {
    const image=series[index];
    showImages(fileName(image),[{url:imageUrl(task.id,sourceKind,image.id),sourceId:image.id}],task.id,{
      sourceKind,index,total:series.length,
      previous:index>0?()=>open(index-1):null,
      next:index+1<series.length?()=>open(index+1):null
    });
  }
  open(start);
}
async function addDiscussionFiles(selected,session,stage=false) {
  const key=discussionKey(session.id);
  const entries=stage?await Promise.all(selected.map(async file=>[file,await droppedFilePath(file)])):
    selected.map(file=>[file,window.office.fileFromDrop(file)]);
  if(mode!==session || inFlight) return;
  const drafts=taskFiles(session.id)||new Map();
  const paths=new Set([...drafts.values()].map(item=>item.path));
  for(const [file,picked] of entries) {
    if(!picked || paths.has(picked.path)) continue;
    let image;
    if(isImageFile(picked) && !/\.tiff?$/i.test(picked.name)) {
      image=/\.svg$/i.test(picked.name)?file.slice(0,file.size,'image/svg+xml'):file;
    }
    drafts.set(crypto.randomUUID(),{...picked,image,url:image?URL.createObjectURL(image):null});
    paths.add(picked.path);
  }
  if(drafts.size) fileDrafts.set(key,drafts);
  renderDialog();
  RichText.visible($('[name="comment"]',dialog))?.focus({preventScroll:true});
}
function pickDiscussionFiles() {
  const input=$('#chat-file-picker');
  const session=mode;
  input.onchange=()=>{
    const selected=[...input.files];
    input.value='';
    input.onchange=null;
    addDiscussionFiles(selected,session).catch(error=>message(shortError(error),true));
  };
  input.click();
}
function removeDiscussionDraft(collection,key,id) {
  const drafts=collection.get(key), item=drafts?.get(id);
  if(!item) return;
  if(item.url) URL.revokeObjectURL(item.url);
  drafts.delete(id);
  if(!drafts.size) collection.delete(key);
}
function showImageComparison(task,pair,navigation) {
  const sameVersion=pair[0].versionId===pair[1].versionId;
  showImages('Сравнение изображений',pair.map(({file,number,variant},index)=>({
    url:imageUrl(task.id,'output',file.id),
    sourceId:file.id,
    label:sameVersion?`Версия ${number} · Вариант ${String(variant).padStart(2,'0')}`:`${index?'После':'До'} · версия ${number}`
  })),task.id,navigation);
}
function showAdjacentComparison(task,index,fileId) {
  const version=task.versions[index], prior=task.versions[index-1];
  const pairs=version.files.filter(isImageFile).flatMap(file=>{
    const before=previousFile(prior,file);
    return before?[[{file:before,number:index,versionId:prior.id},{file,number:index+1,versionId:version.id}]]:[];
  });
  const position=pairs.findIndex(pair=>pair[1].file.id===fileId);
  if(position<0) return;
  function openPair(i) {
    showImageComparison(task,pairs[i],{
      previous:i>0?()=>openPair(i-1):null,next:i<pairs.length-1?()=>openPair(i+1):null
    });
  }
  openPair(position);
}
async function doAction(node) {
  const action=node.dataset.action;
  if(action==='confirm-do' && mode?.operation==='quick-chat-delete') {
    const target=mode.id;
    closeDialog();
    return handleQuickChat({dataset:{action:'quick-chat-delete-confirmed',id:target}});
  }
  if(action==='quick-chat' || action.startsWith('quick-chat-')) return handleQuickChat(node);
  if(action==='sidebar-toggle' || action==='sidebar-search') {
    setSidebarCollapsed(action==='sidebar-toggle' && !sidebarCollapsed);
    if(action==='sidebar-search') $('#project-search',sidebar).focus();
    return;
  }
  if(action==='open-external') return invoke('app.openExternal',{url:node.dataset.value});
  const id=node.dataset.id;
  const o=selectedOffice();
  const common={officeId};
  if(action.startsWith('gallery-') && o) return TripoGalleryUI.act(node);
  if(action.startsWith('refdi-') && o) return refdiAction(action.slice(6),node,o);
  if(action==='task-conversation' && mode?.type==='task') {
    saveCommentDraft();
    mode.adviceOpen=id==='advice';
    renderDialog();
    const log=$('.chat-log',dialog);
    if(log) scrollDiscussion(log);
    markDiscussionSeen();
    return;
  }
  if(action==='advice-retry' && mode?.type==='task') {
    await invoke('task.advice',{...common,taskId:mode.id,retryId:id});
    await refresh();
    return;
  }
  if(action==='chat-copy' && mode?.type==='task') {
    await invoke('task.copyComment',{...common,taskId:mode.id,id});
    message('Сообщение скопировано');
    return;
  }
  if(action==='chat-revise-send' && mode?.type==='task' && !inFlight) {
    const input=$('[name="comment"]',dialog);
    if(!input.value.trim() && !taskFiles(mode.id)?.size && !taskMarkup(mode.id)?.size) {
      const warning=$('.comment-input-error',input.form);
      warning.hidden=false;
      RichText.visible(input)?.focus({preventScroll:true});
      return;
    }
    if(!mode.reviseDiscussion) await doAction({dataset:{action:'chat-revise'}});
    await submitForm($('#task-comment-form',dialog));
    return;
  }
  if(action==='chat-revise' && mode?.type==='task' && canReviseResult(taskBy(mode.id))) {
    if(mode.adviceOpen) { saveCommentDraft(); mode.adviceOpen=false; renderDialog(); }
    if(mode.replyToId) selectDiscussionReply('');
    const input=$('[name="comment"]',dialog);
    saveCommentDraft();
    const storageKey=commentStorageKey(mode.officeId,mode.id);
    const drafts=readCommentDrafts(storageKey);
    const oldContext=commentContext(input.form);
    mode.reviseDiscussion=!mode.reviseDiscussion;
    const task=taskBy(mode.id);
    input.form.dataset.revision=mode.reviseDiscussion?'yes':'';
    input.form.dataset.revisionVersion=mode.reviseDiscussion?task.versions.at(-1).id:'';
    const newContext=commentContext(input.form);
    const saved=drafts.texts[newContext]||'';
    if(input.value && saved && saved!==input.value) input.value+='\n\n'+saved;
    else if(!input.value) input.value=saved;
    delete drafts.texts[oldContext];
    writeCommentDrafts(storageKey,drafts);
    const deliveryIndex=task.comments.findIndex(comment=>comment.id===task.versions.at(-1)?.commentId);
    mode.reviseSourceId=mode.reviseDiscussion && !input.value.trim() && deliveryIndex>=0 ?
      task.comments.slice(deliveryIndex+1).findLast(comment=>comment.author==='Вы' && !comment.questionId &&
        comment.text!=='Отправлено в To Do.' && (comment.text || comment.markupIds?.length || comment.attachmentIds?.length))?.id : undefined;
    renderDialog();
    RichText.visible($('[name="comment"]',dialog))?.focus({preventScroll:true});
    return;
  }
  if(action==='chat-revise-clear-source' && mode?.type==='task') {
    delete mode.reviseSourceId;
    renderDialog();
    RichText.visible($('[name="comment"]',dialog))?.focus({preventScroll:true});
    return;
  }
  if(action==='chat-mention' || action==='chat-mention-agent') {
    const form=$('#task-comment-form',dialog);
    if(action==='chat-mention') {
      const menu=$('.chat-mentions',form);
      if(menu.hidden) showChatMentions(form,true);
      else { menu.hidden=true; node.setAttribute('aria-expanded','false'); }
    } else {
      const agent=o.agents.find(agent=>agent.id===id && agent.enabled!==false);
      if(agent) insertChatMention(form,agent);
    }
    return;
  }
  if(action==='result-references' && mode?.type==='task' && !inFlight) {
    showDialog({type:action,id:mode.id,versionId:node.dataset.version,back:{...mode}});
    return;
  }
  if(action==='image-revision' && mode?.type==='task' && !inFlight) {
    const task=taskBy(mode.id);
    if(task?.kind!=='image' || ![approvalStage,'Done'].includes(task.status) || task.activeAgentId || task.pendingFeedback) return;
    const number=task.versions.findIndex(version=>version.id===node.dataset.version)+1;
    const variant=(task.versions[number-1]?.files.filter(isImageFile).findIndex(file=>file.id===id)??-1)+1;
    if(!variant) return;
    showDialog({type:'image-revision',id:task.id,versionId:node.dataset.version,fileId:id,imageBase:{number,variant},
      back:{...mode}});
    return;
  }
  if(mode?.type==='task' && mode.taskTab==='versions' && !mode.versionId && action?.startsWith('history-compare-')) {
    const comparison=mode.historyCompare;
    if(action==='history-compare-start') mode.historyCompare={selected:new Set()};
    if(action==='history-compare-cancel') delete mode.historyCompare;
    if(action==='history-compare-confirm' && comparison) {
      const task=taskBy(mode.id);
      const pair=historyComparisonImages(task?.versions||[],comparison.selected);
      if(pair.length===2) showImageComparison(task,pair);
      return;
    }
    renderDialog();
    const brief=$('.task-brief',dialog);
    brief.scrollTop=0;
    const next=$('[data-action="history-compare-start"]',brief)||
      $('[data-list="version"] li:not([hidden]) .comparison-check:checked',brief)||
      $('[data-list="version"] li:not([hidden]) .comparison-check:not(:disabled)',brief)||
      $('[data-filter-list="version"]',brief);
    next?.focus();
    return;
  }
  if(action==='version-compare' && mode?.type==='task') {
    const task=taskBy(mode.id);
    const index=task?.versions?.findIndex(version=>version.id===mode.versionId);
    if(index>0) showAdjacentComparison(task,index,id);
    return;
  }
  if(action==='chat-pick-files' && mode?.type==='task' && !inFlight) {
    pickDiscussionFiles();
    return;
  }
  if(action==='chat-draft-image' && mode?.type==='task' && !inFlight) {
    const draft=taskFiles(mode.id)?.get(id);
    const markup=taskMarkup(mode.id)?.get(id);
    const marks=markup?.marks;
    if(draft?.url) showImages(draft.name,[{url:draft.url,sourceId:id,marks}],mode.id,{sourceKind:'input',draft});
    else if(markup) {
      const sourceKind=markup.kind;
      const task=taskBy(mode.id);
      const source=(sourceKind==='output'?task?.outputs:task?.attachments)?.find(file=>file.id===id);
      if(source) showImages(fileName(source),[{url:imageUrl(task.id,sourceKind,id),sourceId:id,marks}],
        task.id,{sourceKind});
    }
    return;
  }
  if((action==='remove-chat-markup' || action==='remove-chat-file') && mode?.type==='task' && !inFlight) {
    const key=discussionKey(mode.id);
    if(action==='remove-chat-file') removeDiscussionDraft(fileDrafts,key,id);
    removeDiscussionDraft(markupDrafts,key,id);
    renderDialog();
    RichText.visible($('[name="comment"]',dialog))?.focus({preventScroll:true});
    return;
  }
  if(mode?.type==='task' && ['task-tab','assignment-tab','version-open','version-back','version-images','result-asset','code-view'].includes(action)) {
    if(action==='task-tab') mode.taskTab=id;
    if(action==='assignment-tab') mode.assignmentTab=id;
    if(action==='version-open' || action==='version-back') {
      Object.assign(mode,{versionId:id||'',changedOnly:false,assetId:undefined,codeDiff:undefined});
    }
    if(action==='version-images') mode.changedOnly=id==='changed';
    if(action==='result-asset') {
      mode.assetId=node.getAttribute('aria-expanded')==='true'?'':id;
      mode.codeDiff=undefined;
    }
    if(action==='code-view') mode.codeDiff=id==='diff';
    renderDialog();
    if(action==='result-asset') {
      $(`[data-action="result-asset"][data-id="${CSS.escape(id)}"]`,dialog)?.scrollIntoView({block:'nearest'});
    } else if(!['version-images','code-view'].includes(action)) $('.task-brief',dialog).scrollTop=0;
    return;
  }
  if(['result-accept','retry-git-handoff'].includes(action) && mode?.type==='task') {
    if (node.disabled) return;
    node.disabled=true;
    try {
      await invoke(action==='result-accept'?'task.accept':'task.retryGitHandoff',{...common,taskId:mode.id,versionId:node.dataset.version});
      await refresh();
    } finally { node.disabled=false; }
    return;
  }
  if(action==='model-expand' && mode?.type==='task') {
    const host=$('#model-full');
    const task=taskBy(node.dataset.task);
    const asset=task?.outputs.find(file=>file.id===id);
    if(!asset) return;
    host.dataset.model=id;
    host.dataset.name=fileName(asset);
    $('#model-title').textContent=fileName(asset);
    modelViewer.showModal();
    mountTaskModel(host,task.id);
    return;
  }
  if(action==='model-close') { modelViewer.close(); return; }
  if(action==='office-settings-section' && settingsSections.some(([section])=>section===id)) {
    settingsSection=id;
    render();
    if(id==='gpu') await loadGPU(o.id);
    if(id==='git') await loadProjectGit(o.id);
    if(id==='files' && o?.projectPath) await loadOfficeMaterials(o.id);
    return;
  }
  if(action==='tripo-mode') { tripoTabs.set(o.id,id); render(); return; }
  if(action==='tripo-login') return configureTripo(node.form,true);
  if(action==='tripo-cancel') return invoke('tripo.cancel',common);
  if(action==='tripo-disconnect') {
    showDialog({type:'confirm',title:'Отключить Tripo '+(id==='studio'?'Studio MCP':'API')+'?',id:o.id,provider:id,operation:'tripo-disconnect',caption:'Отключить',
      body:'Данные входа, журнал и кэш галереи этого подключения будут удалены с компьютера. Сохранённые результаты карточек останутся. Другой режим автоматически не включится. Уже отправленные задания продолжат выполняться.'});
    return;
  }
  if(action==='gpu-refresh') return loadGPU(o.id);
  if(action==='gpu-show') return invoke('gpu.show',{...common,id});
  if(action==='gpu-stop') return invoke('gpu.stop',common);
  if(action==='gpu-start') {
    const controls=$('.gpu-options',main);
    for(const field of $$('input',controls)) if(!field.reportValidity()) return;
    const value=key=>$('[name="'+key+'"]',controls).value;
    if(!value('version')) throw new Error('Выберите редактор для временной копии.');
    const scene=value('scene');
    const args={version:value('version'),resolution:value('resolution'),warmup:Number(value('warmup')),
      samples:Number(value('samples')),capture:$('[name="capture"]',controls).checked,...(scene && {scene})};
    gpuChoices.set(o.id,args);
    node.disabled=true;
    try { await invoke('gpu.start',{...common,args}); }
    finally { node.disabled=false; await loadGPU(o.id); await refresh(); }
    return;
  }
  if(action==='office-material-category') {
    materialCategory=id;
    render();
    return;
  }
  if(action==='office-material') {
    const category=node.dataset.category;
    if(isImageFile({name:id})) { showImageReader(id,materialImageUrl(officeId,category,id)); return; }
    const text=await invoke('office.openMaterial',{...common,category,filename:id});
    if(typeof text==='string' && common.officeId===officeId && view==='settings' && settingsSection==='files') showTextReader(id,text);
    return;
  }
  if(action==='task-toggle-size-lock') {
    setTaskSizeLock(node,node.getAttribute('aria-pressed')==='false');
    return;
  }
  if(action==='task-pick-files') {
    const session=mode;
    const picked=await invoke('task.pickAttachments',common);
    if(mode!==session) return;
    addPickedFiles(picked);
    return;
  }
  if(action==='task-remove-picked') {
    mode.pickedFiles.splice(Number(id),1);
    renderPickedFiles();
    $('[data-action="task-pick-files"]',dialog)?.focus({preventScroll:true});
    return;
  }
  if(action==='task-picker-more') {
    const picker=node.closest('.task-card-picker');
    const count=mode.pickerLimit[id]||taskPickerPage;
    mode.pickerLimit[id]=count+taskPickerPage;
    renderTaskCardPicker(picker);
    $$('.task-picker-row',picker)[count]?.focus();
    return;
  }
  if(action==='task-select-card') {
    const form=node.form;
    const card=mode.taskChoiceById.get(id);
    if(!card) return;
    if(node.dataset.pickerType==='target') {
      mode.contextTarget=card.cardId;
      $('[data-picker="target"] input',form).focus({preventScroll:true});
      setTaskCardPicker(form,'target',false);
    } else {
      if(mode.relatedIds.has(id)) mode.relatedIds.delete(id);
      else mode.relatedIds.add(id);
      node.setAttribute('aria-selected',String(mode.relatedIds.has(id)));
    }
    renderTaskMaterialCards(form);
    return;
  }
  if(action==='task-unlink-card') {
    const form=node.form;
    mode.relatedIds.delete(id);
    renderTaskMaterialCards(form);
    const picker=$('[data-picker="related"]',form);
    if(picker && !$('.task-picker-menu',picker).hidden) renderTaskCardPicker(picker);
    if(picker) $('input',picker).focus();
    return;
  }
  if(action==='acceptance-menu') {
    const form=node.form;
    setAcceptanceMenu(form,$('#task-criteria-menu',form).hidden);
    return;
  }
  if(action==='acceptance-use') {
    const form=node.form;
    const item=TaskRequirements.templates(mode.currentKind,mode.acceptanceTemplates).find(template=>template.id===id);
    if(!item) return;
    const editor=form.elements.criteria;
    const key=TaskRequirements.criterionKey(item.text);
    if(!TaskRequirements.criterionLines(editor.value).some(line=>TaskRequirements.criterionKey(line)===key)) {
      const text=editor.value.replace(/\n[ \t]*$/,'');
      const last=text.split('\n').at(-1);
      const previous=listPrefix.exec(last);
      editor.value=previous && previous[0].length===last.length
        ?text+item.text:[text.trimEnd(),(previous?nextListPrefix(previous):'')+item.text].filter(Boolean).join('\n');
      editor.dispatchEvent(new Event('input',{bubbles:true}));
    }
    setAcceptanceMenu(form,false);
    renderAcceptanceTemplates(form);
    RichText.visible(editor).focus({preventScroll:true});
    RichText.end(editor);
    return;
  }
  if(action==='acceptance-add' || action==='acceptance-remove') {
    const session=mode;
    if(session.acceptanceBusy) return;
    const form=node.form;
    const kind=session.currentKind;
    const operation=action==='acceptance-add'?'add':'remove';
    session.acceptanceBusy=true;
    if(operation==='add') node.disabled=true;
    try {
      const templates=await invoke('task.acceptanceTemplates',{...common,kind,operation,id,text:form.elements.criteria.value});
      const office=state.offices.find(item=>item.id===common.officeId);
      if(office) office.acceptanceTemplates={...office.acceptanceTemplates,[kind]:templates};
      session.acceptanceTemplates={...session.acceptanceTemplates,[kind]:templates};
      if(mode===session && session.currentKind===kind) {
        if(operation==='add') setAcceptanceMenu(form,true);
        else $('[data-action="acceptance-menu"]',form).focus({preventScroll:true});
      }
    } finally {
      session.acceptanceBusy=false;
      if(mode===session) renderAcceptanceTemplates(form);
    }
    return;
  }
  if(action==='task-new-related' && mode?.type==='task') {
    const task=taskBy(mode.id);
    if(!task) return;
    showDialog({type:'task-new',sourceTaskId:task.id,
      back:{...mode}});
    return;
  }
  if(action==='follow-up-archive' || action==='follow-up-restore') {
    const restore=action==='follow-up-restore';
    await invoke(restore?'followUp.restore':'followUp.archive',{...common,batchId:id});
    await refresh();
    message(restore?'Черновики восстановлены.':'Черновики убраны с доски. Их можно восстановить.');
    return;
  }
  if(action==='read-result' || (action==='file' && /\.(md|markdown|txt)$/i.test(id))) {
    const task=taskBy(node.dataset.task);
    if(!task) return;
    const session=mode;
    const kind=node.dataset.kid;
    const version=task.versions?.find(v=>v.id===id);
    const file=(kind==='input'?task.attachments:task.outputs)?.find(f=>f.id===id);
    const title=kind==='report'?task.title:file?.relativePath||file?.name||id;
    const text=kind==='report'?version?.body:await invoke('task.readResult',{...common,taskId:task.id,id,kind});
    if(typeof text!=='string' || mode!==session || officeId!==common.officeId) return;
    showTextReader(title,text);
    return;
  }
  if(action==='image') {
    const task=taskBy(node.dataset.task), kind=node.dataset.kid;
    const file=(kind==='output'?task?.outputs:task?.attachments)?.find(f=>f.id===id);
    if(!file || !isImageFile(file)) return;
    showImageSeries(node,task,kind,file);
    return;
  }
  if(action==='duty-settings') {
    if(dialog.open) closeDialog();
    if(view!=='settings') settingsReturnView=view;
    settingsSection='duty';
    view='settings';
    render();
    return;
  }
  if(action==='project-settings-toggle' && view==='settings') {
    view=settingsReturnView;
    render();
    return;
  }
  if(['office','office-settings','project-settings-toggle'].includes(action)) {
    const project=state.offices.find(item=>item.id===id);
    if(!project) return;
    if(action!=='office' && (view!=='settings' || officeId!==id)) {
      settingsReturnView=officeId===id && ['references','chat','tripo'].includes(view)?view:'board';
    }
    closeDialog();
    useOffice(id);
    view=action==='office'?'board':'settings';
    mainSignature='';
    render();
    if(view==='settings' && settingsSection==='gpu') await loadGPU(id);
    if(view==='settings' && settingsSection==='git') await loadProjectGit(id);
    if(view==='settings' && settingsSection==='files' && project.projectPath) await loadOfficeMaterials(id);
    return;
  }
  if(action==='view') {
    closeDialog(); view=id; render();
    return;
  }
  if(mode?.type==='account' && ['profile-name-edit','profile-name-cancel'].includes(action)) {
    mode.editProfileName=action==='profile-name-edit';
    renderDialog();
    const field=$('.profile-name-form input',dialog);
    if(field) { field.focus(); field.select(); }
    else $('[data-action="profile-name-edit"]',dialog)?.focus();
    return;
  }
  if(action==='profile-section' && mode?.type==='account' && profileSections.some(([section])=>section===id)) {
    mode.editProfileName=false;
    mode.section=id;
    renderDialog();
    dialog.scrollTop=0;
    return;
  }
  if(action==='theme' && (id==='dark'||id==='light')) {
    const previous=theme;
    applyTheme(id);
    render();
    $(`[data-action="theme"][data-id="${id}"]`,dialog)?.focus({preventScroll:true});
    try { await invoke('app.theme',{theme:id}); }
    catch(error) { applyTheme(previous); render(); throw error; }
    await refresh();
    return;
  }
  if(action==='answer-option') {
    if(inFlight) return;
    const input=selectDiscussionReply('');
    if(input && !input.disabled && !inFlight && input.form.dataset.question===node.dataset.question) {
      input.value=node.dataset.value;
      updateAnswerOptions(input);
      RichText.visible(input).focus({preventScroll:true});
      input.form.requestSubmit();
    }
    return;
  }
  if(action==='chat-reply' || action==='chat-reply-clear') {
    if(inFlight || mode?.type!=='task') return;
    const replyId=action==='chat-reply'&&!node.dataset.question?id:'';
    const input=selectDiscussionReply(replyId);
    if(input && !input.disabled) RichText.visible(input).focus({preventScroll:true});
    return;
  }
  if(action==='close') { dismissDialog(); return; }
  if(action==='confirm-back') { dismissDialog(); return; }
  if(['replace-draft','reconciled'].includes(action) && mode?.type==='task-edit') {
    if(action==='replace-draft') $('[name="description"]',dialog).value=mode.conflictDescription;
    mode.originalDescription=mode.conflictDescription;
    delete mode.conflictDescription;
    const slot=$('.description-conflict',dialog);
    slot.hidden=true;
    slot.replaceChildren();
    RichText.visible($('[name="description"]',dialog)).focus();
    return;
  }
  if(action==='computer-test-capture') {
    const output=$('[data-computer-status]',dialog);
    await updateDesktopPermissions();
    try {
      const frame=await invoke('computer.testCapture');
      output.textContent+=' · Получен снимок '+frame.width+' × '+frame.height;
    } catch(error) { output.textContent+=' · '+shortError(error); }
    return;
  }
  if(action==='computer-settings') {
    await invoke('computer.settings',{kind:node.dataset.kind});
    return;
  }
  if(action==='account-view' && mode?.type==='account') {
    mode.accountId=id;
    mode.editProfileName=false;
    renderDialog(true);
    return;
  }
  if(action==='account') { showDialog(node.dataset.section==='skills'?profileSkills:{type:'account'}); return; }
  if(['office-new','agent-new','task-new','skill-new'].includes(action)) { showDialog({type:action}); return; }
  if(action==='tag-color' && o?.tags.includes(id)) { showDialog({type:action,id}); return; }
  if(action==='tag-remove' && o?.removableTags?.includes(id) && !inFlight) {
    const agents=o.agents.filter(agent=>agent.tags?.includes(id)).length;
    const cards=o.tasks.filter(task=>task.tags?.includes(id)).length;
    showDialog({type:'confirm',title:'Удалить тег «'+id+'»?',
      body:'Тег исчезнет из проекта, профилей агентов и карточек. Назначений сейчас — у агентов: '+agents+', у карточек на доске: '+cards+'.',
      caption:'Удалить тег',operation:'remove-tag',id,back:{type:'tag-color',id,color:$('[name="color"]',dialog)?.value}});
    return;
  }
  if(action==='agent-pick-instructions' && !inFlight) {
    const session=mode;
    node.disabled=true;
    try {
      const file=await invoke('agent.pickInstructions');
      if(!file || mode!==session) return;
      const input=node.form.elements.instructions;
      const combined=[input.value.trimEnd(),file.text].filter(Boolean).join('\n\n');
      if(combined.length>input.maxLength) throw new Error('Вместе с файлом инструкция превышает 12 000 символов.');
      input.value=combined;
      scheduleAgentProfile(input.form);
      $('[data-agent-import]',dialog).textContent='Добавлен текст из «'+file.name+'».';
      RichText.visible(input).focus();
      RichText.end(input);
    } finally { node.disabled=false; }
    return;
  }
  if(action==='participant') {
    const taskId=node.dataset.task;
    const p=participantsFor(taskId).find(item=>item.id===id);
    if(!p) { message('Запуск уже завершил передачу активности.'); return; }
    showDialog({type:'participant',id,taskId,lastRecord:p,fromTask:mode?.type==='task'||Boolean(mode?.fromTask)});
    return;
  }
  if(['task','agent','skill-edit'].includes(action)) {
    showDialog({type:action,id});
    return;
  }
  if(action==='task-edit') { showDialog({type:action,id:id||mode?.id}); return; }
  if(action==='office-delete') {
    const project=id?state.offices.find(item=>item.id===id):o;
    if(!project) return;
    showDialog({type:'confirm',title:'Удалить проект «'+project.name+'»?',
      body:'Удаление остановит работу агентов и удалит доску, профили агентов, вложения и результаты проекта из MinionHub. Папка проекта и её файлы сохранятся на диске.',
      caption:'Удалить проект',operation:'delete-office',id:project.id});
    return;
  }
  if(action==='reset-context' && mode?.type==='task') {
    const agent=o.agents.find(a=>a.id===id);
    if(!agent) return;
    showDialog({type:'confirm',title:'Сбросить контекст агента «'+agent.name+'»?',
      body:'Следующий запуск начнётся с нового диалога без прежней переписки и её сводки. Задание, файлы, комментарии и результаты останутся в карточке. Диалоги других агентов сохранятся.',
      caption:'Сбросить контекст',operation:'reset-context',id:mode.id,agentId:id,back:{type:'task',id:mode.id,taskTab:'activity'}});
    return;
  }
  if(action==='task-delete') {
    const task=taskBy(id||mode?.id);
    if(!task) return;
    showDialog({type:'confirm',title:'Удалить карточку?',
      body:'Карточка «'+cardLabel(task)+'», её комментарии, вложения и результаты будут удалены. Текущая работа агентов по карточке остановится. Файлы проекта сохранятся.',
      caption:'Удалить карточку',operation:'delete-task',id:task.id,back:mode?.type==='task'?
        {type:'task',id:task.id}:null});
    return;
  }
  if(action==='task-route') {
    const task=taskBy(mode.id);
    showDialog({type:'route',id:task.id,status:task.status,back:{type:'task',id:task.id}});
    return;
  }
  if(action==='return') {
    showDialog({type:'confirm',title:'Вернуть карточку в черновики?',body:'Текущая работа по карточке остановится. Вы сможете дополнить задание и снова поставить его в очередь.', caption:'Вернуть в черновики',operation:'return',id:mode.id,back:{type:'task',id:mode.id}});
    return;
  }
  if(action==='agent-remove') {
    showDialog({type:'confirm',title:'Удалить профиль агента?',body:'Офис перестанет назначать агенту новые задачи. Его комментарии сохранятся в карточках.',caption:'Удалить профиль',operation:'remove',id:mode.id,back:{type:'agent',id:mode.id}});
    return;
  }
  if(action==='skill-remove') {
    showDialog({type:'confirm',title:'Удалить навык?',body:'Навык исчезнет из общей библиотеки, всех офисов и профилей агентов.',caption:'Удалить навык',operation:'remove-skill',id:mode.id,back:{type:'skill-edit',id:mode.id}});
    return;
  }
  if(inFlight) return;
  inFlight=true;
  node.disabled=true;
  try {
    if(action==='confirm-do') {
      const active=mode;
      if(active.operation==='tripo-disconnect') {
        await invoke('tripo.disconnect',{officeId:active.id,mode:active.provider});
        closeDialog();
        message('Tripo отключён.');
      }
      else if(active.operation==='remove') { await invoke('agent.remove',{...common,agentId:active.id}); closeDialog(); }
      else if(active.operation==='remove-skill') { await invoke('skill.remove',{skillId:active.id}); showDialog(profileSkills); }
      else if(active.operation==='remove-tag') {
        await invoke('tag.remove',{...common,tag:active.id});
        closeDialog();
        message('Тег удалён.');
      }
      else if(active.operation==='delete-office' || active.operation==='delete-task') {
        const removeOffice=active.operation==='delete-office';
        const result=removeOffice ? await invoke('office.delete',{officeId:active.id}) : await invoke('task.delete',{...common,taskId:active.id});
        closeDialog();
        if(removeOffice && active.id===officeId) view='board';
        message((removeOffice?'Проект удалён.':'Карточка удалена.')+(result?.cleanupPending?' Очистка файлов продолжится при следующем запуске.':''));
      }
      else if(active.operation==='reset-context') {
        await invoke('task.resetContext',{...common,taskId:active.id,agentId:active.agentId});
        await refresh();
        showDialog(active.back);
        message('Контекст сброшен. Следующий запуск начнётся с нового диалога.');
      }
      else if(active.operation==='return') { await invoke('task.move',{...common,taskId:active.id,status:'Created'}); await refresh(); showDialog({type:'task',id:active.id}); }
    } else if(action==='tripo-balance') {
      await invoke('tripo.balance',common);
      message('Баланс Tripo обновлён.');
    } else if(action==='assign-admin') {
      await invoke('task.assignAdmin',{...common,taskId:mode.id,agentId:id});
      message('Карточка передана Админу и поставлена в очередь.');
    } else if(action==='to-do') {
      const session=mode;
      await invoke('task.move',{...common,taskId:session.id,status:'To Do'});
      if(node.dataset.closeOnQueue==='yes' && mode===session) closeDialog();
    } else if(action==='pick-folder') {
      const picked=await invoke('office.pickFolder');
      if(picked?.path && mode?.type==='office-new') {
        $('[name="projectPath"]',dialog).value=picked.path;
        $('button[type="submit"]',dialog).disabled=false;
      }
    }
    else if(action==='task-resume') {
      const task=taskBy(mode.id);
      const previous=node.dataset.status===internalReviewStage?task.reviewerId:task.assignedAgentId||task.workerId;
      await invoke('task.route',{...common,taskId:task.id,status:node.dataset.status,resume:true,agentId:previous});
      await refresh();
    }
    else if(action==='task-pause') {
      const task=taskBy(mode.id);
      await invoke('task.route',{...common,taskId:task.id,status:task.status,pause:true});
      await refresh();
    }
    else if(action==='task-worktree') { await invoke('task.openWorktree',{...common,taskId:id}); }
    else if(action==='git-refresh') { await loadProjectGit(common.officeId); }
    else if(action==='git-stage') {
      await invoke('git.stage',{...common,file:node.dataset.file,expectedBranch:projectGit.get(common.officeId).branch});
      await loadProjectGit(common.officeId);
    }
    else if(action==='git-read') {
      const git=projectGit.get(common.officeId);
      git.output=await invoke('git.read',{...common,operation:id});
      render();
    }
    else if(action==='folder') {
      if(await invoke('office.folder',common)) {
        projectGit.delete(common.officeId);
        officeMaterials.delete(common.officeId);
        if(view==='settings') await loadOfficeMaterials(common.officeId);
      }
    }
    else if(action==='office-upload') {
      const upload=await invoke('office.uploadMaterials',{...common,category:id});
      if(upload) { officeMaterials.set(common.officeId,upload.groups); message('Добавлено файлов: '+upload.count); }
    }
    else if(action==='office-avatar') {
      const avatar=await cropAvatar(await invoke('office.chooseAvatar',common));
      if(avatar) await invoke('office.setAvatar',{...common,avatar});
    }
    else if(action==='office-avatar-clear') { await invoke('office.clearAvatar',common); }
    else if(action==='profile-avatar') {
      const avatar=await cropAvatar(await invoke('profile.chooseAvatar'));
      if(avatar) await invoke('profile.setAvatar',{avatar});
    }
    else if(action==='profile-avatar-clear') { await invoke('profile.clearAvatar'); }
    else if(action==='agent-avatar' || action==='agent-avatar-clear') {
      const session=mode;
      const avatar=action==='agent-avatar'?await cropAvatar(await invoke('agent.pickAvatar')):'';
      if(mode===session && avatar!==null) {
        const picker=node.closest('.profile-avatar-picker');
        session.agentAvatar=avatar;
        picker.innerHTML=avatarPicker(avatar,'agent',roleIcons[node.form.elements.role.value]);
        scheduleAgentProfile(picker.closest('form'));
        $('button',picker).focus({preventScroll:true});
      }
    }
    else if(action==='skill-toggle') {
      await invoke('skill.setEnabled',{...common,skillId:id,enabled:node.getAttribute('aria-checked')!=='true'});
    }
    else if(action==='skill-import') { await invoke('skill.import'); }
    else if(action==='pause') { await invoke('office.pause',{...common,paused:!o.paused}); }
    else if(action==='approval') { await invoke('approval',{id,allow:node.dataset.allow==='yes'}); }
    else if(action==='attach') { await invoke('task.attach',{...common,taskId:mode.id}); }
    else if(action==='file') { await invoke('task.open',{...common,taskId:node.dataset.task,id,kind:node.dataset.kid}); }
    else if(action==='download-result') { await invoke('task.saveResultFile',{...common,taskId:node.dataset.task,id,kind:node.dataset.kid}); }
    else if(action==='export') { await invoke('task.export',{...common,taskId:node.dataset.task,id}); }
    else if(action==='account-add') {
      const accountId=await invoke('account.add');
      if(mode?.type==='account') { mode.accountId=accountId; mode.editProfileName=false; }
    }
    else if(action==='login' || action==='account-copy-login') {
      const copy=action==='account-copy-login';
      await invoke(copy?'account.copyLogin':'account.login',{accountId:profileAccount().id});
      message(copy?'Ссылка скопирована. Откройте её в нужном профиле браузера.':'Завершите вход в браузере под нужным аккаунтом ChatGPT.');
    }
    else if(action==='account-logout') { await invoke('account.logout',{accountId:profileAccount().id}); }
    else if(action==='account-refresh') { await invoke('account.refresh',{accountId:profileAccount().id}); }
    await refresh();
  } finally { inFlight=false; node.disabled=false; }
}
async function submitForm(form) {
  if(form.dataset.form==='tripo') return configureTripo(form);
  if(form.dataset.form==='quick-chat-rename') {
    const chat=chatById(form.dataset.id);
    const title=form.elements.title.value.trim();
    if(!chat || !title) return;
    chat.title=title;
    chat.renaming=false;
    saveQuickChats();
    render();
    return;
  }
  if(form.dataset.form==='quick-chat') return sendQuickChat(form);
  if(form.dataset.form==='agent' && mode?.type==='agent' && mode.id) {
    scheduleAgentProfile(form,0,document.activeElement===form.elements.maxParallelTasks);
    return;
  }
  if(form.dataset.form==='profile-name' && mode?.type==='account') {
    const field=form.elements.name;
    const name=field.value.trim();
    if(!name) { field.value=''; field.reportValidity(); return; }
    localStorage.setItem(profileNameKey(profileAccount()),name);
    mode.editProfileName=false;
    renderDialog();
    $('[data-action="profile-name-edit"]',dialog)?.focus();
    return;
  }
  if(inFlight) return;
  const data=new FormData(form);
  const str=key=>String(data.get(key)||'').trim();
  const task=taskBy(mode?.id);
  const common={officeId};
  const type=form.dataset.form;
  const enabledBefore=$$('button:not(:disabled)',form);
  inFlight=true;
  enabledBefore.forEach(b=>{b.disabled=true;});
  try {
    let result;
    if(type==='tripo-reuse') {
      const cardIds=str('cards').split(/[\s,;]+/).filter(Boolean);
      const count=await invoke('tripo.reuse',{...common,taskId:task.id,cardIds});
      closeDialog();
      await refresh();
      message('Правило Tripo сохранено. Обновлено карточек — '+count);
      return;
    }
    if(type==='route') {
      const who=str('assignee');
      await invoke('task.route',{...common,taskId:task.id,status:str('destination'),versionId:mode.versionId,pause:who==='pause',agentId:who==='pause'?'':who});
      await refresh();
      showDialog({type:'task',id:task.id});
      return;
    }
    if(['git-switch','git-create','git-commit'].includes(type)) {
      await invoke(type.replace('-','.'),{...common,branch:str('branch'),message:str('message'),expectedBranch:projectGit.get(common.officeId).branch});
      officeMaterials.delete(common.officeId);
      await loadProjectGit(common.officeId);
    } else if(type==='office-new') {
      if(!str('projectPath')) throw new Error('Выберите локальную папку проекта.');
      result=await invoke('office.create',{name:str('name'),projectPath:str('projectPath'),description:str('description'),
        accountId:str('accountId'),email:form.elements.accountId.selectedOptions[0]?.dataset.email});
      if(result?.id) useOffice(result.id);
      view='board';
      closeDialog();
    } else if(type==='project-account') {
      const accountId=str('accountId');
      if(!accountId) throw new Error('Выберите авторизованный аккаунт.');
      await invoke('office.account',{...common,accountId,email:form.elements.accountId.selectedOptions[0]?.dataset.email});
      message('Аккаунт назначен проекту.');
    } else if(type==='duty') {
      await invoke('office.duty',{...common,...dutyValues(form)});
      dutyDrafts.delete(common.officeId);
      message('Настройки дежурства сохранены.');
    } else if(type==='office-profile') {
      const draft=officeDrafts.get(common.officeId);
      await invoke('office.profile',{...common,name:str('name'),description:str('description')});
      if(officeDrafts.get(common.officeId)===draft) officeDrafts.delete(common.officeId);
      message('Профиль проекта сохранён.');
    } else if(type==='tag-color') {
      const color=str('color');
      if(!/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Выберите цвет тега.');
      await invoke('office.tagColor',{...common,tag:mode.id,color});
      closeDialog();
    } else if(type==='agent') {
      const agent=agentProfileValues(form,mode);
      const saved=await invoke('agent.save',{...common,agent});
      if(agent.skillIds.some(id=>!saved.skillIds.includes(id))) {
        throw new Error('Не все выбранные навыки сохранились. Проверьте, включены ли они в настройках проекта.');
      }
      const assigned=state.skills.filter(skill=>saved.skillIds?.includes(skill.id) &&
        selectedOffice()?.enabledSkillIds.includes(skill.id)).map(skill=>skill.name);
      closeDialog();
      message(assigned.length?'Профиль сохранён. Навыки агента: '+assigned.join(', ')+'.':
        'Профиль сохранён. Активные навыки не назначены.');
    } else if(type==='skill') {
      const skill={name:str('name'),description:str('description'),body:str('body')};
      if(mode.id) skill.id=mode.id;
      await invoke('skill.save',{skill});
      showDialog(profileSkills);
    } else if(type==='task') {
      const selected=str('kind');
      const context=selected==='context';
      if(context && !mode.taskChoices.some(card=>card.cardId===mode.contextTarget)) {
        $('[data-picker="target"] input',form).focus();
        setTaskCardPicker(form,'target',true);
        throw new Error('Выберите карточку, описание которой нужно дополнить.');
      }
      const parameters=context?task?.parameters||{}:Object.fromEntries([...data].filter(([key])=>key.startsWith('param-')).map(([key,value])=>[key.slice(6),value]));
      for(const input of $$('[data-custom-parameter]:not(:disabled)',form)) parameters[input.dataset.customParameter]=str(input.name);
      if(selected==='image' && task?.kind==='image' && task.parameters?.accents) parameters.accents=task.parameters.accents;
      if(selected==='image' && $('[data-action="task-toggle-size-lock"]',form).getAttribute('aria-pressed')==='true') parameters.square=true;
      if(selected==='3d') parameters.formats=[...new Set([...data.getAll('exportFormats'),...str('exportFormatCustom').split(/[,;]/).map(value=>value.trim()).filter(Boolean)])].join(', ');
      const tags=task && selected===mode.originalKind?task.tags||[]:[taskRoutingTag(selected)];
      const relatedIds=context?(task?.relatedIds||[]):[...mode.relatedIds];
      const description=str('description');
      const title=str('title')||(mode.sourceTaskId?description.split(/\r?\n/,1)[0].replace(listPrefix,'').replace(/\*\*([^*]+)\*\*/g,'$1').slice(0,100).trimEnd():'');
      if(mode.sourceTaskId && !title) {
        RichText.visible(form.elements.description).focus();
        throw new Error('Укажите, что нужно сделать.');
      }
      if(!context && mode.sourceTaskId && mode.relatedIds.has(mode.sourceTaskId) && !taskBy(mode.sourceTaskId)) {
        throw new Error('Исходная карточка больше недоступна.');
      }
      if(!context && data.has('gitCreate') && !str('gitBranch')) throw new Error('Введите имя новой ветки Git.');
      const execution={mode:str('executionMode'),model:str('executionModel'),effort:str('executionEffort'),
        serviceTier:str('executionSpeed'),workspace:str('workspace')||'auto',images:str('executionImages')};
      const patch={title,execution,gitBranch:context?'':str('gitBranch'),gitCreate:!context && data.has('gitCreate'),kind:context?'text':selected,assignedAgentId:str('executorId'),description,criteria:str('criteria'),tags,refs:str('refs').split(/\r?\n/).map(s=>s.trim()).filter(Boolean),relatedIds,contextTarget:context?mode.contextTarget:'',
        parameters,suggestedCriteria:[],pickedFiles:mode.pickedFiles.map(file=>file.path)};
      if(mode.contextDisabled || (mode.sourceTaskId && !context)) patch.contextDisabled=true;
      if (context) patch.contextOriginalKind=mode.previousKind;
      const editSession=mode;
      if(task) {
        await refresh();
        if(mode!==editSession) return;
        const latest=taskBy(task.id)?.description||'';
        const initial=editSession.originalDescription||'';
        if(patch.description===initial.trim()) patch.description=latest;
        else if(initial!==latest && patch.description!==latest) {
          showDescriptionConflict(latest);
          return;
        }
        patch.id=task.id;
        patch.expectedDescription=latest;
      }
      try { result=await invoke('task.save',{...common,task:patch}); }
      catch(error) {
        if(task) {
          await refresh();
          const latest=taskBy(task.id)?.description||'';
          if(mode===editSession && latest!==patch.expectedDescription) {
            showDescriptionConflict(latest);
            return;
          }
        }
        throw error;
      }
      const id=task?.id||result?.id;
      if(id) {
        editSession.submitted=true;
        const key=formDraftKey(editSession);
        taskDrafts.delete(key);
        writeTaskDrafts(key);
      }
      await refresh();
      if(id) showDialog({type:'task',id});
      else closeDialog();
    } else if(type==='result-references') {
      const request=mode;
      await invoke('task.selectReferences',{...common,taskId:task.id,versionId:request.versionId,fileIds:data.getAll('files')});
      await refresh();
      if(mode===request) showDialog(request.back);
    } else if(type==='image-revision') {
      const request=mode;
      await invoke('task.reviseImage',{...common,taskId:task.id,versionId:request.versionId,fileId:request.fileId,text:str('revision')});
      await refresh();
      if(mode===request) showDialog({...request.back,taskTab:'result'});
    } else if(type==='task-advice') {
      const field=form.elements.comment;
      const text=field.value.trim();
      if(!text || task.adviceBusy) return;
      const request=mode;
      const storage=commentStorageKey(common.officeId,task.id);
      await invoke('task.advice',{...common,taskId:task.id,text});
      const drafts=readCommentDrafts(storage);
      if(drafts.texts.advice?.trim()===text) {
        delete drafts.texts.advice;
        writeCommentDrafts(storage,drafts);
      }
      if(field.value.trim()===text) field.value='';
      await refresh();
      if(mode===request && mode.adviceOpen) renderDialog(true);
      return;
    } else if(type==='comment') {
      saveCommentDraft();
      const storageKey=commentStorageKey(common.officeId,task.id), context=commentContext(form);
      const submittedText=form.elements.comment.value;
      const sentText=str('comment'), questionId=form.dataset.question;
      const revision=form.dataset.revision==='yes';
      const replyToId=revision?'':form.dataset.reply;
      const key=discussionKey(task.id);
      const files=[...(fileDrafts.get(key)||[])].map(([id,item])=>({id,path:item.path}));
      const marks=[...(markupDrafts.get(key)||[])];
      const warning=$('.comment-input-error',form);
      warning.hidden=Boolean(sentText || files.length || marks.length || (revision && form.dataset.revisionSource));
      if(!warning.hidden) {
        RichText.visible(form.elements.comment).focus({preventScroll:true});
        return;
      }
      if(files.length || marks.length) {
        const images=await Promise.all(marks.map(async ([sourceId,{blob,notes}])=>({sourceId,notes,png:new Uint8Array(await blob.arrayBuffer())})));
        await invoke('task.sendDiscussionFiles',{...common,taskId:task.id,text:sentText,questionId,replyToId,revision,files,images});
        for(const {id} of files) removeDiscussionDraft(fileDrafts,key,id);
        for(const [id] of marks) removeDiscussionDraft(markupDrafts,key,id);
      } else if(revision && !sentText && form.dataset.revisionSource) {
        await invoke('task.reviseFromComment',{...common,taskId:task.id,sourceId:form.dataset.revisionSource});
      } else {
        const action=questionId || revision?'task.sendMessage':'task.comment';
        await invoke(action,{...common,taskId:task.id,text:sentText,questionId,replyToId});
      }
      const drafts=readCommentDrafts(storageKey);
      if(drafts.texts[context]===submittedText) {
        delete drafts.texts[context];
        if(drafts.active===context) drafts.active='message';
        writeCommentDrafts(storageKey,drafts);
      }
      if(mode?.type==='task' && mode.officeId===common.officeId && mode.id===task.id) {
        const input=$('[name="comment"]',dialog);
        if(input && commentContext(input.form)===context && input.value===submittedText) {
          input.value='';
          updateAnswerOptions(input);
          if(revision) delete mode.reviseDiscussion;
          if(replyToId) selectDiscussionReply('');
        }
      }
      await refresh();
      if(mode?.type==='task' && mode.id===task.id && officeId===common.officeId) {
        renderDialog();
        const chat=$('.chat-log',dialog);
        if(chat) scrollDiscussion(chat);
      }
      return;
    } else if(type==='tag') { await invoke('tag.add',{...common,name:str('name')}); form.reset(); }
    await refresh();
  } finally { enabledBefore.forEach(b=>{b.disabled=false;}); inFlight=false; }
}
document.addEventListener('click',event=>{
  const formatter=event.target.closest('[data-format]');
  if(formatter && !formatter.disabled) {
    RichText.format(formatter);
    return;
  }
  const node=event.target.closest('[data-action]');
  if(!node || node.disabled) return;
  if(node.dataset.action==='open-external') {
    event.preventDefault();
    doAction(node).catch(err=>message(shortError(err),true));
    return;
  }
  doAction(node).then(saveDialogDrafts).catch(err=>message(shortError(err),true));
});
document.addEventListener('mousedown',event=>{
  if(event.target.closest('[data-format]:not(:disabled), [data-action="chat-mention"], [data-action="chat-mention-agent"]')) event.preventDefault();
});
document.addEventListener('keydown',event=>{
  const surface=event.target.closest('.rich-input');
  if(!surface || event.isComposing) return;
  if((event.ctrlKey || event.metaKey) && !event.altKey && event.code==='KeyB') {
    event.preventDefault();
    const button=$('[data-format="bold"]',surface.closest('.format-editor'));
    if(button) RichText.format(button);
  } else if(event.key==='Enter' && event.shiftKey && RichText.backing(surface).name==='comment') {
    event.preventDefault();
    document.execCommand('insertParagraph');
  }
},true);
dialog.addEventListener('keydown',event=>{
  if(event.key==='Escape' && event.target.closest('.profile-name-form')) {
    event.preventDefault();
    $('[data-action="profile-name-cancel"]',dialog)?.click();
  }
});
document.addEventListener('submit',event=>{
  const form=event.target;
  if(form.dataset.refdiForm) {
    event.preventDefault();
    submitRefdi(form).catch(err=>message(shortError(err),true));
    return;
  }
  if(!form.dataset.form) return;
  event.preventDefault();
  submitForm(form).catch(err=>message(shortError(err),true));
});
main.addEventListener('input',event=>{
  const form=event.target.form;
  if(form?.dataset.form==='duty') dutyDrafts.set(officeId,dutyValues(form));
  if(form?.dataset.form!=='office-profile') return;
  const draft={name:form.elements.name.value,description:form.elements.description.value};
  officeDrafts.set(officeId,draft);
  $('button[type="submit"]',form).disabled=inFlight || !officeProfileChanged(selectedOffice(),draft.name,draft.description);
});
window.addEventListener('resize',syncRefdiHost);
window.addEventListener('scroll',syncRefdiHost,true);
window.office.onReferenceChat?.(()=>{
  if(view==='references') handleQuickChat({dataset:{action:'quick-chat-floating'}}).catch(error=>message(shortError(error),true));
});
window.office.onReferenceAttach?.((officeId,mode) => {
  const office = selectedOffice();
  if (view === 'references' && office?.id === officeId) {
    refdiAction(mode==='new'?'new-card':'pick-layer', null, office).catch(error => message(shortError(error)));
  }
});
window.office.onRefdiDetached?.(notifyDetachedRefdi);
new MutationObserver(syncRefdiHost).observe(dialog,{attributes:true,attributeFilter:['open']});
dialog.addEventListener('cancel',event=>{event.preventDefault(); dismissDialog();});
modelViewer.addEventListener('close',()=>{
  delete modelViewer.dataset.gallery;
  const host=$('#model-full');
  TaskModelViewer.dispose(host);
  host.replaceChildren();
});
document.addEventListener('error',event=>{
  const img=event.target;
  if(img.matches?.('.thumb-frame img')) {
    img.hidden=true;
    img.nextElementSibling.hidden=false;
  } else if(img.matches?.('.card-cover img')) {
    img.parentElement.hidden=true;
  }
},true);
dialog.addEventListener('click',event=>{
  if(event.target!==dialog || mode?.type==='task-new') return;
  const bounds=dialog.getBoundingClientRect();
  if(event.clientX<bounds.left || event.clientX>bounds.right || event.clientY<bounds.top || event.clientY>bounds.bottom) dismissDialog();
});
dialog.addEventListener('input',event=>{
  if(['name','instructions'].includes(event.target.name) && event.target.form?.dataset.form==='agent') {
    scheduleAgentProfile(event.target.form,350);
  }
  if(event.target.name==='comment' && event.target.form?.dataset.form==='comment') {
    if(event.target.value.trim()) $('.comment-input-error',event.target.form).hidden=true;
    updateAnswerOptions(event.target);
    showChatMentions(event.target.form);
  }
  if(event.target.name==='criteria' && event.target.form?.dataset.form==='task') renderAcceptanceTemplates(event.target.form);
  if(event.target.dataset.filterList && mode?.type==='task') {
    mode[event.target.dataset.filterList==='version'?'versionSearch':'attachmentSearch']=event.target.value;
    filterTaskList(event.target);
  }
  const picker=event.target.closest('.task-card-picker');
  if(picker && event.target.type==='search') {
    mode.pickerLimit[picker.dataset.picker]=taskPickerPage;
    setTaskCardPicker(event.target.form,picker.dataset.picker,true);
    $('.task-picker-results',picker).scrollTop=0;
    renderTaskCardPicker(picker);
  }
  if(event.target.name?.startsWith('param-')) {
    if(event.target.name==='param-width') syncSquare(event.target.closest('fieldset'));
    updateTaskForm(event.target.form);
  }
  if(mode?.type!=='tag-color' || event.target.name!=='color') return;
  $('.tag-preview .tag',dialog).dataset.color=event.target.value;
  $('.color-field output',dialog).textContent=event.target.value.toUpperCase();
});
dialog.addEventListener('keydown',event=>{
  const mentions=$('.chat-mentions:not([hidden])',dialog);
  if(mentions && (event.target.closest('.comment-form')) && ['ArrowDown','ArrowUp','Escape'].includes(event.key)) {
    event.preventDefault();
    if(event.key==='Escape') {
      mentions.hidden=true;
      $('[data-action="chat-mention"]',mentions.closest('form')).setAttribute('aria-expanded','false');
      RichText.visible(mentions.closest('form').elements.comment).focus({preventScroll:true});
    } else {
      const buttons=$$('button',mentions);
      const index=buttons.indexOf(document.activeElement);
      buttons[(index<0?(event.key==='ArrowDown'?0:buttons.length-1):(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length)]?.focus();
    }
    return;
  }
  const acceptancePicker=event.target.closest('.task-criteria-picker');
  if(acceptancePicker && event.key==='Escape' && !$('.task-criteria-menu',acceptancePicker).hidden) {
    event.preventDefault();
    setAcceptanceMenu(event.target.form,false);
    $('.task-criteria-toggle',acceptancePicker).focus({preventScroll:true});
    return;
  }
  const picker=event.target.closest('.task-card-picker');
  if(picker && event.key==='Escape' && !$('.task-picker-menu',picker).hidden) {
    event.preventDefault();
    $('input',picker).focus({preventScroll:true});
    setTaskCardPicker(event.target.form,picker.dataset.picker,false);
    return;
  }
  if(picker && ['ArrowDown','ArrowUp'].includes(event.key)) {
    event.preventDefault();
    setTaskCardPicker(event.target.form,picker.dataset.picker,true);
    const rows=$$('.task-picker-row',picker);
    const position=rows.indexOf(event.target);
    const next=event.key==='ArrowDown'?rows[position+1]:rows[position-1];
    (next||(event.key==='ArrowUp'?$('input',picker):null))?.focus();
    return;
  }
  if(picker && event.target.type==='search' && event.key==='Enter' && !event.isComposing) {
    event.preventDefault();
    if($('.task-picker-menu',picker).hidden) {
      setTaskCardPicker(event.target.form,picker.dataset.picker,true);
      return;
    }
    const rows=$$('.task-picker-row',picker);
    if(rows.length===1) rows[0].click();
    else rows[0]?.focus();
    return;
  }
  const comment=event.target.closest('.rich-input') && RichText.backing(event.target);
  if(comment?.name!=='comment' || event.key!=='Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  comment.form.requestSubmit();
});
function openFocusedTaskPicker(event) {
  const picker=event.target.closest('.task-card-picker');
  if(picker && event.target.type==='search') setTaskCardPicker(event.target.form,picker.dataset.picker,true);
}
dialog.addEventListener('focusin',openFocusedTaskPicker);
dialog.addEventListener('scroll',event=>{
  if(event.target.matches?.('.chat-log') && document.hasFocus()) markDiscussionSeen();
},true);
window.addEventListener('focus',markDiscussionSeen);
window.addEventListener('focus',()=>{ if(dialog.open) void updateDesktopPermissions(); });
dialog.addEventListener('click',event=>{
  openFocusedTaskPicker(event);
  const form=$('[data-form="task"]',dialog);
  if(!form) return;
  for(const picker of $$('.task-card-picker',form)) {
    if(!picker.contains(event.target)) setTaskCardPicker(form,picker.dataset.picker,false);
  }
  if(!event.target.closest('.task-criteria-picker')) setAcceptanceMenu(form,false);
});
dialog.addEventListener('focusout',event=>{
  const picker=event.target.closest('.task-card-picker');
  if(picker && event.relatedTarget && !picker.contains(event.relatedTarget)) {
    setTaskCardPicker(event.target.form,picker.dataset.picker,false);
  }
  const acceptancePicker=event.target.closest('.task-criteria-picker');
  if(acceptancePicker && event.relatedTarget && !acceptancePicker.contains(event.relatedTarget)) {
    setAcceptanceMenu(event.target.form,false);
  }
});
dialog.addEventListener('change',event=>{
  if(event.target.form?.dataset.form==='agent' && event.target.name==='tripoOnly') {
    $('[data-tripo-options]',event.target.form).hidden=!event.target.checked;
  }
  if(event.target.form?.dataset.form==='agent' && ['tags','role'].includes(event.target.name)) {
    const values=new FormData(event.target.form);
    $('[data-tripo-only]',event.target.form).hidden=values.get('role')!=='worker' || !values.getAll('tags').includes('3D');
  }
  if(mode?.type==='route' && event.target.name==='destination') {
    mode.status=event.target.value; renderDialog(true); return;
  }
  if(event.target.matches('.comparison-check') && mode?.historyCompare) {
    const selected=mode.historyCompare.selected;
    const key=event.target.dataset.compareKey;
    if(event.target.checked && selected.size<2) selected.add(key);
    else if(!event.target.checked) selected.delete(key);
    event.target.checked=selected.has(key);
    for(const checkbox of $$('.comparison-check',dialog)) checkbox.disabled=selected.size===2&&!checkbox.checked;
    $('[data-compare-count]',dialog).textContent='Выбрано '+selected.size+' из 2';
    $('[data-action="history-compare-confirm"]',dialog).disabled=selected.size!==2;
    return;
  }
  if(event.target.name==='computerUse') {
    void updateDesktopPermissions(event.target.checked);
  } else if(event.target.name==='allowSubagents') {
    const enabled=event.target.checked;
    $('#subagent-settings',dialog).hidden=!enabled;
    const select=$('[name="subagentModel"]',dialog);
    select.disabled=!enabled;
    select.required=enabled;
    if(enabled) select.focus();
  } else if(event.target.form?.dataset.form==='task' && ['executorId','kind','param-format','param-background'].includes(event.target.name)) {
    if(event.target.name==='executorId' && mode?.type==='task-new' && selectedOffice()?.agents.find(a=>a.id===event.target.value)?.role==='admin' && !mode.kindChosen) {
      event.target.form.elements.kind.value='text';
    }
    if(event.target.name==='kind') mode.kindChosen=true;
    updateTaskForm(event.target.form);
  } else if(event.target.form?.dataset.form==='task' && ['executionMode','executionModel','workspace','gitBranch'].includes(event.target.name)) {
    const form=event.target.form;
    if(event.target.name==='executionModel') updateExecutionModel(form,event.target.value);
    updateExecution(form);
  } else if(event.target.name==='model') {
    event.target.form.elements.serviceTier.innerHTML=choices('serviceTier',speedEntries(event.target.value,''),'default');
    const sel=$('select[name="effort"]',dialog);
    sel.innerHTML=choices('effort',effortEntries(event.target.value,''),'');
  } else if(['role','tags'].includes(event.target.name) && $('[data-form="agent"]',dialog)) {
    const role=$('[name="role"]',dialog).value;
    $('#reviewer-rework',dialog).hidden=role!=='reviewer';
    const desktop=$('[data-computer-section]',dialog);
    if(desktop) desktop.hidden=role==='admin';

  }
  if(event.target.form?.dataset.form==='agent') scheduleAgentProfile(event.target.form,0,event.target.name==='maxParallelTasks');
});
function droppedImages(transfer) {
  return ImageDrop.files(transfer,url=>invoke('image.downloadDrop',{url}));
}
async function droppedFilePath(file) {
  return window.office.fileFromDrop(file) ||
    invoke('image.stageDrop',{name:file.name,type:file.type,bytes:await file.arrayBuffer()});
}
function showImageDropError(error) { message(shortError(error),true); }

function quickChatImageZone(event) {
  const zone=event.target.closest('.quick-chat-conversation');
  return zone?.querySelector('.quick-chat-composer') && zone;
}
async function receiveQuickChatImages(zone,loadImages) {
  const id=$('.quick-chat-composer',zone).dataset.id;
  const chat=chatById(id);
  if (!chat) return;
  const projectId=quickChatProjectId;
  const files=await loadImages();
  if(quickChatProjectId===projectId) await attachQuickChatImages(chat,files);
}
function localDropFiles(transfer) {
  const items=[...transfer.items].filter(item=>item.kind==='file' && !item.webkitGetAsEntry?.()?.isDirectory)
    .map(item=>item.getAsFile()).filter(Boolean);
  return (transfer.items.length?items:[...transfer.files]).filter(file=>window.office.fileFromDrop(file));
}
ImageDrop.bind(main,quickChatImageZone,(zone,transfer)=>{
  const files=localDropFiles(transfer);
  if(files.length) {
    const chat=chatById($('.quick-chat-composer',zone).dataset.id);
    if(chat) return attachQuickChatFiles(chat,files);
  }
  return receiveQuickChatImages(zone,()=>droppedImages(transfer));
},showImageDropError,false,(_zone,transfer)=>transfer.types.includes('Files'));

function dialogImageZone(event) {
  if(inFlight) return null;
  const zone=event.target.closest('.task-discussion,.profile-avatar-control,.profile-avatar-picker,.office-profile,.office-settings-pane,.assignment-attachments,[data-action="attach"],.task-materials');
  if(zone?.matches('.task-discussion')) return zone.querySelector('.comment-form:has(.attach-comment:enabled)');
  if(zone?.matches('.comment-form') && !zone.querySelector('.attach-comment:enabled')) return null;
  if(zone?.matches('.office-settings-pane') && !zone.querySelector('[data-action="office-upload"]')) return null;
  if(zone?.matches('.assignment-attachments') && !dialog.querySelector('[data-action="attach"]')) return null;
  if(zone?.matches('.task-materials') && event.dataTransfer.files.length && [...event.dataTransfer.files].every(file=>window.office.fileFromDrop(file))) return null;
  return zone;
}
async function receiveDialogImages(zone,loadImages) {
  const session=mode, targetOffice=officeId;
  const files=await loadImages();
  if(mode!==session || officeId!==targetOffice || inFlight) return;
  if(zone.matches('.comment-form')) return addDiscussionFiles(files,session,true);
  if(zone.matches('.profile-avatar-control,.profile-avatar-picker,.office-profile')) {
    if(files[0].size>18000000) throw new Error('Картинка слишком большая.');
    const avatar=await cropAvatar(await chatImageData(files[0]));
    if (!avatar || mode!==session || officeId!==targetOffice) return;
    if(zone.matches('.profile-avatar-control')) return invoke('profile.setAvatar',{avatar});
    if(zone.matches('.office-profile')) return invoke('office.setAvatar',{officeId:targetOffice,avatar});
    session.agentAvatar=avatar;
    const picker=$('.profile-avatar-picker',dialog);
    picker.innerHTML=avatarPicker(avatar,'agent',roleIcons[$('[name="role"]',dialog).value]);
    scheduleAgentProfile(picker.closest('form'));
    return;
  }
  const category=zone.querySelector('[data-action="office-upload"]')?.dataset.id;
  const picked=await Promise.all(files.map(droppedFilePath));
  if(mode!==session || officeId!==targetOffice || inFlight) return;
  if(zone.matches('.task-materials')) return addPickedFiles(picked);
  const droppedPaths=picked.map(file=>file.path);
  if(category) {
    const upload=await invoke('office.uploadMaterials',{officeId:targetOffice,category,droppedPaths});
    if(upload) { officeMaterials.set(targetOffice,upload.groups); renderDialog(); message('Добавлено файлов: '+upload.count); }
  } else {
    await invoke('task.attach',{officeId:targetOffice,taskId:session.id,droppedPaths});
  }
}
async function receiveDialogDrop(zone,transfer) {
  if(zone.matches('.comment-form')) {
    const files=localDropFiles(transfer);
    if(files.length) return addDiscussionFiles(files,mode);
  }
  return receiveDialogImages(zone,()=>droppedImages(transfer));
}
ImageDrop.bind(dialog,dialogImageZone,receiveDialogDrop,showImageDropError,false,
  (zone,transfer)=>zone.matches('.comment-form') && transfer.types.includes('Files'));

function pasteImages(root,target,receive) {
  root.addEventListener('paste',event=>{
    const files=ImageDrop.clipboardImages(event.clipboardData);
    if(!files.length) return;
    const zone=target(event);
    if(!zone) return;
    event.preventDefault();
    event.stopPropagation();
    receive(zone,()=>files).catch(showImageDropError);
  },true);
}
pasteImages(main,quickChatImageZone,receiveQuickChatImages);
pasteImages(dialog,event=>{
  if(inFlight) return null;
  const comment=event.target.closest('.comment-form');
  if(comment) return comment.querySelector('.attach-comment:enabled') && comment;
  return $('.task-materials',dialog) || $('[data-action="attach"]:enabled',dialog);
},receiveDialogImages);

dialog.addEventListener('dragover',event=>{
  const zone=event.target.closest('.task-materials');
  if(!zone || !event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect='copy';
  zone.classList.add('dragover');
});
dialog.addEventListener('input',saveDialogDrafts);
dialog.addEventListener('change',saveTaskDraft);
window.addEventListener('pagehide',saveDialogDrafts);
dialog.addEventListener('dragleave',event=>{
  const zone=event.target.closest('.task-materials');
  if(zone && !zone.contains(event.relatedTarget)) zone.classList.remove('dragover');
});
dialog.addEventListener('drop',event=>{
  const zone=event.target.closest('.task-materials');
  if(!zone || !event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  zone.classList.remove('dragover');
  if(inFlight) return;
  try {
    const items=[...event.dataTransfer.items].filter(item=>item.kind==='file');
    const files=items.length?items.filter(item=>!item.webkitGetAsEntry?.()?.isDirectory).map(item=>item.getAsFile()).filter(Boolean):[...event.dataTransfer.files];
    const picked=files.map(file=>window.office.fileFromDrop(file)).filter(Boolean);
    if(picked.length) addPickedFiles(picked);
    else message('Перетащите один или несколько файлов.',true);
  } catch(error) { message(shortError(error),true); }
});
main.addEventListener('dragstart',event=>{
  const card=event.target.closest('.card[draggable="true"]');
  if(!card) return;
  dragTask=card.dataset.id;
  event.dataTransfer.setData('text/plain',dragTask);
  event.dataTransfer.effectAllowed='move';
  card.classList.add('dragging');
});
main.addEventListener('dragover',event=>{
  const lane=event.target.closest('.lane');
  if(!dragTask || !lane) return;
  event.preventDefault(); event.dataTransfer.dropEffect='move'; lane.classList.add('over');
});
main.addEventListener('dragleave',event=>{
  const lane=event.target.closest('.lane');
  if(lane && !lane.contains(event.relatedTarget)) lane.classList.remove('over');
});
function resetDrag() { dragTask=''; $$('.over,.dragging',main).forEach(e=>e.classList.remove('over','dragging')); }
main.addEventListener('dragend',()=>{resetDrag();render();});
main.addEventListener('drop',async event=>{
  const lane=event.target.closest('.lane');
  if(!dragTask || !lane) return;
  event.preventDefault();
  const id=dragTask; resetDrag();
  const task=taskBy(id);
  if(!task || task.status===lane.dataset.status) return;
  if(task.status!=='Created' || lane.dataset.status!=='To Do' || task.held) {
    showDialog({type:'route',id,status:lane.dataset.status}); return;
  }
  try { await invoke('task.move',{officeId,taskId:id,status:'To Do'}); await refresh(); }
  catch(err) {message(shortError(err),true);}
});
function clearKeyboardFocus() {
  delete document.documentElement.dataset.keyboardFocus;
}
window.addEventListener('blur',clearKeyboardFocus);
window.addEventListener('focus',clearKeyboardFocus);
document.addEventListener('pointerdown',clearKeyboardFocus,true);
document.addEventListener('keydown',event=>{
  if(!event.ctrlKey && !event.altKey && !event.metaKey && /^(Tab|Arrow(Up|Down|Left|Right)|Home|End|Page(Up|Down))$/.test(event.key)) {
    document.documentElement.dataset.keyboardFocus='';
  }
  if(detachedQuickChat || dialog.open || imageViewer.open || !selectedOffice() || event.ctrlKey || event.altKey || event.metaKey || event.repeat) return;
  if(event.target.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(event.target.tagName)) return;
  if(event.key.toLowerCase()==='n' && view==='board') {event.preventDefault();showDialog({type:'task-new'});}
});
let reportedView='';
function reportVisibleView() {
  const task=dialog.open && mode?.type==='task';
  const visible={officeId,taskId:task?mode.id:undefined,
    conversation:task?(mode.adviceOpen?'advice':'discussion'):undefined,
    chatIds:dialog.open?[]:[...main.querySelectorAll('[data-chat-scroll]')].map(log=>log.dataset.chatScroll)};
  const signature=JSON.stringify(visible);
  if(signature===reportedView) return;
  reportedView=signature;
  window.office?.visibleView?.(visible);
}
async function openNotification({kind,officeId:projectId,taskId,chatId,approvalId}) {
  await refresh();
  const project=state.offices.find(o=>o.id===projectId);
  if(!project || (detachedQuickChat && projectId!==officeId)) return;
  if(imageViewer.open) imageViewer.close();
  closeDialog();
  if(!detachedQuickChat) useOffice(projectId);
  selectQuickChatProject(projectId);
  if(kind==='chat') {
    const chat=chatById(chatId);
    if(!chat) { render(); message('Чат больше недоступен.',true); return; }
    if(chat!==sideChat) activeChatId=chat.id;
    floatingChatHistory=false;
    floatingChatOpen=detachedQuickChat;
    if(!detachedQuickChat) view='chat';
    refreshQuickChat(chat.id,true,true);
    return;
  }
  view='board';
  render();
  const task=taskBy(taskId);
  if(!task) return message('Карточка больше недоступна.',true);
  showDialog({type:'task',id:taskId,adviceOpen:kind==='advice',
    taskTab:kind==='review' && task.versions?.length?'result':undefined});
  if(approvalId) $$('[data-action="approval"]',dialog).find(button=>button.dataset.id===approvalId)
    ?.closest('section')?.scrollIntoView({block:'nearest'});
}
if(window.office) {
  initNavigation();
  window.office.onNotificationOpen(target=>openNotification(target).catch(error=>message(shortError(error),true)));
  window.office.onChange(scheduleRefresh);
  if(detachedQuickChat) {
    document.documentElement.classList.add('quick-chat-native');
    window.office.invoke('chat.window.state').then(data=>{
      if(data?.officeId) officeId=data.officeId;
      selectQuickChatProject(officeId);
      acceptQuickChatTransfer(data);
      nativeQuickChatMode=data?.windowMode==='float'?'float':'detach';
      floatingChatHistory=Boolean(data?.showHistory);
      floatingChatOpen=true;
      return refresh();
    }).catch(error=>message(shortError(error),true));
  } else {
    window.office.onChatWindowClosed(()=>{
      const projectId=quickChatWindowProjectId;
      const saved=projectId && loadQuickChatProject(projectId);
      if(saved) acceptQuickChatTransfer({officeId:projectId,...saved});
      quickChatWindowOpen=false;
      quickChatWindowProjectId='';
      render();
    });
    window.office.onChatWindowReturn(data=>{
      acceptQuickChatTransfer(data);
      quickChatWindowOpen=false;
      quickChatWindowProjectId='';
      if(data.mode!=='close' && state.offices.some(office=>office.id===data.officeId)) {
        useOffice(data.officeId);
        selectQuickChatProject(data.officeId);
        floatingChatHistory=false;
        floatingChatOpen=['dock','float'].includes(data.mode);
        if(floatingChatOpen) floatingChatMode=data.mode;
        if(data.mode==='full') view='chat';
      }
      render();
    });
    refresh();
  }
} else {
  main.innerHTML='<div class="workspace"><h1>Minion hub</h1><p class="detail-text">Запустите MinionHub.exe, чтобы открыть рабочие офисы.</p></div>';
}
