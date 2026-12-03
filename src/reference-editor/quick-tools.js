
icons.quickSticky = '<path d="M4 4h16v11l-5 5H4zM15 20v-5h5"/>';
icons.quickShape = '<path d="M3 4h9v9H3z"/><circle cx="16.5" cy="16.5" r="4.5"/>';
icons.quickSticker = '<circle cx="12" cy="12" r="9"/><path d="M8 14c2 3 6 3 8 0M8.5 9h.01m7 0h.01"/>';
icons.quickText = '<path d="M4 5h16M12 5v15M8 20h8"/>';
icons.quickRect = '<rect x="4" y="5" width="16" height="14" rx="1"/>';
icons.quickEllipse = '<circle cx="12" cy="12" r="8"/>';
icons.quickDiamond = '<path d="m12 3 9 9-9 9-9-9z"/>';
icons.quickTriangle = '<path d="m12 4 8 16H4z"/>';
icons.quickLine = '<path d="m4 19 16-14"/>';
icons.quickPencil='<path d="m3 21 1.5-6L16 3.5a2 2 0 0 1 3 0L21 6a2 2 0 0 1 0 2.5L9 20zM5 15l4 4M14 6l4 4"/>';
icons.highlighter='<path fill="currentColor" d="m7 10 8-8 7 7-8 8z"/><path d="m7 11-3 5 4 4 5-3M3 18l-1 3h5"/>';
icons.quickEraser='<path fill="currentColor" fill-opacity=".25" d="m3 14 10-11 8 7-10 11H9z"/><path d="m7 10 8 7M11 21h11"/>';
icons.quickElbow = '<path d="M3 20h4q2 0 2-2V7q0-2 2-2h10m-5-4 5 4-5 4"/>';
icons.quickCurve = '<path d="M3 19h10c7 0 7-7 0-7H9C2 12 2 5 9 5h12m-5-4 5 4-5 4"/>';
icons.quickTriangleDown = '<path d="M4 4h16l-8 16z"/>';
icons.quickCylinder = '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14a8 3 0 0 0 16 0V5"/>';
icons.quickArrow = '<path d="M2 12h19m-8-7 8 7-8 7"/>';
const quickShapes = {
  rect: ['Прямоугольник','quickRect'], ellipse: ['Круг / овал','quickEllipse'], diamond: ['Ромб','quickDiamond'],
  triangle: ['Треугольник','quickTriangle'], 'triangle-down': ['Перевёрнутый треугольник','quickTriangleDown'],
  cylinder: ['Цилиндр','quickCylinder'], line: ['Линия','quickLine'], arrow: ['Прямая стрелка','quickArrow'],
  elbow: ['Угловой соединитель','quickElbow'], curve: ['Плавный соединитель','quickCurve']
};
const connectorRoutes = {straight:'Прямой',elbow:'Угловой',curve:'Плавный'};
const connectorEnds = {none:'Без стрелок',end:'В конце',start:'В начале',both:'На обоих концах'};
const connectorKinds = ['line','arrow','elbow','curve'];
const inkColors = ['#202634','#f06462','#f39c4a','#f4ca57','#56bb84','#62b9ec','#9a81ef','#f7f8fc'];
const stickyColors = ['#fae38d','#fac7ae','#f4b9cf','#d8c7fa','#b9ddf9','#b9e8dc','#d5e9a0','#e4e6ea'];
const reactions = [['👍','Нравится'],['❤️','Сердце'],['⭐','Звезда'],['❓','Вопрос'],['🔥','Огонь'],['👀','Глаза'],['✅','Готово'],['🎉','Праздник']];
let quickMode = null;
let quickOpen = '';
let stickyColor = stickyColors[0];

const quickControls = document.createElement('div');
quickControls.className = 'boardQuick';
const quickMenu = document.createElement('div');
quickMenu.className = 'boardQuickMenu';
quickMenu.hidden = true;
const quickBar = document.createElement('div');
quickBar.className = 'boardQuickBar';
quickBar.setAttribute('role','toolbar');
quickBar.setAttribute('aria-label','Быстрые инструменты доски');
quickControls.append(quickMenu,quickBar);
document.querySelector('main').append(quickControls);

function syncQuickBar() {
  for (const button of quickBar.querySelectorAll('[data-quick]')) {
    const key=button.dataset.quick;
    button.setAttribute('aria-pressed',String(quickMode?.kind === key || !quickMode && (tool === key || key === 'draw' && ['pen','eraser'].includes(tool))));
    if (button.hasAttribute('aria-expanded')) button.setAttribute('aria-expanded',String(quickOpen===key));
  }
}
function quickButton(id,label,iconName,action,menu=false) {
  const button=uiButton(label,iconName,action);
  button.dataset.quick=id;
  if(menu)button.setAttribute('aria-expanded','false');
  quickBar.append(button);
  return button;
}
function closeQuickMenu() {
  quickOpen='';
  quickMenu.hidden=true;
  workspace.querySelector('.connectedShapePreview')?.remove();
  quickControls.prepend(quickMenu);
  quickMenu.removeAttribute('style');
  syncQuickBar();
}
function quickGroup(id,renderMenu) {
  if(quickOpen===id){closeQuickMenu();return;}
  closeQuickMenu();
  if(id==='shape')chooseQuickPlacement('shape','rect');
  if(id==='sticky')chooseQuickPlacement('sticky',stickyColor);
  if(id==='sticker')chooseQuickPlacement('sticker',reactions[0][0]);
  quickOpen=id;
  quickMenu.dataset.group=id;
  quickMenu.replaceChildren();
  renderMenu();
  quickMenu.hidden=false;
  syncQuickBar();
}
function chooseQuickPlacement(kind,value) {
  setTool('select');
  quickMode={kind,value};
  workspace.classList.add('quickPlacement');
  closeQuickMenu();
}
function finishQuickPlacement() {
  quickMode=null;
  workspace.querySelector('.placementPreview')?.remove();
  workspace.classList.remove('quickPlacement');
  syncQuickBar();
}
function quickColor(color,action) {
  const swatch=document.createElement('button');
  swatch.type='button';swatch.className='boardQuickColor';
  swatch.setAttribute('aria-label','Цвет '+color);
  swatch.title=color;swatch.style.setProperty('--quick-color',color);
  swatch.onclick=action;
  return swatch;
}
quickButton('select','Выделение','arrow',()=>{setTool('select');closeQuickMenu();});
quickButton('hand','Рука','hand',()=>{setTool('hand');closeQuickMenu();});
quickButton('draw','Рисование и цвета','pen',()=>quickGroup('draw',()=>{
  if(tool!=='eraser')setTool('pen');
  const width=document.createElement('input'),size=document.createElement('output');
  const thickness=document.createElement('label');
  thickness.className='quickThickness';thickness.append('Толщина',width,size);
  width.type='range';width.min=1;width.setAttribute('aria-label','Толщина штриха');
  function refresh(){
    const erase=tool==='eraser';
    width.max=erase?240:120;width.value=erase?eraserWidth:brushWidth;
    size.value=width.value+' px';
    quickMenu.querySelectorAll('[data-brush]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.brush===(erase?'eraser':markerInk?'marker':'pencil'))));
  }
  width.oninput=()=>{
    if(tool==='eraser'){eraserWidth=Number(width.value);eraserInput.value=width.value}
    else brushWidth=Number(width.value);
    size.value=width.value+' px';renderProperties();
  };
  for(const [key,label,glyph] of [['pencil','Карандаш','quickPencil'],['marker','Маркер','highlighter'],['eraser','Ластик','quickEraser']]){
    const button=uiButton(label,glyph,()=>{
      if(key!=='eraser'&&markerInk!==(key==='marker')){markerInk=key==='marker';brushWidth=markerInk?12:3}
      setTool(key==='eraser'?'eraser':'pen');refresh();
    });
    button.dataset.brush=key;quickMenu.append(button);
  }
  quickMenu.append(thickness);refresh();
  for(const color of inkColors)quickMenu.append(quickColor(color,()=>{selectPaletteColor(color);setTool('pen');closeQuickMenu();}));
  const custom=uiButton('Выбрать любой цвет','quickShape',()=>{setTool('pen');openColorPicker($('#ink'),custom);});
  custom.innerHTML='<i class="rainbow"></i>';
  quickMenu.append(custom);
}),true);
quickButton('sticky','Заметки на стикерах','quickSticky',()=>quickGroup('sticky',()=>{

  const custom=document.createElement('input');
  custom.type='color';custom.value=stickyColor;custom.title='Свой цвет стикера';
  const rainbow=uiButton('Свой цвет стикера','quickSticky',()=>openColorPicker(custom,rainbow));
  rainbow.className='stickyCustomColor';rainbow.replaceChildren();
  function setPaper(color){
    stickyColor=color;custom.value=color;
    quickMode={kind:'sticky',value:color};
    quickBar.style.setProperty('--paper',color);
    for(const swatch of quickMenu.querySelectorAll('.boardQuickColor')){
      swatch.setAttribute('aria-pressed',String(swatch.title===color));
    }
    rainbow.setAttribute('aria-pressed',String(!stickyColors.includes(color)));
    rainbow.style.setProperty('--custom-paper',color);
    syncQuickBar();
  }
  custom.oninput=custom.onchange=()=>setPaper(custom.value);
  for(const color of stickyColors)quickMenu.append(quickColor(color,()=>setPaper(color)));
  quickMenu.append(rainbow);setPaper(stickyColor);
}),true);
quickButton('shape','Фигуры и стрелки','quickShape',()=>quickGroup('shape',()=>{
  for(const [kind,[label,iconName]] of Object.entries(quickShapes)){
    quickMenu.append(uiButton(label,iconName,()=>chooseQuickPlacement('shape',kind)));
  }
}),true);
quickButton('text','Текст','quickText',()=>{setTool('text');closeQuickMenu();});
quickButton('sticker','Стикеры с реакциями','quickSticker',()=>quickGroup('sticker',()=>{
  for(const [emoji,label] of reactions){
    const button=document.createElement('button');
    button.type='button';button.className='boardQuickReaction';button.textContent=emoji;button.setAttribute('aria-pressed',String(emoji===quickMode.value));
    button.style.setProperty('--angle',(quickMenu.childElementCount*45)+'deg');button.title=label;button.setAttribute('aria-label',label);
    button.onclick=()=>chooseQuickPlacement('sticker',emoji);
    quickMenu.append(button);
  }
}),true);

const beforeQuickTool=setTool;
setTool=function(next){
  finishQuickPlacement();
  activeDiagramDrag?.();beforeQuickTool(next);
  syncQuickBar();
};
document.addEventListener('pointerdown',event=>{
  if(!samplingScreenColor&&quickOpen&&!quickControls.contains(event.target)&&!quickMenu.contains(event.target)&&!event.target.closest('.boardFormatPopover'))closeQuickMenu();
},true);
window.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&(quickMode||quickOpen||activeDiagramDrag)){
    activeDiagramDrag?.();
    finishQuickPlacement();
    closeQuickMenu();
  }
},true);
const beforeQuickHome=showHome;
showHome=function(){activeDiagramDrag?.();finishQuickPlacement();closeQuickMenu();beforeQuickHome();};

function pointOnBoard(event) {
  const rect=board.getBoundingClientRect();
  return {x:(event.clientX-rect.left)/zoom,y:(event.clientY-rect.top)/zoom};
}
function insertQuickText(mode,point) {
  const sticky=mode.kind==='sticky';
  const label=sticky?'Заметка':reactions.find(entry=>entry[0]===mode.value)?.[1]||'Стикер';
  const item={id:crypto.randomUUID(),type:'text',name:label,text:sticky?'':mode.value,
    x:point.x,y:point.y,font:sticky?'Segoe UI':'Segoe UI Emoji',size:sticky?22:54,color:'#202634',
    ...(sticky?{sticky:mode.value,authorName:window.refdi.bootstrap.authorName,w:180,h:180}:{sticker:true})};
  current().items.push(item);
  choose(item);
  if(sticky)finishQuickPlacement();
  render();
  persist(sticky?'Заметка':'Стикер');
  if(sticky)editText(item,board.querySelector('[data-id="'+item.id+'"]'));
}
const diagramInk='#9bb7df';
let activeDiagramDrag=null;
function connectable(item) {
  return item&&item.diagramShape!=='section'&&!item.commentThread&&(item.type==='rect'&&!isDiagramLine(item)||item.type==='image')&&!inherited(item,'hidden');
}
function nearestDiagramAnchor(point,target,opposite) {
  const node=target?.closest?.('[data-id]');
  const hovered=node&&byId(node.dataset.id);
  const candidates=connectable(hovered)?[hovered]:current().items;
  let closest=null;
  for(const item of candidates){
    if(!connectable(item))continue;
    for(const side of Object.keys(connectionSides)){
      if(opposite?.id===item.id&&opposite.side===side)continue;
      const anchor=anchorPosition(item,side);
      const distance=Math.hypot(point.x-anchor.x,point.y-anchor.y);
      if((hovered===item||distance<18/zoom)&&(!closest||distance<closest.distance)){
        closest={id:item.id,side,point:anchor,distance};
      }
    }
  }
  return closest;
}
function putDiagramLabel(item) {
  if(item.type!=='rect'||!item.diagramShape||isDiagramLine(item))return;
  const node=board.querySelector('[data-id="'+item.id+'"]');
  if(!node)return;
  if(item.diagramShape==='section')node.classList.add('boardSection');
  if(item.commentThread)node.classList.add('commentPin');
  const label=document.createElement('div');
  label.className='boardShapeLabel';
  label.textContent=item.shapeText||'';
  textStyle(label,{size:16,color:'#202634',...item.captionStyle});
  node.append(label);
  if(item.commentThread){
    label.textContent='';
    node.removeAttribute('title');
    node.append(commentAvatar(item.commentAuthors?.[0]));
    node.tabIndex=0;node.setAttribute('role','button');node.setAttribute('aria-label','Открыть комментарий');
    node.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();openBoardComments(item)}};
    node.onpointerenter=()=>{if(comments.hidden)openBoardComments(item,null,true)};
    node.onpointerleave=e=>{if(comments.dataset.preview==='true'&&!comments.contains(e.relatedTarget))closeBoardComments()};
    node.onpointerdown=e=>{if(e.button===0&&!space&&tool==='select'){e.stopPropagation();choose(item);selectPaint();openBoardComments(item);}};
    node.onclick=()=>openBoardComments(item);
    return;
  }
  node.ondblclick=event=>{
    if(inherited(item,'locked'))return;
    event.preventDefault();event.stopPropagation();
    label.setAttribute('contenteditable','plaintext-only');
    label.focus();
    label.onpointerdown=pointer=>{if(label.isContentEditable)pointer.stopPropagation();};
    label.onblur=()=>{item.shapeText=label.innerText;if(item.diagramShape==='section')item.name=item.shapeText||'Секция';label.removeAttribute('contenteditable');persist('Текст фигуры');};
    label.onkeydown=key=>{
      key.stopPropagation();
      if(key.key==='Escape'||key.key==='Enter'&&(key.ctrlKey||key.metaKey)){key.preventDefault();label.blur();}
    };
  };
}
const connectorOptions=document.createElement('div');
connectorOptions.className='connectorOptions';
connectorOptions.hidden=true;
connectorOptions.setAttribute('role','toolbar');
connectorOptions.setAttribute('aria-label','Свойства соединителя');
connectorOptions.onpointerdown=event=>event.stopPropagation();
workspace.append(connectorOptions);
function connectorField(label,key,type,values={}) {
  const row=propertyField(label,key,type,type==='select'?{options:[]}:values);
  const input=row.querySelector('select,input');
  input.title=label;
  delete input.dataset.property;
  if(type==='select')for(const [value,text] of Object.entries(values))input.add(new Option(text,value));
  connectorOptions.append(row);
  return input;
}
const routeSelect=connectorField('Маршрут','route','select',connectorRoutes);
const endsSelect=connectorField('Наконечники','ends','select',connectorEnds);
const connectorColor=connectorField('Цвет линии','color','color');
const connectorWidth=connectorField('Толщина','width','number',{min:1,max:200,step:.5});
function changeConnector(label,change,commit=true) {
  const item=byId(selected);
  if(!item||!isDiagramLine(item)||inherited(item,'locked'))return;
  change(item);
  window.refreshDiagramLinks();
  if(commit){persist(label);flushHistory();}
}
routeSelect.onchange=()=>changeConnector('Маршрут соединителя',item=>{
  item.connectorRoute=routeSelect.value;
  delete item.connectorBend;
});
endsSelect.onchange=()=>changeConnector('Наконечники соединителя',item=>{
  item.diagramShape=['end','both'].includes(endsSelect.value)?'arrow':'line';
  item.arrowStart=['start','both'].includes(endsSelect.value);
});
connectorColor.oninput=()=>changeConnector('Цвет соединителя',item=>{item.strokeColor=connectorColor.value;},false);
connectorColor.onchange=()=>changeConnector('Цвет соединителя',item=>{item.strokeColor=connectorColor.value;});
connectorWidth.oninput=()=>{
  if(connectorWidth.value&&connectorWidth.validity.valid)changeConnector('Толщина соединителя',item=>{item.strokeWidth=Number(connectorWidth.value);},false);
};
connectorWidth.onchange=()=>changeConnector('Толщина соединителя',item=>{
  item.strokeWidth=clamp(Number(connectorWidth.value)||item.strokeWidth||3,1,200);
  connectorWidth.value=item.strokeWidth;
});

function positionConnectorOptions(item) {
  if(connectorOptions.hidden||!item||!workspace.clientWidth)return;
  const path=board.querySelector(`[data-id="${item.id}"] .connectorStroke`);
  const bounds=path?.getBoundingClientRect();
  const canvas=workspace.getBoundingClientRect();
  if(!bounds)return;
  connectorOptions.style.visibility=bounds.right<canvas.left||bounds.left>canvas.right||bounds.bottom<canvas.top||bounds.top>canvas.bottom?'hidden':'';
  const visibleLeft=Math.max(bounds.left,canvas.left);
  const visibleRight=Math.min(bounds.right,canvas.right);
  const middle=(visibleLeft+visibleRight)/2-canvas.left;
  const width=connectorOptions.offsetWidth, height=connectorOptions.offsetHeight;
  const margin=8, gap=12;
  const above=bounds.top-canvas.top-height-gap;
  const below=bounds.bottom-canvas.top+gap;
  const top=above>=margin?above:below;
  connectorOptions.style.left=clamp(middle-width/2,margin,Math.max(margin,canvas.width-width-margin))+'px';
  connectorOptions.style.top=clamp(top,margin,Math.max(margin,canvas.height-height-margin))+'px';
}

function syncConnectorOptions(item) {
  const show=!home&&tool==='select'&&chosen.size===1&&item&&isDiagramLine(item)&&!inherited(item,'hidden');
  connectorOptions.hidden=!show;
  if(!show)return;
  shapeOptions.hidden=true;
  routeSelect.value=item.connectorRoute||'straight';
  endsSelect.value=item.diagramShape==='arrow'?(item.arrowStart?'both':'end'):(item.arrowStart?'start':'none');
  connectorColor.value=item.strokeColor||item.color||diagramInk;
  if(document.activeElement!==connectorWidth)connectorWidth.value=item.strokeWidth||3;
  for(const field of connectorOptions.querySelectorAll('input,select'))field.disabled=inherited(item,'locked');
  positionConnectorOptions(item);
}

const captionTools=document.createElement('div');
captionTools.className='captionTools';captionTools.hidden=true;
captionTools.setAttribute('role','toolbar');captionTools.setAttribute('aria-label','Настройки текста');
captionTools.innerHTML='<select aria-label="Шрифт"><option>Segoe UI</option><option>Arial</option><option>Georgia</option><option>Courier New</option></select><input aria-label="Размер текста" type="number" min="8" max="240"><button aria-label="Жирный" title="Жирный"><b>Ж</b></button><input type="color" aria-label="Цвет текста">';
workspace.append(captionTools);
captionTools.onpointerdown=e=>e.stopPropagation();
const [captionFont,captionSize,captionBold,captionColor]=captionTools.children;
const objectFill=document.createElement('input');
const outlineColor=document.createElement('input');
outlineColor.type='color';outlineColor.title='Цвет обводки';outlineColor.setAttribute('aria-label','Цвет обводки');
const outlineStyle=document.createElement('select');outlineStyle.title='Обводка';outlineStyle.setAttribute('aria-label','Обводка');
for(const name of ['Сплошная','Пунктирная','Точечная'])outlineStyle.add(new Option(name,name));
captionTools.append(outlineColor,outlineStyle);
function changeOutline(){
  const item=byId(selected);if(!item||inherited(item,'locked'))return;
  item.strokeColor=outlineColor.value;item.strokeStyle=outlineStyle.value;item.strokeWidth||=1;
  render();persist('Обводка фигуры');
}
outlineColor.oninput=changeOutline;outlineStyle.onchange=changeOutline;
objectFill.type='color';objectFill.title='Заливка';objectFill.setAttribute('aria-label','Заливка');
captionTools.prepend(objectFill);
objectFill.oninput=()=>{
  const item=byId(selected);
  if(!item||inherited(item,'locked'))return;
  if(item.sticky)item.sticky=objectFill.value;
  else{item.fillEnabled=true;item.color=objectFill.value;}
  render();persist('Заливка');
};
function placeNearObject(panel,rect){
  const area=workspace.getBoundingClientRect(),w=panel.offsetWidth,h=panel.offsetHeight;
  panel.style.transform='none';
  panel.style.left=clamp((rect.left+rect.right-w)/2-area.left,4,Math.max(4,area.width-w-4))+'px';
  const above=rect.top-area.top-h-9;
  panel.style.top=clamp(above>=4?above:rect.bottom-area.top+9,4,Math.max(4,area.height-h-4))+'px';
}
function syncCaptionTools(item){
  const shape=item?.diagramShape&&!isDiagramLine(item);
  captionTools.hidden=home||!item||chosen.size!==1||!['select','text'].includes(tool)||(!shape&&item.type!=='text')||item.sticker||item.commentThread||inherited(item,'hidden');
  if(captionTools.hidden)return;
  objectFill.hidden=!shape&&!item.sticky;
  objectFill.value=item.sticky||item.color||'#edf2fb';
  outlineColor.hidden=outlineStyle.hidden=!shape||!!item.mind||!!item.commentThread;
  outlineColor.value=item.strokeColor||'#8da7c8';outlineStyle.value=item.strokeStyle||'Сплошная';
  const style=shape?item.captionStyle||{}:item;
  captionFont.value=style.font||'Segoe UI';captionSize.value=Math.round((style.size||(shape?16:24))*10)/10;
  captionColor.value=style.color||(shape?'#202634':'#eeeeee');
  captionBold.setAttribute('aria-pressed',String(!!style.bold));
  for(const control of captionTools.children)control.disabled=inherited(item,'locked');
  const node=board.querySelector(`[data-id="${item.id}"]`);
  if(node)placeNearObject(captionTools,node.getBoundingClientRect());
}
function changeCaption(key,value){
  const item=byId(selected);if(!item||inherited(item,'locked'))return;
  const node=board.querySelector('[data-id="'+item.id+'"]');if(!node)return;
  if(item.type==='text'){
    if(key==='size'&&!item.sticky&&!item.sticker){
      const scale=value/(item.size||24);
      if(item.w){item.w*=scale;node.style.width=item.w+'px'}
      if(item.h)item.h*=scale;
    }
    item[key]=value;if(item.sticky&&key==='color')item.customTextColor=true;textStyle(node,item);}
  else{(item.captionStyle||={})[key]=value;textStyle(node.querySelector('.boardShapeLabel'),{size:16,color:'#202634',...item.captionStyle});}
  syncCaptionTools(item);persist('Настройки текста');
}
captionFont.onchange=()=>changeCaption('font',captionFont.value);
captionSize.onchange=()=>changeCaption('size',clamp(Number(captionSize.value)||16,8,240));
captionBold.onclick=()=>changeCaption('bold',captionBold.getAttribute('aria-pressed')!=='true');
captionColor.oninput=()=>changeCaption('color',captionColor.value);

// Keep the resize grip outside the editable note so its contents remain plain text.
function attachStickyGrip(item,node){
  const grip=document.createElement('button');
  grip.className='stickyResizeGrip';grip.title='Потяните, чтобы изменить размер стикера';
  grip.setAttribute('aria-label',grip.title);
  board.append(grip);
  const angle=(item.rotation||0)*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
  function locate(){
    const w=node.offsetWidth,h=node.offsetHeight;
    grip.style.left=(node.offsetLeft+w/2+(w*cos-h*sin)/2)+'px';
    grip.style.top=(node.offsetTop+h/2+(w*sin+h*cos)/2)+'px';
  }
  locate();
  const observer=new ResizeObserver(()=>{if(grip.isConnected)locate();else observer.disconnect()});
  observer.observe(node);
  grip.releaseObserver=()=>observer.disconnect();
  grip.onpointerdown=e=>{
    if(e.button!==0)return;
    e.preventDefault();e.stopPropagation();
    const start=pointOnBoard(e),w=node.offsetWidth,h=node.offsetHeight,x=item.x,y=item.y;
    const previous=[node.style.width,node.style.minHeight,node.style.left,node.style.top];
    let next=null;
    grip.setPointerCapture(e.pointerId);
    grip.onpointermove=event=>{
      const point=pointOnBoard(event),dx=point.x-start.x,dy=point.y-start.y;
      const width=Math.max(64,Math.round(w+dx*cos+dy*sin));
      const height=Math.max(64,Math.round(h-dx*sin+dy*cos));
      node.style.width=width+'px';node.style.minHeight=height+'px';
      const dw=node.offsetWidth-w,dh=node.offsetHeight-h;
      next={w:width,h:height,x:x+(dw*cos-dh*sin-dw)/2,y:y+(dw*sin+dh*cos-dh)/2};
      node.style.left=next.x+'px';node.style.top=next.y+'px';locate();
      syncCaptionTools(item);
    };
    function end(commit){
      grip.onpointermove=grip.onpointerup=grip.onlostpointercapture=null;
      if(commit&&next){Object.assign(item,next);persist('Размер стикера')}
      else [node.style.width,node.style.minHeight,node.style.left,node.style.top]=previous;
      render();
    }
    grip.onpointerup=()=>end(true);grip.onlostpointercapture=()=>end(false);
  };
}
function renderConnectionPorts(item) {
  syncCaptionTools(item);
  board.querySelectorAll('.connectorPort,.stickyResizeGrip').forEach(port=>{port.releaseObserver?.();port.remove()});
  syncConnectorOptions(item);
  if(home||tool!=='select'||chosen.size!==1||!item||inherited(item,'locked')||inherited(item,'hidden')||transformSession||quickMode||activeDiagramDrag)return;
  if(item.sticky){const node=board.querySelector('[data-id="'+CSS.escape(item.id)+'"]');if(node)attachStickyGrip(item,node);return}
  function port(point,label,onDown,kind) {
    const button=document.createElement('button');
    button.type='button';button.className='connectorPort';button.title=label;button.setAttribute('aria-label',label);
    button.dataset.port=kind;
    button.style.left=point.x+'px';button.style.top=point.y+'px';
    button.style.scale=1/zoom;
    button.onpointerdown=event=>{
      if(event.button!==0)return;
      event.preventDefault();event.stopPropagation();onDown(event);
    };
    board.append(button);return button;
  }
  if(isDiagramLine(item)){
    const [from,to]=connectionEndpoints(item);
    const geometry=resolvedDiagram(item);
    if(geometry.runs){
      geometry.runs.forEach((run,i)=>{
        if(run.length*zoom<18)return;
        const kind='run-'+i;
        const grip=port(run.point,run.axis==='x'?'Сдвинуть влево или вправо':'Сдвинуть вверх или вниз',e=>startDiagram(e,item.diagramShape,run.point,null,item,kind),kind);
        grip.dataset.axis=run.axis;
      });
    }else if(geometry.handle)port(geometry.handle,'Изменить изгиб соединителя',event=>startDiagram(event,item.diagramShape,geometry.handle,null,item,'bend'),'bend');
    port(from,'Переместить начало соединителя',event=>startDiagram(event,item.diagramShape,from,null,item,'from'),'from');
    port(to,'Переместить конец соединителя',event=>startDiagram(event,item.diagramShape,to,null,item,'to'),'to');
  }else if(connectable(item)){
    for(const side of Object.keys(connectionSides)){
      const location=anchorPosition(item,side);
      port(location,'Соединить с другой фигурой',event=>startDiagram(event,'curve',location,{id:item.id,side,point:location}),'add');
    }
  }
}
window.refreshDiagramLinks=()=>{
  for(const item of current().items){
    if(!isDiagramLine(item))continue;
    const node=board.querySelector('[data-id="'+item.id+'"]');
    if(node){position(node,item);decorateShape(item,node);}
  }
  if(!activeDiagramDrag)renderConnectionPorts(byId(selected));
};
const beforeDiagramRender=render;
render=function(){
  beforeDiagramRender();
  for(const item of current().items)putDiagramLabel(item);
  if(!home)renderConnectionPorts(byId(selected));
};
const beforeDiagramSelect=selectPaint;
selectPaint=function(){beforeDiagramSelect();renderConnectionPorts(byId(selected));};
const beforeDiagramToolOptions=renderShapeOptions;
renderShapeOptions=function(){beforeDiagramToolOptions();syncConnectorOptions(byId(selected));syncCaptionTools(byId(selected));};
const beforeDiagramCamera=camera;
camera=function(){
  beforeDiagramCamera();
  syncCaptionTools(byId(selected));
  for(const port of board.querySelectorAll('.connectorPort'))port.style.scale=1/zoom;
  positionConnectorOptions(byId(selected));
};
new ResizeObserver(()=>{positionConnectorOptions(byId(selected));syncCaptionTools(byId(selected));}).observe(workspace);

window.dragAnchoredConnector=(event,item,node)=>{
  if(!isDiagramLine(item)||!byId(item.fromAnchor?.id)||!byId(item.toAnchor?.id))return false;
  const geometry=resolvedDiagram(item);
  if(geometry.runs?.length){
    const point=pointOnBoard(event);
    const distance=run=>connectorDistance(point,run.point);
    const i=geometry.runs.reduce((best,run,index)=>distance(run)<distance(geometry.runs[best])?index:best,0);
    event.preventDefault();startDiagram(event,item.diagramShape,geometry.runs[i].point,null,item,'run-'+i,null,node);
    return true;
  }
  const handle=geometry.handle||connectorPoint(...connectionEndpoints(item));
  event.preventDefault();
  startDiagram(event,item.diagramShape,handle,null,item,'bend',geometry.handle?null:'curve',node);
  return true;
};

function startDiagram(event,kind,from,givenAnchor=null,existing=null,endpoint='to',routeOverride=null,capture=event.currentTarget) {
  activeDiagramDrag?.();
  const ns='http://www.w3.org/2000/svg';
  const ghost=document.createElementNS(ns,'svg');
  ghost.classList.add('quickConnectorGhost');
  const path=document.createElementNS(ns,'path'), snap=document.createElementNS(ns,'circle');
  snap.classList.add('connectorSnap');
  ghost.append(path,snap);board.append(ghost);
  const abort=new AbortController(),listeners={signal:abort.signal,capture:true};
  const line=connectorKinds.includes(kind);
  const shape=line&&kind!=='line'?'arrow':kind;
  const route=routeOverride||existing?.connectorRoute||(kind==='elbow'||kind==='curve'?kind:'straight');
  const source=givenAnchor||(line&&!existing?nearestDiagramAnchor(from,event.target):null);
  const fixed=endpoint==='from'?existing?.toAnchor:existing?.fromAnchor;
  const original=existing&&resolvedDiagram(routeOverride?{...existing,connectorRoute:route,connectorBend:undefined}:existing);
  const runIndex=endpoint.startsWith('run-')?Number(endpoint.slice(4)):-1;
  const startPoint=pointOnBoard(event);
  const originalNode=existing&&board.querySelector(`[data-id="${existing.id}"]`);
  const handles=existing?[...board.querySelectorAll('.connectorPort')].map(node=>({
    node,kind:node.dataset.port,axis:node.dataset.axis,left:node.style.left,top:node.style.top
  })):[];
  capture?.setPointerCapture?.(event.pointerId);
  const project=current();
  const style=existing||(line?{}:window.boardFigureDefaults)||{};
  const width=style.strokeWidth??(line?2.5:1);
  path.setAttribute('fill',line||style.fillEnabled===false?'none':style.color||'#edf2fb');
  path.setAttribute('stroke',style.strokeColor||(line?diagramInk:'#8da7c8'));
  path.setAttribute('stroke-width',width);
  path.setAttribute('stroke-linecap','round');
  path.setAttribute('stroke-linejoin','round');
  path.setAttribute('fill-opacity',style.fillOpacity??1);
  path.setAttribute('stroke-opacity',style.strokeOpacity??1);
  path.setAttribute('stroke-dasharray',diagramStrokeDash(style,width).join(' '));
  const draw=pointer=>{
    const point=pointOnBoard(pointer);
    const axis=original?.runs?.[runIndex]?.axis;
    const delta=axis?point[axis]-startPoint[axis]:0;
    const moved=(axis?Math.abs(delta):connectorDistance(startPoint,point))*zoom>=4;
    const target=line&&runIndex<0&&endpoint!=='bend'&&nearestDiagramAnchor(point,document.elementFromPoint(pointer.clientX,pointer.clientY),fixed||source);
    let start=source?.point||from;
    let end=target?.point||point;
    let bend=routeOverride?undefined:existing?.connectorBend;
    let startAnchor=source;
    let endAnchor=target;
    if(existing){
      [start,end]=connectionEndpoints(existing);
      startAnchor=existing.fromAnchor;endAnchor=existing.toAnchor;
      if(endpoint==='from'){start=target?.point||point;startAnchor=target;}
      if(endpoint==='to'){end=target?.point||point;endAnchor=target;}
      if(axis&&moved)bend=shiftedElbow(original.vertices,runIndex,delta,5/zoom);
      if(endpoint==='bend'&&moved){
        const aim={x:from.x+point.x-startPoint.x,y:from.y+point.y-startPoint.y};
        bend=route==='curve'?{x:aim.x-original.baseline.x,y:aim.y-original.baseline.y}
          : {axis:original.bendAxis,offset:aim[original.bendAxis]-original.baseline};
      }
    }else if(!line&&!moved){
      end={x:start.x+145,y:start.y+90};
    }else if(line&&!target&&!moved){
      end=start;
    }
    const box=line?connectorEndpointBox(start,end):connectionBox(start,end);
    const geometry=line?connectorGeometry(start,end,[startAnchor,endAnchor].map(anchor=>{
      const item=anchor&&byId(anchor.id);
      return item?connectorPortGeometry(item,anchor.side):null;
    }),route,bend,shape==='arrow',width,existing?.arrowStart):{...box,diagramShape:shape};
    let visibleRun=0;
    const visibleRuns=geometry.runs?.filter(run=>run.length*zoom>=18)||[];
    for(const {node,kind} of handles){
      let location=kind==='from'?start:kind==='to'?end:geometry.handle;
      if(kind.startsWith('run-')){
        const run=visibleRuns[visibleRun++];
        location=run?.point;
        if(run)node.dataset.axis=run.axis;
        node.style.opacity=location?'':'0';
      }
      if(location){node.style.left=location.x+'px';node.style.top=location.y+'px'}
    }
    path.setAttribute('d',geometry.path||diagramPath(geometry)||`M 0 0 H ${box.w} V ${box.h} H 0 Z`);
    path.setAttribute('transform',`translate(${geometry.x} ${geometry.y})`);
    snap.style.display=target&&moved?'':'none';
    if(target){
      snap.setAttribute('cx',target.point.x);snap.setAttribute('cy',target.point.y);snap.setAttribute('r',6/zoom);
    }
    path.style.display=(existing||line)&&!moved?'none':'';
    originalNode?.classList.toggle('connectorEditing',moved);
    if(existing)connectorOptions.classList.toggle('connectorOptionsDragging',moved);
    if(runIndex>=0&&moved&&geometry.vertices){
      const runs=elbowRuns(geometry.vertices);
      bend=runs.length>=2?{runs}:undefined;
    }
    return {box,target,bend,moved};
  };
  function cleanup(){
    for(const {node,left,top,axis} of handles){if(axis)node.dataset.axis=axis;node.style.left=left;node.style.top=top;node.style.opacity=''}
    abort.abort();ghost.remove();originalNode?.classList.remove('connectorEditing');activeDiagramDrag=null;
    connectorOptions.classList.remove('connectorOptionsDragging');
    if(capture?.hasPointerCapture(event.pointerId))capture.releasePointerCapture(event.pointerId);
    refdiPointerBusy=false;
  }
  activeDiagramDrag=cleanup;
  window.addEventListener('pointermove',pointer=>{if(pointer.pointerId===event.pointerId)draw(pointer);},listeners);
  window.addEventListener('pointerup',pointer=>{
    if(pointer.pointerId!==event.pointerId)return;
    const {box,target,bend,moved}=draw(pointer);
    cleanup();
    if(current()!==project||home)return;
    if(existing&&!moved)return;
    if(givenAnchor&&(!moved||!target)){
      showConnectedShapes(givenAnchor,moved?pointOnBoard(pointer):null);
      return;
    }
    if(line&&!existing&&!moved)return;
    if(line&&moved&&box.w<.01&&box.h<.01){finishQuickPlacement();render();return;}
    flushHistory();
    const anchor=target&&{id:target.id,side:target.side};
    if(existing) {
      if(endpoint==='bend'||runIndex>=0){
        existing.connectorRoute=route;
        existing.connectorBend=bend;
      }
      else{
        Object.assign(existing,box,{rotation:0});
        const key=endpoint==='from'?'fromAnchor':'toAnchor';
        if(anchor)existing[key]=anchor;else delete existing[key];
      }
    }else {
      const item={...box,id:crypto.randomUUID(),type:'rect',name:quickShapes[kind][0],...shapeDefaults,
        diagramShape:shape,color:'#edf2fb',fillEnabled:!line,strokeColor:line?diagramInk:'#8da7c8',strokeWidth:width};
      if(line)item.connectorRoute=route;
      else Object.assign(item,window.boardFigureDefaults);
      if(source)item.fromAnchor={id:source.id,side:source.side};
      if(anchor)item.toAnchor=anchor;
      project.items.push(item);choose(item);
    }

    finishQuickPlacement();
    render();persist(existing?'Изменить соединитель':quickShapes[kind][0]);
  },listeners);
  window.addEventListener('pointercancel',pointer=>{if(pointer.pointerId===event.pointerId)cleanup();},listeners);
  window.addEventListener('blur',cleanup,listeners);
  draw(event);
}

function showConnectedShapes(anchor,drop) {
  const source=byId(anchor.id);
  if(!source)return;
  const direction=orthogonalDirection(connectorPortGeometry(source,anchor.side).direction);
  const w=source.type==='rect'?source.w||145:145;
  const h=source.type==='rect'?source.h||90:90;
  const distance=105+(Math.abs(direction.x)*w+Math.abs(direction.y)*h)/2;
  const center=drop||connectorOffset(anchor.point,direction,distance);
  
  quickGroup('connected',()=>{
    for(const [kind,[label,iconName]] of Object.entries(quickShapes)){
      if(!connectorKinds.includes(kind))quickMenu.append(uiButton(label,iconName,()=>addConnectedShape(anchor,kind,center,w,h)));
    }
  });
  if(quickMenu.hidden)return;
  const preview=document.createElement('div');
  preview.className='quickShapeGhost connectedShapePreview';
  Object.assign(preview.style,{left:center.x-w/2+'px',top:center.y-h/2+'px',width:w+'px',height:h+'px'});
  board.append(preview);
  workspace.append(quickMenu);
  quickMenu.style.bottom='auto';quickMenu.style.zIndex='16';
  quickMenu.setAttribute('role','toolbar');
  const rect=board.getBoundingClientRect(),x=rect.left+center.x*zoom,y=rect.top+center.y*zoom;
  placeNearObject(quickMenu,{left:x,right:x,top:y,bottom:y});
}

function addConnectedShape(anchor,kind,center,w,h) {
  const source=byId(anchor.id);
  if(!source||!connectable(source))return;
  flushHistory();
  const from=connectorPortGeometry(source,anchor.side);
  const direction=orthogonalDirection({x:center.x-from.point.x,y:center.y-from.point.y});
  const side=direction.x>0?'left':direction.x<0?'right':direction.y>0?'top':'bottom';
  const box={id:crypto.randomUUID(),x:center.x-w/2,y:center.y-h/2,w,h};
  const shape={...shapeDefaults,...box,type:'rect',name:quickShapes[kind][0],diagramShape:kind,
      color:source.color||'#edf2fb',fillEnabled:source.fillEnabled!==false,strokeColor:source.strokeColor||'#8da7c8',strokeWidth:source.strokeWidth??1,
      captionStyle:{...source.captionStyle}};
  const end=anchorPosition(shape,side);
  const arrow={...connectorEndpointBox(from.point,end),id:crypto.randomUUID(),type:'rect',name:quickShapes.curve[0],
    diagramShape:'arrow',connectorRoute:'curve',strokeColor:diagramInk,strokeWidth:2.5,
    fromAnchor:{id:source.id,side:anchor.side},toAnchor:{id:shape.id,side}};
  current().items.push(arrow,shape);choose(shape);closeQuickMenu();render();persist('Связанная фигура');
  const node=board.querySelector(`[data-id="${shape.id}"]`);
  node.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
}
icons.mindBranches='<path d="M3 12h5c5 0 3-7 9-7h4M8 12h13M8 12c5 0 3 7 9 7h4"/>';
icons.commentBubble='<path d="M4 4h16v12H9l-5 5z"/>';
icons.boardBackground='<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 8h.1m4 0h.1m4 0h.1M8 12h.1m4 0h.1m4 0h.1M8 16h.1m4 0h.1m4 0h.1" stroke-width="2.5" stroke-linecap="round"/>';
quickButton('background','Фон доски','boardBackground',()=>quickGroup('background',()=>{
  finishQuickPlacement();
  const p=current(),row=document.createElement('label'),color=document.createElement('input');
  color.type='color';color.value=p.customBackground?p.bg:getComputedStyle(workspace).backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/)?.slice(1).reduce((hex,n)=>hex+Number(n).toString(16).padStart(2,'0'),'#')||p.bg;
  const sample=document.createElement('button');
  sample.title='Выбрать цвет фона';sample.setAttribute('aria-label',sample.title);
  sample.style.backgroundColor=color.value;
  color.dataset.boardBackground='true';
  const dots=document.createElement('label'),dotButton=document.createElement('button'),dotInput=document.createElement('input');
  dotInput.type='color';dotInput.dataset.gridColor='true';
  dotButton.title='Выбрать цвет точек';dotButton.setAttribute('aria-label',dotButton.title);
  function refreshDotColor(){
    dotInput.value=getComputedStyle(workspace).getPropertyValue('--grid-color').trim();
    dotButton.style.backgroundColor=dotInput.value;
  }
  function setDotColor(value){
    if(current().id!==p.id)return;
    current().gridColor=value;
    workspace.style.setProperty('--grid-color',value||automaticGridColor(current()));
    refreshDotColor();persist('Цвет точек');
  }
  dotInput.oninput=dotInput.onchange=()=>setDotColor(dotInput.value);
  dotInput.resetGridColor=()=>setDotColor(null);
  dotButton.onclick=()=>openColorPicker(dotInput,dotButton);
  refreshDotColor();dots.append('Цвет точек',dotButton);
  color.resetBackground=()=>{
    if(current().id!==p.id)return;
    current().bg='#252525';current().customBackground=false;
    color.value=getComputedStyle(workspace).getPropertyValue('--hub-board').trim();
    sample.style.backgroundColor=color.value;render();refreshDotColor();persist('Стандартный фон');
  };
  sample.onclick=()=>openColorPicker(color,sample);
  color.oninput=color.onchange=()=>{if(current().id!==p.id)return;current().bg=color.value;current().customBackground=true;sample.style.backgroundColor=color.value;render();refreshDotColor();persist('Цвет фона')};
  row.append('Цвет фона',sample);
  const grid=document.createElement('label'),slider=document.createElement('input'),value=document.createElement('output');
  slider.type='range';slider.min=0;slider.max=100;slider.value=p.gridTransparency??65;value.value=slider.value+'%';
  slider.oninput=()=>{if(current().id!==p.id)return;current().gridTransparency=Number(slider.value);workspace.style.setProperty('--grid-alpha',(100-Number(slider.value))+'%');value.value=slider.value+'%';persist('Прозрачность точек')};
  grid.append('Прозрачность точек',slider,value);quickMenu.append(row,dots,grid);
}),true);
quickButton('comment','Комментарий на доске','commentBubble',()=>chooseQuickPlacement('comment','comment'));

function mindNode(point,title,parent){
  const scale=parent?.mindScale||1/zoom;
  const node={id:crypto.randomUUID(),type:'rect',diagramShape:'rect',mind:true,name:title,shapeText:title,
    x:point.x,y:point.y,w:(parent?148:274)*scale,h:44*scale,mindScale:scale,fillEnabled:false,strokeWidth:0,captionStyle:{size:(parent?20:29)*scale,color:'#c3d4e7',bold:!parent}};
  if(parent){
    node.mindParent=parent.id;
    const start=anchorPosition(parent,'right'),end=anchorPosition(node,'left');
    current().items.push({...connectorEndpointBox(start,end),id:crypto.randomUUID(),type:'rect',name:'Ветвь',diagramShape:'line',
      connectorRoute:'curve',strokeColor:'#91a8c4',strokeWidth:2,fromAnchor:{id:parent.id,side:'right'},toAnchor:{id:node.id,side:'left'}});
  }
  current().items.push(node);
  return node;
}
function editMindNode(node){
  choose(node);render();persist('Карта мыслей');
  const element=board.querySelector('[data-id="'+node.id+'"]');
  element.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
  const range=document.createRange();range.selectNodeContents(element.querySelector('.boardShapeLabel'));
  const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
}
const mindTopic='Тема или вопрос';
const mindBranches=['Идея','Мысль','Вопрос'];
function showMindPreview(preview){
  if(!preview.firstElementChild){
    const branches=mindBranches.map((name,index)=>{
      const y=22+(index-1)*64;
      return '<path d="M274 22 C314 22 314 '+y+' 354 '+y+'" fill="none" stroke="#91a8c4" stroke-width="2"/><text x="428" y="'+y+'" font-size="20">'+name+'</text>';
    });
    preview.innerHTML='<svg width="502" height="172" viewBox="0 -64 502 172" aria-hidden="true" style="display:block;width:502px;height:172px;font-family:Segoe UI,sans-serif" fill="#c3d4e7" text-anchor="middle" dominant-baseline="central"><text x="137" y="22" font-size="29" font-weight="700">'+mindTopic+'</text>'+branches.join('')+'</svg>';
  }
  preview.style.transform='scale('+1/zoom+') translateY(-64px)';
  preview.style.transformOrigin='top left';
}
function createMindMap(point){
  const root=mindNode(point,mindTopic);
  mindBranches.forEach((name,i)=>mindNode({x:point.x+root.w+80*root.mindScale,y:point.y+(i-1)*64*root.mindScale},name,root));
  finishQuickPlacement();editMindNode(root);
}
document.addEventListener('keydown',event=>{
  const node=byId(selected);
  if(home||!node?.mind||inherited(node,'locked')||event.ctrlKey||event.metaKey||event.shiftKey||
     !['Tab','Enter'].includes(event.key)||!event.target.closest('.boardShapeLabel,.board')&&event.target!==document.body)return;
  event.preventDefault();event.stopImmediatePropagation();document.activeElement.blur();
  const parent=event.key==='Enter'&&node.mindParent?byId(node.mindParent)||node:node;
  const children=current().items.filter(item=>item.mindParent===parent.id);
  const scale=parent.mindScale||1;
  const y=children.length?Math.max(...children.map(item=>item.y))+64*scale:parent.y;
  editMindNode(mindNode({x:parent.x+parent.w+80*scale,y},'Идея',parent));
},true);

const comments=document.createElement('section');
comments.className='boardComments';comments.hidden=true;workspace.append(comments);
comments.setAttribute('role','dialog');comments.setAttribute('aria-label','Комментарии на доске');
comments.onpointerdown=e=>e.stopPropagation();
const draftMarker=document.createElement('i');
draftMarker.className='draftCommentPin';draftMarker.hidden=true;workspace.append(draftMarker);
let commentAnchor=null;
function closeBoardComments(){
  board.querySelector('.commentPin.threadOpen')?.classList.remove('threadOpen');comments.hidden=true;draftMarker.hidden=true;commentAnchor=null;
}
function positionComments(){
  if(comments.hidden||!commentAnchor)return;
  const area=workspace.getBoundingClientRect(),r=board.getBoundingClientRect();
  const x=r.left-area.left+commentAnchor.x*zoom,y=r.top-area.top+commentAnchor.y*zoom;
  draftMarker.style.left=x+'px';draftMarker.style.top=y+'px';
  const marker=(commentAnchor.id ? board.querySelector('[data-id="'+CSS.escape(commentAnchor.id)+'"]') : draftMarker)?.getBoundingClientRect();
  const left=marker ? marker.left-area.left : x, right=marker ? marker.right-area.left : x+24;
  const top=marker ? marker.top-area.top : y,bottom=marker ? marker.bottom-area.top : y+24;
  const w=comments.offsetWidth,h=comments.offsetHeight,gap=10;
  let px=right+gap,py=top;
  if(px+w>area.width-4){
    if(left-gap-w>=4)px=left-gap-w;
    else {px=left;py=bottom+gap+h<=area.height?bottom+gap:top-gap-h}
  }

  comments.style.left=clamp(px,4,Math.max(4,area.width-w-4))+'px';
  comments.style.top=clamp(py,4,Math.max(4,area.height-h-4))+'px';
}
const cameraBeforeComments=camera;
camera=function(){cameraBeforeComments();positionComments()};
new ResizeObserver(positionComments).observe(comments);
workspace.addEventListener('pointerdown',e=>{
  if(!comments.hidden&&!e.target.closest('.boardComments,.commentPin'))closeBoardComments();
},true);
function commentAvatar(meta){
  const badge=document.createElement('span');badge.className='commentAvatar';
  const profile=window.refdi.bootstrap;
  const src=meta?.name===profile.authorName?profile.authorAvatar:meta?.avatar;
  if(typeof src==='string'&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(src)){
    const img=document.createElement('img');img.alt='';img.draggable=false;img.src=src;badge.append(img);
  }else badge.textContent=meta?.name?.slice(0,1).toUpperCase()||'•';
  return badge;
}
function openBoardComments(pin,point,preview=false){
  const project=current();
  board.querySelector('.commentPin.threadOpen')?.classList.remove('threadOpen');
  if(pin&&!preview)board.querySelector('[data-id="'+CSS.escape(pin.id)+'"]')?.classList.add('threadOpen');
  commentAnchor=pin||point;
  comments.replaceChildren();comments.hidden=false;draftMarker.hidden=!!pin;
  comments.dataset.preview=String(preview);
  if(pin&&!preview){
    const header=document.createElement('header'),title=document.createElement('strong');
    title.textContent='Комментарий';
    const resolve=uiButton(pin.resolved?'Открыть обсуждение снова':'Отметить решённым','',()=>{
      pin.resolved=!pin.resolved;render();persist('Статус комментария');openBoardComments(pin)
    });resolve.textContent='✓';resolve.setAttribute('aria-pressed',String(!!pin.resolved));
    header.append(title,resolve,uiButton('Закрыть','close',closeBoardComments));comments.append(header)
  }
  if(pin)pin.commentThread.forEach((value,index)=>{
    if(preview&&index>0)return;
    const meta=pin.commentAuthors?.[index],row=document.createElement('article');
    const badge=commentAvatar(meta),body=document.createElement('div'),author=document.createElement('strong'),text=document.createElement('p');
    author.textContent=meta?.name||'Комментарий';
    text.textContent=value;body.append(author);
    if(meta?.time){const time=document.createElement('small');time.textContent=new Date(meta.time).toLocaleTimeString('ru',{hour:'2-digit',minute:'2-digit'});body.append(time)}
    body.append(text);row.append(badge,body);comments.append(row);
    if(!preview&&meta?.name===window.refdi.bootstrap.authorName){
      const more=document.createElement('button');more.type='button';more.textContent='⋯';more.title='Действия с сообщением';row.append(more);
      more.onclick=()=>{
        const action=document.createElement('button');action.textContent='Изменить';more.replaceWith(action);
        action.onclick=()=>{
          const input=document.createElement('textarea');input.value=value;input.setAttribute('aria-label','Текст комментария');
          const cancel=document.createElement('button'),save=document.createElement('button');cancel.textContent='Отмена';save.textContent='Сохранить';
          cancel.onclick=()=>openBoardComments(pin);save.onclick=()=>{if(!input.value.trim()||byId(pin.id)!==pin)return;pin.commentThread[index]=input.value.trim();persist('Изменение комментария');openBoardComments(pin)};
          action.remove();body.replaceChildren(input,cancel,save);input.focus();
        };
      };
    }
  });
  if(preview){positionComments();return}
  const form=document.createElement('form'),field=document.createElement('textarea'),send=document.createElement('button');
  field.rows=1;field.placeholder=pin?'Ответить…':'Добавить комментарий…';field.setAttribute('aria-label',field.placeholder);
  send.type='submit';send.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>';send.title='Отправить';send.setAttribute('aria-label',send.title);send.disabled=true;
  field.oninput=()=>{send.disabled=!field.value.trim()};
  field.onkeydown=e=>{e.stopPropagation();if(e.key==='Escape'){closeBoardComments();return}if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();form.requestSubmit()}};
  form.onsubmit=e=>{
    e.preventDefault();const value=field.value.trim();if(!value||project.id!==current().id||home)return;
    if(pin){pin=byId(pin.id);if(!pin?.commentThread){closeBoardComments();return}}
    if(!pin){pin={id:crypto.randomUUID(),type:'rect',diagramShape:'ellipse',name:'Комментарий',...point,w:24,h:24,
      color:'#617ece',strokeWidth:0,commentThread:[]};current().items.push(pin)}
    pin.commentAuthors||=[];pin.commentAuthors[pin.commentThread.length]={name:window.refdi.bootstrap.authorName||'Пользователь',time:Date.now()};
    pin.commentThread.push(value);choose(pin);render();persist('Комментарий на доске');openBoardComments(pin);
  };
  if(pin)form.append(commentAvatar({name:window.refdi.bootstrap.authorName}));form.append(field,send);comments.append(form);positionComments();field.focus({preventScroll:true});
}
const beforeCommentsHome=showHome;
showHome=function(){closeBoardComments();beforeCommentsHome();};
const beforeCommentsProject=openProject;
openProject=function(id){closeBoardComments();return beforeCommentsProject(id);};
workspace.addEventListener('pointermove',event=>{
  const mode=quickMode?.kind||(tool==='text'&&!editing?'text':'');
  if(!['sticky','sticker','mind','text'].includes(mode)||event.buttons)return;
  let preview=board.querySelector('.placementPreview');
  if(!preview){preview=document.createElement('div');preview.className='placementPreview';board.append(preview);}
  const point=pointOnBoard(event);
  preview.style.left=point.x+'px';preview.style.top=point.y+'px';
  const sticky=mode==='sticky';
  preview.classList.toggle('stickyPreview',sticky);
  preview.style.width=preview.style.height=sticky?'180px':'auto';
  preview.style.backgroundColor=sticky?quickMode.value:'transparent';
  if(mode==='mind'){showMindPreview(preview);return}
  preview.style.transform='';
  preview.style.fontSize=mode==='text'?(textDefaults.size||24)+'px':'54px';
  preview.textContent=sticky?'':mode==='text'?'Добавить текст':quickMode.value;
});
workspace.addEventListener('pointerleave',()=>board.querySelector('.placementPreview')?.remove());
workspace.addEventListener('pointerdown',event=>{
  if(event.target.closest('.boardComments,[role=toolbar]'))return;
  if(home||!quickMode||event.button!==0||space||quickControls.contains(event.target))return;
  event.preventDefault();event.stopImmediatePropagation();
  finishEditing();
  const mode=quickMode,point=pointOnBoard(event);
  if(mode.kind==='mind')createMindMap(point);
  else if(mode.kind==='comment'){finishQuickPlacement();openBoardComments(null,point);}
  else if(mode.kind==='shape')startDiagram(event,mode.value,point);
  else insertQuickText(mode,point);
},true);
syncQuickBar();
