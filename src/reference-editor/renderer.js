const $=s=>document.querySelector(s), board=$('#board'), workspace=$('.workspace');
let data={projects:[{id:crypto.randomUUID(),name:'Мой первый проект',bg:'#202329',items:[]}],active:null}, zoom=1, tool='select', selected=null, drawing=null;
data.active=data.projects[0].id;
const emptyProject={id:'__empty__',name:'',bg:'#252525',items:[]};
const current=()=>data.projects.find(p=>p.id===data.active)||emptyProject;
const nativeBootstrap = window.refdi?.bootstrap;
let sharedLibrary = nativeBootstrap?.data ? refdiSync.snapshot(nativeBootstrap.data) : null;
let submittedLibrary = refdiSync.copy(sharedLibrary);
let libraryGeneration = nativeBootstrap?.generation;
let librarySequence = 0;
const pendingLibraryEdits = new Map();
let diskSaveRevision = 0;

function persist() {
  if (!nativeBootstrap?.enabled) {
    try { localStorage.setItem('refdi', JSON.stringify(data)); }
    catch { toast('Памяти браузера не хватило — сохраните доску в файл'); }
    return;
  }
  if (nativeBootstrap.error) return;
  const next = refdiSync.snapshot(data);
  const change = refdiSync.diff(submittedLibrary, next);
  const sequence = ++librarySequence;
  if (change) {
    pendingLibraryEdits.set(sequence, change);
    submittedLibrary = next;
  }
  const revision = ++diskSaveRevision;
  const status = $('#statusMessage');
  if (status) status.dataset.saveError = 'false';
  return window.refdi.saveLibrary({ generation: libraryGeneration, sequence, change, active: data.active })
    .then(() => {
      if (revision === diskSaveRevision && status) status.textContent = 'Все изменения сохранены на компьютере';
    })
    .catch(error => {
      if (revision === diskSaveRevision && status) {
        status.dataset.saveError = 'true';
        status.textContent = 'Ошибка сохранения';
      }
      toast('Не удалось сохранить: ' + error.message);
    });
}
function toast(t){let n=$('#toast');n.textContent=t;n.classList.add('show');setTimeout(()=>n.classList.remove('show'),2200)}
function projects(){let root=$('#projects');root.innerHTML='';data.projects.forEach(p=>{let e=document.createElement('div');e.className='project '+(p.id===data.active?'active':'');e.innerHTML=`<span class="projectIcon">▧</span><span class="projectName"></span>`;e.querySelector('.projectName').textContent=p.name;e.onclick=()=>{saveView();data.active=p.id;render()};root.append(e)});$('#projectCount').textContent=data.projects.length}
function render(){projects();let p=current();$('#projectTitle').textContent=p.name;$('#renameProject').value=p.name;workspace.style.backgroundColor=p.bg;board.innerHTML='';
 let empty=document.createElement('div');empty.id='empty';empty.className='empty';empty.innerHTML='<div class="emptyIcon">▧</div><h2>Ваша доска референсов</h2><p>Перетащите сюда картинки из папки<br>или добавьте их кнопкой выше</p><button id="emptyAdd" class="btn primary">＋ Добавить картинки</button>';board.append(empty);$('#emptyAdd').onclick=addImages;
 let svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.classList.add('stroke');svg.style.zIndex='999';svg.setAttribute('viewBox',`0 0 ${board.clientWidth} ${board.clientHeight}`);board.append(svg);
 p.items.forEach(it=>{if(it.type==='group')return;if(it.type==='stroke'){let el=document.createElementNS('http://www.w3.org/2000/svg','polyline');el.setAttribute('points',it.points.map(q=>`${q.x},${q.y}`).join(' '));el.setAttribute('fill','none');el.setAttribute('stroke',it.color);el.setAttribute('stroke-width',it.width);el.setAttribute('stroke-linecap','round');el.setAttribute('stroke-linejoin','round');svg.append(el);return}
 let el=document.createElement('div');el.className=it.type==='image'?'card':'note';el.dataset.id=it.id;el.style.left=it.x+'px';el.style.top=it.y+'px';if(it.type==='image'){el.style.width=it.w+'px';el.style.height=it.h+'px';let img=document.createElement('img');img.src=it.data;img.draggable=false;el.append(img);let nm=document.createElement('div');nm.className='cardName';nm.textContent=it.name;el.append(nm);let rz=document.createElement('span');rz.className='resize';el.append(rz);rz.onpointerdown=e=>resizeStart(e,it,el)}else{el.textContent=it.text;el.style.color=it.color;el.style.fontSize=(it.size||22)+'px'} if(selected===it.id)el.classList.add('sel');el.onpointerdown=e=>itemDown(e,it,el);el.ondblclick=async()=>{if(it.type==='text'){let v=await ask('Текст',it.text);if(v!==null){it.text=v;render();persist()}}else renameItem(it)};board.append(el)});$('#empty').style.display=p.items.some(i=>i.type==='image'||i.type==='text')?'none':'block';layers();$('#bg').value=p.bg;$('#zoom').textContent=Math.round(zoom*100)+'%';}
function layers(){let root=$('#layers');root.innerHTML='';let p=current();
 // Keep groups visible with their children directly beneath them, preserving the
 // top-to-bottom stacking order within each group.
 const ordered=[];[...p.items].reverse().filter(i=>i.type==='group'&&!i.parent).forEach(g=>{ordered.push(g,...[...p.items].reverse().filter(i=>i.parent===g.id))});
 [...p.items].reverse().filter(i=>!i.parent&&i.type!=='group').forEach(i=>ordered.push(i));
 ordered.forEach(it=>{let row=document.createElement('div');row.className='layerRow '+(selected===it.id?'active':'');row.style.paddingLeft=(it.parent?'25px':'7px');row.draggable=true;let ico=it.type==='image'?'▧':it.type==='text'?'T':it.type==='group'?'▰':'✎';row.innerHTML=`<span class="li">${ico}</span><span class="ln"></span><button title="Цветовая метка">●</button>`;row.querySelector('.ln').textContent=it.name||it.text||'Штрих';row.querySelector('button').style.color=it.tag||'#6c7280';row.onclick=()=>{selected=it.id;render()};row.querySelector('button').onclick=e=>{e.stopPropagation();it.tag=it.tag?'':'#ffb84f';render();persist()};row.ondblclick=()=>renameItem(it);
 row.ondragstart=e=>{e.dataTransfer.setData('text/plain',it.id);e.dataTransfer.effectAllowed='move'};
 row.ondragover=e=>{if(it.type==='group'){e.preventDefault();row.style.outline='1px solid #a887ff'}};
 row.ondragleave=()=>row.style.outline='';
 row.ondrop=e=>{e.preventDefault();row.style.outline='';if(it.type!=='group')return;let moving=p.items.find(v=>v.id===e.dataTransfer.getData('text/plain'));if(moving&&moving.id!==it.id&&moving.type!=='group'){moving.parent=it.id;render();persist();toast('Слой добавлен в папку')}};
 root.append(row)})}
async function renameItem(it){let v=await ask('Название слоя',it.name||it.text||'');if(v){it.name=v;render();persist()}}
function saveView(){persist()}
function addItems(files,clipboardPlacement){
 if(files.length&&!data.projects.some(p=>p.id===data.active)){
  const p={id:crypto.randomUUID(),name:'Без названия',bg:'#252525',items:[],updatedAt:Date.now()};
  data.projects.push(p);data.active=p.id;openProject(p.id);
 }
 const project=current();
 return Promise.all(files.map(file=>new Promise(resolve=>{
  const image=new Image();
  image.onload=()=>{
   if(!data.projects.includes(project)||(clipboardPlacement&&(home||current()!==project))){resolve();return;}
   const w=Math.min(320,image.naturalWidth),h=w*image.naturalHeight/image.naturalWidth;
   const offset=project.items.filter(layer=>layer.type==='image').length%4;
   const {x,y}=clipboardPlacement?clipboardPlacement(w,h):{x:70+offset*28,y:75+offset*25};
   project.items.push({id:crypto.randomUUID(),type:'image',name:file.name.replace(/\.[^.]+$/,''),data:file.data,x,y,w,h,tag:''});
   render();persist();resolve();
  };
  image.onerror=()=>resolve();
  image.src=file.data;
 })));
}
async function addImages(){let f=await window.refdi.pickImages();addItems(f)}
$('#addImage').onclick=addImages;$('#newProject').onclick=async()=>{let name=await ask('Название проекта','Новый проект');if(!name)return;let p={id:crypto.randomUUID(),name,bg:'#202329',items:[]};data.projects.push(p);data.active=p.id;render();persist()};
$('#projectTitle').ondblclick=()=>{$('#projectTitle').style.display='none';let i=$('#renameProject');i.style.display='block';i.focus();i.select()};$('#renameProject').onkeydown=e=>{if(e.key==='Enter'||e.key==='Escape'){if(e.key==='Enter'&&e.target.value.trim())current().name=e.target.value.trim();e.target.style.display='none';$('#projectTitle').style.display='block';render();persist()}};$('#renameProject').onblur=e=>{if(e.target.style.display==='block'){if(e.target.value.trim())current().name=e.target.value.trim();e.target.style.display='none';$('#projectTitle').style.display='block';render();persist()}};
$('#bg').oninput=e=>{current().bg=e.target.value;workspace.style.backgroundColor=e.target.value;persist()};$('#addGroup').onclick=async()=>{let n=await ask('Название папки','Новая папка');if(n){current().items.push({id:crypto.randomUUID(),type:'group',name:n});render();persist()}};
$('#saveBoard').onclick=async()=>{saveView();let ok=await window.refdi.saveBoard(data);if(ok)toast('Доска сохранена')};$('#openBoard').onclick=async()=>{const imported=await window.refdi.openBoard();if(!Array.isArray(imported?.projects))return;
 const boards=refdiSync.normalize(refdiSync.copy(imported)).projects.map(project=>({...project,id:crypto.randomUUID(),folder:undefined}));
 data.projects.push(...boards);persist();render();toast('Доски добавлены в проект');
};
$('#exportAll').onclick=async()=>{let imgs=current().items.filter(i=>i.type==='image');for(let i of imgs)await window.refdi.saveImage({url:i.data,name:i.name+'.png'});toast('Экспорт завершён')};
function setTool(t){tool=t;document.querySelectorAll('.tool[data-tool]').forEach(b=>b.classList.toggle('selected',b.dataset.tool===t));board.style.cursor=t==='pen'?'crosshair':t==='text'?'text':'default'}document.querySelectorAll('.tool[data-tool]').forEach(b=>b.onclick=()=>setTool(b.dataset.tool));
board.onpointerdown=async e=>{if(e.target.closest('.card,.note')&&tool==='select')return;let r=board.getBoundingClientRect(),x=(e.clientX-r.left)/zoom,y=(e.clientY-r.top)/zoom;if(tool==='text'){let v=await ask('Текстовая заметка');if(v){current().items.push({id:crypto.randomUUID(),type:'text',name:v.slice(0,24),text:v,x,y,color:$('#ink').value,size:22});selected=current().items.at(-1).id;render();persist()}return}if(tool==='pen'){drawing={id:crypto.randomUUID(),type:'stroke',name:'Штрих',color:$('#ink').value,width:3,points:[{x,y}]};current().items.push(drawing);board.setPointerCapture(e.pointerId)}};
board.onpointermove=e=>{if(!drawing)return;let r=board.getBoundingClientRect();drawing.points.push({x:(e.clientX-r.left)/zoom,y:(e.clientY-r.top)/zoom});let svg=board.querySelector('.stroke');let el=svg.querySelector('[data-live]');if(!el){el=document.createElementNS('http://www.w3.org/2000/svg','polyline');el.setAttribute('data-live','true');el.setAttribute('fill','none');el.setAttribute('stroke',drawing.color);el.setAttribute('stroke-width',drawing.width);el.setAttribute('stroke-linecap','round');svg.append(el)}el.setAttribute('points',drawing.points.map(q=>`${q.x},${q.y}`).join(' '))};board.onpointerup=()=>{if(drawing){drawing=null;render();persist()}};
function itemDown(e,it,el){if(tool!=='select')return;if(e.target.classList.contains('resize'))return;e.stopPropagation();selected=it.id;document.querySelectorAll('.sel').forEach(n=>n.classList.remove('sel'));el.classList.add('sel');layers();let sx=e.clientX,sy=e.clientY,ox=it.x,oy=it.y;el.setPointerCapture(e.pointerId);el.onpointermove=ev=>{it.x=ox+(ev.clientX-sx)/zoom;it.y=oy+(ev.clientY-sy)/zoom;el.style.left=it.x+'px';el.style.top=it.y+'px'};el.onpointerup=()=>{el.onpointermove=null;persist()}}
function resizeStart(e,it,el){e.stopPropagation();e.preventDefault();selected=it.id;let sx=e.clientX,sy=e.clientY,ow=it.w,oh=it.h;el.setPointerCapture(e.pointerId);el.onpointermove=ev=>{it.w=Math.max(40,ow+(ev.clientX-sx)/zoom);it.h=it.w*oh/ow;el.style.width=it.w+'px';el.style.height=it.h+'px'};el.onpointerup=()=>{el.onpointermove=null;persist()}}
function clearFileDropHint(){workspace.classList.remove('dragging')}
workspace.ondragover=e=>{
  const importing=e.dataTransfer.types.includes('Files') && !document.body.classList.contains('movingInspectorPanel');
  workspace.classList.toggle('dragging',importing);
  if(importing)e.preventDefault();
};
window.addEventListener('dragend',clearFileDropHint,true);
window.addEventListener('drop',clearFileDropHint,true);
window.addEventListener('blur',clearFileDropHint);
workspace.ondragleave=e=>{if(!workspace.contains(e.relatedTarget))workspace.classList.remove('dragging')};workspace.ondrop=async e=>{e.preventDefault();workspace.classList.remove('dragging');let files=[...e.dataTransfer.files].filter(f=>f.type.startsWith('image/'));if(!files.length)return;let read=await Promise.all(files.map(f=>new Promise(res=>{let r=new FileReader();r.onload=()=>res({name:f.name,data:r.result});r.readAsDataURL(f)})));addItems(read)};
$('#zoomIn').onclick=()=>{zoom=Math.min(2,zoom+.1);board.style.transform=`scale(${zoom})`;board.style.transformOrigin='0 0';$('#zoom').textContent=Math.round(zoom*100)+'%'};$('#zoomOut').onclick=()=>{zoom=Math.max(.3,zoom-.1);board.style.transform=`scale(${zoom})`;board.style.transformOrigin='center';$('#zoom').textContent=Math.round(zoom*100)+'%'};$('#fit').onclick=()=>{zoom=1;board.style.transform='';$('#zoom').textContent='100%'};
let panX=0,panY=0,space=false;
function camera(){board.style.transform=`translate(${panX}px,${panY}px) scale(${zoom})`;$('#zoom').textContent=Math.round(zoom*100)+'%'}
const minBoardZoom=.01;
function changeZoom(next,cx=workspace.clientWidth/2,cy=workspace.clientHeight/2){const old=zoom;zoom=Math.max(minBoardZoom,Math.min(4,next));panX=cx-(cx-panX)*zoom/old;panY=cy-(cy-panY)*zoom/old;camera()}
$('#zoomIn').onclick=()=>changeZoom(zoom*1.2);$('#zoomOut').onclick=()=>changeZoom(zoom/1.2);$('#fit').onclick=()=>{zoom=1;panX=panY=0;camera()};
try{let old=window.refdi?.bootstrap?.data?JSON.stringify(window.refdi.bootstrap.data):null;if(old){let d=JSON.parse(old);if(Array.isArray(d.projects))data=refdiSync.normalize(d)}}catch{}if(!data.projects.some(p=>p.id===data.active))data.active=data.projects[0]?.id||null;render();
