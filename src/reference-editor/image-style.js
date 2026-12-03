function imageStyleSettings(style={}) {
  return {outline:false,outlinePosition:"outside",outlineOpacity:100,outlineRadius:0,outlineWidth:2,outlineColor:'#a8bbdd',shadow:false,shadowColor:'#000000',
    shadowBlend:"normal",shadowAngle:90,shadowGlobal:false,shadowSpread:0,shadowOpacity:50,shadowDistance:5,shadowBlur:10,...style};
}
function imageShadowColor(s){
  return s.shadowColor+Math.round(clamp(s.shadowOpacity,0,100)*2.55).toString(16).padStart(2,'0');
}
let imageStyleDraft=null;
function outsideStroke(s){
  if(s.outlinePosition==='inside')return 0;
  return s.outlinePosition==='center'?s.outlineWidth/2:s.outlineWidth;
}
function shadowGeometry(s){
  const angle=s.shadowAngle*Math.PI/180;
  return {x:-Math.cos(angle)*s.shadowDistance,y:Math.sin(angle)*s.shadowDistance,
    spread:s.shadowBlur*s.shadowSpread/100,blur:s.shadowBlur*(1-s.shadowSpread/100)};
}
function applyImageStyle(img,style){
  const node=img.parentElement;
  if(imageStyleDraft?.item.id===node.dataset.id&&imageStyleDraft.project===current())style=imageStyleDraft.style;
  const s=imageStyleSettings(style);
  let shadow=node.querySelector('.imageShadow');
  if(s.shadow){
    if(!shadow){shadow=document.createElement('span');shadow.className='imageShadow';img.before(shadow)}
    const g=shadowGeometry(s);
    Object.assign(shadow.style,{borderRadius:(s.outline?s.outlineRadius:0)+'px',mixBlendMode:s.shadowBlend,
      boxShadow:g.x+'px '+g.y+'px '+g.blur+'px '+g.spread+'px '+imageShadowColor(s)});
  }else shadow?.remove();
  const radius=s.outline?s.outlineRadius:0;
  img.style.borderRadius=radius+'px';
  let outline=node.querySelector('.imageOutline');
  if(!s.outline){outline?.remove();return}
  if(!outline){outline=document.createElement('span');outline.className='imageOutline';img.after(outline)}
  const outside=outsideStroke(s);
  Object.assign(outline.style,{opacity:s.outlineOpacity/100,inset:-outside+'px',border:s.outlineWidth+'px solid '+s.outlineColor,
    borderRadius:(radius?radius+outside:0)+'px'});
}
function drawStyledImage(ctx,image,item){
  const s=imageStyleSettings(item.imageStyle),{x,y,w,h}=item;
  const radius=s.outline?Math.min(s.outlineRadius,w/2,h/2):0;
  ctx.save();
  if(s.shadow){
    const g=shadowGeometry(s),scale=Math.hypot(ctx.getTransform().a,ctx.getTransform().b);
    ctx.save();ctx.globalCompositeOperation=s.shadowBlend==='normal'?'source-over':s.shadowBlend;
    // Keep the shadow behind the rounded image bounds, including transparent pixels.
    ctx.beginPath();const pad=(s.shadowDistance+s.shadowBlur+4)*4;
    ctx.rect(x-pad,y-pad,w+2*pad,h+2*pad);ctx.roundRect(x,y,w,h,radius);ctx.clip('evenodd');
    ctx.fillStyle=imageShadowColor(s);ctx.filter='blur('+g.blur*scale/2+'px)';
    ctx.beginPath();ctx.roundRect(x+g.x-g.spread,y+g.y-g.spread,w+2*g.spread,h+2*g.spread,radius+g.spread);ctx.fill();ctx.restore();
  }
  if(radius){
    ctx.beginPath();ctx.roundRect(x,y,w,h,radius);ctx.clip();
  }
  ctx.drawImage(image,x,y,w,h);ctx.restore();
  if(s.outline){
    const outside=outsideStroke(s),ow=w+2*outside,oh=h+2*outside,n=s.outlineWidth;
    const outerRadius=radius?radius+outside:0;
    ctx.save();ctx.globalAlpha*=s.outlineOpacity/100;ctx.fillStyle=s.outlineColor;ctx.beginPath();
    ctx.roundRect(x-outside,y-outside,ow,oh,outerRadius);
    if(ow>2*n&&oh>2*n)ctx.roundRect(x-outside+n,y-outside+n,ow-2*n,oh-2*n,Math.max(0,outerRadius-n));
    ctx.fill('evenodd');ctx.restore();
  }
}
function installImageStyleButton(bar){
  const fx=document.createElement('button');fx.textContent='ƒx';fx.title='Стиль слоя изображения';fx.setAttribute('aria-label',fx.title);fx.className='imageFx';bar.prepend(fx);
  fx.onclick=()=>{
    const item=byId(selected);
    if(chosen.size!==1||item?.type!=='image'||inherited(item,'locked')){toast('Выберите один разблокированный слой с изображением');return}
    const existing=document.querySelector('.imageFxDialog[open]');if(existing){if(imageStyleDraft?.item===item){existing.focus();return}existing.close()}
    const project=current(),style=imageStyleSettings(item.imageStyle),dialog=document.createElement('dialog');
    dialog.className='imageFxDialog';dialog.setAttribute('aria-label','Стиль слоя');
    const range=(title,key,min,max)=>`<label>${title}<input data-key="${key}" type="range" min="${min}" max="${max}"><output></output></label>`;
    dialog.innerHTML=`<form method="dialog"><h3>Стиль слоя</h3>
      <div class="effectTabs"><button type="button" data-page="outline">Обводка</button><button type="button" data-page="shadow">Тень</button></div>
      <fieldset data-effect="outline"><legend><label><input data-key="outline" type="checkbox"> Включить обводку</label></legend>
        <label>Положение<select data-key="outlinePosition"><option value="inside">Внутрь</option><option value="center">По центру</option><option value="outside">Наружу</option></select></label>
        <label>Цвет<input data-key="outlineColor" type="color"></label>
        ${range('Непрозрачность','outlineOpacity',0,100)}
        ${range('Толщина','outlineWidth',1,32)}
        ${range('Скругление','outlineRadius',0,160)}
      </fieldset>
      <fieldset data-effect="shadow"><legend><label><input data-key="shadow" type="checkbox"> Включить тень</label></legend>
        <label>Цвет<input data-key="shadowColor" type="color"></label>
        ${range('Непрозрачность','shadowOpacity',0,100)}
        <div class="angleRow"><label for="fxAngle">Угол</label><button class="angleDial" type="button" role="slider" aria-label="Угол света" aria-valuemin="-180" aria-valuemax="180"></button><label><input id="fxAngle" type="number" min="-180" max="180" data-key="shadowAngle">°</label></div>
        ${range('Расстояние','shadowDistance',0,50)}
        ${range('Размах','shadowSpread',0,100)}
        ${range('Размер','shadowBlur',0,64)}
      </fieldset><footer><button value="cancel">Отмена</button><button value="save">Готово</button></footer></form>`;
    const dial=dialog.querySelector('.angleDial'),angleInput=dialog.querySelector('#fxAngle');
    function showPage(key){
      for(const page of dialog.querySelectorAll('[data-page]'))page.setAttribute('aria-pressed',String(page.dataset.page===key));
      for(const group of dialog.querySelectorAll('[data-effect]'))group.hidden=group.dataset.effect!==key;
    }
    for(const page of dialog.querySelectorAll('[data-page]'))page.onclick=()=>showPage(page.dataset.page);
    showPage(style.shadow&&!style.outline?'shadow':'outline');
    const preview=()=>{const img=board.querySelector('[data-id="'+CSS.escape(item.id)+'"] img');if(img)applyImageStyle(img,style)};
    function update(){
      for(const input of dialog.querySelectorAll('[data-key]')){
        const k=input.dataset.key;
        if(input.type==='checkbox')input.checked=style[k];
        else{
          if(input!==angleInput||document.activeElement!==angleInput)input.value=style[k];
          input.disabled=!style[input.closest('fieldset').dataset.effect];
        }
        if(input.type==='range')input.nextElementSibling.value=style[k]+(k.endsWith('Opacity')||k==='shadowSpread'?'%':' px');
      }
      dial.disabled=!style.shadow;
      dial.style.setProperty('--angle',-style.shadowAngle+'deg');
      dial.setAttribute('aria-valuenow',String(style.shadowAngle));
    }
    dialog.oninput=e=>{
      const i=e.target;
      if(!i.dataset.key||i===angleInput&&(!i.value||!i.validity.valid))return;
      style[i.dataset.key]=i.type==='checkbox'?i.checked:['number','range'].includes(i.type)?i.valueAsNumber:i.value;
      update();preview();
    };
    angleInput.onblur=()=>{angleInput.value=style.shadowAngle};
    function setAngle(value){style.shadowAngle=value;angleInput.value=value;update();preview()}
    function pointAngle(e){
      const r=dial.getBoundingClientRect(),dx=e.clientX-r.left-r.width/2,dy=r.top+r.height/2-e.clientY;
      if(Math.hypot(dx,dy)>1)setAngle(Math.round(Math.atan2(dy,dx)*180/Math.PI));
    }
    dial.onpointerdown=e=>{if(e.button===0){dial.setPointerCapture(e.pointerId);pointAngle(e)}};
    dial.onpointermove=e=>{if(dial.hasPointerCapture(e.pointerId))pointAngle(e)};
    dial.onkeydown=e=>{
      const dir={ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1}[e.key];if(!dir)return;
      e.preventDefault();setAngle((style.shadowAngle+dir*(e.shiftKey?15:1)+540)%360-180);
    };
    dialog.querySelector('form').onsubmit=e=>{
      e.preventDefault();
      const target=byId(item.id);
      if(e.submitter?.value==='save'&&current().id===project.id&&target&&!inherited(target,'locked')){
        target.imageStyle=style;layers();persist('Стиль слоя');
      }
      dialog.close();
    };
    const draft={project,item,style};imageStyleDraft=draft;
    dialog.onclose=()=>{if(imageStyleDraft===draft)imageStyleDraft=null;dialog.remove();render()};
    dialog.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();dialog.close()}});
    const header=dialog.querySelector('h3');
    header.onpointerdown=e=>{
      if(e.button!==0)return;
      e.preventDefault();const bounds=dialog.getBoundingClientRect(),dx=e.clientX-bounds.left,dy=e.clientY-bounds.top;
      header.setPointerCapture(e.pointerId);
      header.onpointermove=v=>{dialog.style.left=clamp(v.clientX-dx,0,Math.max(0,innerWidth-bounds.width))+'px';dialog.style.top=clamp(v.clientY-dy,0,Math.max(0,innerHeight-bounds.height))+'px'};
      header.onlostpointercapture=()=>{header.onpointermove=null};
    };
    update();document.body.append(dialog);dialog.show();const anchor=fx.getBoundingClientRect();
    dialog.style.left=clamp(anchor.left-dialog.offsetWidth-8,4,Math.max(4,innerWidth-dialog.offsetWidth-4))+'px';
    dialog.style.top=clamp(anchor.bottom-dialog.offsetHeight,4,Math.max(4,innerHeight-dialog.offsetHeight-4))+'px';
  };
}
