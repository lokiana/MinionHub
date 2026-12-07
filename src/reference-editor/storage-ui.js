// Native library settings and the fixed command surface used by the local AI bridge.
let refdiPointerBusy=false;
workspace.addEventListener('pointerdown',()=>{refdiPointerBusy=true;},true);window.addEventListener('pointerup',()=>{refdiPointerBusy=false;},true);window.addEventListener('pointercancel',()=>{refdiPointerBusy=false;},true);window.addEventListener('blur',()=>{refdiPointerBusy=false;});
const nativeStorage=!!window.refdi?.bootstrap?.enabled;
const legacyImport = document.createElement('button');
legacyImport.className = 'btn libraryOpen';
legacyImport.textContent = 'Импорт из RefDi';
legacyImport.onclick = async () => {
  try {
    const imported = new Set(data.projects.map(board => board.id));
    const boards = (await window.refdi.listLegacy()).filter(board => !imported.has(board.id));
    if (!boards.length) { toast('Новых досок для импорта нет'); return; }
    const dialog = document.createElement('dialog');
    dialog.className = 'refdiSettings';
    const title = document.createElement('h3');
    title.textContent = 'Импорт доски в текущий проект';
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Доска RefDi');
    for (const board of boards) select.add(new Option(board.name, board.id));
    const actions = document.createElement('div');
    actions.className = 'dialogActions';
    const cancel = document.createElement('button');
    cancel.className = 'btn';
    cancel.textContent = 'Отмена';
    cancel.onclick = () => dialog.close();
    const confirm = document.createElement('button');
    confirm.className = 'btn primary';
    confirm.textContent = 'Импортировать';
    confirm.onclick = async () => {
      confirm.disabled = true;
      try {
        const id = await window.refdi.importLegacy(select.value);
        dialog.close();
        window.refdiRefreshLibrary();
        openProject(id);
        focusLayersOnBoard(null);
      } catch (error) { toast(error.message); confirm.disabled = false; }
    };
    actions.append(cancel, confirm);
    dialog.append(title, select, actions);
    document.body.append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.showModal();
  } catch (error) { toast(error.message); }
};
$('.libraryHeader').append(legacyImport);
window.refdiPrepareClose=async()=>{finishPainting();finishEditing();finishTransform(true);flushHistory();persist();await window.refdi.flushLibrary();};
// Rebase this window's unsent and unacknowledged edits onto the authoritative library.
let libraryRefreshTimer;
function scheduleLibraryRefresh() {
  clearTimeout(libraryRefreshTimer);
  libraryRefreshTimer = setTimeout(refreshSharedLibrary, 25);
}
function refreshSharedLibrary() {
  libraryRefreshTimer = null;
  if (refdiPointerBusy || paintSession || editing || transformSession ||
      document.querySelector('.layerRename,.compactInputColor,dialog[open],.inspector input:focus,.editorOptions input:focus')) {
    scheduleLibraryRefresh();
    return;
  }

  const before = refdiSync.snapshot(data);
  const draft = refdiSync.diff(submittedLibrary, before);
  let next = refdiSync.copy(sharedLibrary);
  for (const change of pendingLibraryEdits.values()) next = refdiSync.apply(next, change);
  submittedLibrary = next;
  const merged = refdiSync.apply(refdiSync.copy(next), draft);
  if (!merged) return;
  const update = refdiSync.diff(before, merged);
  if (!update) return;

  flushHistory();
  const oldProjects = new Map(before.projects.map(project => [project.id, project]));
  refdiSync.apply(data, update);
  for (const project of data.projects) {
    const old = oldProjects.get(project.id);
    if (!old || !refdiSync.diff(old, project)) continue;
    // An undo in this window should retain edits made in the other window.
    const latest = submittedLibrary.projects.find(entry => entry.id === project.id);
    const external = latest && refdiSync.diff(old, latest);
    const history = projectHistory.get(project.id);
    if (external && history) {
      for (const entry of history.entries) {
        const state = refdiSync.apply(unpackProject(entry.state), external);
        entry.state = snapshotProject(state);
      }
    }
    signatures.set(project.id, JSON.stringify([project.name, project.bg, project.customBackground, project.gridColor, project.gridTransparency, project.items]));
  }
  for (const id of oldProjects.keys()) {
    if (data.projects.some(project => project.id === id)) continue;
    projectHistory.delete(id);
    activePaint.delete(id);
    viewPositions.delete(id);
    signatures.delete(id);
  }
  tabIds = tabIds.filter(id => data.projects.some(project => project.id === id));
  if (!data.projects.some(project => project.id === data.active)) {
    data.active = data.projects[0]?.id || null;
    chosen.clear();
    selected = null;
    showHome();
    return;
  }
  if (home) {
    renderTabs();
    renderLibrary();
  } else if (refdiSync.diff(oldProjects.get(data.active), current())) {
    chosen = new Set([...chosen].filter(byId));
    if (!byId(selected)) selected = null;
    propertySelection = '';
    render();
  } else {
    renderTabs();
  }
}
if (nativeStorage) {
  window.refdi.onLibraryUpdate(update => {
    if (update.generation !== libraryGeneration) return;
    sharedLibrary = refdiSync.apply(sharedLibrary, update.change);
    if (update.sequence !== undefined) pendingLibraryEdits.delete(update.sequence);
    scheduleLibraryRefresh();
  });

}
if(nativeStorage){if(window.refdi.bootstrap.error)toast(window.refdi.bootstrap.error);else{persist();window.refdi.flushLibrary().catch(e=>toast(e.message));}}

window.refdiRefreshLibrary=()=>{if(libraryRefreshTimer){clearTimeout(libraryRefreshTimer);refreshSharedLibrary();}};
window.referenceSelection=async()=>{
  if(home) return null;
  const layers=selectedLayers();
  if(!layers.length) return {projectId:data.active,layers:[]};
  const snapshot=layers.every(layer=>layer.type==='image')?null:await bridgePreview(current(),layers.map(layer=>layer.id),2048);
  return {projectId:data.active,layers:layers.map(({id,type,name})=>({id,type,name})),snapshot};
};
const minionFit = document.createElement('button');
minionFit.type = 'button';
minionFit.className = 'minion-editor-fit';
minionFit.textContent = 'Вписать';
minionFit.title = 'Вписать все слои в холст';
minionFit.onclick = () => focusLayersOnBoard(null);
$('#zoomOut').after(minionFit);

if(nativeStorage && data.active)window.addEventListener('DOMContentLoaded',()=>openProject(data.active),{once:true});
