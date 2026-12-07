const refdiViews = new Map();
let refdiHostSignature = '';
let refdiHostFrame;
let refdiHostObserver;

window.addEventListener('keydown', event => {
  if (view !== 'references' || !(event.ctrlKey || event.metaKey) || event.altKey ||
      event.code !== 'KeyV' || event.defaultPrevented ||
      event.target?.closest?.('input,textarea,select,[contenteditable],.quick-chat-floating,dialog') ||
      document.querySelector('dialog[open]')) return;
  const office = selectedOffice();
  if (!office || !refdiView(office).ready) return;
  event.preventDefault();
  invoke('refdi.paste', {officeId:office.id}).catch(showImageDropError);
});

function refdiView(office) {
  if (!refdiViews.has(office.id)) refdiViews.set(office.id, {});
  return refdiViews.get(office.id);
}

function renderReferences(office) {
  const pane = refdiView(office);
  const targets = office.tasks;
  return `<section class="refdi-pane" aria-label="Редактор досок проекта">
    ${pane.selection ? `<form class="refdi-attach" data-refdi-form="attach">
      <span class="refdi-attachment-name" title="${esc(pane.selection.name)}">${esc(pane.selection.name)}</span>
      <select aria-label="Карточка" name="taskId" required><option value="">Выберите карточку</option>
        ${targets.map(task => `<option value="${esc(task.id)}">${esc(cardLabel(task))}</option>`).join('')}
      </select>${submitButton('Приложить')}${button('Отмена','refdi-cancel-attach','','small')}
    </form>` : ''}
    <div class="refdi-host" aria-label="Холст референсов">
      ${pane.error ? `<div class="refdi-empty" role="status">${icon('image')}
        <strong>Редактор досок недоступен</strong>
        <p class="subtle">${esc(pane.error)}</p>
        ${button('Открыть здесь','refdi-embed-here','reload','small primary')}
      </div>` : pane.ready ? '' : '<div class="refdi-empty" role="status">Открываем доски проекта…</div>'}
    </div>
  </section>`;
}

function syncRefdiHost() {
  if (refdiHostFrame) return;
  refdiHostFrame = requestAnimationFrame(() => {
    refdiHostFrame = null;
    const office = selectedOffice();
    const host = $('.refdi-host',main);
    const pane = office && refdiView(office);
    let data = {};
    if (view === 'references' && host && pane && !pane.error) {
      const rect = host.getBoundingClientRect();
      let x = Math.max(0, Math.round(rect.left));
      const y = Math.max($('.topbar',main)?.getBoundingClientRect().bottom || 0, Math.round(rect.top));
      const panel = $('.quick-chat-floating',main)?.getBoundingClientRect();
      let right=Math.min(innerWidth,rect.right);
      if(panel && panel.left<right && panel.right>x) {
        if(panel.left-x >= right-panel.right) right=panel.left;
        else x=Math.ceil(panel.right);
      }
      const width = Math.max(0, Math.floor(right-x));
      const height = Math.max(0, Math.floor(Math.min(innerHeight,rect.bottom)-y));
      data = { officeId: office.id, canAttach: true, visible: !document.querySelector('dialog[open]') && width > 0 && height > 0,
        bounds: { x, y, width, height } };
    }
    const signature = JSON.stringify([data, data.officeId && state.theme]);
    if (refdiHostSignature === signature || (!refdiHostSignature && !data.officeId)) return;
    refdiHostSignature = signature;
    invoke('refdi.embed',data).then(() => {
      if (data.officeId && refdiHostSignature === signature && !pane.ready) {
        pane.ready = true;
        if (view === 'references' && selectedOffice()?.id === data.officeId) render();
      }
    }).catch(error => {
      if (!data.officeId || refdiHostSignature !== signature) return;
      pane.error = shortError(error);
      pane.ready = false;
      if (view === 'references' && selectedOffice()?.id === data.officeId) render();
    });
  });
}

function observeRefdiHost() {
  refdiHostObserver?.disconnect();
  const host = $('.refdi-host',main);
  if (host) {
    refdiHostObserver = new ResizeObserver(syncRefdiHost);
    refdiHostObserver.observe(host);
  }
  syncRefdiHost();
}

function notifyDetachedRefdi(officeId) {
  const office = selectedOffice();
  if (office?.id === officeId && view === 'references') {
    Object.assign(refdiView(office),{error:'Связь с редактором прервалась.',ready:false});
    render();
  }
}

async function refdiAction(action, node, office) {
  const common = { officeId: office.id };
  const pane = refdiView(office);
  if (action === 'add-images') {
    node.disabled = true;
    try { await invoke('refdi.addImages', common); }
    finally { node.disabled = false; }
    return;
  }
  if (action === 'embed-here') {
    Object.assign(pane,{error:'',ready:false});
    refdiHostSignature = '';
    render();
    return;
  }
  if (action === 'home' || action === 'create') return invoke('refdi.' + action, common);
  if (action === 'pick-layer' || action === 'new-card') {
    const files=await invoke('refdi.stageSelection',common);
    if(action==='new-card') {
      showDialog({type:'task-new'});
      addPickedFiles(files);
      return;
    }
    pane.selection = {files,name:'Выделено файлов: '+files.length};
    render();
    $('[data-refdi-form="attach"] select',main)?.focus({preventScroll:true});
    return;
  }
  if (action === 'cancel-attach') {
    pane.selection = null;
    render();
    return;
  }
  if (action === 'export') {
    if (node.disabled) return;
    node.disabled = true;
    try {
      const { active, boards } = await invoke('refdi.boards', common);
      if (!boards.length) {
        message('Изображение не отправлено: в этом проекте пока нет досок. Создайте доску на вкладке «Референсы» и повторите отправку.', true);
        return;
      }
      const projectId = boards.length === 1 ? boards[0].id : await pickReferenceBoard(boards, active);
      if (!projectId) return;
      await invoke('refdi.export', { ...common, projectId, taskId: node.dataset.task, fileId: node.dataset.id });
      message('Изображение добавлено на доску');
    } finally {
      node.disabled = false;
    }
  }
}

function pickReferenceBoard(boards, active) {
  return new Promise(resolve => {
    const picker = document.createElement('dialog');
    picker.className = 'refdi-board-picker';
    picker.innerHTML = `<form method="dialog"><h2>Добавить на доску</h2>
      <select aria-label="Доска проекта">${boards.map(board => `<option value="${esc(board.id)}" ${board.id===active?'selected':''}>${esc(board.name)}</option>`).join('')}</select>
      <div class="refdi-picker-actions"><button value="cancel">Отмена</button><button class="primary" value="add">Добавить</button></div></form>`;
    picker.addEventListener('close', () => {
      resolve(picker.returnValue === 'add' ? $('select',picker).value : null);
      picker.remove();
    }, { once: true });
    document.body.append(picker);
    picker.showModal();
  });
}

async function submitRefdi(form) {
  const office = selectedOffice();
  if (!office) return;
  const pane = refdiView(office);
  const submit = $('button[type="submit"]',form);
  if (!pane.selection || submit.disabled) return;
  submit.disabled = true;
  try {
    await invoke('task.attach',{officeId:office.id,taskId:form.elements.taskId.value,droppedPaths:pane.selection.files.map(file=>file.path)});
    pane.selection = null;
    message('Референс приложен к карточке');
    await refresh();
  } finally {
    submit.disabled = false;
  }
}
