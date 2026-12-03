// One group is either a row in the right dock or a floating box on the canvas.
const inspectorLayoutKey = 'minion-reference-inspector';
const panelLabels = { history: 'История', layers: 'Слои' };
const panelIds = Object.keys(panelLabels);
const panelWeights = { properties: 18, history: 14, palette: 33, layers: 35 };
const validBounds = bounds => bounds && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(bounds[key]));
const makeGroup = (id, weight = panelWeights[id], bounds = null) => ({
  tabs: [id], active: id, weight, bounds
});
const defaults = () => panelIds.map(id => makeGroup(id));

function readInspectorLayout() {
  try {
    const saved = JSON.parse(localStorage.getItem(inspectorLayoutKey));
    if (Array.isArray(saved?.groups)) {
      const used = new Set();
      const groups = [];
      for (const group of saved.groups) {
        if (!Array.isArray(group?.tabs) || !Number.isFinite(group.weight)) continue;
        const tabs = [];
        for (const id of group.tabs) {
          if (!panelIds.includes(id) || used.has(id)) continue;
          tabs.push(id);
          used.add(id);
        }
        if (tabs.length) groups.push({ tabs, active: tabs.includes(group.active) ? group.active : tabs[0],
          size: Number.isFinite(group.size?.height) && Number.isFinite(group.size?.width) ? group.size : null,
          weight: clamp(group.weight, 0, 1000), bounds: validBounds(group.bounds) ? group.bounds : null });
      }
      return [...groups, ...panelIds.filter(id => !used.has(id)).map(id => makeGroup(id))];
    }
    const old = JSON.parse(localStorage.getItem('minion-reference-dock-layout'));
    const order = saved?.order || (old?.layersFirst ? ['layers', ...panelIds.slice(0, -1)] : panelIds);
    return [...new Set([...order.filter(id => panelIds.includes(id)), ...panelIds])].map(id =>
      makeGroup(id, Number.isFinite(saved?.weights?.[id]) ? saved.weights[id] : panelWeights[id],
        validBounds(saved?.floating?.[id]) ? saved.floating[id] : null));
  } catch { return defaults(); }
}
let inspectorGroups = readInspectorLayout();
function saveInspectorLayout() {
  try { localStorage.setItem(inspectorLayoutKey, JSON.stringify({ groups: inspectorGroups })); } catch {}
}

const panelBodies = { properties: $('#propertyBody'), history: $('#historyBody'), palette: paletteBody };
const layersBody = document.createElement('div');
layersBody.className = 'referenceLayersBody';
for (const node of [...rightDock.children]) {
  if (node !== detailPanel && node !== dockDivider) layersBody.append(node);
}
layersBody.querySelector('.inspectTitle').remove();
panelBodies.layers = layersBody;
const panels = new Map(panelIds.map(id => {
  const panel = document.createElement('section');
  panel.className = 'referencePanel';
  panel.id = 'reference-panel-' + id;
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-label', panelLabels[id]);
  panel.append(panelBodies[id]);
  return [id, panel];
}));
// Keep the backing property controls available to the floating toolbars.
detailPanel.hidden=true;
detailPanel.style.display='none';
document.body.append(detailPanel);

icons.dockGrip = '<path d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01" stroke-width="3"/>';
icons.panelCommands = '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>';
const panelIcons = { properties: 'panelProperties', history: 'clock', palette: 'eyedropper', layers: 'panelLayers' };
icons.panelProperties = '<path d="M4 7h16M4 12h16M4 17h16M8 5v4m8 1v4m-6 1v4"/>';
icons.panelLayers = '<path d="m3 9 9-5 9 5-9 5zm0 4 9 5 9-5m-18 4 9 5 9-5"/>';
const panelRail = document.createElement('nav');
panelRail.className = 'referencePanelRail';
panelRail.setAttribute('aria-label', 'Панели редактора');
const collapseKey = 'minion-reference-dock-collapsed';
const collapseDock = uiButton('Свернуть панели', 'chevron', () => setDockCollapsed(!rightDock.classList.contains('referenceDockCollapsed')));
collapseDock.className = 'referenceDockCollapse';
panelRail.append(collapseDock);
function setDockCollapsed(collapsed) {
  delete rightDock.dataset.peek;
  rightDock.classList.toggle('referenceDockCollapsed', collapsed);
  collapseDock.title = collapsed ? 'Развернуть панели' : 'Свернуть панели';
  collapseDock.setAttribute('aria-label', collapseDock.title);
  collapseDock.setAttribute('aria-expanded', String(!collapsed));
  try { localStorage.setItem(collapseKey, String(collapsed)); } catch {}
}
try { setDockCollapsed(localStorage.getItem(collapseKey) === 'true'); } catch {}
for (const id of panelIds) {
  const button = uiButton('Развернуть «' + panelLabels[id] + '»', panelIcons[id], () => {
    const group = inspectorGroups.find(entry => entry.tabs.includes(id));
    if (group.bounds) { activate(group, id); return; }
    if (rightDock.dataset.peek === id) { delete rightDock.dataset.peek; return; }
    activate(group, id);
    setDockCollapsed(true);
    rightDock.dataset.peek = id;
    dockStack.style.setProperty('--peek-height',(group.size?.height ?? (id==='layers'?330:190))+'px');
  });
  button.dataset.panelShortcut = id;
  panelRail.append(button);
}
const dockStack = document.createElement('div');
dockStack.className = 'referenceDockStack';
rightDock.append(panelRail, dockStack);

const groupViews = new Map();
const dockedGroups = () => inspectorGroups.filter(group => !group.bounds);
let floatingLevel = 8;

function activate(group, id) {
  group.active = id;
  const view = groupViews.get(group);
  for (const [panelId, button] of view.tabs) {
    const active = id === panelId;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
    panels.get(panelId).hidden = !active;
  }
  if (group.bounds) view.element.style.zIndex = ++floatingLevel;
  else { setDockCollapsed(false); toggleLayers(true); }
  saveInspectorLayout();
}
window.revealReferencePanel = id => {
  const group = inspectorGroups.find(entry => entry.tabs.includes(id));
  if (group) activate(group, id);
};

function removeTab(group, id) {
  group.tabs.splice(group.tabs.indexOf(id), 1);
  if (group.active === id) group.active = group.tabs[0];
  if (!group.tabs.length) inspectorGroups.splice(inspectorGroups.indexOf(group), 1);
}

function merge(group, id, target, before) {
  if (group === target && !id) return;
  const moved = id ? [id] : [...group.tabs];
  if (moved.includes(before)) return;
  for (const panelId of moved) removeTab(group, panelId);
  const index = target.tabs.indexOf(before);
  target.tabs.splice(index < 0 ? target.tabs.length : index, 0, ...moved);
  target.active = moved[0];
  commitInspectorLayout();
}

function moveGroup(group, id, target, after, bounds = null) {
  if (group === target && (!id || group.tabs.length === 1)) return;
  const oneTab = id && group.tabs.length > 1;
  const moving = oneTab ? makeGroup(id) : group;
  const size = bounds || group.bounds || floatingBounds(group);
  moving.size = {width:size.width, height:size.height};
  if (oneTab) removeTab(group, id);
  else inspectorGroups.splice(inspectorGroups.indexOf(group), 1);
  moving.bounds = bounds;
  const index = target ? inspectorGroups.indexOf(target) + (after ? 1 : 0) : inspectorGroups.length;
  inspectorGroups.splice(index, 0, moving);
  if (!moving.bounds) { setDockCollapsed(false); toggleLayers(true); setDockWidth(Math.max(...dockedGroups().map(g => g.size?.width || size.width)), true); }
  commitInspectorLayout();
}

function commitInspectorLayout() {
  arrangeInspector();
  saveInspectorLayout();
}

function floatingBounds(group, position) {
  const rect = groupViews.get(group).element.getBoundingClientRect();
  return { x: position?.x ?? rect.left - 38, y: position?.y ?? rect.top,
    width: group.bounds?.width ?? (rect.width || 235), height: group.bounds?.height ?? (rect.height || 220) };
}

function groupMenu(anchor, group, id = group.active) {
  const entries = [
    ...['left', 'right'].map(edge => [edge === 'left' ? 'Прикрепить слева' : 'Прикрепить справа',
      () => moveGroup(group, null, null, false, { ...floatingBounds(group), edge })]),
    group.bounds ? ['Вернуть в боковую колонку', () => moveGroup(group, null)] :
      ['Вынести блок на холст', () => moveGroup(group, null, null, false, floatingBounds(group))]
  ];
  if (group.tabs.length > 1) {
    entries.push(['Отделить «' + panelLabels[id] + '»', () => group.bounds
      ? moveGroup(group, id, null, false, floatingBounds(group, { x: group.bounds.x + 25, y: group.bounds.y + 25 }))
      : moveGroup(group, id, group, true)]);
  }
  for (const target of inspectorGroups) {
    if (target === group) continue;
    entries.push(['Объединить с «' + panelLabels[target.active] + '»', () => merge(group, id, target)]);
  }
  showAppMenu(anchor, entries);
}

function groupHeights(groups) {
  const available = Math.max(0, dockStack.clientHeight - 5 * Math.max(0, groups.length - 1));
  const preferred = groups.map(group => Math.max(100, group.size?.height ?? (group.tabs.includes('layers') ? 330 : 190)));
  const sum = preferred.reduce((a,b) => a+b, 0);
  const factor = sum ? Math.min(1, available / sum) : 1;
  const heights = preferred.map(value => value * factor);
  return { heights, minimums: heights.map(h => Math.min(100,h)) };
}

function updateInspectorHeights() {
  const groups = dockedGroups();
  const { heights, minimums } = groupHeights(groups);
  dockStack.style.gridTemplateRows = heights.map((height, index) => (index ? '5px ' : '') + height + 'px').join(' ');
  dockStack.querySelectorAll('.dockSplit').forEach((divider, index) => {
    divider.setAttribute('aria-valuemin', Math.round(minimums[index]));
    divider.setAttribute('aria-valuemax', Math.round(heights[index] + heights[index + 1] - minimums[index + 1]));
    divider.setAttribute('aria-valuenow', Math.round(heights[index]));
  });
}

function createDockSplit(groups, index) {
  const divider = document.createElement('div');
  divider.className = 'dockSplit';
  divider.tabIndex = 0;
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-orientation', 'horizontal');
  divider.setAttribute('aria-label', 'Высота блока «' + panelLabels[groups[index].active] + '»');
  function resize(top, metrics) {
    if (!metrics.heights[index]) return;
    const pair = metrics.heights[index] + metrics.heights[index + 1];
    const [upper, lower] = metrics.minimums.slice(index, index + 2);
    const bounded = clamp(top, upper, pair - lower);
    [bounded, pair-bounded].forEach((height,i) => {
      const group = groups[index+i];
      group.size = {width:groupViews.get(group).element.offsetWidth, height};
    });
    updateInspectorHeights();
  }
  divider.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const metrics = groupHeights(groups);
    const previous = groups.slice(index, index + 2).map(group => group.size);
    rightDock.classList.add('resizingDock');
    trackInspectorPointer(divider, event,
      pointer => resize(metrics.heights[index] + pointer.clientY - event.clientY, metrics),
      committed => {
        rightDock.classList.remove('resizingDock');
        if (committed) saveInspectorLayout();
        else {
          [groups[index].size, groups[index + 1].size] = previous;
          updateInspectorHeights();
        }
      });
  };
  divider.onkeydown = event => {
    const metrics = groupHeights(groups);
    const top = metrics.heights[index];
    const step = event.shiftKey ? 40 : 12;
    const targets = { ArrowUp: top - step, ArrowDown: top + step, Home: 0, End: dockStack.clientHeight };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    resize(targets[event.key], metrics);
    saveInspectorLayout();
  };
  return divider;
}

function trackInspectorPointer(element, start, move, finish) {
  const listener = new AbortController();
  const options = { signal: listener.signal, capture: true };
  element.setPointerCapture(start.pointerId);
  window.addEventListener('pointermove', event => {
    if (event.pointerId === start.pointerId) move(event);
  }, options);
  window.addEventListener('pointerup', event => {
    if (event.pointerId !== start.pointerId) return;
    listener.abort();
    move(event);
    finish(true, event);
  }, options);
  const cancel = () => { listener.abort(); finish(false); };
  element.addEventListener('lostpointercapture', cancel, options);
  window.addEventListener('pointercancel', cancel, options);
  window.addEventListener('blur', cancel, options);
}

const panelCanvas = document.querySelector(".workspace");

function placeFloatingPanel(element, bounds) {
  const canvas = panelCanvas.getBoundingClientRect();
  if (canvas.width < 16 || canvas.height < 16) return;
  const width = Math.min(Math.max(bounds.width, 210), canvas.width - 16);
  const height = Math.min(Math.max(bounds.height, 100), canvas.height - 16);
  const left = canvas.left + 8;
  const right = canvas.right - width - 8;
  element.style.width = width + 'px';
  element.style.height = height + 'px';
  element.style.left = (bounds.edge === 'left' ? canvas.left : bounds.edge === 'right' ? canvas.right - width : clamp(bounds.x, left, right)) + 'px';
  element.style.top = clamp(bounds.y, canvas.top + 8, canvas.bottom - height - 8) + 'px';
  element.style.right = bounds.edge === 'right' ? (innerWidth - canvas.right) + 'px' : 'auto';
  if (bounds.edge === 'right') element.style.left = 'auto';
  element.dataset.edge = bounds.edge || '';
}

function resizeFloatingPanel(event, group, handle) {
  if (event.button !== 0 || !event.isPrimary) return;
  event.preventDefault();
  const { element } = groupViews.get(group);
  const rect = element.getBoundingClientRect();
  trackInspectorPointer(handle, event, pointer => placeFloatingPanel(element, {
    edge: group.bounds.edge, x: rect.left, y: rect.top,
    width: rect.width + (group.bounds.edge === 'right' ? -1 : 1) * (pointer.clientX - event.clientX),
    height: clamp(rect.height + pointer.clientY - event.clientY, 100, Math.max(100, innerHeight - rect.top - 8))
  }), committed => {
    if (!committed) { placeFloatingPanel(element, group.bounds); return; }
    const bounds = element.getBoundingClientRect();
    Object.assign(group.bounds, { x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height });
    saveInspectorLayout();
  });
}

function dropZone(pointer, source, id) {
  for (const element of document.elementsFromPoint(pointer.clientX, pointer.clientY)) {
    const box = element.closest('.referencePanelGroup');
    if (!box) continue;
    const target = inspectorGroups.find(group => groupViews.get(group)?.element === box);
    if (!target || (target === source && (!id || source.tabs.length === 1))) continue;
    const header = box.querySelector('.referencePanelHeader');
    if (pointer.clientY <= header.getBoundingClientRect().bottom) {
      const tab = [...header.querySelectorAll('[data-panel-tab]')].find(button => {
        const bounds = button.getBoundingClientRect();
        return pointer.clientX < bounds.left + bounds.width / 2;
      });
      return { target, mode: 'tabs', before: tab?.dataset.panelTab };
    }
    if (!target.bounds && (target !== source || id)) {
      const bounds = box.getBoundingClientRect();
      return { target, mode: pointer.clientY > bounds.top + bounds.height / 2 ? 'after' : 'before' };
    }
  }
  return null;
}

function dragPanel(event, group, id, handle) {
  if (event.button !== 0 || !event.isPrimary) return;
  const { element } = groupViews.get(group);
  const rect = element.getBoundingClientRect();
  event.preventDefault();
  event.stopPropagation();
  window.getSelection()?.removeAllRanges();
  document.body.classList.add('movingInspectorPanel');
  const wholeGroup = !id || group.tabs.length === 1;
  let preview;
  let dragged = false;
  let edge;
  let drop;
  const markDrop = zone => {
    if (drop) delete groupViews.get(drop.target).element.dataset.drop;
    drop = zone;
    if (drop) groupViews.get(drop.target).element.dataset.drop = drop.mode;
  };
  trackInspectorPointer(handle, event, pointer => {
    if (!dragged && Math.hypot(pointer.clientX - event.clientX, pointer.clientY - event.clientY) < 5) return;
    dragged = true;
    const canvas = panelCanvas.getBoundingClientRect();
    const x = rect.left + pointer.clientX - event.clientX;
    const overCanvas = pointer.clientY >= canvas.top && pointer.clientY <= canvas.bottom &&
      pointer.clientX >= canvas.left && pointer.clientX <= canvas.right;
    const zone = dropZone(pointer, group, id);
    edge = null;
    if (overCanvas) {
      if (pointer.clientX - canvas.left <= 22) edge = 'left';
      else if (canvas.right - pointer.clientX <= 22) edge = 'right';
      else if (!zone && Math.abs(x - canvas.left - 8) <= 14) edge = 'left';
      else if (!zone && Math.abs(x + rect.width - canvas.right + 8) <= 14) edge = 'right';
    }
    if (!group.bounds || !wholeGroup) {
      if (!preview) {
        preview = document.createElement('div');
        preview.className = 'referenceDragPreview';
        preview.textContent = id ? panelLabels[id] : group.tabs.map(tab => panelLabels[tab]).join(' · ');
        document.body.append(preview);
      }
      placeFloatingPanel(preview, { ...floatingBounds(group), x, y: rect.top + pointer.clientY - event.clientY, edge });
    }
    panelCanvas.dataset.panelSnap = edge || '';
    markDrop(edge ? null : zone);
    if (group.bounds && wholeGroup) placeFloatingPanel(element, {
      ...group.bounds, edge, x: rect.left + pointer.clientX - event.clientX, y: rect.top + pointer.clientY - event.clientY
    });
  }, (committed, pointer) => {
    preview?.remove();
    document.body.classList.remove('movingInspectorPanel');
    delete panelCanvas.dataset.panelSnap;
    const zone = drop;
    markDrop(null);
    if (!dragged) return;
    // Suppress the click Chromium may generate after releasing pointer capture.
    const suppress = click => { click.preventDefault(); click.stopImmediatePropagation(); };
    element.addEventListener('click', suppress, { capture: true, once: true });
    setTimeout(() => element.removeEventListener('click', suppress, true), 0);
    if (!committed) {
      if (group.bounds && wholeGroup) placeFloatingPanel(element, group.bounds);
      return;
    }
    if (zone?.mode === 'tabs') {
      merge(group, id, zone.target, zone.before);
    } else if (zone) {
      moveGroup(group, id, zone.target, zone.mode === 'after');
    } else if (group.bounds && wholeGroup) {
      const final = element.getBoundingClientRect();
      const previousEdge = group.bounds.edge;
      Object.assign(group.bounds, { x: final.left, y: final.top, edge });
      if (previousEdge !== edge) { delete group.bounds.collapsed; arrangeInspector(); }
      saveInspectorLayout();
    } else if (edge || !element.contains(document.elementFromPoint(pointer.clientX, pointer.clientY))) {
      moveGroup(group, id, null, false, { ...floatingBounds(group, {
        x: pointer.clientX - (event.clientX - rect.left), y: pointer.clientY - (event.clientY - rect.top)
      }), edge });
    }
  });
}

function addEdgePanelRail(group, element, header) {
  const rail = document.createElement('nav');
  rail.className = 'edgePanelRail';
  const side = group.bounds.edge === 'left' ? 'слева' : 'справа';
  rail.setAttribute('aria-label', 'Панели ' + side);
  const toggle = uiButton('Свернуть панели ' + side, 'chevron', () => {
    group.bounds.collapsed = !group.bounds.collapsed;
    delete element.dataset.peek;
    refresh();
    saveInspectorLayout();
  });
  function refresh() {
    const collapsed = Boolean(group.bounds.collapsed);
    element.classList.toggle('edgeCollapsed', collapsed);
    toggle.title = collapsed ? 'Развернуть панели ' + side : 'Свернуть панели ' + side;
    toggle.setAttribute('aria-label', toggle.title);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    if (collapsed) rail.prepend(toggle);
    else if (group.bounds.edge === 'right') header.append(toggle);
    else header.prepend(toggle);
  }
  for (const id of group.tabs) {
    const shortcut = uiButton(panelLabels[id], panelIcons[id], () => {
      if (element.dataset.peek === id) delete element.dataset.peek;
      else { activate(group, id); element.dataset.peek = id; }
    });
    shortcut.dataset.panelShortcut = id;
    rail.append(shortcut);
  }
  element.prepend(rail);
  refresh();
}

function createGroupView(group) {
  const element = document.createElement('section');
  element.className = 'referencePanelGroup';
  element.dataset.tabs = group.tabs.join(' ');
  element.classList.toggle('referencePanelFloating', Boolean(group.bounds));
  const header = document.createElement('div');
  header.className = 'referencePanelHeader';
  header.title = 'Потяните за свободное место, чтобы переместить блок';
  header.onpointerdown = event => {
    if (!event.target.closest('button')) dragPanel(event, group, null, header);
  };
  const tabList = document.createElement('div');
  tabList.className = 'referencePanelTabs';
  tabList.setAttribute('role', 'tablist');
  const buttons = new Map();
  for (const id of group.tabs) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.textContent = panelLabels[id];
    tab.title = 'Перетащить «' + panelLabels[id] + '»';
    tab.dataset.panelTab = id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panels.get(id).id);
    tab.setAttribute('aria-selected', String(id === group.active));
    tab.tabIndex = id === group.active ? 0 : -1;
    tab.onclick = () => showInspectorPanel(id);
    tab.onpointerdown = event => dragPanel(event, group, event.altKey ? null : id, tab);
    tab.oncontextmenu = event => { event.preventDefault(); groupMenu(tab, group, id); };
    tab.onkeydown = event => {
      const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!offset) return;
      event.preventDefault();
      const index = (group.tabs.indexOf(id) + offset + group.tabs.length) % group.tabs.length;
      showInspectorPanel(group.tabs[index]);
      buttons.get(group.tabs[index]).focus();
    };
    tabList.append(tab);
    buttons.set(id, tab);
    panels.get(id).hidden = id !== group.active;
  }
  const commands = uiButton('Действия с блоком', 'panelCommands', () => groupMenu(commands, group));
  header.append(tabList, commands);
  element.append(header, ...group.tabs.map(id => panels.get(id)));
  if (['left','right'].includes(group.bounds?.edge)) addEdgePanelRail(group, element, header);
  {
    const resize = document.createElement('div');
    resize.className = 'referencePanelResize';
    resize.title = 'Потянуть для изменения размера';
    resize.onpointerdown = event => {
      if (group.bounds) return resizeFloatingPanel(event, group, resize);
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const previous = group.size;
      const previousWidth = storedDockWidth;
      trackInspectorPointer(resize,event,pointer => {
        group.size = {width:clamp(rect.width + event.clientX - pointer.clientX,minDockWidth,maxDockWidth()),
          height:clamp(rect.height + pointer.clientY - event.clientY,100,Math.max(100,dockStack.clientHeight))};
        element.style.width = group.size.width+'px';
        setDockWidth(Math.max(...dockedGroups().map(g=>g.size?.width || group.size.width)));
        updateInspectorHeights();
      }, committed => {
        if (committed) { setDockWidth(rightDock.offsetWidth,true); saveInspectorLayout(); }
        else { group.size=previous; setDockWidth(previousWidth); arrangeInspector(); }
      });
    };
    element.append(resize);
    if (group.bounds) element.addEventListener('pointerdown', () => { element.style.zIndex = ++floatingLevel; }, true);
    else if (group.size) element.style.width = group.size.width+'px';
  }
  groupViews.set(group, { element, tabs: buttons });
  return element;
}

function arrangeInspector() {
  delete rightDock.dataset.peek;
  for (const { element } of groupViews.values()) element.remove();
  groupViews.clear();
  dockStack.replaceChildren();
  const docked = dockedGroups();
  for (const button of panelRail.querySelectorAll('[data-panel-shortcut]')) {
    button.hidden = !docked.some(group => group.tabs.includes(button.dataset.panelShortcut));
  }
  rightDock.classList.toggle('referenceDockEmpty', !docked.length);
  docked.forEach((group, index) => {
    if (index) dockStack.append(createDockSplit(docked, index - 1));
    dockStack.append(createGroupView(group));
  });
  for (const group of inspectorGroups.filter(entry => entry.bounds)) {
    const element = createGroupView(group);
    document.body.append(element);
    element.style.zIndex = ++floatingLevel;
    placeFloatingPanel(element, group.bounds);
  }
  updateInspectorHeights();
}
new ResizeObserver(() => {
  for (const group of inspectorGroups) {
    if (group.bounds) placeFloatingPanel(groupViews.get(group).element, group.bounds);
  }
}).observe(panelCanvas);
new ResizeObserver(updateInspectorHeights).observe(dockStack);

const windowsBeforeLayout = menuEntries['Окно'];
menuEntries['Окно'] = () => [...windowsBeforeLayout().filter(([name])=>name!=='Свойства'&&name!=='Цвет'), ['Сбросить раскладку панелей', () => {
  inspectorGroups = defaults();
  setDockWidth(0, true);
  toggleLayers(true);
  commitInspectorLayout();
}]];
arrangeInspector();
