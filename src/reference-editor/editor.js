const connectionSides = { left: [0, .5], right: [1, .5], top: [.5, 0], bottom: [.5, 1] };
function anchorPosition(item, side) {
 const [xf,yf]=connectionSides[side]||connectionSides.right;
 const width=item.w||90,height=item.h||Math.max(32,(item.size||22)*1.4);
 const center={x:item.x+width/2,y:item.y+height/2};
 const x=(xf-.5)*width,y=(yf-.5)*height,angle=(item.rotation||0)*Math.PI/180;
 return {x:center.x+x*Math.cos(angle)-y*Math.sin(angle),y:center.y+x*Math.sin(angle)+y*Math.cos(angle)};
}
function connectionBox(from,to) {
 return {x:Math.min(from.x,to.x),y:Math.min(from.y,to.y),w:Math.max(1,Math.abs(to.x-from.x)),
  h:Math.max(1,Math.abs(to.y-from.y)),flipX:to.x<from.x,flipY:to.y<from.y};
}
function connectorEndpointBox(from,to) {
 return {...connectionBox(from,to),w:Math.abs(to.x-from.x),h:Math.abs(to.y-from.y)};
}
function connectorPortGeometry(target,side) {
 const point=anchorPosition(target,side);
 const opposite={left:'right',right:'left',top:'bottom',bottom:'top'};
 const across=anchorPosition(target,opposite[side]||'left');
 const length=connectorDistance(across,point)||1;
 const box=target.rotation?rotatedBox({x:target.x,y:target.y,w:target.w,h:target.h},target.rotation):target;
 return {point,box,direction:{x:(point.x-across.x)/length,y:(point.y-across.y)/length}};
}
function connectorPorts(item,items) {
 return ['fromAnchor','toAnchor'].map(key=>{
  const anchor=item[key],target=anchor&&items.find(candidate=>candidate.id===anchor.id);
  return target&&target!==item&&!isDiagramLine(target)?connectorPortGeometry(target,anchor.side):null;
 });
}
function connectionEndpoints(item,ports=connectorPorts(item,current().items)) {
 const a=(item.rotation||0)*Math.PI/180,center={x:item.x+item.w/2,y:item.y+item.h/2};
 const offset={x:(item.flipX?-1:1)*item.w/2,y:(item.flipY?-1:1)*item.h/2};
 const dx=offset.x*Math.cos(a)-offset.y*Math.sin(a),dy=offset.x*Math.sin(a)+offset.y*Math.cos(a);
 return [ports[0]?.point||{x:center.x-dx,y:center.y-dy},ports[1]?.point||{x:center.x+dx,y:center.y+dy}];
}
function resolvedDiagram(item,items=current().items) {
 if(!isDiagramLine(item)||item.path)return item;
 const ports=connectorPorts(item,items);
 const [from,to]=connectionEndpoints(item,ports);
 const geometry=connectorGeometry(from,to,ports,item.connectorRoute,item.connectorBend,item.diagramShape==='arrow',item.strokeWidth||3,item.arrowStart);
 return {...item,...geometry,rotation:0};
}
function diagramPath(it) {
 const {w,h}=it,mx=w/2,my=h/2;
 const polygons={hex:[[.25,0],[.75,0],[1,.5],[.75,1],[.25,1],[0,.5]],slant:[[.2,0],[1,0],[.8,1],[0,1]],
  chev:[[0,0],[.7,0],[1,.5],[.7,1],[0,1],[.3,.5]],trap:[[0,0],[1,0],[.76,1],[.24,1]],pent:[[.5,0],[1,.38],[.8,1],[.2,1],[0,.38]]};
 if(it.diagramShape==='star')polygons.star=Array.from({length:10},(_,n)=>{const a=(n*36-90)*Math.PI/180,r=n%2?.22:.5;return [.5+r*Math.cos(a),.5+r*Math.sin(a)]});
 if(polygons[it.diagramShape])return polygons[it.diagramShape].map(([x,y],i)=>(i?'L':'M')+(x*w)+' '+(y*h)).join(' ')+' Z';
 switch(it.diagramShape){
  case 'doc': return `M0 0 H${w} V${h*.88} Q${w*.75} ${h*.72} ${mx} ${h*.88} T0 ${h*.88} Z`;
  case 'capsule': {const r=Math.min(mx,my);return `M${r} 0 H${w-r} A${r} ${r} 0 0 1 ${w} ${r} V${h-r} A${r} ${r} 0 0 1 ${w-r} ${h} H${r} A${r} ${r} 0 0 1 0 ${h-r} V${r} A${r} ${r} 0 0 1 ${r} 0Z`;}
  case 'ellipse': return 'M 0 '+my+' A '+mx+' '+my+' 0 1 0 '+w+' '+my+' A '+mx+' '+my+' 0 1 0 0 '+my+' Z';
  case 'diamond': return 'M '+mx+' 0 L '+w+' '+my+' '+mx+' '+h+' 0 '+my+' Z';
  case 'triangle': return 'M '+mx+' 0 L '+w+' '+h+' 0 '+h+' Z';
  case 'triangle-down': return `M 0 0 H ${w} L ${mx} ${h} Z`;
  case 'cylinder': {
   const cap=Math.min(h/4,w/5);
   return `M 0 ${cap} A ${mx} ${cap} 0 0 1 ${w} ${cap} V ${h-cap} A ${mx} ${cap} 0 0 1 0 ${h-cap} Z M ${w} ${cap} A ${mx} ${cap} 0 0 1 0 ${cap}`;
  }
  case 'line':
  case 'arrow': return resolvedDiagram(it).path;
  default: return null;
 }
}
function isDiagramLine(it){return ['line','arrow'].includes(it.diagramShape);}
function diagramStrokeDash(it,width){
 return it.strokeStyle==='Пунктирная'?[width*3,width*2]:it.strokeStyle==='Точечная'?[0,width*2]:[];
}
// Geometry is shared by canvas shapes and project thumbnails.
function rectStrokeGeometry(it){const width=Math.max(0,it.strokeWidth||0),align=it.strokeAlign||'Внутрь',offset=align==='Наружу'?-width/2:align==='По центру'?0:width/2;return {x:offset,y:offset,w:Math.max(0,it.w-2*offset),h:Math.max(0,it.h-2*offset),radius:Math.max(0,Math.min(it.radius||0,it.w/2,it.h/2)-offset),width,align,expand:align==='Наружу'?width:align==='По центру'?width/2:0};}
// Shared layer operations. Array order is back-to-front; folders own subtrees.
let chosen = new Set(), editing = null;
const textDefaults={size:24,color:'#eeeeee',font:'Segoe UI',bold:false};
const byId = id => current().items.find(i => i.id === id);
function descendants(id) { return current().items.filter(i => i.parent === id).flatMap(i => [i, ...descendants(i.id)]); }
function inherited(it, flag) { return !!it?.[flag] || !!(it?.parent && inherited(byId(it.parent), flag)); }
function stack(parent = undefined) { return current().items.filter(i => (i.parent || undefined) === parent).flatMap(i => i.type === 'group' ? stack(i.id) : [i]); }
let layerRangeAnchor=null;
function choose(it, extend = false) { layerRangeAnchor={project:current().id,id:it.id}; if (!extend) chosen.clear(); if (extend && chosen.has(it.id)) chosen.delete(it.id); else chosen.add(it.id); selected = it.id; }
function layerStrokes(it){return it.type==='paint'?(it.strokes||[]):it.type==='stroke'?[it]:[];}
function strokeBounds(it) {let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;for(const stroke of layerStrokes(it).filter(stroke=>!stroke.erase))for(const p of stroke.points||[]){const pad=Math.max(8,(stroke.width||3)/2+2);const px=pad*(stroke.scaleX||1),py=pad*(stroke.scaleY||1);minX=Math.min(minX,p.x-px);minY=Math.min(minY,p.y-py);maxX=Math.max(maxX,p.x+px);maxY=Math.max(maxY,p.y+py);}return Number.isFinite(minX)?{x:minX,y:minY,w:maxX-minX,h:maxY-minY}:{x:it.x||0,y:it.y||0,w:32,h:32};}
function position(el,it) { const b=['stroke','paint'].includes(it.type)?strokeBounds(it):resolvedDiagram(it);el.style.left=b.x+'px';el.style.top=b.y+'px';if(['image','stroke','paint','rect'].includes(it.type)){el.style.width=b.w+'px';el.style.height=b.h+'px';} }
function renderPaintNode(it,el){
 const b=strokeBounds(it),ns='http://www.w3.org/2000/svg';
 position(el,it);
 const svg=document.createElementNS(ns,'svg'),defs=document.createElementNS(ns,'defs');
 svg.setAttribute('viewBox',`0 0 ${b.w} ${b.h}`);
 svg.append(defs);
 let ink=document.createElementNS(ns,'g'),index=0,hasInk=false;
 const pathFor=stroke=>{
  const points=stroke.points||[],attrs={stroke:stroke.erase?'black':stroke.color||'#ff526d','stroke-width':stroke.width||3,'stroke-linecap':'round','stroke-linejoin':'round',fill:'none'};
  const line=document.createElementNS(ns,'polyline');
  const sx=stroke.scaleX||1,sy=stroke.scaleY||1;
  line.setAttribute('transform',`scale(${sx} ${sy})`);
  line.setAttribute('points',points.map(p=>`${(p.x-b.x)/sx},${(p.y-b.y)/sy}`).join(' '));
  for(const [key,value] of Object.entries(attrs))line.setAttribute(key,value);
  return line;
 };
 for(const stroke of layerStrokes(it)){
  if(!stroke.points?.length)continue;
  const line=pathFor(stroke);
  if(!stroke.erase){ink.append(line);hasInk=true;continue;}
  if(!hasInk)continue;
  const mask=document.createElementNS(ns,'mask'),rect=document.createElementNS(ns,'rect');
  mask.id='refdi-erase-'+it.id+'-'+index++;
  for(const [key,value] of Object.entries({maskUnits:'userSpaceOnUse',x:0,y:0,width:b.w,height:b.h}))mask.setAttribute(key,value);
  for(const [key,value] of Object.entries({width:b.w,height:b.h,fill:'white'}))rect.setAttribute(key,value);
  mask.append(rect,line);defs.append(mask);
  ink.setAttribute('mask','url(#'+mask.id+')');
  const next=document.createElementNS(ns,'g');next.append(ink);ink=next;
 }
 svg.append(ink);el.replaceChildren(svg);
 el.classList.toggle('emptyPaint',!hasInk);
}
function stickyAuthor(it){return it.authorName || window.refdi.bootstrap.authorName || 'Пользователь'}
function stickyInk(it,background){
  const ink=it.color||'#202634';
  if(it.customTextColor||ink!=='#202634'||(it.fillEnabled!==false&&(it.fillOpacity??1)===1))return ink;
  const alpha=it.fillEnabled===false?0:it.fillOpacity;
  const rgb=color=>[1,3,5].map(n=>parseInt(color.slice(n,n+2),16)/255);
  const paper=rgb(it.sticky),canvas=rgb(background||'#252525');
  const linear=paper.map((v,i)=>v*alpha+canvas[i]*(1-alpha)).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  return .2126*linear[0]+.7152*linear[1]+.0722*linear[2]<.18?'#ffffff':ink;
}
function renderedTextColor(color,opacity=1){
  return opacity===1?color:'color-mix(in srgb, '+color+' '+(100*clamp(opacity,0,1))+'%, transparent)';
}
function textStyle(el,it){el.style.textDecoration=it.strike?'line-through':'';el.style.textAlign=it.align||'';if(el.classList.contains('boardShapeLabel'))el.style.justifyContent=({left:'flex-start',right:'flex-end'})[it.align]||'center';el.style.color=renderedTextColor(it.sticky?stickyInk(it,current().bg):it.color,it.textOpacity);if(it.sticky)el.style.setProperty('--author-color',stickyInk(it,current().bg));el.style.fontSize=(it.size||22)+'px';el.style.fontWeight=it.bold?'700':'400';el.style.fontFamily=it.font||'Segoe UI';}
function automaticGridColor(project){
  if(!project.customBackground && ['#202329','#252525'].includes(project.bg))return 'var(--hub-muted)';
  const [r,g,b]=[1,3,5].map(i=>parseInt((project.bg||'#252525').slice(i,i+2),16));
  return .2126*r+.7152*g+.0722*b>135?'#344353':'#b3c1d0';
}
render = function() {
 projects();const p=current();$('#projectTitle').textContent=p.name;$('#renameProject').value=p.name;workspace.style.backgroundColor=p.bg;workspace.style.setProperty('--grid-color',p.gridColor||automaticGridColor(p));workspace.style.setProperty('--grid-alpha',(100-clamp(p.gridTransparency??65,0,100))+'%');workspace.style.setProperty('--board-chosen-bg',p.customBackground?p.bg:'var(--hub-board)');$('#bg').value=p.bg;board.replaceChildren();
 const empty=document.createElement('div');empty.className='empty';empty.innerHTML='<div class="emptyIcon">▧</div><h2>Ваша доска референсов</h2><p>Перетащите картинки или добавьте их кнопкой выше.<br>Текст вводится прямо на доске.</p>';empty.hidden=p.items.some(i=>i.type!=='group');board.append(empty);
 stack().forEach(it=>{
  if(inherited(it,'hidden'))return;
  const el=document.createElement('div');el.dataset.id=it.id;el.className=it.type==='image'?'card':it.type==='text'?'note':it.type==='rect'?'figure':'strokeItem';position(el,it);if(chosen.has(it.id)||selected===it.id)el.classList.add('sel');if(inherited(it,'locked'))el.classList.add('locked');
  if(it.type==='image'){const img=document.createElement('img');img.src=it.data;img.draggable=false;if(it.imageFit==='fill')img.style.objectFit='fill';el.append(img);img.alt=it.name||'Референс';applyImageStyle(img,it.imageStyle);const rz=document.createElement('span');rz.className='resize';el.append(rz);rz.onpointerdown=e=>{if(!inherited(it,'locked'))resizeStart(e,it,el)};}
  if(it.type==='rect'){if(isDiagramLine(it))el.classList.add('boardConnector');el.style.background=it.color;const rz=document.createElement('span');rz.className='resize';el.append(rz);rz.onpointerdown=e=>{if(!inherited(it,'locked'))resizeStart(e,it,el)};}
  if(it.type==='text'){el.textContent=it.text;textStyle(el,it);if(it.sticky){el.classList.add('boardSticky');el.dataset.author=stickyAuthor(it);el.style.backgroundColor=it.fillEnabled===false?'transparent':`color-mix(in srgb, ${it.sticky} ${100*(it.fillOpacity??1)}%, transparent)`;el.style.minHeight=it.h+'px';}if(it.sticker)el.classList.add('boardSticker');el.ondblclick=e=>{e.stopPropagation();if(!it.sticker&&!inherited(it,'locked'))editText(it,el)};}
  if(it.type==='stroke'||it.type==='paint')renderPaintNode(it,el);
  el.onpointerdown=e=>{if(editing===it.id){e.stopPropagation();return;}if(tool==='text'&&it.type==='text'&&!it.sticker&&!inherited(it,'locked')){e.preventDefault();e.stopPropagation();editText(it,el);return;}itemDown(e,it,el)};board.append(el);
 });
 const live=document.createElementNS('http://www.w3.org/2000/svg','svg');live.classList.add('stroke');live.style.zIndex='99999';live.style.overflow='visible';board.append(live);layers();textProperties();camera();
};
function selectPaint(){board.querySelectorAll('[data-id]').forEach(el=>el.classList.toggle('sel',chosen.has(el.dataset.id)));document.querySelectorAll('[data-layer]').forEach(el=>el.classList.toggle('active',chosen.has(el.dataset.layer)));textProperties();}
itemDown=function(e,it,el){
 if(tool!=='select'||editing===it.id||e.target.classList.contains('resize'))return;e.stopPropagation();if(e.button!==0||inherited(it,'locked'))return;
 if(editing&&editing!==it.id)finishEditing();
 if(e.ctrlKey||e.shiftKey)choose(it,true);else if(!chosen.has(it.id))choose(it);selected=it.id;selectPaint();
 if(!e.ctrlKey&&!e.shiftKey&&chosen.size===1&&window.dragAnchoredConnector?.(e,it,el))return;
 const moving=new Map();for(const id of chosen){const item=byId(id);if(!item)continue;for(const v of [item,...(item.type==='group'?descendants(id):item.diagramShape==='section'?current().items.filter(child=>{if(child===item||child.type==='group'||child.diagramShape==='section')return false;const b=['stroke','paint'].includes(child.type)?strokeBounds(child):resolvedDiagram(child);return b.x>=item.x&&b.y>=item.y&&b.x+(b.w||0)<=item.x+item.w&&b.y+(b.h||0)<=item.y+item.h;}):[])])if(v.type!=='group'&&!inherited(v,'locked'))moving.set(v.id,{it:v,x:v.x,y:v.y,points:v.points?.map(q=>({...q})),strokes:v.strokes?.map(s=>({...s,points:s.points.map(q=>({...q}))}))});}
 e.preventDefault();const sx=e.clientX,sy=e.clientY,snap=captureDragSnap(moving),pointerId=e.pointerId;const drag=new AbortController(),listeners={signal:drag.signal,capture:true};el.setPointerCapture(pointerId);
 const move=v=>{if(v.pointerId!==pointerId)return;const delta=snapDrag(snap,v.clientX-sx,v.clientY-sy,v.altKey),dx=delta.dx/zoom,dy=delta.dy/zoom;for(const o of moving.values()){if(o.strokes)o.it.strokes=o.strokes.map(s=>({...s,points:s.points.map(q=>({x:q.x+dx,y:q.y+dy}))}));else if(o.points)o.it.points=o.points.map(q=>({x:q.x+dx,y:q.y+dy}));else{o.it.x=o.x+dx;o.it.y=o.y+dy;}const node=board.querySelector(`[data-id="${o.it.id}"]`);if(node)position(node,o.it);}window.refreshDiagramLinks?.();updateImageSelectionBox();};
 const end=v=>{if(v.pointerId!==undefined&&v.pointerId!==pointerId)return;drag.abort();clearSnapGuides();persist();};
 window.addEventListener('pointermove',move,listeners);window.addEventListener('pointerup',end,listeners);
 window.addEventListener('pointercancel',end,listeners);window.addEventListener('blur',end,listeners);
 el.addEventListener('lostpointercapture',end,listeners);
};
function createTextLayer(text,x,y){
 const it={id:crypto.randomUUID(),type:'text',name:text.split('\n')[0].slice(0,40)||'Текст',text,x,y,...textDefaults};
 current().items.push(it);choose(it);render();
 return it;
}
function editText(it,el){
 if(editing===it.id)return;finishEditing();chosen=new Set([it.id]);selected=it.id;editing=it.id;el.contentEditable='plaintext-only';el.spellcheck=false;el.classList.add('editing','sel');el.setAttribute('role','textbox');el.setAttribute('aria-label','Текст на доске');el.style.cursor='text';el.focus();
 el.oninput=()=>{it.text=el.innerText;if(!it.customName)it.name=it.text.split('\n')[0].slice(0,40)||'Текст';persist();};
 el.onkeydown=e=>{e.stopPropagation();if(e.key==='Escape'||((e.ctrlKey||e.metaKey)&&e.key==='Enter')){e.preventDefault();el.blur();setTool('select');}};
 el.onblur=event=>{
   if(event?.relatedTarget?.closest('.captionTools,.boardFormatPopover'))return;
   it.text=el.innerText;el.contentEditable='false';el.classList.remove('editing');editing=null;if(!it.text.trim()&&!it.sticky){current().items=current().items.filter(v=>v.id!==it.id);el.remove();chosen.delete(it.id);if(selected===it.id)selected=null;}persist();layers();};layers();textProperties();
}
function textProperties(){
 let bar=$('#textProperties');if(!bar){bar=document.createElement('div');bar.id='textProperties';bar.className='textProperties';bar.innerHTML='<span>Текст</span><select aria-label="Шрифт"><option>Segoe UI</option><option>Arial</option><option>Georgia</option><option>Courier New</option></select><input type="number" min="8" max="240" aria-label="Размер текста"><button title="Жирный" aria-label="Жирный"><b>B</b></button><input type="color" aria-label="Цвет текста"><small>Enter — новая строка · Esc — готово</small>';workspace.append(bar);bar.onpointerdown=e=>{if(e.target.closest('button'))e.preventDefault();e.stopPropagation();};}
 const selectedText=byId(selected);const it=selectedText?.type==='text'?selectedText:textDefaults;bar.hidden=selectedText?.type!=='text'&&!['text','select'].includes(tool);if(bar.hidden)return;const size=bar.querySelector('[type=number]'),color=bar.querySelector('[type=color]'),font=bar.querySelector('select'),bold=bar.querySelector('button');size.value=it.size||24;color.value=it.color||'#eeeeee';font.value=it.font||'Segoe UI';bold.classList.toggle('active',!!it.bold);
 const update=()=>{const node=board.querySelector(`[data-id="${it.id}"]`);if(node){textStyle(node,it);node.style.fontFamily=it.font||'Segoe UI';}persist();};size.oninput=()=>{it.size=Math.max(8,Math.min(240,Number(size.value)||22));update();};color.oninput=()=>{it.color=color.value;update();};font.onchange=()=>{it.font=font.value;update();};bold.onclick=()=>{it.bold=!it.bold;bold.classList.toggle('active',it.bold);update();};
}
layers=function(){
 const root=$('#layers');root.replaceChildren();
 const draw=(parent,depth)=>{[...current().items].reverse().filter(i=>(i.parent||undefined)===parent).forEach(it=>{
 const row=document.createElement('div');row.className='layerRow'+(chosen.has(it.id)?' active':'')+(it.hidden?' isHidden':'');row.style.paddingLeft=(6+depth*14)+'px';row.dataset.layer=it.id;row.draggable=true;
 const fold=document.createElement('button');fold.className='fold';fold.textContent=it.type==='group'?(it.collapsed?'▸':'▾'):({image:'▧',text:'T',stroke:'✎'}[it.type]||'•');fold.title=it.type==='group'?'Свернуть / раскрыть папку':'Тип слоя';fold.onclick=e=>{e.stopPropagation();if(it.type==='group'){it.collapsed=!it.collapsed;layers();persist();}};
 const name=document.createElement('span');name.className='ln';name.textContent=it.name||it.text||'Слой';name.ondblclick=e=>{e.stopPropagation();renameItem(it)};
 const eye=document.createElement('button');eye.className='visibility';eye.textContent=it.hidden?'○':'◉';eye.title=it.hidden?'Показать слой':'Скрыть слой';eye.onclick=e=>{e.stopPropagation();it.hidden=!it.hidden;render();persist();};
 const lock=document.createElement('button');lock.className='lock';lock.textContent=it.locked?'🔒':'◇';lock.title=it.locked?'Разблокировать слой':'Зафиксировать слой';lock.onclick=e=>{e.stopPropagation();it.locked=!it.locked;render();persist();};
 row.append(fold,name,eye,lock);
 if(it.type==='image'&&(it.imageStyle?.outline||it.imageStyle?.shadow)){
   const badge=document.createElement('button');badge.className='layerFxBadge';badge.textContent='ƒx';
   badge.title=[it.imageStyle.outline&&'Обводка',it.imageStyle.shadow&&'Тень'].filter(Boolean).join(', ');
   badge.setAttribute('aria-label','Стиль слоя: '+badge.title);
   badge.onclick=e=>{e.stopPropagation();choose(it);selectPaint();document.querySelector('.layerTrashBar .imageFx')?.click()};row.append(badge);
 }row.onclick=e=>{if(e.shiftKey){const rows=[...root.querySelectorAll('[data-layer]')].filter(row=>!row.hidden),ids=rows.map(row=>row.dataset.layer),anchor=layerRangeAnchor?.project===current().id?layerRangeAnchor.id:selected;const first=ids.indexOf(anchor),last=ids.indexOf(it.id);if(first>=0&&last>=0){const range=ids.slice(Math.min(first,last),Math.max(first,last)+1);chosen=new Set(e.ctrlKey?[...chosen,...range]:range);selected=it.id;}else choose(it);}else choose(it,e.ctrlKey||e.metaKey);selectPaint();};
 row.draggable=false;
 row.onpointerdown=e=>{if(e.button!==0||e.target.closest('button'))return;const sx=e.clientX,sy=e.clientY;let dragging=false,target=null;
 const move=v=>{if(!dragging&&Math.hypot(v.clientX-sx,v.clientY-sy)<5)return;if(!dragging){dragging=true;row.setPointerCapture(e.pointerId);if(!chosen.has(it.id))choose(it);}if(target)delete target.dataset.drop;target=document.elementFromPoint(v.clientX,v.clientY)?.closest('[data-layer],.layerRootDrop');if(target?.dataset.layer){const other=byId(target.dataset.layer),r=target.getBoundingClientRect(),y=(v.clientY-r.top)/r.height;target.dataset.drop=other.type==='group'&&y>.25&&y<.75?'inside':y<.5?'before':'after';}};
 const end=v=>{window.removeEventListener('pointermove',move,true);window.removeEventListener('pointerup',end,true);window.removeEventListener('pointercancel',end,true);if(dragging){v.preventDefault();if(target?.ondrop)target.ondrop({preventDefault(){},stopPropagation(){},dataTransfer:{getData:()=>it.id}});}};window.addEventListener('pointermove',move,true);window.addEventListener('pointerup',end,true);window.addEventListener('pointercancel',end,true);};
 row.ondragstart=e=>{if(!chosen.has(it.id))choose(it);e.dataTransfer.setData('application/refdi-layer',it.id);e.dataTransfer.effectAllowed='move';};
 row.ondragover=e=>{if(!e.dataTransfer.types.includes('application/refdi-layer'))return;e.preventDefault();e.stopPropagation();const r=row.getBoundingClientRect(),y=(e.clientY-r.top)/r.height;row.dataset.drop=it.type==='group'&&y>.25&&y<.75?'inside':y<.5?'before':'after';};
 row.ondragleave=()=>delete row.dataset.drop;
 row.ondrop=e=>{e.preventDefault();e.stopPropagation();const mode=row.dataset.drop;delete row.dataset.drop;const id=e.dataTransfer.getData('application/refdi-layer');if(!id||id===it.id)return;const roots=[...chosen].filter(id=>{let v=byId(id);while(v?.parent){if(chosen.has(v.parent))return false;v=byId(v.parent);}return true;});if(roots.some(id=>id===it.id||descendants(id).some(v=>v.id===it.id)))return;
 const items=current().items;const moving=items.filter(v=>roots.includes(v.id));current().items=items.filter(v=>!roots.includes(v.id));const par=mode==='inside'?it.id:it.parent;moving.forEach(v=>{v.parent=par;});let index=current().items.indexOf(it);if(mode==='before'||mode==='inside')index++;current().items.splice(index,0,...moving);if(mode==='inside')it.collapsed=false;render();persist();};root.append(row);if(it.type==='group'&&!it.collapsed)draw(it.id,depth+1);
 });};draw(undefined,0);
 const out=document.createElement('div');out.className='layerRootDrop';out.textContent='Перетащите сюда, чтобы вынести из папки';out.ondragover=e=>{if(e.dataTransfer.types.includes('application/refdi-layer'))e.preventDefault();};out.ondrop=e=>{e.preventDefault();for(const id of chosen){const v=byId(id);if(v)delete v.parent;}render();persist();};root.append(out);
};
$('#addGroup').onclick=async()=>{const ids=[...chosen];const n=await ask('Название папки','Новая папка');if(!n)return;const g={id:crypto.randomUUID(),type:'group',name:n};current().items.push(g);for(const id of ids){const v=byId(id);if(v&&!ids.includes(v.parent))v.parent=g.id;}chosen=new Set([g.id]);selected=g.id;render();persist();};
board.onpointerdown=e=>{
 if(e.button!==0||e.target.isContentEditable)return;const r=board.getBoundingClientRect(),x=(e.clientX-r.left)/zoom,y=(e.clientY-r.top)/zoom;
 if(tool==='text'){e.preventDefault();finishEditing();const it=createTextLayer('',x,y);editText(it,board.querySelector(`[data-id="${it.id}"]`));return;}
 if(tool==='pen'){drawing={id:crypto.randomUUID(),type:'stroke',name:'Штрих',color:$('#ink').value,width:3,points:[{x,y}]};current().items.push(drawing);board.setPointerCapture(e.pointerId);return;}
 chosen.clear();selected=null;selectPaint();
};
render();
