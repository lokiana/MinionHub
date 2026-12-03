// Shape appearance and explicit, reversible free transform.
let transformSession=null;
let cancelImageResize=null;
const shapeDefaults={color:'#919191',fillEnabled:true,strokeColor:'#202020',strokeWidth:0,strokeStyle:'Сплошная',strokeAlign:'Внутрь',radius:0};
const shapeBase={...shapeDefaults};
function shapeValue(it,prop){return it?(it[prop]??shapeBase[prop]):shapeDefaults[prop];}
function layerBox(it){
 if(it.type==='group'){const boxes=descendants(it.id).filter(v=>v.type!=='group').map(layerBox);return unionBoxes(boxes);}
 if(['paint','stroke'].includes(it.type))return strokeBounds(it);
 if(it.type==='text'){const el=board.querySelector(`[data-id="${it.id}"]`);return {x:it.x,y:it.y,w:it.w||el?.offsetWidth||80,h:it.h||el?.offsetHeight||(it.size||24)*1.35};}
 const shape=resolvedDiagram(it);return {x:shape.x,y:shape.y,w:shape.w,h:shape.h};
}
function unionBoxes(boxes){if(!boxes.length)return{x:0,y:0,w:32,h:32};const x=Math.min(...boxes.map(b=>b.x)),y=Math.min(...boxes.map(b=>b.y));return{x,y,w:Math.max(...boxes.map(b=>b.x+b.w))-x,h:Math.max(...boxes.map(b=>b.y+b.h))-y};}
function imageContentBox(it,image=board.querySelector(`[data-id="${it.id}"] img`)){
 const box=layerBox(it);
 if(it.imageFit==='fill')return box;
 if(!image?.naturalWidth||!image.naturalHeight)return box;
 const scale=Math.min(box.w/image.naturalWidth,box.h/image.naturalHeight);
 const w=image.naturalWidth*scale,h=image.naturalHeight*scale;
 return {x:box.x+(box.w-w)/2,y:box.y+(box.h-h)/2,w,h};
}
function rotatedBox(box,angle){
 const radians=angle*Math.PI/180,cos=Math.abs(Math.cos(radians)),sin=Math.abs(Math.sin(radians));
 const w=box.w*cos+box.h*sin,h=box.w*sin+box.h*cos;
 return {x:box.x+(box.w-w)/2,y:box.y+(box.h-h)/2,w,h};
}
function decorateShape(it,el){
 it=resolvedDiagram(it);
 el.style.background='transparent';el.style.border='0';el.style.boxSizing='border-box';el.style.borderRadius=Math.max(0,it.radius||0)+'px';
 el.querySelector('.shapeDrawing')?.remove();const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');svg.classList.add('shapeDrawing');svg.setAttribute('width','100%');svg.setAttribute('height','100%');svg.style.cssText='position:absolute;inset:0;overflow:visible;pointer-events:none';
 const path=diagramPath(it);
 if(path){
  const node=document.createElementNS(ns,'path');
  node.setAttribute('d',path);
  const line=isDiagramLine(it);
  node.setAttribute('fill',line||it.fillEnabled===false?'none':it.color);
  node.setAttribute('stroke',it.strokeColor||it.color);
  const width=line?(it.strokeWidth||3):(it.strokeWidth||0);
  node.setAttribute('stroke-width',width);
  node.setAttribute('stroke-linecap','round');
  node.setAttribute('fill-opacity',it.fillOpacity??1);
  node.setAttribute('stroke-opacity',it.strokeOpacity??1);
  node.setAttribute('stroke-linejoin','round');
  node.setAttribute('stroke-dasharray',diagramStrokeDash(it,width).join(' '));
  if(line){
   const hit=node.cloneNode();
   hit.classList.add('connectorHit');
   hit.setAttribute('stroke','transparent');
   hit.setAttribute('stroke-width','14');
   hit.removeAttribute('stroke-dasharray');
   hit.setAttribute('vector-effect','non-scaling-stroke');
   svg.append(hit);node.classList.add('connectorStroke');
  }
  svg.append(node);el.prepend(svg);return;
 }
 const rect=(x,y,w,h,r)=>{const node=document.createElementNS(ns,'rect');for(const [key,value] of Object.entries({x,y,width:w,height:h,rx:Math.min(r,w/2,h/2)}))node.setAttribute(key,value);return node;};
 const radius=Math.min(it.radius||0,it.w/2,it.h/2);if(it.fillEnabled!==false){const fill=rect(0,0,it.w,it.h,radius);fill.setAttribute('fill',it.color||'#919191');fill.setAttribute('fill-opacity',it.fillOpacity??1);svg.append(fill);}
 const g=rectStrokeGeometry(it);if(g.width){const stroke=rect(g.x,g.y,g.w,g.h,g.radius);stroke.setAttribute('fill','none');stroke.setAttribute('stroke-opacity',it.strokeOpacity??1);stroke.setAttribute('stroke',it.strokeColor||'#202020');stroke.setAttribute('stroke-width',g.width);if(it.strokeStyle==='Пунктирная')stroke.setAttribute('stroke-dasharray',g.width*3+' '+g.width*2);if(it.strokeStyle==='Точечная'){stroke.setAttribute('stroke-dasharray','0 '+g.width*2);stroke.setAttribute('stroke-linecap','round');}if(g.align==='Внутрь'){const clip=document.createElementNS(ns,'clipPath');clip.id='clip-'+it.id;clip.append(rect(0,0,it.w,it.h,radius));svg.append(clip);stroke.setAttribute('clip-path','url(#'+clip.id+')');}svg.append(stroke);}el.prepend(svg);
}
function decorateObjects(){
 document.body.classList.toggle('drawingTool',tool==='pen');
 document.body.classList.toggle('transforming',!!transformSession);
 for(const it of current().items){const el=board.querySelector(`[data-id="${it.id}"]`);if(!el)continue;el.style.transform=`rotate(${isDiagramLine(it)?0:it.rotation||0}deg)`;el.style.transformOrigin='center';if(it.type==='rect')decorateShape(it,el);if(it.type==='text'&&it.w){el.style.width=it.w+'px';el.style.whiteSpace='pre-wrap';}}
 board.querySelectorAll('.transformBox,.radiusControls').forEach(el=>el.remove());
 updateImageSelectionBox();
 if(transformSession){drawTransformBox();return;}
 const it=byId(selected);if(it?.type==='rect'&&!it.diagramShape&&tool==='select'&&!inherited(it,'locked')&&!inherited(it,'hidden'))drawRadiusHandles(it);
}
const renderBeforeTransform=render;render=function(){cancelImageResize?.();renderBeforeTransform();decorateObjects();renderShapeOptions();};
const selectBeforeTransform=selectPaint;selectPaint=function(){selectBeforeTransform();decorateObjects();renderShapeOptions();};
const toolBeforeTransform=setTool;setTool=function(t){cancelImageResize?.();if(transformSession)finishTransform(true);toolBeforeTransform(t);decorateObjects();renderShapeOptions();if(t==='select')toolIndicator.innerHTML=icon('arrow');};
const positionBeforeTransform=position;position=function(el,it){positionBeforeTransform(el,it);if(it.rotation&&!isDiagramLine(it))el.style.transform=`rotate(${it.rotation}deg)`;const handles=board.querySelector('.radiusControls');if(handles&&it.id===selected){const b=layerBox(it);handles.style.left=b.x+'px';handles.style.top=b.y+'px';}};

// Folder, new paint layer and delete stay beside the Layers heading.
$('.inspector>.inspectTitle').after(layerFooter);
const brushButton=toolColumn.querySelector('[data-tool=pen]');brushButton.title='Карандаш (B)';brushButton.setAttribute('aria-label','Карандаш (B)');
function applyShapeField(input,commit){const it=byId(selected);const prop=input.dataset.shape;let value=input.type==='checkbox'?input.checked:input.type==='number'?Math.max(0,Number(input.value)||0):input.value;if(prop==='rotation')value=Number(input.value)||0;if(it?.type!=='rect')shapeDefaults[prop]=value;if(it?.type==='rect'&&!inherited(it,'locked')){it[prop]=value;const el=board.querySelector(`[data-id="${it.id}"]`);if(el)decorateShape(it,el);decorateObjects();if(commit)persist('Параметры фигуры');else persistBeforeWorkflow();}renderShapeOptions();}
function shapeField(label,prop,type='number',extra={}){const row=propertyField(label,prop,type,extra),input=row.querySelector('input,select');delete input.dataset.property;input.dataset.shape=prop;input.oninput=()=>applyShapeField(input,false);input.onchange=()=>applyShapeField(input,true);return row;}
const shapeOptions=document.createElement('div');shapeOptions.className='shapeOptions';options.querySelector('.optionSpacer').before(shapeOptions);
shapeOptions.append(shapeField('Заливка','fillEnabled','checkbox'),shapeField('','color','color'),shapeField('Обводка','strokeColor','color'),shapeField('px','strokeWidth','number',{min:0,max:200}),shapeField('','strokeStyle','select',{options:['Сплошная','Пунктирная','Точечная']}),shapeField('','strokeAlign','select',{options:['Внутрь','По центру','Наружу']}),shapeField('Радиус','radius','number',{min:0}));
function syncShapeFields(root,it){for(const input of root.querySelectorAll('[data-shape]')){if(document.activeElement===input)continue;const value=shapeValue(it,input.dataset.shape);if(input.type==='checkbox')input.checked=value;else input.value=value;input.disabled=!!it&&inherited(it,'locked');}}
function renderShapeOptions(){const it=byId(selected);if(tool==='select')toolIndicator.innerHTML=icon('arrow');const textBar=$('#textProperties');if(textBar)textBar.hidden=!(tool==='text'||it?.type==='text'&&tool==='select');shapeOptions.hidden=home||!(tool==='rect'||it?.type==='rect'&&tool==='select');syncShapeFields(shapeOptions,it?.type==='rect'?it:null);if(!shapeOptions.hidden){colorGroup.hidden=true;const text=$('#textProperties');if(text)text.hidden=true;}}
const propertiesBeforeTransform=renderProperties;renderProperties=function(){propertiesBeforeTransform();const it=byId(selected),root=$('#propertyBody');if(it?.type==='rect'&&!root.querySelector('.shapeDetails')){const section=document.createElement('div');section.className='shapeDetails';section.append(shapeField('Заливка включена','fillEnabled','checkbox'),shapeField('Обводка','strokeColor','color'),shapeField('Толщина, px','strokeWidth','number',{min:0,max:200}),shapeField('Тип обводки','strokeStyle','select',{options:['Сплошная','Пунктирная','Точечная']}),shapeField('Положение','strokeAlign','select',{options:['Внутрь','По центру','Наружу']}),shapeField('Радиус, px','radius','number',{min:0}));root.append(section);}if(it)syncShapeFields(root,it);};
const canvasBeforeShapes=board.onpointerdown;board.onpointerdown=e=>{if(transformSession){if(!e.target.closest('.transformBox')){e.preventDefault();finishTransform(true);}return;}const before=new Set(current().items.map(it=>it.id));canvasBeforeShapes(e);if(tool==='rect'){const it=current().items.find(v=>!before.has(v.id)&&v.type==='rect');if(it){Object.assign(it,shapeDefaults);decorateObjects();}}};
workspace.addEventListener('pointerdown',event=>{
 if(!transformSession||space||event.button!==0||event.target.closest('.transformBox'))return;
 event.preventDefault();event.stopPropagation();finishTransform(true);
},true);

const paintTargetBeforeTransform=getPaintTarget;getPaintTarget=function(){const it=paintTargetBeforeTransform();if(it?.rotation){const b=strokeBounds(it),a=it.rotation*Math.PI/180,cx=b.x+b.w/2,cy=b.y+b.h/2;for(const stroke of layerStrokes(it))for(const p of stroke.points){const dx=p.x-cx,dy=p.y-cy;p.x=cx+dx*Math.cos(a)-dy*Math.sin(a);p.y=cy+dx*Math.sin(a)+dy*Math.cos(a);}it.rotation=0;}return it;};
function worldPoint(e){const r=board.getBoundingClientRect();return{x:(e.clientX-r.left)/zoom,y:(e.clientY-r.top)/zoom};}
function localPoint(point,box,angle){const a=-angle*Math.PI/180,cx=box.x+box.w/2,cy=box.y+box.h/2,dx=point.x-cx,dy=point.y-cy;return{x:cx+dx*Math.cos(a)-dy*Math.sin(a),y:cy+dx*Math.sin(a)+dy*Math.cos(a)};}
function drawRadiusHandles(it){const b=layerBox(it),root=document.createElement('div');root.className='radiusControls';Object.assign(root.style,{left:b.x+'px',top:b.y+'px',width:b.w+'px',height:b.h+'px',transform:`rotate(${it.rotation||0}deg)`});for(const corner of ['nw','ne','se','sw']){const handle=document.createElement('button');handle.className='radiusHandle '+corner;handle.title='Скруглить углы';handle.setAttribute('aria-label','Скругление '+corner);const inset=Math.min(Math.min(b.w,b.h)/2,Math.max(12,(it.radius||0)*.707));handle.style[corner.includes('w')?'left':'right']=inset+'px';handle.style[corner.includes('n')?'top':'bottom']=inset+'px';handle.onpointerdown=e=>{e.preventDefault();e.stopPropagation();flushHistory();const start=localPoint(worldPoint(e),b,it.rotation||0),radius=it.radius||0;const move=v=>{const q=localPoint(worldPoint(v),b,it.rotation||0);it.radius=clamp(radius+((q.x-start.x)*(corner.includes('w')?1:-1)+(q.y-start.y)*(corner.includes('n')?1:-1))/Math.SQRT2,0,Math.min(b.w,b.h)/2);render();};trackPointer(e,move,()=>{persist('Скругление углов');});};root.append(handle);}board.append(root);}
function trackPointer(e,move,end){const onEnd=()=>{window.removeEventListener('pointermove',move,true);window.removeEventListener('pointerup',onEnd,true);window.removeEventListener('pointercancel',onEnd,true);end();};window.addEventListener('pointermove',move,true);window.addEventListener('pointerup',onEnd,true);window.addEventListener('pointercancel',onEnd,true);}
function beginTransform(){
 if(transformSession)return;
 cancelImageResize?.();finishPainting();finishEditing();flushHistory();
 const selectedItems=selectedLayers();
 const roots=selectedItems.filter(it=>!selectedItems.some(v=>descendants(v.id).some(d=>d.id===it.id)));
 const items=[...new Map(roots.flatMap(it=>it.type==='group'?descendants(it.id):[it])
  .filter(it=>it.type!=='group'&&!inherited(it,'locked')&&!inherited(it,'hidden')).map(it=>[it.id,it])).values()];
 if(!items.length){toast('Выберите видимый незаблокированный слой');return;}
 toolBeforeTransform('select');
 const geometry=items.map(it=>it.type==='image'?imageContentBox(it):layerBox(it));
 const single=items.length===1;
 const box=single?geometry[0]:unionBoxes(geometry.map((bounds,i)=>rotatedBox(bounds,items[i].rotation||0)));
 transformSession={items:items.map(it=>it.id),before:items.map(it=>structuredClone(it)),geometry,box,angle:single?items[0].rotation||0:0};
 render();
}
function finishTransform(apply){if(!transformSession)return;const session=transformSession;transformSession=null;if(!apply)for(const saved of session.before){const it=byId(saved.id);if(it){for(const key of Object.keys(it))delete it[key];Object.assign(it,structuredClone(saved));}}render();if(apply)persist('Свободная трансформация');}
function resizeLayer(saved,target,old){const it=byId(saved.id);if(!it)return;const sx=target.w/old.w,sy=target.h/old.h;if(['paint','stroke'].includes(it.type)){const strokes=layerStrokes(saved);const mapped=strokes.map(stroke=>({...stroke,
  scaleX:(stroke.scaleX||1)*sx,scaleY:(stroke.scaleY||1)*sy,
  points:stroke.points.map(p=>({x:target.x+(p.x-old.x)*sx,y:target.y+(p.y-old.y)*sy}))
 }));if(it.type==='paint')it.strokes=mapped;else Object.assign(it,{points:mapped[0].points,scaleX:mapped[0].scaleX,scaleY:mapped[0].scaleY});}else{it.x=target.x;it.y=target.y;it.w=target.w;it.h=target.h;if(it.type==='text')it.size=clamp((saved.size||24)*sy,1,1000);}}

function selectedImagesForResize(){
 const layers=selectedLayers().filter(it=>!inherited(it,'hidden')&&!inherited(it,'locked'));
 if(layers.length===1&&layers[0].diagramShape==='section')return layers;
 return layers.length>=2&&layers.every(it=>it.type==='image'&&it.w>0&&it.h>0)?layers:[];
}
function imageSelectionBounds(images){
 if(images.length===1&&images[0].diagramShape==='section')return layerBox(images[0]);
 return unionBoxes(images.map(it=>rotatedBox(imageContentBox(it),it.rotation||0)));
}
function updateImageSelectionBox(){
 let frame=board.querySelector('.imageSelectionBox');
 const images=home||tool!=='select'||transformSession||editing||workspace.querySelector('.boardMarquee')?[]:selectedImagesForResize();
 board.classList.toggle('hasImageSelectionBox',!!images.length);
 if(!images.length){frame?.remove();return;}
 if(!frame){
  frame=document.createElement('div');frame.className='imageSelectionBox';
  for(const [corner,label] of Object.entries({nw:'верхний левый',ne:'верхний правый',se:'нижний правый',sw:'нижний левый'})){
   const handle=document.createElement('button');
   handle.type='button';handle.className='imageSelectionHandle '+corner;handle.tabIndex=-1;
   handle.setAttribute('aria-label','Масштабировать выбранные изображения — '+label+' угол');
   handle.onpointerdown=event=>startImageSelectionResize(event,corner);
   frame.append(handle);
  }
  board.append(frame);
 }
 const {x,y,w,h}=imageSelectionBounds(images);
 Object.assign(frame.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px'});
}
function startImageSelectionResize(event,corner){
 if(event.button!==0||!event.isPrimary||space||cancelImageResize)return;
 const images=selectedImagesForResize();
 if(!images.length)return;
 event.preventDefault();event.stopPropagation();
 flushHistory();
 const handle=event.currentTarget,pointerId=event.pointerId,start=worldPoint(event);
 const box=imageSelectionBounds(images),west=corner.includes('w'),north=corner.includes('n');
 const anchor={x:box.x+(west?box.w:0),y:box.y+(north?box.h:0)};
 const dx=west?-box.w:box.w,dy=north?-box.h:box.h;
 const originals=images.map(it=>({it,bounds:layerBox(it),node:board.querySelector(`[data-id="${it.id}"]`)}));
 const minimum=Math.min(1,Math.max(...originals.map(({bounds:b})=>1/Math.min(b.w,b.h))));
 const listeners=new AbortController(),options={signal:listeners.signal};
 let scale=1;
 const apply=(value,vertical=value)=>{
  scale=value;
  for(const {it,bounds:b,node} of originals){
   Object.assign(it,{x:anchor.x+(b.x-anchor.x)*scale,y:anchor.y+(b.y-anchor.y)*vertical,w:b.w*scale,h:b.h*vertical});
   if(node){position(node,it);if(it.diagramShape==='section')decorateShape(it,node);}
  }
  updateImageSelectionBox();
  window.refreshDiagramLinks?.();
 };
 const move=pointer=>{
  if(pointer.pointerId!==pointerId)return;
  const p=worldPoint(pointer);
  if(images.length===1&&images[0].diagramShape==='section'){
    apply(Math.max(minimum,1+(p.x-start.x)/dx),Math.max(minimum,1+(p.y-start.y)/dy));return;
  }
  apply(Math.max(minimum,1+((p.x-start.x)*dx+(p.y-start.y)*dy)/(dx*dx+dy*dy)));
 };
 const finish=commit=>{
  listeners.abort();cancelImageResize=null;refdiPointerBusy=false;
  if(handle.hasPointerCapture(pointerId))handle.releasePointerCapture(pointerId);
  if(!commit)apply(1);
  renderProperties();
  if(commit&&scale!==1){persist('Масштабирование изображений');flushHistory();}
 };
 cancelImageResize=()=>finish(false);
 handle.setPointerCapture(pointerId);
 handle.addEventListener('pointermove',move,options);
 handle.addEventListener('pointerup',pointer=>{if(pointer.pointerId===pointerId){move(pointer);finish(true);}},options);
 handle.addEventListener('pointercancel',cancelImageResize,options);
 handle.addEventListener('lostpointercapture',cancelImageResize,options);
 window.addEventListener('blur',cancelImageResize,options);
 workspace.addEventListener('wheel',wheel=>{wheel.preventDefault();wheel.stopPropagation();},{...options,capture:true,passive:false});
}

const cameraBeforeImageSelection=camera;
camera=function(){cameraBeforeImageSelection();board.style.setProperty('--inverse-board-zoom',1/zoom);};
function drawTransformBox(){const s=transformSession,b=s.box,root=document.createElement('div');root.className='transformBox';Object.assign(root.style,{left:b.x+'px',top:b.y+'px',width:b.w+'px',height:b.h+'px',transform:`rotate(${s.angle}deg)`});const caption=document.createElement('span');caption.className='transformCaption';caption.textContent='Enter — применить · Esc — отменить';root.append(caption);
 for(const name of ['nw','n','ne','e','se','s','sw','w']){const handle=document.createElement('button');handle.className='transformHandle '+name;handle.setAttribute('aria-label','Изменить размер '+name);handle.onpointerdown=e=>startTransformDrag(e,name);root.append(handle);}
 for(const name of ['nw','ne','se','sw']){const handle=document.createElement('button');handle.className='rotateHandle '+name;handle.title='Повернуть; Shift — шаг 15°';handle.setAttribute('aria-label','Повернуть '+name);handle.onpointerdown=e=>startTransformDrag(e,'rotate');root.append(handle);}
 root.onpointerdown=e=>{if(e.target===root)startTransformDrag(e,'move');};board.append(root);
}
function resizeTransformBox(box,mode,dx,dy,proportional,minimum){
 const horizontal=mode.includes('w')?-1:mode.includes('e')?1:0;
 const vertical=mode.includes('n')?-1:mode.includes('s')?1:0;
 const vectorX=horizontal*box.w,vectorY=vertical*box.h;
 const scale=proportional?Math.max(minimum,1+(dx*vectorX+dy*vectorY)/(vectorX**2+vectorY**2)):null;
 const w=proportional?box.w*scale:Math.max(1,box.w+horizontal*dx);
 const h=proportional?box.h*scale:Math.max(1,box.h+vertical*dy);
 return {x:box.x+(box.w-w)*(1-horizontal)/2,y:box.y+(box.h-h)*(1-vertical)/2,w,h};
}
function startTransformDrag(event,mode){
 const session=transformSession;
 if(!session||space||event.button!==0)return;
 event.preventDefault();event.stopPropagation();
 const start=worldPoint(event),box=session.box,angle=session.angle;
 const items=session.items.map(id=>structuredClone(byId(id))),geometry=session.geometry;
 const single=items.length===1,hasImage=items.some(it=>it.type==='image');
 const minimum=Math.min(1,Math.max(...geometry.map(bounds=>1/Math.min(bounds.w,bounds.h))));
 const center={x:box.x+box.w/2,y:box.y+box.h/2},localStart=localPoint(start,box,angle);
 trackPointer(event,pointer=>{
  if(transformSession!==session||pointer.pointerId!==event.pointerId)return;
  const point=worldPoint(pointer);
  if(mode==='rotate'){
   const startAngle=Math.atan2(start.y-center.y,start.x-center.x);
   const currentAngle=Math.atan2(point.y-center.y,point.x-center.x);
   let rotation=angle+(currentAngle-startAngle)*180/Math.PI;
   if(pointer.shiftKey)rotation=Math.round(rotation/15)*15;
   const delta=rotation-angle;
   session.geometry=geometry.map((bounds,i)=>{
    const saved=items[i],it=byId(saved.id);
    const pivot=localPoint({x:bounds.x+bounds.w/2,y:bounds.y+bounds.h/2},box,-delta);
    const target={...bounds,x:pivot.x-bounds.w/2,y:pivot.y-bounds.h/2};
    if(!single)resizeLayer(saved,target,bounds);
    it.rotation=(saved.rotation||0)+delta;
    return target;
   });
   if(single)session.angle=rotation;
  }else{
   const pointOnAxes=localPoint(point,box,angle);
   let target;
   if(mode==='move')target={...box,x:box.x+point.x-start.x,y:box.y+point.y-start.y};
   else{
    const plainText=single&&items[0].type==='text'&&!items[0].sticky&&!items[0].sticker;
    const proportional=plainText|| (hasImage?!pointer.shiftKey:pointer.shiftKey&&mode.length===2);
    target=resizeTransformBox(box,mode,pointOnAxes.x-localStart.x,pointOnAxes.y-localStart.y,proportional,minimum);
    const pivot=localPoint({x:target.x+target.w/2,y:target.y+target.h/2},box,-angle);
    target.x=pivot.x-target.w/2;target.y=pivot.y-target.h/2;
   }
   const sx=target.w/box.w,sy=target.h/box.h;
   const stretched=Math.abs(sx-sy)>1e-8;
   session.geometry=geometry.map((bounds,i)=>{
    const resized=single?target:{x:target.x+(bounds.x-box.x)*sx,y:target.y+(bounds.y-box.y)*sy,w:bounds.w*sx,h:bounds.h*sy};
    const saved=items[i];
    resizeLayer(saved,resized,bounds);
    if(saved.type==='image'){
     const it=byId(saved.id);
     if(stretched||saved.imageFit==='fill')it.imageFit='fill';
     else delete it.imageFit;
    }
    return resized;
   });
  }
  session.box=single?session.geometry[0]:unionBoxes(session.geometry.map((bounds,i)=>rotatedBox(bounds,byId(items[i].id).rotation||0)));
  render();
 },()=>{});
}
// Handle transform before the shared editor shortcuts, including Russian layout.
window.addEventListener('keydown',e=>{if(home||document.querySelector('dialog[open]')||editable(e))return;const code=keyCode(e),ctrl=e.ctrlKey||e.metaKey;if(ctrl&&code==='KeyT'){e.preventDefault();e.stopImmediatePropagation();if(!transformSession)beginTransform();return;}if(transformSession){if(code==='Enter'||code==='Escape'){e.preventDefault();e.stopImmediatePropagation();finishTransform(code==='Enter');}else if(ctrl&&(code==='KeyZ'||code==='KeyY')){e.preventDefault();e.stopImmediatePropagation();finishTransform(false);}else if(!['Space','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(code)){e.stopImmediatePropagation();}}},true);
// Window listeners run in registration order, so the common handler delegates here.
const editMenuBeforeTransform=menuEntries['Правка'];menuEntries['Правка']=()=>[...editMenuBeforeTransform(),['Свободная трансформация',beginTransform,'Ctrl+T']];
const openBeforeTransform=openProject;openProject=function(id){cancelImageResize?.();finishTransform(true);openBeforeTransform(id);};const homeBeforeTransform=showHome;showHome=function(){cancelImageResize?.();finishTransform(true);homeBeforeTransform();};
render();
