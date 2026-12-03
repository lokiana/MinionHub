'use strict';

function createImageColorPicker(dialog,onColor,onSampling) {
  const trigger=dialog.querySelector('#image-custom-color');
  const popup=dialog.querySelector('.image-color-picker');
  const wheel=popup.querySelector('.image-color-wheel');
  const marker=wheel.querySelector('.image-color-marker');
  const brightness=popup.querySelector('#image-color-value');
  const hexInput=popup.querySelector('#image-color-hex');
  const eyedropper=popup.querySelector('#image-eyedropper');
  let hex='', hue=0, saturation=0, value=1, sampling=false, pointer;

  function refresh() {
    const angle=hue*Math.PI/180;
    marker.style.left=(50+50*saturation*Math.sin(angle))+'%';
    marker.style.top=(50-50*saturation*Math.cos(angle))+'%';
    marker.style.backgroundColor=hex;
    wheel.style.setProperty('--wheel-shade',String(1-value));
    brightness.value=Math.round(value*100);
    hexInput.value=hex;
  }

  function setColor(color) {
    if(color===hex) return;
    hex=color;
    const [r,g,b]=[1,3,5].map(index=>parseInt(color.slice(index,index+2),16)/255);
    value=Math.max(r,g,b);
    const delta=value-Math.min(r,g,b);
    saturation=value?delta/value:0;
    if(delta) {
      const sector=value===r?(g-b)/delta:value===g?2+(b-r)/delta:4+(r-g)/delta;
      hue=(sector*60+360)%360;
    }
    refresh();
  }

  function choose() {
    const c=value*saturation;
    const x=c*(1-Math.abs((hue/60)%2-1));
    const sectors=[[c,x,0],[x,c,0],[0,c,x],[0,x,c],[x,0,c],[c,0,x]];
    hex='#'+sectors[Math.floor(hue/60)].map(channel=>Math.round((channel+value-c)*255).toString(16).padStart(2,'0')).join('');
    refresh();
    onColor(hex);
  }

  function setSampling(active) {
    sampling=active;
    eyedropper.setAttribute('aria-pressed',String(active));
    onSampling(active);
  }

  function toggle(force) {
    const open=force??popup.hidden;
    popup.hidden=!open;
    trigger.setAttribute('aria-expanded',String(open));
    if(!open) setSampling(false);
  }

  function pointAt(event) {
    const {left,top,width}=wheel.getBoundingClientRect();
    const x=(event.clientX-left)/(width/2)-1, y=(event.clientY-top)/(width/2)-1;
    if(x || y) hue=(Math.atan2(x,-y)*180/Math.PI+360)%360;
    saturation=Math.min(1,Math.hypot(x,y));
    choose();
  }

  trigger.addEventListener('click',()=>toggle());
  wheel.addEventListener('pointerdown',event=>{
    if(event.button!==0) return;
    pointer=event.pointerId;
    wheel.setPointerCapture(pointer);
    setSampling(false);
    pointAt(event);
  });
  wheel.addEventListener('pointermove',event=>{
    if(pointer===event.pointerId) pointAt(event);
  });
  wheel.addEventListener('lostpointercapture',()=>{pointer=undefined;});
  wheel.addEventListener('keydown',event=>{
    if(event.key==='ArrowRight') hue=(hue+5)%360;
    else if(event.key==='ArrowLeft') hue=(hue+355)%360;
    else if(event.key==='ArrowUp') saturation=Math.min(1,saturation+0.05);
    else if(event.key==='ArrowDown') saturation=Math.max(0,saturation-0.05);
    else return;
    event.preventDefault();
    setSampling(false);
    choose();
  });
  brightness.addEventListener('input',()=>{
    value=Number(brightness.value)/100;
    setSampling(false);
    choose();
  });
  hexInput.addEventListener('change',()=>{
    const input=hexInput.value.trim().toLowerCase();
    if(!/^#?[0-9a-f]{6}$/.test(input)) {
      hexInput.value=hex;
      return;
    }
    setColor(input.startsWith('#')?input:'#'+input);
    hexInput.value=hex;
    setSampling(false);
    onColor(hex);
  });
  eyedropper.addEventListener('click',()=>setSampling(!sampling));
  return {setColor,toggle,setSampling,get opened(){return !popup.hidden;}};
}
