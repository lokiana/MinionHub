'use strict';

async function cropAvatar(source) {
  if (!source) return null;
  const image=new Image();
  image.src=source;
  await image.decode();
  const dialog=document.querySelector('#avatar-crop');
  const canvas=dialog.querySelector('canvas');
  const zoom=dialog.querySelector('input[type="range"]');
  const context=canvas.getContext('2d');
  const size=canvas.width;
  const base=size/Math.min(image.naturalWidth,image.naturalHeight);
  let x=0,y=0,drag;
  const handlers=new AbortController();
  const on=(node,event,callback)=>node.addEventListener(event,callback,{signal:handlers.signal});
  const dimensions=()=>[image.naturalWidth*base*Number(zoom.value),image.naturalHeight*base*Number(zoom.value)];
  const paint=()=>{
    const [width,height]=dimensions();
    x=Math.max((size-width)/2,Math.min((width-size)/2,x));
    y=Math.max((size-height)/2,Math.min((height-size)/2,y));
    context.clearRect(0,0,size,size);
    context.drawImage(image,(size-width)/2+x,(size-height)/2+y,width,height);
  };
  zoom.value='1';
  paint();
  on(zoom,'input',paint);
  on(canvas,'pointerdown',event=>{
    if(event.button!==0) return;
    canvas.setPointerCapture(event.pointerId);
    drag={id:event.pointerId,x:event.clientX,y:event.clientY};
  });
  on(canvas,'pointermove',event=>{
    if(drag?.id!==event.pointerId) return;
    const factor=size/canvas.clientWidth;
    x+=(event.clientX-drag.x)*factor;
    y+=(event.clientY-drag.y)*factor;
    drag={id:event.pointerId,x:event.clientX,y:event.clientY};
    paint();
  });
  on(canvas,'lostpointercapture',()=>{drag=null;});
  on(canvas,'keydown',event=>{
    const direction={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if(!direction) return;
    event.preventDefault();
    x+=direction[0]*(event.shiftKey?15:4);
    y+=direction[1]*(event.shiftKey?15:4);
    paint();
  });
  const answer=new Promise(resolve=>dialog.addEventListener('close',()=>{
    handlers.abort();
    if(dialog.returnValue!=='save') return resolve(null);
    const output=document.createElement('canvas');
    output.width=output.height=128;
    output.getContext('2d').drawImage(canvas,0,0,128,128);
    resolve(output.toDataURL('image/png'));
  },{once:true}));
  dialog.returnValue='';
  dialog.showModal();
  return answer;
}
