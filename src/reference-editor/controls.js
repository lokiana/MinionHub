// Compact desktop controls: navigation, scrub input and a local color picker.
layerFilter.value='';filterRow.hidden=true;
renderTabs();
const opacityInput=$('#layerOpacityValue');
$('#layerOpacityRange').hidden=true;
opacityStrip.querySelector('label').htmlFor='layerOpacityValue';
opacityInput.title='Потяните влево или вправо; щёлкните для ввода числа';
function numberScrubEvent(input,type){const saved=restoringHistory;restoringHistory=true;try{input.dispatchEvent(new Event(type,{bubbles:true}));}finally{restoringHistory=saved;}}
function startNumberScrub(input,e){
 if(e.button!==0||input.disabled||input.readOnly)return;e.preventDefault();finishEditing();document.activeElement?.blur();flushHistory();input.focus();
 const project=current(),snapshot=snapshotProject(project),defaults={shape:{...shapeDefaults},text:{...textDefaults},brush:brushWidth,eraser:eraserWidth};
 const startX=e.clientX,startValue=Number(input.value)||0,step=input.step&&input.step!=='any'?Number(input.step):1,min=input.min===''?-Infinity:Number(input.min),max=input.max===''?Infinity:Number(input.max);let dragging=false;
 const move=v=>{if(!dragging&&Math.abs(v.clientX-startX)<3)return;dragging=true;document.body.classList.add('scrubbingOpacity');input.value=Number(clamp(startValue+(v.clientX-startX)*step*(v.shiftKey?.1:1),min,max).toFixed(3));numberScrubEvent(input,'input');};
 const cleanup=()=>{window.removeEventListener('pointermove',move,true);window.removeEventListener('pointerup',end,true);window.removeEventListener('pointercancel',cancel,true);window.removeEventListener('keydown',escape,true);document.body.classList.remove('scrubbingOpacity');};
 const cancel=()=>{cleanup();Object.assign(project,unpackProject(snapshot));Object.assign(shapeDefaults,defaults.shape);Object.assign(textDefaults,defaults.text);brushWidth=defaults.brush;eraserWidth=defaults.eraser;input.value=startValue;render();persistBeforeWorkflow();};
 const escape=v=>{if(v.key==='Escape'){v.preventDefault();v.stopImmediatePropagation();cancel();}};
 const end=()=>{cleanup();if(dragging){numberScrubEvent(input,'change');if(!colorPicker){persist('Изменение параметра');flushHistory();}input.blur();renderProperties();}else{input.focus();input.select();}};
 window.addEventListener('pointermove',move,true);window.addEventListener('pointerup',end,true);window.addEventListener('pointercancel',cancel,true);window.addEventListener('keydown',escape,true);
}
opacityInput.onpointerdown=e=>startNumberScrub(opacityInput,e);
document.addEventListener('pointerdown',e=>{const input=e.target.closest('input[type=number]');if(input&&input!==opacityInput)startNumberScrub(input,e);},true);

function rgbFromHex(hex){return [1,3,5].map(n=>parseInt(hex.slice(n,n+2),16));}
function hexFromRgb(rgb){return '#'+rgb.map(v=>clamp(Math.round(v),0,255).toString(16).padStart(2,'0')).join('');}
function hsvFromHex(hex){const [r,g,b]=rgbFromHex(hex).map(v=>v/255),max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min;let h=0;if(d){if(max===r)h=((g-b)/d)%6;else if(max===g)h=(b-r)/d+2;else h=(r-g)/d+4;h=(h*60+360)%360;}return{h,s:max?d/max:0,v:max};}
function hexFromHsv({h,s,v}){const c=v*s,x=c*(1-Math.abs((h/60)%2-1)),m=v-c;const rgb=h<60?[c,x,0]:h<120?[x,c,0]:h<180?[0,c,x]:h<240?[0,x,c]:h<300?[x,0,c]:[c,0,x];return hexFromRgb(rgb.map(a=>(a+m)*255));}
// Keep the palette open while the sampling click is captured above the editor.
let samplingScreenColor=false;
function hexEyedropper(apply){
  const button=uiButton('Взять цвет с экрана','eyedropper',async ()=>{
    if(samplingScreenColor)return;
    samplingScreenColor=true;
    try{
      const color=await window.refdi.pickScreenColor();
      if(color&&button.isConnected)apply(color);
    }catch(error){
      if(error.name!=='AbortError')toast('Не удалось открыть экранную пипетку: '+error.message);
    }finally{
      samplingScreenColor=false;
    }
  });
  button.className='hexEyedropper';
  return button;
}
let colorPicker=null;
function colorInputEvent(input,type,picker=colorPicker){const before=restoringHistory;restoringHistory=true;try{const owner=picker?.input===input?picker.owner:null,value=picker?.input===input?picker.value:input.value;if(owner){const p=data.projects.find(p=>p.id===owner.project),it=p?.items.find(it=>it.id===owner.layer);if(owner.field==='bg'&&p)p.bg=value;else if(it)it[owner.field]=value;if(current()?.id===p?.id)render();persistBeforeWorkflow();}else input.dispatchEvent(new Event(type,{bubbles:true}));}finally{restoringHistory=before;}}
function finishColorPicker(apply){const picker=colorPicker;if(!picker)return;colorPicker=null;picker.root.remove();if(picker.input.closest('.imageFxDialog')){if(!apply){picker.input.value=picker.original;picker.input.dispatchEvent(new Event('input',{bubbles:true}))}picker.input.focus();return}if(apply){colorInputEvent(picker.input,'change',picker);persist('Цвет');flushHistory();}else{picker.value=picker.original;picker.input.value=picker.original;colorInputEvent(picker.input,'input',picker);persistBeforeWorkflow();}render();picker.input.focus();}
function openColorPicker(input,anchor=input){
 if(input.disabled)return;if(colorPicker)finishColorPicker(true);finishEditing();flushHistory();
 const root=document.createElement('section');root.className='boardFormatPopover compactInputColor';root.setAttribute('role','dialog');root.setAttribute('aria-label','Выбор цвета');
 document.body.append(root);colorPicker={root,input,original:input.value,value:input.value};
 const prop=input.dataset.shape||input.dataset.property;const target=byId(selected);if(input.id==='bg')colorPicker.owner={project:current().id,field:'bg'};else if(target&&(['color','strokeColor'].includes(prop)||input.closest('#textProperties')&&target.type==='text'))colorPicker.owner={project:current().id,layer:target.id,field:prop||'color'};
 window.buildInputColorPicker(root,colorPicker);
 const bounds=anchor.getBoundingClientRect(),rect=bounds.width?bounds:options.getBoundingClientRect();
 const box=root.getBoundingClientRect();
 root.style.left=clamp(rect.left,5,Math.max(5,innerWidth-box.width-5))+'px';
 root.style.top=(rect.top>=box.height+10?rect.top-box.height-6:clamp(rect.bottom+6,5,innerHeight-box.height-5))+'px';
 const hex=root.querySelector('[aria-label=HEX]');hex.focus();hex.select();

}
// Use the same picker for the board, without a second modal above the popover.
boardBackground=function(){openColorPicker($('#bg'));};
document.addEventListener('click',e=>{const input=e.target.closest('input[type=color]');if(!input)return;e.preventDefault();e.stopPropagation();openColorPicker(input);},true);
document.addEventListener('pointerdown',e=>{if(!samplingScreenColor&&colorPicker&&!colorPicker.root.contains(e.target)&&e.target!==colorPicker.input)finishColorPicker(true);},true);
window.addEventListener('keydown',e=>{if(colorPicker){if(e.key==='Escape'||e.key==='Enter'){e.preventDefault();e.stopImmediatePropagation();finishColorPicker(e.key==='Enter');}else if(e.key==='Tab'){const controls=[...colorPicker.root.querySelectorAll('button,input,[tabindex]')],first=controls[0],last=controls.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}return;}if(e.target.matches?.('input[type=color]')&&(e.key==='Enter'||e.key===' ')){e.preventDefault();e.stopImmediatePropagation();openColorPicker(e.target);}},true);

const openBeforeColors=openProject;openProject=function(id){if(colorPicker)finishColorPicker(true);openBeforeColors(id);};const homeBeforeColors=showHome;showHome=function(){if(colorPicker)finishColorPicker(true);homeBeforeColors();};

// Rename directly in the layer row, preserving the rest of the layer contents.
renameItem=function(it){finishEditing();const name=document.querySelector('[data-layer="'+it.id+'"] .ln');if(!name)return;if(name.querySelector('input'))return;finishEditing();chosen=new Set([it.id]);selected=it.id;selectPaint();const input=document.createElement('input');input.className='layerRename';input.type='text';input.value=it.name||it.text||'Слой';input.setAttribute('aria-label','Название слоя');name.replaceChildren(input);let done=false,cancelled=false;
 const finish=()=>{if(done)return;done=true;const value=input.value.trim();if(!cancelled&&value&&value!==it.name){it.name=value;it.customName=true;persist('Название слоя');}layers();renderProperties();};
 for(const event of ['pointerdown','click','dblclick'])input.addEventListener(event,e=>e.stopPropagation());input.onkeydown=e=>{e.stopPropagation();if(e.key==='Enter'||e.key==='Escape'){e.preventDefault();cancelled=e.key==='Escape';finish();}};input.onblur=finish;input.focus();input.select();
};
const trashBar=document.createElement('div');trashBar.className='layerTrashBar';trashBar.append(layerFooter.querySelector('[aria-label="Удалить выделенные слои"]'));$('.inspector').append(trashBar);installImageStyleButton(trashBar);

function requestDeleteProject(id){
 const project=data.projects.find(p=>p.id===id);if(!project)return Promise.resolve(false);
 return new Promise(resolve=>{const dialog=document.createElement('dialog');dialog.className='deleteProjectDialog';const title=document.createElement('h3');title.textContent='Удалить доску?';const note=document.createElement('p');note.textContent='«'+project.name+'» будет удалена со всеми слоями. Это действие нельзя отменить.';const actions=document.createElement('div');actions.className='dialogActions';const cancel=document.createElement('button');cancel.className='btn';cancel.textContent='Отмена';const remove=document.createElement('button');remove.className='btn deleteProjectConfirm';remove.textContent='Удалить доску';remove.dataset.confirmProject=id;actions.append(cancel,remove);dialog.append(title,note,actions);document.body.append(dialog);let confirmed=false;cancel.onclick=()=>dialog.close();remove.onclick=()=>{confirmed=true;dialog.close();};dialog.onclose=()=>{dialog.remove();if(confirmed)removeProject(id);resolve(confirmed);};dialog.showModal();cancel.focus();});
}
function removeProject(id){
 if(!data.projects.some(p=>p.id===id))return;showHome();flushHistory();
 data.projects=data.projects.filter(p=>p.id!==id);tabIds=tabIds.filter(tab=>tab!==id);if(data.active===id)data.active=data.projects[0]?.id||null;
 projectHistory.delete(id);activePaint.delete(id);viewPositions.delete(id);signatures.delete(id);chosen.clear();selected=null;propertySelection='';storeTabs();persistBeforeWorkflow();render();renderLibrary();
}

let localLayerClipboard=null,copyLayersPending=Promise.resolve();
function layerCopyPayload(){
 const selection=selectedLayers(),ids=new Set(selection.map(it=>it.id));
 const roots=selection.filter(it=>{let parent=it.parent;while(parent){if(ids.has(parent))return false;parent=byId(parent)?.parent;}return true;});
 if(!roots.length)return null;const included=new Set(roots.flatMap(it=>[it,...descendants(it.id)]).map(it=>it.id));
 return {kind:'refdi-layers',version:1,project:current().id,roots:roots.map(it=>it.id),items:structuredClone(current().items.filter(it=>included.has(it.id)))};
}
function copySelectedLayers(){
 const payload=layerCopyPayload();if(!payload)return false;localLayerClipboard=payload;
 copyLayersPending=window.refdi?.copyLayers?.(payload).catch(()=>false)||Promise.resolve(false);return true;
}
function insertLayerCopies(payload,duplicate=false){
 if(!payload||payload.kind!=='refdi-layers'||payload.version!==1||!Array.isArray(payload.items)||!Array.isArray(payload.roots)||!data.projects.some(p=>p.id===data.active))return [];
 finishPainting();finishEditing();flushHistory();
 const source=payload.items.filter(it=>['image','rect','text','paint','stroke','group'].includes(it.type));
 const mapping=new Map(source.map(it=>[it.id,crypto.randomUUID()])),rootIds=new Set(payload.roots),target=byId(selected);
 const destination=target?.type==='group'&&!(payload.project===current().id&&rootIds.has(target.id))?target.id:target?.parent;const usedNames=new Set(current().items.map(it=>it.name));
 const copies=source.map(saved=>{const it=structuredClone(saved);it.id=mapping.get(saved.id);if(mapping.has(saved.parent))it.parent=mapping.get(saved.parent);else if(duplicate&&byId(saved.parent)?.type==='group')it.parent=saved.parent;else if(!duplicate&&destination)it.parent=destination;else delete it.parent;
 if(rootIds.has(saved.id)){const base=(saved.name||'Слой').replace(/ копия(?: \d+)?$/,'')+' копия';let name=base,n=2;while(usedNames.has(name))name=base+' '+n++;usedNames.add(name);it.name=name;it.customName=true;}return it;});
 if(duplicate){for(const root of payload.roots){const subtree=new Set([root]);let more=true;while(more){more=false;for(const it of source)if(subtree.has(it.parent)&&!subtree.has(it.id)){subtree.add(it.id);more=true;}}const block=copies.filter(it=>[...subtree].some(old=>mapping.get(old)===it.id)),at=current().items.findIndex(it=>it.id===root);current().items.splice(at<0?current().items.length:at+1,0,...block);}}
 else current().items.push(...copies);
 chosen=new Set(payload.roots.map(id=>mapping.get(id)).filter(Boolean));selected=[...chosen].at(-1)||null;setTool('select');render();persist(duplicate?'Дублирование слоёв':'Вставка слоёв');return copies;
}
function duplicateSelectedLayers(){return insertLayerCopies(layerCopyPayload(),true);}
let clipboardPointer=null;
const rememberClipboardPointer=event=>{clipboardPointer={clientX:event.clientX,clientY:event.clientY};};
workspace.addEventListener('pointerenter',rememberClipboardPointer);
workspace.addEventListener('pointermove',rememberClipboardPointer);
workspace.addEventListener('pointerleave',()=>{clipboardPointer=null;});
window.addEventListener('blur',()=>{clipboardPointer=null;});
function clipboardPlacement(){
 const view=workspace.getBoundingClientRect();
 const origin=worldPoint({clientX:view.left,clientY:view.top});
 const width=view.width/zoom,height=view.height/zoom;
 const cursor=clipboardPointer;
 const inside=cursor&&cursor.clientX>=view.left&&cursor.clientX<view.right&&cursor.clientY>=view.top&&cursor.clientY<view.bottom;
 const anchor=inside?worldPoint(cursor):{x:origin.x+width/2,y:origin.y+height/2};
 const place=(center,start,extent,size)=>size>=extent?start+(extent-size)/2:clamp(center-size/2,start,start+extent-size);
 return (w,h)=>({x:place(anchor.x,origin.x,width,w),y:place(anchor.y,origin.y,height,h)});
}
async function pasteCopiedLayers(){
 const project=current(),placement=clipboardPlacement();
 await copyLayersPending;let value;try{value=await window.refdi?.pasteLayers?.();}catch{value={layers:localLayerClipboard};}
 if(!window.refdi?.pasteLayers)value={layers:localLayerClipboard};
 if(value?.layers)return insertLayerCopies(value.layers);
 if(home||current()!==project)return [];
 if(value?.image)await addItems([value.image],placement);
 else if(value?.text?.trim()){
  finishEditing();flushHistory();setTool('select');
  const it=createTextLayer(value.text.replace(/\r\n?/g,'\n'),0,0);
  const node=board.querySelector(`[data-id="${it.id}"]`);
  Object.assign(it,placement(node.offsetWidth,node.offsetHeight));
  position(node,it);renderProperties();persist('Вставить текст');
 }else toast('Буфер обмена не содержит изображения, текста или слоёв');
 return [];
}
let pasteFallback;
function pasteFromKeyboard(){
 clearTimeout(pasteFallback);
 pasteFallback=setTimeout(()=>void pasteCopiedLayers(),120);
}
window.addEventListener('paste',event=>{
 if(home||document.querySelector('dialog[open],.compactInputColor')||editable(event))return;
 event.preventDefault();
 clearTimeout(pasteFallback);
 const files=ImageDrop.clipboardImages(event.clipboardData);
 if(!files.length){void pasteCopiedLayers();return;}
 const project=current(),placement=clipboardPlacement();
 Promise.all(files.map(file=>new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve({name:file.name||'Скриншот.png',data:reader.result});
  reader.onerror=()=>reject(reader.error);
  reader.readAsDataURL(file);
 }))).then(images=>{
  if(!home&&current()===project)return addItems(images,placement);
 }).catch(error=>toast('Не удалось вставить изображение: '+error.message));
});
const editBeforeClipboard=menuEntries['Правка'];menuEntries['Правка']=()=>[...editBeforeClipboard(),['Копировать слои',copySelectedLayers,'Ctrl+C'],['Вставить слои',pasteCopiedLayers,'Ctrl+V'],['Дублировать слои',duplicateSelectedLayers,'Ctrl+J / Alt+J']];

const eraserButton=uiButton('Ластик (E)','eraser',()=>setTool('eraser'));
eraserButton.className='tool';eraserButton.dataset.tool='eraser';rectButton.before(eraserButton);
const eraserOptions=propertyField('Размер ластика','eraserWidth','number',{min:1,max:240});
eraserOptions.classList.add('eraserOptions');options.querySelector('.optionSpacer').before(eraserOptions);
const eraserInput=eraserOptions.querySelector('input');
eraserInput.value=eraserWidth;
eraserInput.oninput=()=>{eraserWidth=clamp(Number(eraserInput.value)||1,1,240);};
eraserInput.onchange=()=>{eraserInput.value=eraserWidth;};
function syncEraserTool(){eraserOptions.hidden=tool!=='eraser';workspace.classList.toggle('eraserMode',tool==='eraser');}
const setToolBeforeEraser=setTool;
setTool=function(next){finishPainting();setToolBeforeEraser(next);syncEraserTool();};
syncEraserTool();

const rightDock=$('.inspector');
rightDock.id='rightDock';
const dockToggleButton=document.createElement('button');
dockToggleButton.type='button';dockToggleButton.className='dockToggleButton';
dockToggleButton.onclick=()=>toggleLayers(rightDock.hidden);
dockToggleButton.setAttribute('aria-controls',rightDock.id);
dockToggleButton.textContent='Панели';
status.querySelector('#statusVersion').before(dockToggleButton);
function updateDockToggle(){
 dockToggleButton.setAttribute('aria-expanded',String(!rightDock.hidden));
 dockToggleButton.title=rightDock.hidden?'Показать правую панель':'Скрыть правую панель';
}
const toggleLayersBeforeDock=toggleLayers;
toggleLayers=function(visible){toggleLayersBeforeDock(visible);updateDockToggle();};
updateDockToggle();

const dockDivider=document.createElement('div');
dockDivider.className='dockDivider';
dockDivider.tabIndex=0;
dockDivider.setAttribute('role','separator');
dockDivider.setAttribute('aria-label','Ширина правой панели');
dockDivider.setAttribute('aria-orientation','vertical');
dockDivider.setAttribute('aria-controls',rightDock.id);
rightDock.prepend(dockDivider);
const dockWidthKey='refdi-right-dock-width';
const minDockWidth=224;
let storedDockWidth=0;
try{storedDockWidth=Number(localStorage.getItem(dockWidthKey))||0;}catch{}
function maxDockWidth(){return Math.max(minDockWidth,Math.min(440,Math.floor(innerWidth*.45)));}
function updateDockDivider(){
 dockDivider.setAttribute('aria-valuemin',minDockWidth);
 dockDivider.setAttribute('aria-valuemax',maxDockWidth());
 dockDivider.setAttribute('aria-valuenow',rightDock.offsetWidth+1||minDockWidth);
}
function setDockWidth(width,store=false){
 if(width)document.body.style.setProperty('--right-dock-width',clamp(width,minDockWidth,maxDockWidth())+'px');
 else document.body.style.removeProperty('--right-dock-width');
 if(store){
  storedDockWidth=width;
  try{localStorage.setItem(dockWidthKey,String(width));}catch{}
 }
 updateDockDivider();
}
function resizeDockFromStorage(){setDockWidth(storedDockWidth);}
window.addEventListener('resize',resizeDockFromStorage);
resizeDockFromStorage();
dockDivider.onfocus=updateDockDivider;
dockDivider.ondblclick=()=>setDockWidth(0,true);
dockDivider.onkeydown=event=>{
 const step=event.shiftKey?40:10;
 const width=rightDock.offsetWidth+1;
 const targets={ArrowLeft:width+step,ArrowRight:width-step,Home:minDockWidth,End:maxDockWidth()};
 if(!(event.key in targets))return;
 event.preventDefault();setDockWidth(clamp(targets[event.key],minDockWidth,maxDockWidth()),true);
};
dockDivider.onpointerdown=event=>{
 if(event.button!==0||!event.isPrimary)return;
 event.preventDefault();
 const start=event.clientX,width=rightDock.offsetWidth+1,id=event.pointerId;
 const listeners=new AbortController(),options={signal:listeners.signal};
 let next=storedDockWidth;
 dockDivider.setPointerCapture(id);
 rightDock.classList.add('resizingDock');
 const move=pointer=>{
  if(pointer.pointerId!==id||pointer.clientX===start&&next===storedDockWidth)return;
  next=clamp(width+start-pointer.clientX,minDockWidth,maxDockWidth());
  setDockWidth(next);
 };
 const finish=commit=>{
  listeners.abort();
  rightDock.classList.remove('resizingDock');
  setDockWidth(commit?next:storedDockWidth,commit);
 };
 dockDivider.addEventListener('pointermove',move,options);
 dockDivider.addEventListener('pointerup',pointer=>{if(pointer.pointerId===id){move(pointer);finish(true);}},options);
 dockDivider.addEventListener('lostpointercapture',()=>finish(false),options);
};

function focusLayersOnBoard(layers=selectedLayers()){
 if(home||layers?.length===0)return;
 cancelImageResize?.();finishTransform(true);finishEditing();
 const ids=layers&&new Set(layers.map(layer=>layer.id));
 const items=new Map(current().items.map(layer=>[layer.id,layer]));
 const origin=board.getBoundingClientRect();
 const boxes=[];
 for(const node of board.querySelectorAll('[data-id]:not(.emptyPaint)')){
  const layer=items.get(node.dataset.id);
  let ancestor=layer;
  if(ids)while(ancestor&&!ids.has(ancestor.id))ancestor=items.get(ancestor.parent);
  if(!ancestor)continue;
  if(layer.type==='image'){
   boxes.push(rotatedBox(imageContentBox(layer,node.querySelector('img')),layer.rotation||0));
  }else{
   const rect=node.getBoundingClientRect();
   if(rect.width||rect.height)boxes.push({x:(rect.left-origin.left)/zoom,y:(rect.top-origin.top)/zoom,w:rect.width/zoom,h:rect.height/zoom});
  }
 }
 if(!boxes.length){
  if(ids)toast('Нет видимых объектов на холсте');
  else $('#fit').click();
  return;
 }
 const bounds=unionBoxes(boxes),width=workspace.clientWidth,height=workspace.clientHeight;
 const margin=Math.min(38,width*.1,height*.1);
 zoom=clamp(Math.min((width-2*margin)/Math.max(1,bounds.w),(height-2*margin)/Math.max(1,bounds.h)),minBoardZoom,2);
 panX=width/2-(bounds.x+bounds.w/2)*zoom;
 panY=height/2-(bounds.y+bounds.h/2)*zoom;
 camera();
}
icons.focusLayer='<path d="M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5"/><circle cx="12" cy="12" r="3"/>';
const decorateBeforeLayerFocus=decorateLayers;
decorateLayers=function(){
 decorateBeforeLayerFocus();
 for(const row of $('#layers').querySelectorAll('[data-layer]')){
  if(row.querySelector('.focusLayer'))continue;
  const layer=byId(row.dataset.layer);
  if(!layer)continue;
  const focus=uiButton('Показать на холсте','focusLayer',event=>{
   event.stopPropagation();finishEditing();
   const target=byId(row.dataset.layer);
   if(target){choose(target);selectPaint();focusLayersOnBoard([target]);}
  });
  focus.className='focusLayer';
  row.querySelector('.lock').after(focus);
 }
};
const viewMenuBeforeLayerFocus=menuEntries['Вид'];
menuEntries['Вид']=()=>[
 ['Показать выбранное на холсте',()=>focusLayersOnBoard(),'F'],
 ['Показать всю доску',()=>focusLayersOnBoard(null),'F, F'],
 ...viewMenuBeforeLayerFocus()
];
let lastFocusKey=null;
const resetFocusKey=()=>{lastFocusKey=null;};
window.addEventListener('blur',resetFocusKey);
window.addEventListener('pointerdown',resetFocusKey,true);
window.addEventListener('keydown',event=>{
 if(home||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||event.repeat||
    document.querySelector('dialog[open],.compactInputColor,.appMenuPopup')||editable(event)||
    (keyCode(event)!=='KeyF'&&event.key?.toLowerCase()!=='а')){
  if(!event.repeat)resetFocusKey();
  return;
 }
 const now=performance.now(),project=current().id;
 const doublePress=lastFocusKey?.project===project&&now-lastFocusKey.time<=350;
 lastFocusKey=doublePress?null:{project,time:now};
 event.preventDefault();
 focusLayersOnBoard(doublePress?null:selectedLayers());
},true);
layers();
