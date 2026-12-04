// Editing state, history and input live here so keyboard handlers cannot conflict.
data.formatVersion=2;
let brushWidth=3,eraserWidth=24,paintSession=null,restoringHistory=false,pendingHistory=null,pendingHistoryTimer;
let markerInk=false;
const activePaint=new Map(),projectHistory=new Map(),historyAssets=new Map(),assetKeys=new Map();
let assetSerial=0,propertySelection='';
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
function keyCode(e){if(e.code&&e.code!=='Unidentified')return e.code;const key=(e.key||'').toLowerCase();const ru={'я':'KeyZ','н':'KeyY','т':'KeyN','п':'KeyG','щ':'KeyO','ы':'KeyS','м':'KeyV','р':'KeyH','е':'KeyT','з':'KeyP','и':'KeyB','к':'KeyR','у':'KeyE','ш':'KeyI','с':'KeyC','о':'KeyJ'};if(ru[key])return ru[key];if(/^[a-z]$/.test(key))return 'Key'+key.toUpperCase();if(key===' '||key==='spacebar')return 'Space';return {arrowleft:'ArrowLeft',arrowright:'ArrowRight',arrowup:'ArrowUp',arrowdown:'ArrowDown',delete:'Delete',backspace:'Backspace',escape:'Escape',esc:'Escape'}[key]||e.key||'';}
function editable(e){return !!(e.target?.isContentEditable||e.target?.closest?.('input,textarea,select'));}
function selectedLayers(){const ids=chosen.size?[...chosen]:selected?[selected]:[];return ids.map(byId).filter(Boolean);}
function snapshotProject(p){const state={name:p.name,bg:p.bg,customBackground:!!p.customBackground,gridColor:p.gridColor??null,gridTransparency:p.gridTransparency??65,layerCounter:p.layerCounter||0,groupCounter:p.groupCounter||0,palette:[...(p.palette||[])],paletteFolders:structuredClone(p.paletteFolders||[]),items:structuredClone(p.items)};for(const it of state.items)if(it.type==='image'&&it.data){let key=assetKeys.get(it.data);if(!key){key='asset-'+(++assetSerial);assetKeys.set(it.data,key);historyAssets.set(key,it.data);}delete it.data;it._assetKey=key;}return JSON.stringify(state);}
function unpackProject(value){const state=JSON.parse(value);for(const it of state.items)if(it._assetKey){it.data=historyAssets.get(it._assetKey);delete it._assetKey;}return state;}
function inferAction(before,after){const a=JSON.parse(before),b=JSON.parse(after);if(a.bg!==b.bg)return 'Цвет фона';if(a.name!==b.name)return 'Название доски';if(a.items.length<b.items.length){const added=b.items.find(i=>!a.items.some(v=>v.id===i.id));return added?.type==='group'?'Новая папка':added?.type==='paint'?'Новый слой':added?.type==='text'?'Новый текст':added?.type==='image'?'Добавление картинки':'Новый прямоугольник';}if(a.items.length>b.items.length)return 'Удаление слоёв';for(const it of b.items){const old=a.items.find(v=>v.id===it.id);if(!old)continue;if((old.strokes?.length||0)!==(it.strokes?.length||0))return 'Штрих';if(old.opacity!==it.opacity)return 'Непрозрачность';if(old.hidden!==it.hidden)return 'Видимость слоя';if(old.locked!==it.locked)return 'Блокировка слоя';if(old.parent!==it.parent)return 'Группировка слоёв';if(old.text!==it.text)return 'Редактирование текста';if(old.color!==it.color)return 'Цвет слоя';if(old.name!==it.name)return 'Название слоя';if(old.x!==it.x||old.y!==it.y||JSON.stringify(old.points)!==JSON.stringify(it.points)||JSON.stringify(old.strokes)!==JSON.stringify(it.strokes))return 'Перемещение / рисование';if(old.w!==it.w||old.h!==it.h)return 'Размер слоя';if(old.size!==it.size||old.font!==it.font||old.bold!==it.bold)return 'Параметры текста';}return 'Порядок / свойства слоёв';}
function historyFor(id=current().id){let h=projectHistory.get(id);if(!h){const p=data.projects.find(v=>v.id===id);if(!p)return null;h={cursor:0,entries:[{label:'Открытие проекта',state:snapshotProject(p),selected:[],time:Date.now()}]};projectHistory.set(id,h);}return h;}
function commitSnapshot(id,state,label){const h=historyFor(id);if(!h||h.entries[h.cursor].state===state)return;const inferred=label||inferAction(h.entries[h.cursor].state,state);h.entries.splice(h.cursor+1);h.entries.push({state,label:inferred,selected:[...chosen],time:Date.now()});if(h.entries.length>101)h.entries.shift();h.cursor=h.entries.length-1;renderHistory();}
function flushHistory(){clearTimeout(pendingHistoryTimer);if(pendingHistory){const p=pendingHistory;pendingHistory=null;commitSnapshot(p.id,p.state,p.label);}}
function recordHistory(label){if(restoringHistory||!current())return;const p=current(),state=snapshotProject(p);const h=historyFor(p.id);if(!h)return;if(h.entries[h.cursor].state===state&&!pendingHistory)return;const field=document.activeElement;const typing=editing||field?.matches?.('input[type=number],input[type=range],input[type=color]');if(typing){if(pendingHistory&&pendingHistory.id!==p.id)flushHistory();pendingHistory={id:p.id,state,label:label||'Редактирование текста / свойств'};clearTimeout(pendingHistoryTimer);pendingHistoryTimer=setTimeout(flushHistory,600);}else{flushHistory();commitSnapshot(p.id,state,label);}}
const persistBeforeWorkflow=persist;
persist=function(label){persistBeforeWorkflow();recordHistory(typeof label==='string'?label:undefined);};
function jumpHistory(index){finishPainting();finishEditing();flushHistory();const p=current(),h=historyFor();if(!h||index<0||index>=h.entries.length||index===h.cursor)return;const keepSelection=[...chosen];const keepSelected=selected;restoringHistory=true;if(document.activeElement?.closest?.('.inspector'))document.activeElement.blur();const entry=h.entries[index];Object.assign(p,unpackProject(entry.state));h.cursor=index;const retained=keepSelection.filter(id=>p.items.some(v=>v.id===id));chosen=new Set(retained.length?retained:entry.selected.filter(id=>p.items.some(v=>v.id===id)));selected=chosen.has(keepSelected)?keepSelected:[...chosen].at(-1)||null;editing=null;render();persistBeforeWorkflow();restoringHistory=false;renderHistory();}
function undoAction(){finishPainting();finishEditing();flushHistory();const h=historyFor();if(h?.cursor>0)jumpHistory(h.cursor-1);}
function redoAction(){finishEditing();flushHistory();const h=historyFor();if(h&&h.cursor<h.entries.length-1)jumpHistory(h.cursor+1);}
const actionHistory={get:historyFor,undo:undoAction,redo:redoAction,jump:jumpHistory,flush:flushHistory,reset(id=current().id){flushHistory();projectHistory.delete(id);historyFor(id);renderHistory();}};
for(const p of data.projects)historyFor(p.id);

function nextLayerName(prefix,counter){const p=current();let n=p[counter]||0;const pattern=new RegExp('^'+prefix+' (\\d+)$');for(const it of p.items){const m=it.name?.match(pattern);if(m)n=Math.max(n,Number(m[1]));}const used=new Set(p.items.map(i=>i.name));do{n++;}while(used.has(prefix+' '+n));p[counter]=n;return prefix+' '+n;}
function createPaintLayer(commit=true){
 finishEditing();
 const target=byId(selected);
 let parent=target?.type==='group'?target:byId(target?.parent);
 while(parent&&(inherited(parent,'locked')||inherited(parent,'hidden')))parent=byId(parent.parent);
 const it={id:crypto.randomUUID(),type:'paint',name:nextLayerName('Слой','layerCounter'),strokes:[],opacity:1};
 if(parent){it.parent=parent.id;for(let folder=parent;folder;folder=byId(folder.parent))folder.collapsed=false;}
 current().items.push(it);selected=it.id;chosen=new Set([it.id]);activePaint.set(current().id,it.id);
 setTool('pen');render();if(commit)persist('Новый слой');return it;
}
$('#addGroup').onclick=()=>{finishEditing();flushHistory();const ids=[...chosen];const roots=ids.map(byId).filter(Boolean).filter(i=>!ids.includes(i.parent));const parents=new Set(roots.map(i=>i.parent));const g={id:crypto.randomUUID(),type:'group',name:nextLayerName('Папка','groupCounter'),opacity:1};if(parents.size===1&&roots[0]?.parent)g.parent=roots[0].parent;for(const it of roots)it.parent=g.id;current().items.push(g);selected=g.id;chosen=new Set([g.id]);render();persist('Новая папка');};
const newLayerButton=layerFooter.querySelector('[aria-label="Новый текстовый слой"]');newLayerButton.setAttribute('aria-label','Новый слой для рисования (Ctrl+Shift+N)');icons.layerAdd='<path d="M5 2h9l5 5v15H5zM14 2v6h5M12 11v7m-3.5-3.5h7"/>';newLayerButton.innerHTML=icon('layerAdd');newLayerButton.title='Новый слой для рисования (Ctrl+Shift+N)';newLayerButton.onclick=()=>createPaintLayer();

function getPaintTarget(){let it=byId(selected);if(!it){const previous=activePaint.get(current().id);it=byId(previous);}if(it&&(inherited(it,'locked')||inherited(it,'hidden'))){if(tool==='eraser'){toast('Слой скрыт или заблокирован');return null;}it=null;}if(it?.type==='stroke'){const stroke={color:it.color,width:it.width,points:structuredClone(it.points),scaleX:it.scaleX,scaleY:it.scaleY};it.type='paint';it.strokes=[stroke];delete it.points;delete it.width;delete it.color;}if(it?.type!=='paint')it=createPaintLayer(false);if(it){selected=it.id;chosen=new Set([it.id]);activePaint.set(current().id,it.id);}return it;}
const canvasDownBeforeWorkflow=board.onpointerdown;
board.onpointerdown=e=>{
 if(!['pen','eraser'].includes(tool))return canvasDownBeforeWorkflow(e);
 if(e.button!==0||paintSession)return;
 e.preventDefault();finishEditing();flushHistory();
 const erase=tool==='eraser', target=byId(selected)||(!selected?byId(activePaint.get(current().id)):null);
 if(erase&&(!target||!['paint','stroke'].includes(target.type)||!layerStrokes(target).some(s=>!s.erase&&s.points?.length))){
  toast('Выберите рисованный слой, чтобы стереть штрих');return;
 }
 const it=getPaintTarget();if(!it)return;
 const r=board.getBoundingClientRect(),point={x:(e.clientX-r.left)/zoom,y:(e.clientY-r.top)/zoom};
 const stroke=erase?{erase:true,width:eraserWidth,points:[point,{x:point.x+.01,y:point.y}]}:{color:$('#ink').value+(markerInk?'66':''),width:brushWidth,points:[point]};
 stroke.id=crypto.randomUUID();it.strokes.push(stroke);render();paintSession={it,stroke,pointerId:e.pointerId};
 
 board.setPointerCapture(e.pointerId);
};
workspace.addEventListener('pointerdown',e=>{
 if(e.target===workspace&&!space&&['pen','eraser','text'].includes(tool))board.onpointerdown(e);
});
board.onpointermove=e=>{if(!paintSession)return;const r=board.getBoundingClientRect(),point={x:(e.clientX-r.left)/zoom,y:(e.clientY-r.top)/zoom};const last=paintSession.stroke.points.at(-1);if(Math.hypot(point.x-last.x,point.y-last.y)<.2)return;paintSession.stroke.points.push(point);const el=board.querySelector(`[data-id="${paintSession.it.id}"]`);if(el)renderPaintNode(paintSession.it,el);};
function finishPainting(){if(!paintSession)return;const s=paintSession.stroke;if(s.points.length===1)s.points.push({x:s.points[0].x+.01,y:s.points[0].y});paintSession=null;render();persist(s.erase?'Ластик':'Штрих');}
board.onpointerup=finishPainting;board.onpointercancel=finishPainting;

// Upper right dock: live properties and a per-project history list.
const detailPanel=document.createElement('section');
detailPanel.className='detailPanel';
detailPanel.innerHTML='<div id="propertyBody" class="propertyBody"></div><div id="historyBody" class="historyBody"><div class="historyBoard"><span id="historyBoardIcon"></span><strong id="historyBoardName"></strong></div><div id="historyList"></div><div class="historyActions"><button id="historyUndo" title="Отменить (Ctrl+Z)" aria-label="Отменить">↶</button><button id="historyRedo" title="Повторить (Ctrl+Shift+Z)" aria-label="Повторить">↷</button></div></div>';
detailPanel.querySelector('#historyBoardIcon').innerHTML=icon('image');
$('.inspector').prepend(detailPanel);
function showInspectorPanel(panel){
 window.revealReferencePanel?.(panel);
 if(panel==='history'){flushHistory();renderHistory();}
 if(panel==='properties')renderProperties();
}
$('#historyUndo').onclick=undoAction;$('#historyRedo').onclick=redoAction;
function renderHistory(){
 const root=$('#historyList');
 if(!root||!current())return;
 const history=historyFor();
 $('#historyBoardName').textContent=current().name||'Доска';
 root.replaceChildren();
 $('#historyUndo').disabled=!history||history.cursor===0;
 $('#historyRedo').disabled=!history||history.cursor===history.entries.length-1;
 if(!history)return;
 for(const [index,entry] of history.entries.entries()){
  const button=uiButton(entry.label,index===0?'folder':'panelLayers',()=>jumpHistory(index));
  button.className='historyEntry'+(index===history.cursor?' active':index>history.cursor?' future':'');
  button.title=entry.label+' · '+new Date(entry.time).toLocaleTimeString('ru-RU');
  if(index===history.cursor)button.setAttribute('aria-current','step');
  const label=document.createElement('span');label.textContent=entry.label;
  button.append(label);root.append(button);
 }
 const active=root.querySelector('.historyEntry.active');
 if(active&&(active.offsetTop<root.scrollTop||active.offsetTop+active.offsetHeight>root.scrollTop+root.clientHeight)){
  root.scrollTop=Math.max(0,active.offsetTop+active.offsetHeight-root.clientHeight);
 }
}
const opacityStrip=document.createElement('div');opacityStrip.className='layerOpacity';opacityStrip.innerHTML='<label for="layerOpacityRange">Непрозрачность</label><input id="layerOpacityRange" aria-label="Непрозрачность слоёв" type="range" min="0" max="100" value="100"><input id="layerOpacityValue" aria-label="Непрозрачность в процентах" type="number" min="0" max="100" value="100"><span>%</span>';filterRow.after(opacityStrip);
function applyOpacity(value,commit){const v=clamp(Number(value)||0,0,100)/100;for(const it of selectedLayers())if(!inherited(it,'locked'))it.opacity=v;applyLayerAppearance();syncOpacity();if(commit)persist('Непрозрачность');else persistBeforeWorkflow();}
for(const id of ['layerOpacityRange','layerOpacityValue']){$('#'+id).oninput=e=>applyOpacity(e.target.value,false);$('#'+id).onchange=e=>applyOpacity(e.target.value,true);}
function syncOpacity(){const selectedItems=selectedLayers();const value=Math.round((selectedItems[0]?.opacity??1)*100);for(const id of ['layerOpacityRange','layerOpacityValue']){const el=$('#'+id);el.disabled=!selectedItems.some(it=>!inherited(it,'locked'));if(document.activeElement!==el)el.value=value;}}
function propertyField(label,field,type='number',extra={}){const row=document.createElement('label');row.className='propertyField';const caption=document.createElement('span');caption.textContent=label;let input;if(type==='select'){input=document.createElement('select');for(const value of extra.options){const o=document.createElement('option');o.value=value;o.textContent=value;input.append(o);}}else{input=document.createElement('input');input.type=type;}input.dataset.property=field;input.setAttribute('aria-label',label);for(const [key,value] of Object.entries(extra))if(key!=='options')input[key]=value;row.append(caption,input);return row;}
function paintBrushProperty(){const row=propertyField('Толщина кисти','brushWidth','number',{min:1,max:120});const input=row.querySelector('input');input.value=brushWidth;input.oninput=()=>{brushWidth=clamp(Number(input.value)||1,1,120);};return row;}
function keepsAspectRatio(layer){return layer.aspectLocked??(layer.type==='image');}
function geometryProperties(layer){
 const grid=document.createElement('div');grid.className='propertyGrid';
 const add=(label,prop,extra)=>{
  const row=propertyField(label,prop,'number',extra);row.dataset.geometry=prop;grid.append(row);
  return row;
 };
 add('X','x');add('Y','y');
 if(layer.type==='image'||layer.type==='rect'){
  add('Ширина','w',{min:1});
  const lock=document.createElement('button');lock.type='button';lock.className='aspectLock';
  lock.setAttribute('aria-label','Сохранять пропорции');
  lock.onclick=()=>{
   const currentLayer=byId(layer.id);
   if(!currentLayer||inherited(currentLayer,'locked'))return;
   flushHistory();
   currentLayer.aspectLocked=!keepsAspectRatio(currentLayer);
   persist('Пропорции слоя');renderProperties();
  };
  grid.append(lock);
  add('Высота','h',{min:1});
 }
 const angle=add('Поворот','rotation',{step:1});
 angle.querySelector('input').setAttribute('aria-label','Поворот, °');
 const degrees=document.createElement('span');degrees.className='propertyDegrees';degrees.textContent='°';degrees.setAttribute('aria-hidden','true');
 grid.append(degrees);
 return grid;
}
function setPropertySize(layer,prop,value){
 const linked=keepsAspectRatio(layer),width=layer.w,height=layer.h;
 if(linked&&width>0&&height>0){
  const scale=Math.max(value/layer[prop],1/width,1/height);
  const nextWidth=width*scale,nextHeight=height*scale;
  if(Number.isFinite(nextWidth)&&Number.isFinite(nextHeight)){
   layer.w=nextWidth;layer.h=nextHeight;
  }
 }else if(layer[prop]!==value){
  layer[prop]=value;
  if(layer.type==='image'&&!linked)layer.imageFit='fill';
 }
}
function renderProperties(){if(!$('#propertyBody')||!current())return;const list=selectedLayers(),it=list.length===1?list[0]:null;const key=list.map(v=>v.id+':'+v.type).join('|');const root=$('#propertyBody');if(key!==propertySelection||!root.childElementCount){propertySelection=key;root.dataset.layerType=it?.type||'';root.replaceChildren();const heading=document.createElement('strong');heading.className='propertyType';heading.textContent=list.length>1?`Выбрано слоёв: ${list.length}`:it?({image:'Изображение',text:'Текст',rect:'Прямоугольник',paint:'Рисунок',stroke:'Штрих',group:'Папка'}[it.type]||'Слой'):'Выберите слой';root.append(heading);
 if(it){root.append(propertyField('Название','name','text'));if(it.type==='rect'||it.type==='text'||it.type==='stroke')root.append(propertyField(it.type==='rect'?'Заливка':'Цвет','color','color'));if(it.type==='text'){root.append(propertyField('Шрифт','font','select',{options:['Segoe UI','Arial','Georgia','Courier New']}),propertyField('Размер текста','size','number',{min:8,max:240}),propertyField('Жирный','bold','checkbox'));}if(it.type==='paint'){const note=document.createElement('small');note.textContent='Кисть — для новых штрихов';root.append(note,paintBrushProperty());const color=propertyField('Цвет кисти','brushColor','color');color.querySelector('input').value=$('#ink').value;color.querySelector('input').oninput=e=>{$('#ink').value=e.target.value;};root.append(color);}if(it.type==='stroke')root.append(propertyField('Толщина линии','width','number',{min:1,max:120}));if(it.type!=='group')root.append(geometryProperties(it));}
 else if(!list.length){const note=document.createElement('p');note.textContent='Выберите объект на холсте или слой в списке. Пробел + перетаскивание — движение по холсту.';root.append(note);}
 for(const input of root.querySelectorAll('[data-property]')){if(input.dataset.property.startsWith('brush'))continue;input.oninput=()=>changeProperty(input,false);input.onchange=()=>changeProperty(input,true);}}
 for(const input of root.querySelectorAll('[data-property]')){const prop=input.dataset.property;if(prop.startsWith('brush')){if(document.activeElement!==input)input.value=prop==='brushWidth'?brushWidth:$('#ink').value;continue;}input.disabled=!it||inherited(it,'locked');if(document.activeElement===input||!it)continue;let value=it[prop];if(['stroke','paint'].includes(it.type)&&['x','y'].includes(prop))value=strokeBounds(it)[prop];if(prop==='font')value ||= 'Segoe UI';if(prop==='size')value ||= 24;if(prop==='color')value ||= '#eeeeee';if(prop==='rotation')value ??= 0;if(input.type==='checkbox')input.checked=!!value;else input.value=typeof value==='number'?Math.round(value*100)/100:value??'';}
 const lock=root.querySelector('.aspectLock');
 if(lock&&it){
  const linked=keepsAspectRatio(it),pressed=String(linked);
  if(lock.getAttribute('aria-pressed')!==pressed){
   lock.setAttribute('aria-pressed',pressed);lock.innerHTML=icon(linked?'lock':'unlock');
   lock.title=linked?'Размеры связаны. Нажмите, чтобы менять их отдельно.':'Размеры независимы. Нажмите, чтобы связать их.';
  }
  lock.disabled=inherited(it,'locked');
 }
 syncOpacity();
}
function changeProperty(input,commit){
 const it=byId(selected);if(!it||inherited(it,'locked'))return;
 const prop=input.dataset.property,isDimension=prop==='w'||prop==='h';
 let value=input.type==='checkbox'?input.checked:input.type==='number'?Number(input.value):input.value;
 if(isDimension&&input.value===''){if(!commit)return;value=it[prop];}
 if(input.type==='number'&&!Number.isFinite(value))return;
 if(['w','h','width','size'].includes(prop))value=Math.max(1,value);
 if(prop==='size')value=clamp(value,8,240);
 if(isDimension){
  setPropertySize(it,prop,value);
  if(commit)input.value=Math.round(it[prop]*100)/100;
 }else if(['paint','stroke'].includes(it.type)&&['x','y'].includes(prop)){
  const delta=value-strokeBounds(it)[prop];
  for(const stroke of layerStrokes(it))for(const point of stroke.points)point[prop]+=delta;
 }else it[prop]=value;
 if(prop==='name')it.customName=true;
 render();
 if(commit)persist(prop==='color'?'Цвет слоя':prop==='name'?'Название слоя':'Свойства слоя');
 else persistBeforeWorkflow();
}

function applyLayerAppearance(){for(const it of current().items){const el=it.type==='group'?board.querySelector(`[data-group-id="${it.id}"]`):board.querySelector(`[data-id="${it.id}"]`);if(el)el.style.opacity=clamp(it.opacity??1,0,1);}}
function organizeCanvasGroups(){const nodes=new Map([...board.querySelectorAll('[data-id]')].map(el=>[el.dataset.id,el]));for(const el of nodes.values())el.remove();const live=board.querySelector('.stroke');const append=(parent,container)=>{for(const it of current().items.filter(v=>(v.parent||undefined)===parent)){if(inherited(it,'hidden'))continue;if(it.type==='group'){const g=document.createElement('div');g.className='canvasGroup';g.dataset.groupId=it.id;container.insertBefore(g,container===board?live:null);append(it.id,g);}else{const el=nodes.get(it.id);if(el)container.insertBefore(el,container===board?live:null);}}};append(undefined,board);applyLayerAppearance();}
const renderBeforeWorkflow=render;render=function(){renderBeforeWorkflow();organizeCanvasGroups();renderProperties();renderHistory();};
const selectionBeforeWorkflow=selectPaint;selectPaint=function(){selectionBeforeWorkflow();renderProperties();};
const decorateBeforeWorkflow=decorateLayers;decorateLayers=function(){decorateBeforeWorkflow();for(const row of document.querySelectorAll('[data-layer]')){const it=byId(row.dataset.layer);if(it?.type==='paint'){row.querySelector('.fold').innerHTML=icon('pen');row.classList.add('paintLayerRow');}}syncOpacity();};

// One keyboard handler and one panning gesture handler for all tools.
function setPanHeld(value){space=value;workspace.classList.toggle('panHeld',value);}
window.addEventListener('keydown',e=>{
 if(typeof cancelImageResize==='undefined'||!cancelImageResize)return;
 e.preventDefault();e.stopImmediatePropagation();
 if(keyCode(e)==='Escape')cancelImageResize();
},true);
window.addEventListener('keydown',e=>{if(document.querySelector('dialog[open],.compactInputColor'))return;const ctrl=e.ctrlKey||e.metaKey,code=keyCode(e);if(typeof transformSession!=='undefined'&&transformSession)return;if(ctrl&&code==='KeyS'){e.preventDefault();e.stopImmediatePropagation();finishEditing();recordHistory();flushHistory();$('#saveBoard').click();return;}if(ctrl&&code==='KeyO'){e.preventDefault();e.stopImmediatePropagation();finishEditing();flushHistory();$('#openBoard').click();return;}if(e.target?.isContentEditable||e.target?.closest?.('textarea,input:not([type=range]):not([type=color]):not([type=checkbox]):not(#layerOpacityValue)'))return;if(home&&(code==='KeyZ'||code==='KeyY'))return;if(ctrl&&code==='KeyZ'){e.preventDefault();e.stopImmediatePropagation();if(e.shiftKey)redoAction();else undoAction();return;}if(ctrl&&code==='KeyY'){e.preventDefault();e.stopImmediatePropagation();redoAction();return;}if(editable(e))return;if(!home&&ctrl&&e.shiftKey&&code==='KeyN'){e.preventDefault();e.stopImmediatePropagation();createPaintLayer();return;}if(!home&&ctrl&&code==='KeyG'){e.preventDefault();e.stopImmediatePropagation();$('#addGroup').click();return;}if(ctrl&&!e.shiftKey&&code==='KeyN'){e.preventDefault();e.stopImmediatePropagation();createProject();return;}if(ctrl&&code==='KeyO'){e.preventDefault();e.stopImmediatePropagation();flushHistory();$('#openBoard').click();return;}if(ctrl&&code==='KeyS'){e.preventDefault();e.stopImmediatePropagation();flushHistory();$('#saveBoard').click();return;}if(home)return;if(ctrl&&code==='KeyV'){pasteFromKeyboard();return;}if(ctrl&&['KeyC','KeyJ'].includes(code)||e.altKey&&code==='KeyJ'){e.preventDefault();e.stopImmediatePropagation();if(code==='KeyC')copySelectedLayers();else duplicateSelectedLayers();return;}
 if(code==='Space'){e.preventDefault();setPanHeld(true);return;}if(e.altKey&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(code)){e.preventDefault();const step=e.shiftKey?180:60;if(code==='ArrowLeft')panX+=step;if(code==='ArrowRight')panX-=step;if(code==='ArrowUp')panY+=step;if(code==='ArrowDown')panY-=step;camera();return;}
 if(!ctrl&&!e.altKey){const tools={KeyV:'select',KeyH:'hand',KeyT:'text',KeyB:'pen',KeyE:'eraser',KeyI:'eyedropper',KeyR:'rect'};if(tools[code]){e.preventDefault();setTool(tools[code]);}if(code==='Delete'||code==='Backspace'){e.preventDefault();deleteLayers();}if(code==='Escape'){finishEditing();closeAppMenu();setPanHeld(false);setTool('select');}}},true);
window.addEventListener('keyup',e=>{if(keyCode(e)==='Space')setPanHeld(false);},true);window.addEventListener('blur',()=>setPanHeld(false));
workspace.addEventListener('pointerdown',e=>{if(home||(!space&&tool!=='hand'&&e.button!==1)||editable(e))return;e.preventDefault();e.stopPropagation();const sx=e.clientX,sy=e.clientY,px=panX,py=panY;workspace.setPointerCapture(e.pointerId);workspace.classList.add('panning');const move=v=>{panX=px+v.clientX-sx;panY=py+v.clientY-sy;camera();};const end=()=>{workspace.removeEventListener('pointermove',move);workspace.removeEventListener('pointerup',end);workspace.removeEventListener('pointercancel',end);workspace.classList.remove('panning');};workspace.addEventListener('pointermove',move);workspace.addEventListener('pointerup',end);workspace.addEventListener('pointercancel',end);},true);
workspace.addEventListener('wheel',e=>{if(home)return;e.preventDefault();if(e.shiftKey){panX-=e.deltaY;camera();}else if(e.altKey){panY-=e.deltaY;camera();}else{const r=workspace.getBoundingClientRect();changeZoom(zoom*Math.exp(-e.deltaY*.001),e.clientX-r.left,e.clientY-r.top);}},{passive:false});
menuEntries['Правка']=()=>[['Отменить',undoAction,'Ctrl+Z'],['Повторить',redoAction,'Ctrl+Shift+Z'],['Новый слой',()=>createPaintLayer(),'Ctrl+Shift+N'],['Новая папка',()=>$('#addGroup').click(),'Ctrl+G'],['Переименовать слой…',()=>{const it=byId(selected);if(it)renameItem(it);}]];
const windowsBeforeWorkflow=menuEntries['Окно'];menuEntries['Окно']=()=>[...windowsBeforeWorkflow(),['Свойства',()=>{toggleLayers(true);showInspectorPanel('properties');}],['История',()=>{toggleLayers(true);showInspectorPanel('history');}]];
const openBeforeWorkflow=openProject;openProject=function(id){finishPainting();finishEditing();flushHistory();openBeforeWorkflow(id);historyFor(id);propertySelection='';renderProperties();renderHistory();};
const homeBeforeWorkflow=showHome;showHome=function(){finishPainting();finishEditing();flushHistory();homeBeforeWorkflow();};
const fileBeforeWorkflow=$('#openBoard').onclick;$('#openBoard').onclick=async()=>{flushHistory();const before=data;await fileBeforeWorkflow();if(before!==data){projectHistory.clear();activePaint.clear();for(const p of data.projects)historyFor(p.id);renderHistory();}};

// Preview rendering uses the same layer order, paint strokes and group opacity.
const previewImageCache=new Map();
function previewImage(url){if(!previewImageCache.has(url))previewImageCache.set(url,new Promise((resolve,reject)=>{const im=new Image();im.onload=()=>resolve(im);im.onerror=reject;im.src=url;}));return previewImageCache.get(url);}
paintPreview=async function(canvas,p,token){const ctx=canvas.getContext('2d'),W=canvas.width,H=canvas.height;const theme=getComputedStyle(document.body);
 const legacy=!p.customBackground&&['#252525','#202329'].includes(p.bg);
 ctx.fillStyle=legacy&&document.body.classList.contains('minion-embedded')?(document.body.classList.contains('minion-light')?'#eef2f8':'#171c24'):p.bg||'#252525';
 ctx.fillRect(0,0,W,H);
 const dots=p.gridColor||automaticGridColor(p);
 ctx.save();ctx.fillStyle=dots.startsWith('var(')?theme.getPropertyValue('--hub-muted').trim()||'#98aac0':dots;
 ctx.globalAlpha=1-clamp(p.gridTransparency??65,0,100)/100;
 for(let y=10;y<H;y+=20)for(let x=10;x<W;x+=20)ctx.fillRect(x,y,1.5,1.5);
 ctx.restore();const items=previewItems(p);const bounds=items.map(raw=>{const it=resolvedDiagram(raw,p.items);if(['paint','stroke'].includes(it.type))return strokeBounds(it);if(it.type==='text'){ctx.font=`${it.bold?'bold ':''}${it.size||24}px ${it.font||'Segoe UI'}`;const lines=(it.text||'').split('\n');return{x:it.x,y:it.y,w:it.w||Math.max(30,...lines.map(l=>ctx.measureText(l).width)),h:Math.max(it.h||0,lines.length*(it.size||24)*1.35)};}if(it.type==='rect'){const ext=rectStrokeGeometry(it).expand;return{x:it.x-ext,y:it.y-ext,w:it.w+ext*2,h:it.h+ext*2};}return{x:it.x,y:it.y,w:it.w,h:it.h};}).filter(b=>Number.isFinite(b.x+b.y+b.w+b.h));if(!bounds.length){ctx.fillStyle='#777';ctx.font='16px Segoe UI';ctx.textAlign='center';ctx.fillText('Пустая доска',W/2,H/2);return;}
 const x=Math.min(...bounds.map(b=>b.x)),y=Math.min(...bounds.map(b=>b.y)),w=Math.max(...bounds.map(b=>b.x+b.w))-x,h=Math.max(...bounds.map(b=>b.y+b.h))-y,scale=Math.min((W-32)/Math.max(1,w),(H-32)/Math.max(1,h));ctx.translate((W-w*scale)/2,(H-h*scale)/2);ctx.scale(scale,scale);ctx.translate(-x,-y);
 function drawCaption(c,it,x,y){
  if(!it.shapeText)return;
  const style=it.captionStyle||{},size=style.size||16,align=style.align||'center';
  c.save();c.globalAlpha*=style.textOpacity??1;c.font=(style.bold?'bold ':'')+size+'px '+(style.font||'Segoe UI');c.fillStyle=style.color||'#202634';
  c.textAlign=align;c.textBaseline='middle';
  const lines=it.shapeText.split('\n'),left=x+(align==='left'?5:align==='right'?it.w-5:it.w/2);
  lines.forEach((line,i)=>{const top=y+it.h/2+(i-(lines.length-1)/2)*size*1.2;c.fillText(line,left,top,Math.max(1,it.w-10));
   if(style.strike){const width=Math.min(c.measureText(line).width,it.w-10);c.fillRect(left-(align==='left'?0:align==='right'?width:width/2),top,width,1);}});
  c.restore();
 }
 async function drawNodes(c,parent){for(const raw of p.items.filter(v=>(v.parent||undefined)===parent)){const it=resolvedDiagram(raw,p.items);if(token!==null&&token!==galleryToken)return;if(it.hidden)continue;if(it.type==='group'){const off=document.createElement('canvas');off.width=W;off.height=H;const oc=off.getContext('2d');oc.setTransform(c.getTransform());await drawNodes(oc,it.id);c.save();c.setTransform(1,0,0,1,0,0);c.globalAlpha*=clamp(it.opacity??1,0,1);c.drawImage(off,0,0);c.restore();continue;}c.save();c.globalAlpha*=clamp(it.opacity??1,0,1);if(it.rotation){const b=it.type==='paint'||it.type==='stroke'?strokeBounds(it):it;const cx=b.x+(b.w||80)/2,cy=b.y+(b.h||(it.size||24)*1.35)/2;c.translate(cx,cy);c.rotate(it.rotation*Math.PI/180);c.translate(-cx,-cy);}if(it.commentThread){const meta=it.commentAuthors?.[0],profile=window.refdi.bootstrap;
 const avatar=meta?.name===profile.authorName?profile.authorAvatar:meta?.avatar;
 c.beginPath();c.arc(it.x+22,it.y+22,20,0,Math.PI*2);c.fillStyle='#354a68';c.fill();c.clip();
 if(avatar){try{c.drawImage(await previewImage(avatar),it.x+2,it.y+2,40,40)}catch{}}
 else{c.fillStyle='white';c.font='18px Segoe UI';c.textAlign='center';c.fillText(meta?.name?.slice(0,1)||'•',it.x+22,it.y+28)}
 }else if(it.type==='image'){try{const image=await previewImage(it.data);if((token===null||token===galleryToken))drawStyledImage(c,image,it);}catch{}}else if(it.type==='rect'&&diagramPath(it)){c.translate(it.x,it.y);const shape=new Path2D(diagramPath(it)),line=isDiagramLine(it);if(!line&&it.fillEnabled!==false){c.save();c.globalAlpha*=it.fillOpacity??1;c.fillStyle=it.color;c.fill(shape);c.restore();}if(line||it.strokeWidth){c.strokeStyle=it.strokeColor||it.color;c.lineWidth=it.strokeWidth||3;c.lineCap='round';c.lineJoin='round';c.save();c.globalAlpha*=it.strokeOpacity??1;c.stroke(shape);c.restore();}drawCaption(c,it,0,0);}else if(it.type==='rect'){c.beginPath();c.roundRect(it.x,it.y,it.w,it.h,Math.min(it.radius||0,it.w/2,it.h/2));if(it.fillEnabled!==false){c.save();c.globalAlpha*=it.fillOpacity??1;c.fillStyle=it.color;c.fill();c.restore();}if(it.strokeWidth){const g=rectStrokeGeometry(it);c.save();if(g.align==='Внутрь')c.clip();c.beginPath();c.roundRect(it.x+g.x,it.y+g.y,g.w,g.h,Math.min(g.radius,g.w/2,g.h/2));c.strokeStyle=it.strokeColor||'#202020';c.lineWidth=g.width;c.lineCap=it.strokeStyle==='Точечная'?'round':'butt';c.setLineDash(it.strokeStyle==='Пунктирная'?[g.width*3,g.width*2]:it.strokeStyle==='Точечная'?[0,g.width*2]:[]);c.globalAlpha*=it.strokeOpacity??1;c.stroke();c.restore();}drawCaption(c,it,it.x,it.y);}else if(it.type==='text'){if(it.sticky){c.save();if(it.fillEnabled!==false){c.globalAlpha*=it.fillOpacity??1;c.fillStyle=it.sticky;c.fillRect(it.x,it.y,it.w,it.h);}c.restore();c.save();c.fillStyle=stickyInk(it,p.bg);c.font='11px Segoe UI';c.textAlign='left';c.fillText(stickyAuthor(it),it.x+13,it.y+it.h-12,Math.max(1,it.w-26));c.restore();}c.globalAlpha*=it.textOpacity??1;c.fillStyle=it.sticky?stickyInk(it,p.bg):it.color||'#eee';c.textAlign='left';c.font=`${it.bold?'bold ':''}${it.size||24}px ${it.font||'Segoe UI'}`;(it.text||'').split('\n').forEach((line,n)=>{const y=it.y+(it.size||24)*(1+n*1.35);if(it.sticky)c.fillText(line,it.x+12,y+9,it.w-24);else c.fillText(line,it.x,y);});}else if(['paint','stroke'].includes(it.type)){const paint=document.createElement('canvas');paint.width=W;paint.height=H;const pc=paint.getContext('2d');pc.setTransform(c.getTransform());for(const stroke of layerStrokes(it)){const sx=stroke.scaleX||1,sy=stroke.scaleY||1;pc.save();pc.scale(sx,sy);pc.globalCompositeOperation=stroke.erase?'destination-out':'source-over';pc.beginPath();pc.strokeStyle=stroke.erase?'black':stroke.color;pc.lineWidth=stroke.width;pc.lineCap='round';pc.lineJoin='round';stroke.points.forEach((q,n)=>n?pc.lineTo(q.x/sx,q.y/sy):pc.moveTo(q.x/sx,q.y/sy));pc.stroke();pc.restore();}c.setTransform(1,0,0,1,0,0);c.drawImage(paint,0,0);}c.restore();}}
 await drawNodes(ctx,undefined);ctx.setTransform(1,0,0,1,0,0);
};
render();if(home)renderLibrary();
