// Details taken from the supplied editor and library screenshots.
icons.rect='<rect x="3" y="3" width="18" height="18"/>';
icons.filter='<path d="M3 4h18l-7 8v8l-4-2v-6Z"/>';
icons.layer='<path d="M5 3h10l4 4v14H5Z"/><path d="M15 3v5h5"/>';
icons.trash='<path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7"/>';
icons.screen='<rect x="3" y="3" width="18" height="13" rx="1"/><path d="M12 16v5M7 21h10"/>';
icons.hand='<path d="M8 13V5a2 2 0 0 1 4 0v7M12 11V4a2 2 0 0 1 4 0v8M16 11V6a2 2 0 0 1 4 0v9c0 5-3 7-7 7-3 0-5-2-7-5l-3-4a2 2 0 0 1 3-2l2 2"/>';
icons.minimize='<path d="M5 12h14"/>';icons.maximize='<rect x="5" y="5" width="14" height="14"/>';

icons.eraser='<path d="m4 13 9-9a2 2 0 0 1 3 0l5 5a2 2 0 0 1 0 3l-7 8H9l-5-5a1.5 1.5 0 0 1 0-2Z"/><path d="m9 8 8 8M14 20h7"/>';
const rectButton=uiButton('Прямоугольник (R)','rect',()=>setTool('rect'));rectButton.className='tool';rectButton.dataset.tool='rect';
for(const type of ['select','hand','text','pen'])toolColumn.append(toolColumn.querySelector(`[data-tool="${type}"]`));toolColumn.append(rectButton);
toolColumn.querySelector('[data-tool=hand]').innerHTML=icon('hand');
colorGroup.className='contextColors';options.append(colorGroup);
const updateContext=()=>{colorGroup.hidden=!['pen','rect'].includes(tool);colorGroup.querySelector('label:last-child').hidden=true;};
const toolBeforePolish=setTool;setTool=function(t){toolBeforePolish(t);if(t==='eraser')toolIndicator.innerHTML=icon('eraser');if(t==='rect')toolIndicator.innerHTML=icon('rect');if(t==='select')toolIndicator.textContent='T';updateContext();};
const downBeforePolish=board.onpointerdown;
board.onpointerdown=e=>{if(tool!=='rect')return downBeforePolish(e);if(e.button!==0)return;e.preventDefault();const r=board.getBoundingClientRect(),start={x:(e.clientX-r.left)/zoom,y:(e.clientY-r.top)/zoom};const it={id:crypto.randomUUID(),type:'rect',name:'Прямоугольник',x:start.x,y:start.y,w:1,h:1,color:$('#ink').value,...shapeDefaults};current().items.push(it);chosen=new Set([it.id]);selected=it.id;render();board.setPointerCapture(e.pointerId);const node=board.querySelector(`[data-id="${it.id}"]`);
 const move=v=>{let dx=(v.clientX-r.left)/zoom-start.x,dy=(v.clientY-r.top)/zoom-start.y;if(v.shiftKey){const side=Math.max(Math.abs(dx),Math.abs(dy));dx=Math.sign(dx||1)*side;dy=Math.sign(dy||1)*side;}it.x=start.x+Math.min(0,dx);it.y=start.y+Math.min(0,dy);it.w=Math.max(1,Math.abs(dx));it.h=Math.max(1,Math.abs(dy));position(node,it);decorateShape(it,node);};
 const end=()=>{board.removeEventListener('pointermove',move);board.removeEventListener('pointerup',end);board.removeEventListener('pointercancel',end);if(it.w<4&&it.h<4){it.w=160;it.h=100;}persist();setTool('select');render();};board.addEventListener('pointermove',move);board.addEventListener('pointerup',end);board.addEventListener('pointercancel',end);
};

// Filter icon and header close button, with a menu command to show the dock again.
const filterRow=document.createElement('div');filterRow.className='layerFilterRow';const funnel=document.createElement('span');funnel.innerHTML=icon('filter');layerFilter.before(filterRow);filterRow.append(funnel,layerFilter);
const dockClose=uiButton('Скрыть панель слоёв','close',()=>toggleLayers(false));dockClose.className='dockClose';$('.inspector>.inspectTitle').append(dockClose);
function toggleLayers(visible){$('.inspector').hidden=!visible;document.body.classList.toggle('layersCollapsed',!visible);}
const windowMenuBeforePolish=menuEntries['Окно'];menuEntries['Окно']=()=>[...windowMenuBeforePolish(),[$('.inspector').hidden?'Показать слои':'Скрыть слои',()=>toggleLayers($('.inspector').hidden)]];
const footerButtons=[...layerFooter.children];footerButtons.slice(1).forEach(b=>b.remove());
const newTextLayer=()=>{if(home)return;finishEditing();setTool('text');const r=board.getBoundingClientRect();downBeforePolish({button:0,target:board,clientX:r.left+Math.max(40,workspace.clientWidth*.2),clientY:r.top+Math.max(40,workspace.clientHeight*.2),preventDefault(){}});};
const deleteLayers=()=>{if(home)return;finishEditing();const ids=new Set([...chosen,selected].filter(Boolean));const deleted=new Set();for(const id of ids){const it=byId(id);if(!it||inherited(it,'locked'))continue;const subtree=[it,...descendants(id)];if(subtree.some(v=>inherited(v,'locked')))continue;subtree.forEach(v=>deleted.add(v.id));}if(!deleted.size)return;current().items=current().items.filter(v=>!deleted.has(v.id));chosen.clear();selected=null;render();persist();};
layerFooter.append(uiButton('Новый текстовый слой','layer',newTextLayer),uiButton('Удалить выделенные слои','trash',deleteLayers));
const oldDecorate=decorateLayers;decorateLayers=function(){oldDecorate();for(const row of document.querySelectorAll('[data-layer]')){const it=byId(row.dataset.layer);const depth=(parseFloat(row.style.paddingLeft)||6)-6;row.style.setProperty('--indent',Math.max(0,depth)+'px');row.classList.toggle('folderRow',it?.type==='group');if(it?.type==='rect')row.querySelector('.fold').innerHTML=icon('rect');}};

// Plain zoom selector in the status bar, as in the reference.
const zoomChoice=document.createElement('select');zoomChoice.className='zoomChoice';zoomChoice.setAttribute('aria-label','Масштаб доски');for(const n of [10,25,50,75,100,125,150,200,300,400]){const o=document.createElement('option');o.value=n;o.textContent=n+'%';zoomChoice.append(o);}zoomChoice.onchange=()=>changeZoom(Number(zoomChoice.value)/100);zoomControls.append(zoomChoice);
const cameraBeforePolish=camera;camera=function(){cameraBeforePolish();const n=Math.round(zoom*100);if(![...zoomChoice.options].some(o=>Number(o.value)===n)){const o=document.createElement('option');o.value=n;o.textContent=n+'%';zoomChoice.append(o);}zoomChoice.value=n;};
const propsBeforePolish=textProperties;textProperties=function(){propsBeforePolish();const color=$('#textProperties input[type=color]');if(color&&!color.closest('.textColorControl')){const wrap=document.createElement('span');wrap.className='textColorControl';color.before(wrap);wrap.append(color);const arrow=document.createElement('span');arrow.textContent='⌄';arrow.className='swatchArrow';wrap.append(arrow);}};
async function boardBackground(){const d=document.createElement('dialog'),form=document.createElement('form');form.method='dialog';const label=document.createElement('label');label.textContent='Цвет фона доски';const input=document.createElement('input');input.type='color';input.value=current().bg;const buttons=document.createElement('div');buttons.className='dialogActions';const cancel=document.createElement('button');cancel.className='btn';cancel.type='button';cancel.textContent='Отмена';cancel.onclick=()=>d.close();const apply=document.createElement('button');apply.className='btn primary';apply.textContent='Применить';buttons.append(cancel,apply);form.append(label,input,buttons);d.append(form);document.body.append(d);form.onsubmit=()=>{$('#bg').value=input.value;$('#bg').oninput({target:input});};d.onclose=()=>d.remove();d.showModal();}
const viewMenuBeforePolish=menuEntries['Вид'];menuEntries['Вид']=()=>[...viewMenuBeforePolish(),['Цвет фона доски…',boardBackground]];
