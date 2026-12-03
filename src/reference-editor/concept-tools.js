// Snap in viewport coordinates so the tolerance is constant at every zoom.
function snapAxis(box, targets, axis, tolerance = 7) {
 const keys = axis === 'x' ? ['left','right','top','bottom'] : ['top','bottom','left','right'];
 const [start,end,crossStart,crossEnd] = keys;
 const anchors = b => [b[start],(b[start]+b[end])/2,b[end]];
 const overlap = (a,b) => Math.min(a[crossEnd],b[crossEnd])-Math.max(a[crossStart],b[crossStart]);
 let best = null;
 const offer = (delta,guide,priority) => {
  if (Math.abs(delta)>tolerance) return;
  if (!best || Math.abs(delta)<Math.abs(best.delta)-.01 ||
      (Math.abs(Math.abs(delta)-Math.abs(best.delta))<.01 && priority>best.priority)) best={delta,guide,priority};
 };
 const movingAnchors=anchors(box), aligned=[];
 for (const target of targets) {
  if (overlap(box,target)<-250) continue;
  const targetAnchors=anchors(target);
  for (let i=0;i<3;i++) for (let j=0;j<3;j++) {
   if ((i===1)!==(j===1)) continue;
   offer(targetAnchors[j]-movingAnchors[i],{kind:'align',at:targetAnchors[j],start:Math.min(box[crossStart],target[crossStart]),end:Math.max(box[crossEnd],target[crossEnd])},i===j?2:0);
  }
  if(overlap(box,target)>0)aligned.push(target);
 }
 aligned.sort((a,b)=>a[start]-b[start]);
 const size=box[end]-box[start];
 for(let i=1;i<aligned.length;i++){
  const a=aligned[i-1],b=aligned[i];
  const gap=b[start]-a[end];
  const lo=Math.max(box[crossStart],a[crossStart],b[crossStart]),hi=Math.min(box[crossEnd],a[crossEnd],b[crossEnd]);
  if(gap<0||hi<=lo)continue;
  const positions=[
   [a[start]-gap-size,gap,[[a[start]-gap,a[start]],[a[end],b[start]]]],
   [b[end]+gap,gap,[[a[end],b[start]],[b[end],b[end]+gap]]]
  ];
  if(gap>=size){
   const inner=(gap-size)/2;
   positions.push([a[end]+inner,inner,[[a[end],a[end]+inner],[b[start]-inner,b[start]]]]);
  }
  for(const [position,spacing,segments] of positions)offer(position-box[start],{kind:'gap',cross:(lo+hi)/2,spacing,segments},1);
 }
 return best;
}
let snapEnabled=true;
function captureDragSnap(moving){
 if(!moving.size||![...moving.values()].some(({it})=>it.type==='image'))return null;
 const nodes=[...board.querySelectorAll('[data-id]')];
 const boxes=nodes.filter(node=>moving.has(node.dataset.id)).map(node=>node.getBoundingClientRect());
 if(!boxes.length)return null;
 const box={left:Math.min(...boxes.map(b=>b.left)),right:Math.max(...boxes.map(b=>b.right)),top:Math.min(...boxes.map(b=>b.top)),bottom:Math.max(...boxes.map(b=>b.bottom))};
 return {box,targets:nodes.filter(node=>!moving.has(node.dataset.id)&&byId(node.dataset.id)?.type==='image').map(node=>node.getBoundingClientRect()).filter(b=>b.width&&b.height)};
}
function clearSnapGuides(){workspace.querySelector('.snapGuides')?.remove();}
function snapDrag(state,dx,dy,disabled){
 clearSnapGuides();
 if(!state||!snapEnabled||disabled)return {dx,dy};
 const {box,targets}=state, proposed={left:box.left+dx,right:box.right+dx,top:box.top+dy,bottom:box.bottom+dy};
 const horizontal=snapAxis(proposed,targets,'x'),vertical=snapAxis(proposed,targets,'y');
 if(!horizontal&&!vertical)return {dx,dy};
 const root=document.createElement('div'),frame=workspace.getBoundingClientRect();
 root.className='snapGuides';root.setAttribute('aria-hidden','true');workspace.append(root);
 function draw(axis,start,end,cross,label){
  const line=document.createElement('div');line.className='snapRule '+(axis==='x'?'snapHorizontal':'snapVertical');
  if(axis==='x'){line.style.left=start-frame.left+'px';line.style.top=cross-frame.top+'px';line.style.width=Math.max(end-start,1)+'px';}
  else{line.style.left=cross-frame.left+'px';line.style.top=start-frame.top+'px';line.style.height=Math.max(end-start,1)+'px';}
  if(label!==undefined){const tag=document.createElement('span');tag.textContent=label;line.append(tag);line.classList.add('snapDistance');}
  root.append(line);
 }
 for(const [axis,result] of [['x',horizontal],['y',vertical]]){
  if(!result)continue;
  const g=result.guide;
  if(g.kind==='align')draw(axis==='x'?'y':'x',g.start,g.end,g.at);
  else for(const [start,end] of g.segments)draw(axis,start,end,g.cross,Math.round(g.spacing/zoom));
 }
 return {dx:dx+(horizontal?.delta||0),dy:dy+(vertical?.delta||0)};
}
const previousViewMenu=menuEntries['Вид'];
menuEntries['Вид']=()=>[...previousViewMenu(),[snapEnabled?'✓ Привязка картинок':'Привязка картинок',()=>{snapEnabled=!snapEnabled;clearSnapGuides();},'Alt — временно отключить']];

icons.eyedropper='<path d="m13 6 4-4a3 3 0 0 1 4 4l-4 4m-5-5 7 7M11 8l5 5-7 7-5 1 1-5z"/>';
const eyedropperButton=uiButton('Пипетка и палитра (I)','eyedropper',()=>setTool('eyedropper'));
eyedropperButton.className='tool';eyedropperButton.dataset.tool='eyedropper';
toolColumn.querySelector('[data-tool=pen]').before(eyedropperButton);
const paletteBody=document.createElement('div');
paletteBody.id='paletteBody';paletteBody.className='paletteBody';
paletteBody.innerHTML=`
 <div class="paletteContent">
  <section class="paletteSaved" aria-label="Сохранённые образцы"></section>
  <section class="paletteRecent">
   <h3>Недавние</h3>
   <div class="paletteChips" role="group" aria-label="Недавние цвета"></div>
   <p class="paletteEmpty">Здесь появятся цвета пипетки.</p>
  </section>
 </div>
 <div class="paletteDestination" hidden><label>Сохранить в <select aria-label="Папка для сохранения цвета"></select></label></div>
 <div class="paletteActions"><button type="button" class="btn paletteStamp" title="Добавить образец текущего цвета на холст">На холст</button></div>`;
detailPanel.append(paletteBody);
const paletteRecent=paletteBody.querySelector('.paletteRecent');
const paletteSaved=paletteBody.querySelector('.paletteSaved');
const paletteDestination=paletteBody.querySelector('.paletteDestination select');
const paletteTargets=new Map();
const recentPaletteLimit=30;
const paletteDragType='application/x-refdi-swatch';
const collapsedPaletteFolders=new Set();
try{
 for(const id of JSON.parse(localStorage.getItem('refdi-collapsed-palette-folders')||'[]'))collapsedPaletteFolders.add(id);
}catch{}
let renderedPalette=null;
function selectPaletteColor(color){$('#ink').value=color;renderProperties();renderPalette();}
function paletteGroups(project){
 return [{id:'',name:'Сохранённые',colors:project.palette||[]},...(project.paletteFolders||[])];
}
function setPaletteGroupColors(project,group,colors){
 if(group.id)group.colors=colors;
 else project.palette=colors;
}
function rememberPaletteColor(color){
 const project=current(),recent=project.recentPalette||[];
 if(recent[0]!==color){
  project.recentPalette=[color,...recent.filter(hex=>hex!==color)].slice(0,recentPaletteLimit);
  persistBeforeWorkflow();
 }
 selectPaletteColor(color);
}
function savePaletteColor(color,destination=paletteDestination.value,moveSaved=false){
 const project=current();
 const groups=paletteGroups(project),group=groups.find(entry=>entry.id===destination);
 const source=groups.find(entry=>entry.colors.includes(color));
 if(!group||source===group||(source&&!moveSaved))return;
 if(source)setPaletteGroupColors(project,source,source.colors.filter(hex=>hex!==color));
 setPaletteGroupColors(project,group,[...group.colors,color]);
 setPaletteFolderCollapsed(group.id,false);
 persist(source?'Переместить образец':'Сохранить цвет');
 selectPaletteColor(color);
}
function setPaletteFolderCollapsed(id,collapsed){
 if(!id||collapsed===collapsedPaletteFolders.has(id))return;
 if(collapsed)collapsedPaletteFolders.add(id);
 else collapsedPaletteFolders.delete(id);
 try{localStorage.setItem('refdi-collapsed-palette-folders',JSON.stringify([...collapsedPaletteFolders]));}catch{}
}
function renderPaletteChips(root,colors,recent=false){
 root.replaceChildren();
 for(const hex of colors){
  if(!/^#[\da-f]{6}$/i.test(hex))continue;
  const button=document.createElement('button');
  button.type='button';button.className='paletteChip';button.style.backgroundColor=hex;
  button.dataset.color=hex;button.title=hex;button.setAttribute('aria-label',hex);
  button.onclick=()=>selectPaletteColor(hex);
  if(recent)button.oncontextmenu=event=>{
   event.preventDefault();event.stopPropagation();
   const project=current(),rect=button.getBoundingClientRect();
   const groups=paletteGroups(project),destinations=[...groups.slice(1),groups[0]];
   showAppMenu(button,destinations.map(group=>[
    group.id?group.name:'Без папки',
    ()=>{if(!home&&current()===project)savePaletteColor(hex,group.id,true);},
    group.colors.includes(hex)?'✓':''
   ]),{heading:'Сохранить в папку',x:event.clientX||rect.left,y:event.clientY||rect.bottom});
  };
  button.draggable=true;
  button.ondragstart=event=>{event.dataTransfer.setData(paletteDragType,hex);event.dataTransfer.effectAllowed='copyMove';};
  root.append(button);
 }
}
function receivePaletteDrop(event,destination){
 const color=event.dataTransfer.getData(paletteDragType),project=current();
 if(project.recentPalette?.includes(color)||paletteGroups(project).some(group=>group.colors.includes(color))){
  savePaletteColor(color,destination,true);
 }
}
async function namePaletteFolder(id){
 const project=current();
 const folder=project.paletteFolders?.find(entry=>entry.id===id);
 if(id&&!folder)return;
 const name=(await ask(folder?'Название папки образцов':'Новая папка образцов',folder?.name||'Новая папка'))?.trim();
 if(!name||home||current()!==project)return;
 project.paletteFolders ||= [];
 if(folder){
  if(!project.paletteFolders.includes(folder)||name===folder.name)return;
  folder.name=name;
 }else{
  const entry={id:crypto.randomUUID(),name,colors:[]};
  project.paletteFolders.push(entry);
  paletteTargets.set(project.id,entry.id);
 }
 persist(folder?'Переименовать папку образцов':'Создать папку образцов');
 renderPalette();
}
function deletePaletteFolder(id){
 const project=current();
 const folder=project.paletteFolders?.find(entry=>entry.id===id);
 if(!folder)return;
 project.palette=[...new Set([...(project.palette||[]),...folder.colors])];
 project.paletteFolders=project.paletteFolders.filter(entry=>entry!==folder);
 setPaletteFolderCollapsed(folder.id,false);
 persist('Убрать папку образцов');
 renderPalette();
}
function renderPaletteGroup(group){
 const section=document.createElement('section');
 section.className='paletteGroup';section.dataset.folder=group.id;
 const header=document.createElement('div');header.className='paletteGroupHeader';
 const chips=document.createElement('div');chips.className='paletteChips';
 chips.setAttribute('role','group');chips.setAttribute('aria-label',group.name);
 if(group.id){
  const toggle=document.createElement('button');
  toggle.type='button';toggle.className='paletteFolderToggle';
  const label=document.createElement('span');label.textContent=group.name;
  toggle.innerHTML=icon('chevron')+icon('folder');toggle.append(label);toggle.title=group.name;
  const sync=()=>{chips.hidden=collapsedPaletteFolders.has(group.id);toggle.setAttribute('aria-expanded',String(!chips.hidden));};
  toggle.onclick=()=>{setPaletteFolderCollapsed(group.id,!chips.hidden);sync();};
  sync();
  const rename=uiButton('Переименовать папку','pen',()=>namePaletteFolder(group.id));
  const remove=uiButton('Убрать папку, сохранив её цвета','trash',()=>deletePaletteFolder(group.id));
  header.append(toggle,rename,remove);
 }else{
  const heading=document.createElement('h3');heading.textContent=group.name;header.append(heading);
 }
 renderPaletteChips(chips,group.colors);
 section.append(header,chips);
 section.ondragover=event=>{
  if(!event.dataTransfer.types.includes(paletteDragType))return;
  event.preventDefault();section.classList.add('paletteDrop');
 };
 section.ondragleave=event=>{if(!section.contains(event.relatedTarget))section.classList.remove('paletteDrop');};
 section.ondrop=event=>{
  section.classList.remove('paletteDrop');
  if(!event.dataTransfer.types.includes(paletteDragType))return;
  event.preventDefault();receivePaletteDrop(event,group.id);
 };
 return section;
}
function renderPalette(){
 workspace.classList.toggle('eyedropperMode',tool==='eyedropper');
 if(tool==='eyedropper')toolIndicator.innerHTML=icon('eyedropper');
 if(home)return;
 const project=current(),color=$('#ink').value,groups=paletteGroups(project);
 const recent=(project.recentPalette||[]).slice(0,recentPaletteLimit);
 const key=JSON.stringify([project.id,groups,recent]);
 if(key!==renderedPalette){
  renderedPalette=key;
  renderPaletteChips(paletteRecent.querySelector('.paletteChips'),recent,true);
  paletteRecent.hidden=recent.length===0;
  paletteRecent.querySelector('.paletteEmpty').hidden=recent.length>0;
  paletteSaved.replaceChildren(...groups.map(renderPaletteGroup));
  paletteDestination.replaceChildren(...groups.map(group=>new Option(group.name,group.id)));
  paletteDestination.closest('.paletteDestination').hidden=groups.length===1;
  paletteDestination.value=groups.find(group=>group.id===paletteTargets.get(project.id))?.id||'';
 }
 for(const chip of paletteBody.querySelectorAll('.paletteChip'))chip.setAttribute('aria-pressed',String(chip.dataset.color===color));
 const saved=groups.some(group=>group.colors.includes(color));
 paletteRemove.disabled=!saved;
 paletteAdd.disabled=saved;
 paletteAdd.style.setProperty('--palette-color',color);
}
paletteDestination.onchange=()=>paletteTargets.set(current().id,paletteDestination.value);
const paletteAdd=uiButton('Добавить текущий цвет','plus',()=>savePaletteColor($('#ink').value));
paletteAdd.className='paletteAdd';
const paletteRemove=uiButton('Удалить выбранный образец','trash',()=>{
 const project=current(),color=$('#ink').value;
 const group=paletteGroups(project).find(entry=>entry.colors.includes(color));
 if(!group)return;
 setPaletteGroupColors(project,group,group.colors.filter(hex=>hex!==color));
 persist('Убрать цвет из палитры');renderPalette();
});
paletteRemove.className='paletteRemove';
const paletteNewFolder=uiButton('Новая папка образцов','folder',()=>namePaletteFolder());
paletteNewFolder.className='paletteNewFolder';
paletteBody.querySelector('.paletteActions').append(paletteNewFolder,paletteAdd,paletteRemove);
paletteBody.querySelector('.paletteStamp').onclick=()=>{
 const color=$('#ink').value, bounds=workspace.getBoundingClientRect();
 const w=64,h=64, x=(bounds.width/2-panX)/zoom-w/2,y=(bounds.height/2-panY)/zoom-h/2;
 const layer={id:crypto.randomUUID(),type:'rect',name:color.toUpperCase(),x,y,w,h,color,fillEnabled:true,strokeWidth:0};
 current().items.push(layer);choose(layer);setTool('select');render();persist('Образец цвета');
};
const beforeConceptTool=setTool;
setTool=function(next){
 beforeConceptTool(next);
 if(!home&&next==='eyedropper')showInspectorPanel('palette');
 renderPalette();
};
const beforeConceptRender=render;
render=function(){beforeConceptRender();renderPalette();};
const windowMenuBeforePalette=menuEntries['Окно'];
menuEntries['Окно']=()=>[...windowMenuBeforePalette(),['Цвет',()=>{toggleLayers(true);showInspectorPanel('palette');}]];
// Capture is asynchronous. Ignore late samples after a tool or project change.
let lastSample=0;
workspace.addEventListener('pointerdown',async e=>{
 if(home||tool!=='eyedropper'||space||e.button!==0)return;
 e.preventDefault();e.stopPropagation();
 const projectId=current().id, request=++lastSample;
 try{
  if(!window.refdi?.sampleColor)throw Error('Пипетка доступна в приложении RefDi');
  const color=await window.refdi.sampleColor(e.clientX,e.clientY);
  if(request===lastSample&&!home&&current().id===projectId&&tool==='eyedropper'){rememberPaletteColor(color);setTool('pen');}
 }catch(error){if(request===lastSample)toast(error.message);}
},true);
renderPalette();

// A marquee begins only on empty canvas space. Workspace capture keeps the
// gesture alive if the pointer crosses a layer or leaves the canvas.
workspace.addEventListener('pointerdown',event=>{
 if(home||tool!=='select'||workspace.classList.contains('quickPlacement')||event.target.closest('[role=toolbar],.boardComments')||space||transformSession||event.button!==0||!event.isPrimary)return;
 if(event.target.closest('[data-id],button,input,select,.radiusControls,.transformBox'))return;
 event.preventDefault();event.stopPropagation();
 finishEditing();
 document.activeElement?.blur();
 const original=new Set(chosen),originalPrimary=selected,originalAnchor=layerRangeAnchor;
 const frame=workspace.getBoundingClientRect(),pointerId=event.pointerId;
 // Sample each connector once, in screen coordinates, for this selection gesture.
 const candidates=[...board.querySelectorAll('[data-id]:not(.emptyPaint)')].flatMap(node=>{
  const layer=byId(node.dataset.id),bounds=node.getBoundingClientRect();
  if(!layer||inherited(layer,'hidden')||inherited(layer,'locked')||!bounds.width||!bounds.height)return [];
  const path=node.querySelector('.connectorStroke');
  if(!path)return [{id:layer.id,bounds}];
  const matrix=path.getScreenCTM(),length=path.getTotalLength();
  const steps=Math.max(1,Math.min(8192,Math.ceil(length*zoom/3)));
  const points=Array.from({length:steps+1},(_,i)=>path.getPointAtLength(length*i/steps).matrixTransform(matrix));
  return [{id:layer.id,bounds,points,pad:(layer.strokeWidth||2.5)*zoom/2}];
 });
 let marquee=null;
 const updateSelection=(ids,primary)=>{
  if(primary===selected&&ids.size===chosen.size&&[...ids].every(id=>chosen.has(id)))return;
  chosen=ids;selected=primary;
  layerRangeAnchor=primary?{project:current().id,id:primary}:null;
  selectPaint();syncOpacity();
 };
 const update=pointer=>{
  if(pointer.pointerId!==pointerId)return;
  if(!marquee&&Math.hypot(pointer.clientX-event.clientX,pointer.clientY-event.clientY)<4)return;
  if(!marquee){
   marquee=document.createElement('div');marquee.className='boardMarquee';
   marquee.setAttribute('aria-hidden','true');workspace.append(marquee);
   updateImageSelectionBox();
  }
  const x=clamp(pointer.clientX,frame.left,frame.right),y=clamp(pointer.clientY,frame.top,frame.bottom);
  const left=Math.min(event.clientX,x),top=Math.min(event.clientY,y),right=Math.max(event.clientX,x),bottom=Math.max(event.clientY,y);
  Object.assign(marquee.style,{left:left-frame.left+'px',top:top-frame.top+'px',width:right-left+'px',height:bottom-top+'px'});
  const matches=candidates.filter(({bounds:b,points,pad=0})=>{
   if(left>b.right+pad||right<b.left-pad||top>b.bottom+pad||bottom<b.top-pad)return false;
   return !points||points.some((p,i)=>{
    if(!i)return false;
    const a=points[i-1],dx=p.x-a.x,dy=p.y-a.y;
    const range=(v,delta,lo,hi)=>delta?[(lo-v)/delta,(hi-v)/delta].sort((u,w)=>u-w):v>=lo&&v<=hi?[-Infinity,Infinity]:[Infinity,-Infinity];
    const [x0,x1]=range(a.x,dx,left-pad,right+pad),[y0,y1]=range(a.y,dy,top-pad,bottom+pad);
    return Math.max(0,x0,y0)<=Math.min(1,x1,y1);
   });
  }).map(({id})=>id);
  const ids=new Set(pointer.shiftKey?[...original,...matches]:matches);
  updateSelection(ids,matches.at(-1)||(ids.has(originalPrimary)?originalPrimary:null));
 };
 const cleanup=()=>{
  workspace.removeEventListener('pointermove',update);
  workspace.removeEventListener('pointerup',finish);
  workspace.removeEventListener('pointercancel',cancel);
  workspace.removeEventListener('lostpointercapture',cancel);
  window.removeEventListener('keydown',escape,true);
  window.removeEventListener('blur',cancel);
  marquee?.remove();
  updateImageSelectionBox();
  if(workspace.hasPointerCapture(pointerId))workspace.releasePointerCapture(pointerId);
 };
 const finish=pointer=>{
  if(pointer.pointerId!==pointerId)return;
  update(pointer);
  if(!marquee&&!pointer.shiftKey)updateSelection(new Set(),null);
  cleanup();
 };
 const cancel=()=>{
  cleanup();
  updateSelection(original,originalPrimary);
  layerRangeAnchor=originalAnchor;
  refdiPointerBusy=false;
 };
 const escape=key=>{if(key.key==='Escape')cancel();};
 workspace.setPointerCapture(pointerId);
 workspace.addEventListener('pointermove',update);
 workspace.addEventListener('pointerup',finish);
 workspace.addEventListener('pointercancel',cancel);
 workspace.addEventListener('lostpointercapture',cancel);
 window.addEventListener('keydown',escape,true);
 window.addEventListener('blur',cancel);
},true);

// The foreground swatch is another view of the existing drawing color.
icons.textTool='<path d="M5 5h14M12 5v14M9 19h6"/>';
const textToolButton=toolColumn.querySelector('[data-tool=text]');
textToolButton.innerHTML=icon('textTool');
textToolButton.setAttribute('aria-label','Текст (T)');

const toolColors=document.createElement('div');
toolColors.className='toolColorPair';
toolColors.setAttribute('role','group');
toolColors.setAttribute('aria-label','Цвета рисования');
const primaryInk=$('#ink'),secondaryInk=document.createElement('input');
secondaryInk.type='color';secondaryInk.hidden=true;secondaryInk.value='#000000';
toolColors.append(secondaryInk);
function colorSwatch(input,label,className){
 const swatch=document.createElement('button');
 swatch.type='button';swatch.className='toolColorSwatch '+className;
 swatch.onclick=()=>openColorPicker(input,swatch);
 toolColors.append(swatch);
 return ()=>{
  swatch.style.setProperty('--swatch',input.value);
  swatch.title=label+' '+input.value.toUpperCase();
  swatch.setAttribute('aria-label',swatch.title);
 };
}
const showSecondary=colorSwatch(secondaryInk,'Дополнительный цвет','toolColorSecondary');
const showPrimary=colorSwatch(primaryInk,'Основной цвет','toolColorPrimary');
icons.swapInk='<path d="M5 5h9a4 4 0 0 1 4 4v3m-3-3 3 3 3-3M19 19h-9a4 4 0 0 1-4-4v-3m3 3-3-3-3 3"/>';
const swapInk=uiButton('Поменять цвета местами','swapInk',()=>{
 [primaryInk.value,secondaryInk.value]=[secondaryInk.value,primaryInk.value];
 renderProperties();renderPalette();
});
swapInk.className='toolColorSwap';toolColors.append(swapInk);toolColumn.append(toolColors);
try{
 const saved=JSON.parse(localStorage.getItem('refdi-tool-colors')||'null');
 if(/^#[0-9a-f]{6}$/i.test(saved?.primary||''))primaryInk.value=saved.primary;
 if(/^#[0-9a-f]{6}$/i.test(saved?.secondary||''))secondaryInk.value=saved.secondary;
}catch{}
function syncToolColors(){
 showPrimary();showSecondary();
 try{localStorage.setItem('refdi-tool-colors',JSON.stringify({primary:primaryInk.value,secondary:secondaryInk.value}));}catch{}
}
const renderPaletteBeforeSwatches=renderPalette;
renderPalette=function(){renderPaletteBeforeSwatches();syncToolColors();};
document.addEventListener('input',event=>{
 if(event.target===primaryInk||event.target===secondaryInk||event.target.dataset?.property==='brushColor')renderPalette();
});
renderPalette();
