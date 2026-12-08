'use strict';

function createImageViewer(dialog,onExport) {
  const stage=dialog.querySelector('.image-stage');
  const title=dialog.querySelector('#image-title');
  const close=dialog.querySelector('#image-close');
  const dock=dialog.querySelector('.image-dock');
  const toolButtons=[...dialog.querySelectorAll('[data-image-tool]')];
  const previous=dialog.querySelector('#image-previous');
  const next=dialog.querySelector('#image-next');
  const counter=dialog.querySelector('#image-position');
  const fitButton=dialog.querySelector('#image-fit');
  const optionsSlot=dialog.querySelector('.image-options-slot');
  const options=dialog.querySelector('.image-brush-options');
  const palette=dialog.querySelector('.image-palette');
  const pickerPalette=dialog.querySelector('.image-picker-palette');
  const swatches=palette.querySelector('.image-swatches');
  const colorTrigger=dialog.querySelector('#image-custom-color');
  const shapeOptions=dialog.querySelector('.image-shape-options');
  const shapeChoices=[...shapeOptions.querySelectorAll('[data-image-shape]')];
  const noShapeColor=dialog.querySelector('#image-no-shape-color');
  const colorTargets=[...shapeOptions.querySelectorAll('[data-image-color-target]')];
  const width=dialog.querySelector('#image-width');
  const widthValue=dialog.querySelector('#image-width-value');
  const style=dialog.querySelector('#image-stroke-style');
  const noteEditor=dialog.querySelector('.image-note-editor');
  const noteText=noteEditor.elements.note;
  const undo=dialog.querySelector('#image-undo');
  const apply=dialog.querySelector('#image-apply');
  const error=dialog.querySelector('.image-markup-error');
  const exportButtons=[...dialog.querySelectorAll('[data-image-export]')];
  for(const button of exportButtons) button.addEventListener('click',async()=>{
    const current=session;
    if(!current || current.busy) return;
    const panel=current.activePanel;
    current.busy=true;
    exportButtons.forEach(item=>item.disabled=true);
    error.hidden=true;
    try {
      const blob=panel.canvas ? (await annotatedImage(panel,current.callbacks.loadSource)).blob :
        await (await fetch(panel.image.src)).blob();
      await onExport(button.dataset.imageExport,blob,title.textContent);
    } catch(reason) {
      error.textContent=reason.message||'Не удалось сохранить изображение.';
      error.hidden=false;
    } finally {
      current.busy=false;
      exportButtons.forEach(item=>item.disabled=false);
    }
  });
  let session;
  const defaultColor='#ff628a';
  const colors={brush:defaultColor,fill:null,outline:defaultColor};
  let shapeKind='rectangle';
  let shapeColorTarget='outline';
  let blankPress=false;
  const colorTarget=()=>session?.tool==='shape'?shapeColorTarget:'brush';
  const changeColor=hex=>{
    if(session) session.sampleRequest=null;
    colors[colorTarget()]=hex;
    updateTools();
  };
  const picker=createImageColorPicker(dialog,changeColor,active=>{
    if(session) session.sampling=active;
    dialog.classList.toggle('picking-color',active);
  });
  for(const [name,hex] of [
    ['Малиновый','#ff628a'],['Янтарный','#ffd166'],['Мятный','#63e6b5'],['Голубой','#70c6ff'],
    ['Сиреневый','#ba9cff'],['Белый','#ffffff'],['Тёмный','#19202b']
  ]) {
    const swatch=document.createElement('button');
    swatch.type='button';
    swatch.dataset.color=hex;
    swatch.style.setProperty('--swatch',hex);
    swatch.title=name;
    swatch.setAttribute('aria-label',name);
    swatch.addEventListener('click',()=>{
      picker.setSampling(false);
      changeColor(hex);
    });
    swatches.append(swatch);
  }
  for(const button of colorTargets) button.addEventListener('click',()=>{
    const target=button.dataset.imageColorTarget;
    const open=shapeColorTarget!==target || !picker.opened;
    shapeColorTarget=target;
    picker.setSampling(false);
    updateTools();
    picker.toggle(open);
  });
  for(const button of shapeChoices) button.addEventListener('click',()=>{
    shapeKind=button.dataset.imageShape;
    updateTools();
  });
  noShapeColor.addEventListener('click',()=>{
    picker.setSampling(false);
    changeColor(null);
  });

  function updateTools() {
    dock.hidden=!session?.panels.some(panel=>panel.sourceId);
    for(const button of toolButtons) {
      button.setAttribute('aria-pressed',String(button.dataset.imageTool===session?.tool));
      button.disabled=Boolean(session?.busy);
    }
    const color=colors[colorTarget()];
    const shapeMode=session?.tool==='shape';
    const swatchHome=shapeMode?pickerPalette:palette;
    if(swatches.parentElement!==swatchHome) swatchHome.append(swatches);
    pickerPalette.hidden=!shapeMode;
    pickerPalette.setAttribute('aria-label',shapeColorTarget==='fill'?'Цвет заливки':'Цвет контура');
    for(const swatch of swatches.children) swatch.setAttribute('aria-pressed',String(color===swatch.dataset.color));
    noShapeColor.setAttribute('aria-pressed',String(!color));
    colorTrigger.style.setProperty('--selected-color',colors.brush);
    picker.setColor(color??defaultColor);
    for(const button of colorTargets) {
      const target=button.dataset.imageColorTarget;
      const chip=button.querySelector('.image-shape-color');
      chip.style.setProperty('--swatch',colors[target]??'transparent');
      chip.classList.toggle('image-no-paint',!colors[target]);
      button.setAttribute('aria-pressed',String(shapeColorTarget===target));
    }
    for(const button of shapeChoices) button.setAttribute('aria-pressed',String(button.dataset.imageShape===shapeKind));
    shapeOptions.hidden=!shapeMode;
    optionsSlot.hidden=!['brush','eraser','shape'].includes(session?.tool);
    options.classList.toggle('eraser-options',session?.tool==='eraser');
    options.classList.toggle('shape-settings',shapeMode);
    width.disabled=style.disabled=shapeMode&&!colors.outline;
    widthValue.value=width.value;
    noteEditor.hidden=!session?.pendingNote;
    undo.disabled=!session?.history.length || session.busy;
    apply.disabled=!session?.history.length || session.busy || Boolean(session.pendingNote);
    const navigation=session?.callbacks;
    counter.hidden=!navigation?.total;
    counter.value=navigation?.total?(navigation.index+1)+' / '+navigation.total:'';
    previous.hidden=!navigation?.total && !navigation?.previous;
    next.hidden=!navigation?.total && !navigation?.next;
    const editing=Boolean(session?.history.length || session?.pendingNote || session?.busy);
    previous.disabled=editing || !navigation?.previous;
    next.disabled=editing || !navigation?.next;
    dialog.dataset.tool=session?.tool||'';
  }

  function position(panel) {
    const {width,height}=panel.viewport.getBoundingClientRect();
    const fit=Math.min(width/panel.image.naturalWidth,height/panel.image.naturalHeight);
    if(!Number.isFinite(fit) || fit<=0) return;
    const baseWidth=panel.image.naturalWidth*fit, baseHeight=panel.image.naturalHeight*fit;
    const maxX=Math.max(0,(baseWidth*panel.zoom-width)/2);
    const maxY=Math.max(0,(baseHeight*panel.zoom-height)/2);
    panel.x=Math.max(-maxX,Math.min(maxX,panel.x));
    panel.y=Math.max(-maxY,Math.min(maxY,panel.y));
    panel.layer.style.width=baseWidth+'px';
    panel.layer.style.height=baseHeight+'px';
    panel.layer.style.transform=`translate(${panel.x}px,${panel.y}px) translate(-50%,-50%) scale(${panel.zoom})`;
    panel.viewport.classList.toggle('zoomed',panel.zoom>1);
    if(session?.activePanel===panel) fitButton.textContent=Math.round(fit*panel.zoom*100)+' %';
  }

  function paint(panel,stroke,from,to,distance=0) {
    const context=panel.canvas.getContext('2d');
    context.save();
    context.globalCompositeOperation=stroke.type==='eraser'?'destination-out':'source-over';
    context.strokeStyle=context.fillStyle=stroke.color;
    context.lineWidth=stroke.width;
    context.lineCap='round';
    if(stroke.dashed) {
      context.setLineDash([stroke.width*3,stroke.width*2]);
      context.lineDashOffset=-distance;
    }
    context.beginPath();
    if(from===to) {
      context.arc(to.x,to.y,context.lineWidth/2,0,Math.PI*2);
      context.fill();
    } else {
      context.moveTo(from.x,from.y);
      context.lineTo(to.x,to.y);
      context.stroke();
    }
    context.restore();
  }

  function paintShape(context,shape) {
    const {start,end,kind,fill,outline,width,dashed}=shape;
    const dx=end.x-start.x, dy=end.y-start.y;
    const size=Math.max(Math.abs(dx),Math.abs(dy));
    const w=kind==='rectangle'?Math.abs(dx):size;
    const h=kind==='rectangle'?Math.abs(dy):size;
    if(w<1 || h<1) return false;
    const x=dx<0?start.x-w:start.x, y=dy<0?start.y-h:start.y;
    context.save();
    context.beginPath();
    if(kind==='circle') context.ellipse(x+w/2,y+h/2,w/2,h/2,0,0,Math.PI*2);
    else context.rect(x,y,w,h);
    if(fill) {
      context.fillStyle=fill;
      context.fill();
    }
    if(outline) {
      context.strokeStyle=outline;
      context.lineWidth=width;
      if(dashed) context.setLineDash([width*3,width*2]);
      context.stroke();
    }
    context.restore();
    return true;
  }

  function visibleNotes(panel) {
    const notes=new Map();
    for(const mark of panel.marks) {
      if(mark.type==='note') notes.set(mark.number,mark);
      for(const number of mark.removedNotes||[]) notes.delete(number);
    }
    return [...notes.values()];
  }

  function noteLayout(panel,note) {
    const context=panel.noteCanvas.getContext('2d');
    const {width:w,height:h}=panel.noteCanvas;
    const scale=Math.max(0.5,Math.max(w,h)/900);
    const font=16*scale, lineHeight=font*1.25, pad=8*scale, radius=10*scale;
    context.font=`600 ${font}px "Segoe UI",sans-serif`;
    const paragraphs=note.text.split('\n');
    const textWidth=Math.max(...paragraphs.map(line=>context.measureText(line).width));
    const boxWidth=Math.min(w,Math.max(58*scale,Math.min(310*scale,w*0.8,textWidth+pad*2)));
    const lines=[];
    for(const paragraph of paragraphs) {
      let line='';
      for(const word of paragraph.split(/\s+/)) {
        const candidate=line?line+' '+word:word;
        if(line && context.measureText(candidate).width>boxWidth-pad*2) {
          lines.push(line);
          line=word;
        } else line=candidate;
      }
      lines.push(line);
    }
    const maxLines=Math.max(1,Math.floor((h-pad*2)/lineHeight));
    if(lines.length>maxLines) {
      lines.length=maxLines;
      lines[maxLines-1]+='…';
    }
    const boxHeight=lines.length*lineHeight+pad*2;
    const x=Math.max(0,Math.min(w-boxWidth,note.point.x+radius*1.4));
    const y=Math.max(0,Math.min(h-boxHeight,note.point.y-radius));
    return {x,y,boxWidth,boxHeight,lines,pad,radius,font,lineHeight};
  }

  function drawNotes(panel) {
    const context=panel.noteCanvas.getContext('2d');
    context.clearRect(0,0,panel.noteCanvas.width,panel.noteCanvas.height);
    for(const note of visibleNotes(panel)) {
      const {x,y,boxWidth,boxHeight,lines,pad,radius,font,lineHeight}=noteLayout(panel,note);
      context.fillStyle='#141b2af5';
      context.strokeStyle='#b6caff';
      context.lineWidth=Math.max(1,radius/8);
      context.beginPath();
      context.roundRect(x,y,boxWidth,boxHeight,pad);
      context.fill();
      context.stroke();
      context.fillStyle='#f6f8ff';
      context.textAlign='left';
      context.textBaseline='middle';
      lines.forEach((line,index)=>context.fillText(line,x+pad,y+pad+(index+0.5)*lineHeight,boxWidth-pad*2));
      drawPin(context,note.point,note.number,radius,font);
    }
    const pending=session?.pendingNote;
    if(pending?.panel===panel) {
      const scale=Math.max(0.5,Math.max(panel.noteCanvas.width,panel.noteCanvas.height)/900);
      drawPin(context,pending.point,panel.nextNote,11*scale,16*scale,'#ffd166');
    }
  }

  function drawPin(context,point,number,radius,font,color='#b6caff') {
    context.fillStyle=color;
    context.beginPath();
    context.arc(point.x,point.y,radius,0,Math.PI*2);
    context.fill();
    context.font=`700 ${font*0.82}px "Segoe UI",sans-serif`;
    context.fillStyle='#141b2a';
    context.textAlign='center';
    context.textBaseline='middle';
    context.fillText(String(number),point.x,point.y);
  }

  function discardPendingNote() {
    const panel=session.pendingNote?.panel;
    session.pendingNote=null;
    if(panel) drawNotes(panel);
  }

  function eraseNotes(panel,stroke,point) {
    let changed=false;
    for(const note of visibleNotes(panel)) {
      const {x,y,boxWidth,boxHeight,radius}=noteLayout(panel,note);
      if(Math.hypot(point.x-note.point.x,point.y-note.point.y)<=radius+stroke.width/2 ||
          (point.x>=x && point.x<=x+boxWidth && point.y>=y && point.y<=y+boxHeight)) {
        stroke.removedNotes.add(note.number);
        changed=true;
      }
    }
    if(changed) drawNotes(panel);
  }

  function redraw(panel) {
    const context=panel.canvas.getContext('2d');
    context.clearRect(0,0,panel.canvas.width,panel.canvas.height);
    for(const stroke of panel.marks) {
      if(stroke.type==='shape') {
        paintShape(context,stroke);
        continue;
      }
      if(!stroke.points) continue;
      let distance=0;
      stroke.points.forEach((point,index)=>{
        const from=stroke.points[Math.max(0,index-1)];
        paint(panel,stroke,from,point,distance);
        distance+=Math.hypot(point.x-from.x,point.y-from.y);
      });
    }
    drawNotes(panel);
  }

  function pointAt(event,panel) {
    const rect=panel.canvas.getBoundingClientRect();
    return {x:(event.clientX-rect.left)*panel.canvas.width/rect.width,y:(event.clientY-rect.top)*panel.canvas.height/rect.height};
  }

  function previewContext(panel) {
    if(!panel.shapePreview) {
      panel.shapePreview=document.createElement('canvas');
      panel.shapePreview.className='image-shape-preview';
      panel.shapePreview.width=panel.canvas.width;
      panel.shapePreview.height=panel.canvas.height;
      panel.layer.insertBefore(panel.shapePreview,panel.noteCanvas);
    }
    const context=panel.shapePreview.getContext('2d');
    context.clearRect(0,0,panel.shapePreview.width,panel.shapePreview.height);
    return context;
  }

  function startShape(panel,point,brushWidth,event) {
    const {fill,outline}=colors;
    if(!fill && !outline) {
      error.textContent='Выбери цвет заливки или контура.';
      error.hidden=false;
      return false;
    }
    panel.drag={id:event.pointerId,shape:{type:'shape',kind:shapeKind,start:point,end:point,fill,outline,width:brushWidth,dashed:style.value==='dashed'}};
    return true;
  }

  function bindPanel(panel) {
    const {viewport,image,canvas}=panel;
    image.addEventListener('load',()=>{
      if(canvas) {
        const ratio=Math.min(1,2048/Math.max(image.naturalWidth,image.naturalHeight));
        canvas.width=Math.max(1,Math.round(image.naturalWidth*ratio));
        canvas.height=Math.max(1,Math.round(image.naturalHeight*ratio));
        panel.noteCanvas.width=canvas.width;
        panel.noteCanvas.height=canvas.height;
        redraw(panel);
      }
      position(panel);
    });
    image.addEventListener('error',()=>{
      panel.layer.hidden=true;
      panel.failure.hidden=false;
    });
    viewport.addEventListener('wheel',event=>{
      event.preventDefault();
      if(!image.naturalWidth || panel.drag) return;
      session.activePanel=panel;
      const amount=event.deltaMode===1?event.deltaY*16:event.deltaY;
      const next=Math.max(1,Math.min(8,panel.zoom*Math.exp(-amount*0.002)));
      const rect=viewport.getBoundingClientRect();
      const x=event.clientX-rect.left-rect.width/2, y=event.clientY-rect.top-rect.height/2;
      panel.x=x+(panel.x-x)*next/panel.zoom;
      panel.y=y+(panel.y-y)*next/panel.zoom;
      panel.zoom=next;
      position(panel);
    },{passive:false});
    viewport.addEventListener('pointerdown',event=>{
      if(panel.drag || !image.naturalWidth || session.busy || ![0,1].includes(event.button)) return;
      if(session.tool && canvas && event.button===0) {
        if(event.target!==canvas) return;
        const point=pointAt(event,panel);
        if(session.sampling) {
          sampleColor(panel,point);
          event.preventDefault();
          return;
        }
        if(session.tool==='note') {
          if(session.pendingNote) return;
          session.pendingNote={panel,point};
          noteText.value='';
          drawNotes(panel);
          updateTools();
          noteText.focus({preventScroll:true});
          return;
        }
        const brushWidth=Math.max(1,Number(width.value)*Math.max(canvas.width,canvas.height)/1000);
        if(session.tool==='shape') {
          if(!startShape(panel,point,brushWidth,event)) return;
          error.hidden=true;
        } else {
          const eraser=session.tool==='eraser';
          if(eraser && !panel.marks.length) return;
          const stroke={type:session.tool,color:colors.brush,points:[point],width:brushWidth*(eraser?2:1),
            dashed:!eraser && style.value==='dashed',removedNotes:new Set()};
          panel.marks.push(stroke);
          session.history.push(panel);
          panel.drag={id:event.pointerId,stroke,distance:0};
          paint(panel,stroke,point,point);
          if(eraser) eraseNotes(panel,stroke,point);
          updateTools();
        }
      } else {
        if(panel.zoom===1) return;
        panel.drag={id:event.pointerId,x:event.clientX-panel.x,y:event.clientY-panel.y};
      }
      event.preventDefault();
      viewport.setPointerCapture(event.pointerId);
    });
    viewport.addEventListener('pointermove',event=>{
      const drag=panel.drag;
      if(drag?.id!==event.pointerId) return;
      if(drag.shape) {
        drag.shape.end=pointAt(event,panel);
        paintShape(previewContext(panel),drag.shape);
      } else if(drag.stroke) {
        const point=pointAt(event,panel);
        const points=drag.stroke.points;
        const from=points.at(-1);
        paint(panel,drag.stroke,from,point,drag.distance);
        drag.distance+=Math.hypot(point.x-from.x,point.y-from.y);
        points.push(point);
        if(drag.stroke.type==='eraser') eraseNotes(panel,drag.stroke,point);
      } else {
        panel.x=event.clientX-drag.x;
        panel.y=event.clientY-drag.y;
        position(panel);
      }
    });
    viewport.addEventListener('pointerup',event=>{
      const drag=panel.drag;
      if(drag?.id!==event.pointerId || !drag.shape) return;
      drag.shape.end=pointAt(event,panel);
      if(panel.shapePreview) previewContext(panel);
      if(paintShape(canvas.getContext('2d'),drag.shape)) {
        panel.marks.push(drag.shape);
        session.history.push(panel);
        updateTools();
      }
      panel.drag=null;
    });
    viewport.addEventListener('lostpointercapture',()=>{
      if(panel.drag?.shape && panel.shapePreview) previewContext(panel);
      panel.drag=null;
    });
  }

  function open(name,images,callbacks={}) {
    session?.resize.disconnect();
    const resize=new ResizeObserver(()=>session?.panels.forEach(position));
    session={panels:[],history:[],resize,callbacks,tool:'',busy:false};
    picker.toggle(false);
    blankPress=false;
    title.textContent=name;
    fitButton.textContent='Вписать';
    error.hidden=true;
    stage.replaceChildren();
    stage.classList.toggle('paired',images.length>1);
    for(const {url,label,sourceId,marks:storedMarks} of images) {
      const pane=document.createElement('section');
      pane.className='image-pane';
      if(label) {
        const heading=document.createElement('h3');
        heading.textContent=label;
        pane.append(heading);
      }
      pane.insertAdjacentHTML('beforeend','<div class="image-viewport"><div class="image-layer"><img draggable="false"></div><p class="image-failure" role="alert" hidden>Не удалось показать изображение.</p></div>');
      const viewport=pane.querySelector('.image-viewport'), layer=pane.querySelector('.image-layer');
      const image=layer.querySelector('img');
      image.alt=label||name;
      const canvas=sourceId?document.createElement('canvas'):null;
      const noteCanvas=canvas?document.createElement('canvas'):null;
      if(canvas) {
        noteCanvas.className='image-note-layer';
        layer.append(canvas,noteCanvas);
      }
      const marks=storedMarks?structuredClone(storedMarks):[];
      const nextNote=marks.reduce((next,mark)=>Math.max(next,(mark.number||0)+1),1);
      const panel={viewport,layer,image,canvas,noteCanvas,sourceId,failure:pane.querySelector('.image-failure'),
        marks,nextNote,restored:Boolean(marks.length),zoom:1,x:0,y:0};
      session.panels.push(panel);
      session.activePanel??=panel;
      bindPanel(panel);
      stage.append(pane);
      resize.observe(viewport);
      image.src=url;
    }
    updateTools();
    if(!dialog.open) {
      dialog.showModal();
      close.focus({preventScroll:true});
    } else if(!dialog.contains(document.activeElement) || document.activeElement.disabled) {
      close.focus({preventScroll:true});
    }
  }

  function sourceImage(panel,loadSource) {
    panel.sourceImage??=Promise.resolve(loadSource(panel.sourceId)).then(async ({type,bytes})=>{
      const url=URL.createObjectURL(new Blob([bytes],{type}));
      try {
        const image=new Image();
        image.src=url;
        await image.decode();
        return image;
      } finally { URL.revokeObjectURL(url); }
    }).catch(reason=>{
      panel.sourceImage=null;
      throw reason;
    });
    return panel.sourceImage;
  }

  async function sampleColor(panel,point) {
    const current=session, target=colorTarget();
    const request=Symbol();
    current.sampleRequest=request;
    picker.setSampling(false);
    error.hidden=true;
    try {
      const original=await sourceImage(panel,current.callbacks.loadSource);
      if(session!==current || current.sampleRequest!==request || colorTarget()!==target || !picker.opened) return;
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=1;
      const context=canvas.getContext('2d');
      const x=Math.max(0,Math.min(panel.canvas.width-1,Math.floor(point.x)));
      const y=Math.max(0,Math.min(panel.canvas.height-1,Math.floor(point.y)));
      const sourceX=Math.floor(x*original.naturalWidth/panel.canvas.width);
      const sourceY=Math.floor(y*original.naturalHeight/panel.canvas.height);
      context.drawImage(original,sourceX,sourceY,1,1,0,0,1,1);
      context.drawImage(panel.canvas,x,y,1,1,0,0,1,1);
      context.drawImage(panel.noteCanvas,x,y,1,1,0,0,1,1);
      const pixel=context.getImageData(0,0,1,1).data;
      if(!pixel[3]) throw new Error('В этой точке прозрачный пиксель.');
      changeColor('#'+[pixel[0],pixel[1],pixel[2]].map(value=>value.toString(16).padStart(2,'0')).join(''));
    } catch(reason) {
      if(session===current && current.sampleRequest===request && picker.opened) {
        error.textContent=reason.message||'Не удалось считать цвет.';
        error.hidden=false;
      }
    }
  }

  async function annotatedImage(panel,loadSource) {
    const image=await sourceImage(panel,loadSource);
    const merged=document.createElement('canvas');
    merged.width=panel.canvas.width;
    merged.height=panel.canvas.height;
    const context=merged.getContext('2d');
    context.drawImage(image,0,0,merged.width,merged.height);
    context.drawImage(panel.canvas,0,0);
    context.drawImage(panel.noteCanvas,0,0);
    const blob=await new Promise(resolve=>merged.toBlob(resolve,'image/png'));
    if(!blob) throw new Error('Не удалось сохранить разметку.');
    return {sourceId:panel.sourceId,blob,marks:panel.marks,notes:visibleNotes(panel).map(({number,text})=>({number,text}))};
  }

  function hasVisibleMarkup(panel) {
    if(visibleNotes(panel).length) return true;
    if(!panel.marks.some(mark=>mark.type==='brush'||mark.type==='shape')) return false;
    const {width,height}=panel.canvas;
    const pixels=panel.canvas.getContext('2d').getImageData(0,0,width,height).data;
    for(let i=3;i<pixels.length;i+=4) if(pixels[i]) return true;
    return false;
  }

  close.addEventListener('click',()=>dialog.close());
  function isBlank(target) {
    return target===dialog || target.matches('.image-stage, .image-pane, .image-viewport, .image-dock, .image-topline');
  }
  dialog.addEventListener('pointerdown',event=>{blankPress=event.button===0 && isBlank(event.target);});
  dialog.addEventListener('click',event=>{
    if(blankPress && isBlank(event.target)) dialog.close();
    blankPress=false;
  });
  dialog.addEventListener('cancel',event=>{
    if(picker.opened) {
      event.preventDefault();
      picker.toggle(false);
      return;
    }
    if(!session?.pendingNote) return;
    event.preventDefault();
    dialog.querySelector('#image-note-cancel').click();
  });
  fitButton.addEventListener('click',()=>{
    for(const panel of session.panels) {
      panel.zoom=1;
      panel.x=panel.y=0;
      position(panel);
    }
  });
  previous.addEventListener('click',()=>session.callbacks.previous?.());
  next.addEventListener('click',()=>session.callbacks.next?.());
  dialog.addEventListener('keydown',event=>{
    if(event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
      event.target.closest('input,textarea,select,[contenteditable]')) return;
    const button=event.key==='ArrowLeft'?previous:event.key==='ArrowRight'?next:null;
    if(!button || button.hidden || button.disabled) return;
    event.preventDefault();
    button.click();
  });
  dialog.addEventListener('close',()=>{
    if(dialog.open) return;
    session?.resize.disconnect();
    picker.toggle(false);
    session=null;
    stage.replaceChildren();
  });
  for(const button of toolButtons) button.addEventListener('click',()=>{
    session.tool=session.tool===button.dataset.imageTool?'':button.dataset.imageTool;
    discardPendingNote();
    picker.toggle(false);
    error.hidden=true;
    updateTools();
  });
  width.addEventListener('input',()=>{widthValue.value=width.value;});
  dialog.querySelector('#image-note-cancel').addEventListener('click',()=>{
    discardPendingNote();
    updateTools();
    toolButtons.find(button=>button.dataset.imageTool==='note').focus({preventScroll:true});
  });
  noteEditor.addEventListener('submit',event=>{
    event.preventDefault();
    const pending=session?.pendingNote;
    const text=noteText.value.trim();
    if(!pending || !text) return;
    const {panel,point}=pending;
    if(visibleNotes(panel).length>=12) {
      error.textContent='На одном изображении можно разместить до 12 комментариев.';
      error.hidden=false;
      return;
    }
    error.hidden=true;
    panel.marks.push({type:'note',number:panel.nextNote++,point,text});
    session.history.push(panel);
    session.pendingNote=null;
    drawNotes(panel);
    updateTools();
    toolButtons.find(button=>button.dataset.imageTool==='note').focus({preventScroll:true});
  });
  undo.addEventListener('click',()=>{
    const panel=session.history.pop();
    panel.marks.pop();
    redraw(panel);
    updateTools();
  });
  apply.addEventListener('click',async()=>{
    const current=session;
    current.busy=true;
    error.hidden=true;
    updateTools();
    try {
      const edited=new Set(current.history);
      const changed=current.panels.filter(panel=>edited.has(panel));
      const panels=changed.filter(hasVisibleMarkup);
      const cleared=changed.filter(panel=>panel.restored && !panels.includes(panel)).map(panel=>panel.sourceId);
      if(!panels.length && !cleared.length) throw new Error('Добавьте хотя бы одну пометку.');
      const images=await Promise.all(panels
        .map(panel=>annotatedImage(panel,current.callbacks.loadSource)));
      if(session!==current || !dialog.open) return;
      await current.callbacks.apply(images,cleared);
      if(session!==current || !dialog.open) return;
      dialog.close();
      current.callbacks.focusChat();
    } catch(reason) {
      if(session===current && dialog.open) {
        error.textContent=reason.message||'Не удалось прикрепить разметку.';
        error.hidden=false;
      }
    } finally {
      current.busy=false;
      if(session===current) updateTools();
    }
  });
  return {open};
}
