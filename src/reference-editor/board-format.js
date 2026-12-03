/* Context controls for the reference board. */
(() => {
const pop=document.createElement('div');
pop.className='boardFormatPopover';pop.hidden=true;document.body.append(pop);
// Clicking a formatting button must leave the text caret in the editable note.
function keepTextFocus(event){
  if(editing && event.target.closest('button'))event.preventDefault();
}
captionTools.addEventListener('mousedown',keepTextFocus);
pop.addEventListener('mousedown',keepTextFocus);
document.addEventListener('pointerdown',event=>{
  if(!samplingScreenColor && editing && document.activeElement?.closest('.boardFormatPopover') &&
    !event.target.closest('.captionTools,.boardFormatPopover,.note.editing'))finishEditing();
},true);
function refocusEditedText(){
  const note=board.querySelector('.note.editing');if(note)note.focus({preventScroll:true});
}
let anchor=null,active='',targetId=null,projectId=null,defaultsMode=false;
const defaults={color:'#a5e5bf',fillEnabled:true,fillOpacity:.38,strokeColor:'#a6bfdc',strokeWidth:1};
window.boardFigureDefaults=defaults;
const s={};
function close(){pop.hidden=true;anchor=null;active=''}
function dock(makeRoom=false){
  if(!anchor||pop.hidden)return;
  const gap=6;
  const object=captionTools.contains(anchor)&&board.querySelector('[data-id="'+CSS.escape(targetId)+'"]');
  const area=workspace.getBoundingClientRect();
  if(object){
    pop.style.maxHeight=Math.max(72,area.height-captionTools.offsetHeight-50)+'px';
    const requiredTop=area.top+pop.offsetHeight+captionTools.offsetHeight+gap*2+9;
    const missing=Math.ceil(requiredTop-object.getBoundingClientRect().top);
    if(makeRoom&&active!=='size'&&missing>0){panY+=missing;camera()}
  }else pop.style.maxHeight='';
  const r=anchor.getBoundingClientRect(),p=pop.getBoundingClientRect();
  pop.style.left=clamp(r.left,5,Math.max(5,innerWidth-p.width-5))+'px';
  const above=(object?captionTools.getBoundingClientRect().top:r.top)-p.height-gap;
  pop.style.top=(active==='size'&&above<4?clamp(r.bottom+gap,4,Math.max(4,innerHeight-p.height-4)):object?Math.max(4,above):above>=4?above:clamp(r.bottom+gap,4,innerHeight-p.height-4))+'px';
}
function menu(key,b,build,useDefaults=false){
  if(active===key&&anchor===b){close();return}
  active=key;anchor=b;defaultsMode=useDefaults;targetId=selected;projectId=current().id;
  const item=useDefaults?defaults:byId(selected);if(!item){close();return}
  Object.assign(s,{fill:item.sticky||item.color||defaults.color,stroke:item.strokeColor||defaults.strokeColor,
    fm:item.fillEnabled===false?2:(item.fillOpacity??1)<1?1:0,sm:item.strokeWidth===0?2:item.strokeStyle==='Пунктирная'?1:0,
    alpha:item.fillOpacity<1?item.fillOpacity:.38,sa:item.strokeOpacity??1});
  if(key==='ink'){
    const style=item.type==='text'?item:item.captionStyle||{};
    s.ink=item.sticky?stickyInk(item,current().bg):style.color||captionColor.value;
    const opacity=style.textOpacity??1;
    s.fm=opacity===0?2:opacity===1?0:1;
    s.alpha=opacity>0&&opacity<1?opacity:.38;
  }
  pop.replaceChildren();pop.hidden=false;build();dock(true)
}
function paint(){
  const item=defaultsMode?defaults:byId(targetId);
  if(!item||current().id!==projectId||!defaultsMode&&(selected!==targetId||inherited(item,'locked'))){close();return}
  if(active==='fill'){if(item.sticky)item.sticky=s.fill;else item.color=s.fill;item.fillEnabled=s.fm!==2;item.fillOpacity=s.fm===1?s.alpha:1}
  if(active==='ink'){
    const style=item.type==='text'?item:(item.captionStyle||={});
    style.color=s.ink;
    style.textOpacity=s.fm===2?0:s.fm===1?s.alpha:1;
    if(item.sticky)item.customTextColor=true;
  }
  if(active==='stroke'){item.strokeColor=s.stroke;item.strokeWidth=s.sm===2?0:item.strokeWidth||1;item.strokeStyle=s.sm===1?'Пунктирная':'Сплошная';item.strokeOpacity=s.sa}
  if(!defaultsMode){const note=editing===item.id&&board.querySelector('.note.editing');if(note&&active==='ink')textStyle(note,item);else render();persist('Оформление объекта')}
  anchor?.querySelector('.dot')?.style.setProperty('--c',s[active]);
}
function btn(name,body,action,on=false){const b=document.createElement('button');b.type='button';b.title=name;b.setAttribute('aria-label',name);b.innerHTML=body;b.classList.toggle('on',on);b.onclick=()=>action(b);return b}
function dot(c){return '<i class="dot" style="--c:'+c+'"></i>'}
const colors=['#253041','#617083','#ed755b','#f2a353','#eec45d','#64be8e','#59c8bf','#70afe1','#a887da','#f1f3f6','#a9b1bb','#d3d9df','#ffc7bb','#fbd8b3','#f7e9b7','#9addbf','#b3e7e2','#bddbf0','#d8c6ed','#f1c7df'];
function palette(key){const fill=key!=='stroke',prop=fill?'fm':'sm',modes=key==='ink'?['Сплошной','Полупрозрачный']:fill?['Заливка','Полупрозрачная','Без заливки']:['Сплошная','Пунктир','Без обводки'];let tabs=document.createElement('div');tabs.className='modes';modes.forEach((v,i)=>tabs.append(btn(v,v,()=>{s[prop]=i;refresh()},s[prop]===i)));let g=document.createElement('div');g.className='colorGrid';for(const c of colors)g.append(btn(c,dot(c),()=>{s[key]=c;if(s[prop]===2)s[prop]=0;refresh()},s[key]===c));g.append(btn('Свой цвет','<i class="rainbow"></i>',()=>advanced(key)));pop.append(tabs,g);function refresh(){paint();anchor.querySelector('.dot')?.style.setProperty('--c',s[key]);pop.replaceChildren();palette(key);dock(true)}}
function advanced(key,root=pop,picker=null){
  if(root.querySelector('.advanced'))return;
  const fill=key!=='stroke';
  const box=document.createElement('div');
  box.className='advanced';
  box.innerHTML='<div class="spectrum" title="Насыщенность и яркость"><i></i></div><label>Тон <input class="hueSlider" type="range" min="0" max="359"></label><label>Непрозрачность <input type="range" min="0" max="100"><output></output></label><label>HEX <input class="field" maxlength="7" aria-label="HEX"></label>';
  root.append(box);
  const [hue,alpha,hex]=box.querySelectorAll('input');
  const hexRow=document.createElement('div');hexRow.className='hexPickRow';
  const hexLabel=hex.closest('label');hexLabel.before(hexRow);hexRow.append(hexLabel,hexEyedropper(value=>{hex.value=value;hex.oninput()}));
  if(key==='ink')alpha.min=1;
  const plane=box.querySelector('.spectrum'), thumb=plane.firstElementChild;
  if(picker)alpha.closest('label').hidden=true;
  let hsv=hsvFromHex(picker?picker.value:s[key]);
  function sync(){
    hue.value=hsv.h;
    alpha.value=100*(fill?(s.fm===2?0:s.fm===0?1:s.alpha):s.sm===2?0:s.sa);
    box.querySelector('output').value=alpha.value+'%';
    if(document.activeElement!==hex)hex.value=picker?picker.value:s[key];
    plane.style.setProperty('--h','hsl('+hsv.h+' 100% 50%)');
    thumb.style.left=hsv.s*100+'%';thumb.style.top=(1-hsv.v)*100+'%';
    root.querySelectorAll('.modes button').forEach((b,i)=>b.classList.toggle('on',i===(fill?s.fm:s.sm)));
    root.querySelectorAll('.colorGrid button').forEach(b=>b.classList.toggle('on',b.title===(picker?picker.value:s[key])));
  }
  function updateColor(){
    if(picker){
      picker.value=hexFromHsv(hsv);picker.input.value=picker.value;
      colorInputEvent(picker.input,'input',picker);sync();return;
    }
    s[key]=hexFromHsv(hsv);
    if(fill&&s.fm===2)s.fm=0;
    if(!fill&&s.sm===2)s.sm=0;
    paint();sync();
  }
  hue.oninput=()=>{hsv.h=Number(hue.value);updateColor()};
  alpha.oninput=()=>{
    const value=Number(alpha.value)/100;
    if(fill){s.fm=value===1?0:value===0?2:1;if(s.fm===1)s.alpha=value}
    else{s.sa=value;if(s.sm===2&&value>0)s.sm=0}
    paint();sync();
  };
  hex.oninput=()=>{if(/^#?[0-9a-f]{6}$/i.test(hex.value)){hsv=hsvFromHex('#'+hex.value.replace('#',''));updateColor()}};
  hex.onblur=()=>{hex.value=picker?picker.value:s[key]};
  function point(e){
    const rect=plane.getBoundingClientRect();
    hsv.s=clamp((e.clientX-rect.left)/rect.width,0,1);
    hsv.v=1-clamp((e.clientY-rect.top)/rect.height,0,1);
    updateColor();
  }
  plane.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();plane.setPointerCapture(e.pointerId);point(e)};
  plane.onpointermove=e=>{if(plane.hasPointerCapture(e.pointerId))point(e)};
  sync();if(!picker)dock(true);
  return color=>{hsv=hsvFromHex(color);updateColor()};
}

window.buildInputColorPicker=function(root,picker){
  const grid=document.createElement('div');grid.className='colorGrid';root.append(grid);
  const select=advanced('custom',root,picker);
  if(picker.input.dataset.gridColor){
    grid.classList.add('backgroundSwatches');
    const auto=automaticGridColor(current());
    grid.append(btn('Авто · контраст к фону',dot(auto),()=>{finishColorPicker(true);picker.input.resetGridColor()}));
    for(const color of ['#18232e','#344353','#566873','#7a8386','#a1acaa','#c3cdd4','#edf1f1']){
      grid.append(btn(color,dot(color),()=>select(color),picker.value===color));
    }
  }else if(picker.input.dataset.boardBackground){
    const standard=getComputedStyle(workspace).getPropertyValue('--hub-board').trim();
    grid.classList.add('backgroundSwatches');
    grid.append(btn('Стандартный фон',dot(standard),()=>{
      select(standard);finishColorPicker(true);picker.input.resetBackground();
    }));
    for(const [name,color] of [['Графит','#303238'],['Сланец','#39434c'],['Хвоя','#39483f'],['Глина','#51433f'],['Слива','#4b4150'],['Лён','#dcd6c9'],['Туман','#cbd4d7']]){
      grid.append(btn(name,dot(color),()=>select(color),picker.value===color));
    }
  }else for(const color of colors)grid.append(btn(color,dot(color),()=>select(color),picker.value===color));
};
const catalog={
  capsule:['Капсула','M8 6h8a6 6 0 0 1 0 12H8a6 6 0 0 1 0-12Z'],
  star:['Звезда','m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z'],
  hex:['Шестиугольник','M6 3h12l5 9-5 9H6l-5-9Z'],slant:['Параллелограмм','M6 3h17l-5 18H1Z'],
  doc:['Документ','M2 2h20v18q-5-3-10 0t-10 0Z'],chev:['Шеврон','M2 3h14l7 9-7 9H2l6-9Z'],
  trap:['Трапеция','M1 3h22l-5 18H6Z'],pent:['Пятиугольник','M12 2l10 7-4 12H6L2 9Z']};
for(const [key,[name,d]] of Object.entries(catalog)){icons[key]='<path d="'+d+'"/>';quickShapes[key]=[name,key]}
function gallery(onPick){const input=document.createElement('input');input.placeholder='Найти фигуру';input.className='field';pop.append(input);
  const grid=document.createElement('div');grid.className='shapeGrid';pop.append(grid);
  function filter(){grid.replaceChildren();for(const [key,[name,glyph]] of Object.entries(quickShapes)){
    if(!connectorKinds.includes(key)&&name.toLowerCase().includes(input.value.toLowerCase()))grid.append(btn(name,icon(glyph),()=>{close();onPick(key)}))}
    if(!grid.childElementCount)grid.textContent='Ничего не найдено';dock()}
  filter();input.oninput=filter;input.focus()
}
function applyToItem(fn){const item=byId(selected);if(!item||inherited(item,'locked'))return;fn(item);close();const note=editing===item.id&&board.querySelector('.note.editing');if(note){if(note.innerText!==item.text)note.textContent=item.text;textStyle(note,item);syncCaptionTools(item)}else render();persist('Оформление объекта')}
function chooseShape(key){chooseQuickPlacement('shape',key)}
quickBar.querySelector('[data-quick=shape]').onclick=()=>quickGroup('shape',()=>{
  quickMenu.append(btn('Заливка следующей фигуры',dot(defaults.color),b=>menu('fill',b,()=>palette('fill'),true)));
  for(const key of ['elbow','curve','arrow','line','rect','ellipse','diamond','triangle','triangle-down','capsule','cylinder']){
    const [name,glyph]=quickShapes[key];quickMenu.append(btn(name,icon(glyph),()=>chooseShape(key),key===quickMode.value))}
  quickMenu.append(btn('Карта мыслей',icon('mindBranches'),()=>chooseQuickPlacement('mind','mind')))
});
function list(entries,apply){for(const [display,value] of entries)pop.append(btn(display,display,()=>{close();apply(value)}))}
const family=[['Обычный','Segoe UI'],['Книжный','Georgia'],['Технический','Consolas'],['Рукописный','Segoe Print']];
const sizes=[['Малый',16],['Средний',24],['Крупный',32],['Очень крупный',44],['Огромный',60]];
const buttons={};
function control(key,title,body,action){buttons[key]=btn(title,body,action);buttons[key].dataset.control=key;captionTools.append(buttons[key])}
captionTools.replaceChildren();
control('shape','Заменить фигуру',icon('quickShape'),b=>menu('gallery',b,()=>gallery(key=>applyToItem(i=>{i.diagramShape=key}))));
control('fill','Заливка',dot(defaults.color),b=>menu('fill',b,()=>palette('fill')));
control('stroke','Обводка фигуры','<svg viewBox="0 0 20 20" width="17" height="17" fill="none" aria-hidden="true"><rect x="3" y="3" width="14" height="14" rx="2" stroke="currentColor" stroke-width="2.5"/></svg><span>Обводка</span>',b=>menu('stroke',b,()=>palette('stroke')));
control('color','Цвет текста','<b>А</b>',b=>menu('ink',b,()=>palette('ink')));
control('font','Гарнитура','Aa ⌄',b=>menu('font',b,()=>{
  const item=byId(selected),font=(item.captionStyle||item).font||'Segoe UI';
  for(const [label,value] of family){
    const option=btn(label,label,()=>{close();changeCaption('font',value)},font===value);
    option.classList.add('fontSample');option.style.fontFamily=value;pop.append(option);
  }
}));
control('size','Размер текста','Средний',b=>menu('size',b,()=>{list(sizes,v=>{changeCaption('size',v);refocusEditedText()});const input=document.createElement('input');input.className='field';input.type='number';input.min=1;input.max=1000;input.step='0.1';input.value=captionSize.value;input.title='Свой размер';input.oninput=()=>{
    if(input.value!==''&&input.validity.valid)changeCaption('size',input.valueAsNumber)
  };
  input.onchange=()=>{
    const size=clamp(input.valueAsNumber||Number(captionSize.value)||16,1,1000);
    if(size!==Number(captionSize.value))changeCaption('size',size);
    refocusEditedText();close()
  };pop.append(input)}));
control('bold','Полужирный','<b>B</b>',()=>captionBold.click());
control('strike','Зачёркивание','<s>S</s>',()=>changeCaption('strike',buttons.strike.getAttribute('aria-pressed')!=='true'));
control('link','Ссылка','<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.72-1.71"/></svg>',b=>menu('link',b,()=>{const input=document.createElement('input');input.className='field';input.placeholder='https://';input.value=byId(selected).captionUrl||'';pop.append(input,btn('Сохранить','Сохранить',()=>{let url;try{url=new URL(input.value);if(!['https:','http:'].includes(url.protocol))throw Error()}catch{if(input.value){input.setCustomValidity('Введите ссылку https:// или http://');input.reportValidity();return}}applyToItem(i=>{i.captionUrl=url?.href||''})}));input.oninput=()=>input.setCustomValidity('');if(input.value)pop.append(btn('Открыть ссылку','Открыть',()=>window.refdi.openLink(byId(selected).captionUrl)));input.focus()}));
control('list','Список','<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M5 3h9v1H5zm0 4h9v1H5zm0 4h9v1H5z"/><circle cx="2" cy="3.5" r="1"/><circle cx="2" cy="7.5" r="1"/><circle cx="2" cy="11.5" r="1"/></svg>',()=>applyToItem(i=>{const key=i.type==='text'?'text':'shapeText';const lines=(i[key]||'').split('\n'),remove=lines.every(t=>t.startsWith('• '));i[key]=lines.map(t=>remove?t.slice(2):'• '+t).join('\n')}));
const alignments=[['left','Слева',2],['center','По центру',5],['right','Справа',8]];
for(const [key,title,x] of alignments){
  const glyph='<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 4h16M'+x+' 8h10M2 12h16M'+x+' 16h10"/></svg>';
  control(key,title,glyph,()=>changeCaption('align',key));
}
control('lock','Заблокировать секцию','🔒',()=>applyToItem(i=>{i.locked=true}));
control('hide','Скрыть секцию','◉',()=>applyToItem(i=>{i.hidden=true}));
const originalSync=syncCaptionTools;
syncCaptionTools=function(item){
  originalSync(item);
  if(anchor&&(!anchor.isConnected||!defaultsMode&&(selected!==targetId||captionTools.hidden)||projectId!==current().id))close();
  if(captionTools.hidden)return;
  const section=item.diagramShape==='section',shape=item.type==='rect'&&!item.mind&&!item.commentThread;
  for(const [key,b] of Object.entries(buttons)){
    b.hidden=key==='lock'||key==='hide'?!section:key==='fill'?!shape&&!item.sticky:key==='shape'||key==='stroke'?!shape||section:section;
    b.disabled=inherited(item,'locked')
  }
  const style=item.type==='text'?item:item.captionStyle||{};
  buttons.fill.innerHTML=dot(item.sticky||item.color||defaults.color);buttons.color.style.setProperty('--ink',item.sticky?stickyInk(item,current().bg):captionColor.value);
  for(const [key] of alignments)buttons[key].setAttribute('aria-pressed',String((style.align||(shape?'center':'left'))===key));
  buttons.size.textContent=(sizes.find(pair=>pair[1]===Number(captionSize.value))?.[0]||captionSize.value+' px')+' ⌄';
  buttons.link.setAttribute('aria-pressed',String(!!item.captionUrl));buttons.bold.setAttribute('aria-pressed',String(!!style.bold));buttons.strike.setAttribute('aria-pressed',String(!!style.strike));
  const node=board.querySelector('[data-id="'+item.id+'"]');if(node)placeNearObject(captionTools,node.getBoundingClientRect());
  if(anchor)dock()
};
document.addEventListener('pointerdown',e=>{if(!samplingScreenColor&&!pop.hidden&&!pop.contains(e.target)&&!anchor?.contains(e.target))close()},true);
document.addEventListener('keydown',e=>{if(!pop.hidden&&e.key==='Escape'){e.stopImmediatePropagation();close()}},true);
window.addEventListener('resize',()=>dock(true));
})();