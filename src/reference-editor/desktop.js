// Application chrome and project library; existing boards retain their data format.
const icons={
 chat:'<path d="M4 4h16v12H9l-5 4z"/>',
 boardsGrid:'<rect x="3" y="3" width="7" height="7" rx="1.2"/><rect x="14" y="3" width="7" height="7" rx="1.2"/><rect x="3" y="14" width="7" height="7" rx="1.2"/><rect x="14" y="14" width="7" height="7" rx="1.2"/>',
 home:'<path d="m3 10 9-7 9 7v11h-6v-7H9v7H3z"/>',
 eye:'<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
 lock:'<rect x="5" y="10" width="14" height="11" rx="1"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/><path d="M12 14v3"/>',
 unlock:'<rect x="5" y="10" width="14" height="11" rx="1"/><path d="M8 10V6a4 4 0 0 1 8 0"/>',
 folder:'<path d="M3 7V4h6l2 3h10v13H3z"/>',
 image:'<rect x="3" y="3" width="18" height="18" rx="1"/><circle cx="8" cy="8" r="2"/><path d="m3 18 6-6 4 4 3-3 5 5"/>',
 pen:'<path d="m4 16-1 5 5-1L21 7l-4-4Z"/><path d="m14 6 4 4M4 16l4 4"/>',
 arrow:'<path d="m5 3 14 10-7 1-3 7Z"/>',
 hand:'<path d="M8 12V5a2 2 0 0 1 4 0v6-7a2 2 0 0 1 4 0v7-5a2 2 0 0 1 4 0v10c0 4-3 6-7 6-3 0-5-2-7-5l-3-4c-2-3 1-5 3-3l2 2Z"/>',
 star:'<path d="m12 3 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v6l4 2"/>',
 plus:'<path d="M12 4v16M4 12h16"/>',
 search:'<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/>',
 close:'<path d="m6 6 12 12M18 6 6 18"/>',
 save:'<path d="M4 3h14l3 3v15H3V3Z"/><path d="M7 3v6h10V3M7 21v-8h10v8"/>',
 export:'<path d="M12 16V3m-5 5 5-5 5 5M4 14v7h16v-7"/>',
 chevron:'<path d="m9 5 7 7-7 7"/>'
};
function icon(name){return `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${icons[name]||icons.image}</svg>`;}
function uiButton(label,iconName,action){const b=document.createElement('button');b.type='button';b.title=label;b.setAttribute('aria-label',label);b.innerHTML=icon(iconName);b.onclick=action;return b;}
const referenceChatButton=uiButton('Открыть быстрый чат','chat',()=>window.refdi.requestChat());
referenceChatButton.className='referenceChatButton';
document.body.append(referenceChatButton);
let home=true,section='all',query='',sort='updated',tabIds=[],activeFolder=null,viewPositions=new Map(),galleryToken=0;
try{tabIds=JSON.parse(localStorage.getItem('minion-reference-tabs-'+window.refdi.bootstrap.officeId)||'[]').filter(id=>data.projects.some(p=>p.id===id));}catch{}
if(!tabIds.length&&data.active)tabIds=[data.active];
data.folders ||= [];
for(const p of data.projects)p.updatedAt ||= Date.now();

const tabs=document.createElement('nav');tabs.className='documentTabs';tabs.setAttribute('aria-label','Открытые доски');document.body.prepend(tabs);
const library=document.createElement('section');library.id='library';library.innerHTML=`
 <aside class="libraryNav"><label class="navSearch">${icon('search')}<input id="projectSearch" placeholder="Поиск досок" aria-label="Поиск досок"></label><div id="librarySections"></div><div class="folderHeading">ПАПКИ <button id="newFolder" title="Новая папка досок">＋</button></div><div id="projectFolders"></div></aside>
 <div class="libraryContent"><header class="libraryHeader"><h1 id="libraryTitle">Все доски</h1><span id="libraryCount"></span><button id="libraryCreate" class="btn">＋ Новая доска</button></header><div class="libraryFilters"><label class="mainSearch">${icon('search')}<input id="gallerySearch" placeholder="Найти доску…" aria-label="Найти проект"></label><select id="projectSort" aria-label="Сортировка проектов"><option value="updated">По изменению</option><option value="name">По названию</option></select></div><div id="gallery" class="gallery"></div><div id="galleryEmpty" class="galleryEmpty" hidden></div></div>`;
document.body.append(library);
const status=document.createElement('footer');status.className='statusBar';status.innerHTML='<span id="statusZoom">Готово</span><span id="statusMessage">Все изменения сохранены локально</span><span id="statusVersion"></span>';const version=window.refdi?.bootstrap?.version;if(version)status.querySelector('#statusVersion').textContent='v'+version;else status.querySelector('#statusVersion').hidden=true;document.body.append(status);

// The editor uses one narrow tool column and one dock on the right.
const toolbar=$('.toolbar');toolbar.className='editorTools';
const editorMain=document.querySelector('main');
const options=document.createElement('div');options.className='editorOptions';options.innerHTML='<div id="toolOptions"></div><div class="optionSpacer"></div><span id="currentProjectLabel"></span>';editorMain.prepend(options);
const toolColumn=document.createElement('aside');toolColumn.className='toolColumn';
for(const b of [...toolbar.querySelectorAll('[data-tool]')]){b.innerHTML=b.dataset.tool==='text'?'T':icon(b.dataset.tool==='pen'?'pen':'arrow');toolColumn.append(b);}
const handButton=uiButton('Рука (H): перемещение холста','hand',()=>setTool('hand'));handButton.className='tool';handButton.dataset.tool='hand';toolColumn.insertBefore(handButton,toolColumn.children[1]);
const colorGroup=document.createElement('div');colorGroup.className='toolColors';for(const label of toolbar.querySelectorAll('label'))colorGroup.append(label);toolColumn.append(colorGroup);
editorMain.append(toolColumn);
const zoomControls=document.createElement('div');zoomControls.className='zoomControls';for(const id of ['zoomOut','zoom','zoomIn','fit'])zoomControls.append($('#'+id));status.prepend(zoomControls);toolbar.remove();
const optionsActions=$('.actions');optionsActions.className='editorActions';options.append(optionsActions);
$('.topbar').hidden=true;
const groupButton=$('#addGroup');icons.folderAdd='<path d="M3 6h6l2 2h10v12H3zM12 11v6m-3-3h6"/>';groupButton.innerHTML=icon('folderAdd');groupButton.title='Создать папку из выделенных слоёв (Ctrl+G)';
const layerFooter=document.createElement('div');layerFooter.className='layerFooter';layerFooter.append(groupButton);
layerFooter.append(uiButton('Сохранить доску','save',()=>$('#saveBoard').click()),uiButton('Экспорт картинок проекта','export',()=>$('#exportAll').click()));$('.inspector').append(layerFooter);
$('.inspectTitle').textContent='Слои';
const layerFilter=document.createElement('input');layerFilter.className='layerFilter';layerFilter.placeholder='Фильтр слоёв…';layerFilter.setAttribute('aria-label','Фильтр слоёв');$('.inspector').insertBefore(layerFilter,$('#layers'));layerFilter.oninput=()=>decorateLayers();

function storeTabs(){localStorage.setItem('minion-reference-tabs-'+window.refdi.bootstrap.officeId,JSON.stringify(tabIds));}
function renderTabs(){tabs.replaceChildren();
 const homeButton=uiButton('Все доски проекта','boardsGrid',showHome);
 homeButton.append('Все доски');
 homeButton.className='boardsHome';if(home)homeButton.setAttribute('aria-current','page');
 const strip=document.createElement('div');strip.className='openBoards';
 tabs.append(homeButton,strip);
 for(const id of tabIds){const p=data.projects.find(v=>v.id===id);if(!p)continue;const tab=document.createElement('div');tab.className='documentTab'+(!home&&data.active===id?' active':'');const b=document.createElement('button');b.innerHTML=icon('image');const name=document.createElement('span');name.textContent=p.name;b.append(name);b.title=p.name;b.onclick=()=>openProject(id);const close=uiButton('Закрыть вкладку «'+p.name+'»','close',()=>{tabIds=tabIds.filter(v=>v!==id);storeTabs();if(!home&&data.active===id){const next=tabIds.at(-1);if(next)openProject(next);else showHome();}else renderTabs();});close.className='tabClose';tab.append(b,close);strip.append(tab);}
 const add=uiButton('Новая доска','plus',createProject);add.className='tabAdd';strip.append(add);
 if(!home){
   const actions=document.createElement('div');actions.className='boardTabActions';
   const attach=uiButton('Приложить выбранный референс к карточке','link',()=>window.refdi.requestAttach());
   attach.className='attachReference';attach.append('В существующую карточку');
   const image=uiButton('Добавить референс','image',()=>$('#addImage').click());image.className='addReference';image.append('Добавить референс');
   const create=uiButton('Прикрепить выделенное к новой карточке','plus',()=>window.refdi.requestAttach('new'));create.append('В новую карточку');actions.append(create,attach,image);tabs.append(actions);
 }
}
function finishEditing(){if(editing){const el=board.querySelector('.note.editing');if(el===document.activeElement)el.blur();else el?.onblur?.();}}
function saveCamera(){if(data.active)viewPositions.set(data.active,{zoom,panX,panY});}
function openProject(id){document.querySelector('.imageFxDialog[open]')?.close();finishEditing();saveCamera();const p=data.projects.find(v=>v.id===id);if(!p)return;data.active=id;if(!tabIds.includes(id))tabIds.push(id);home=false;chosen.clear();selected=null;const view=viewPositions.get(id)||{zoom:1,panX:0,panY:0};zoom=view.zoom;panX=view.panX;panY=view.panY;document.body.classList.remove('homeView');render();renderTabs();storeTabs();if(window.refdi?.bootstrap?.enabled)persist();else localStorage.setItem('refdi',JSON.stringify(data));}
function showHome(){document.querySelector('.imageFxDialog[open]')?.close();finishEditing();saveCamera();home=true;document.body.classList.add('homeView');$('#statusZoom').textContent='Готово';renderTabs();renderLibrary();}
async function createProject(){finishEditing();const name=await ask('Новая доска','Без названия');if(!name?.trim())return;const p={id:crypto.randomUUID(),name:name.trim(),bg:'#252525',items:[],updatedAt:Date.now()};if(section==='folder')p.folder=activeFolder;data.projects.push(p);persist();openProject(p.id);}
$('#newProject').onclick=createProject;$('#libraryCreate').onclick=createProject;
const libraryOpen=document.createElement('button');libraryOpen.className='btn libraryOpen';libraryOpen.textContent='Импорт файла';libraryOpen.onclick=()=>$('#openBoard').click();$('.libraryHeader').insertBefore(libraryOpen,$('#libraryCreate'));
$('#newFolder').onclick=async()=>{const name=await ask('Новая папка досок','Новая папка');if(!name?.trim())return;data.folders.push({id:crypto.randomUUID(),name:name.trim()});persist();renderLibrary();};
function libraryNavigation(){const root=$('#librarySections');root.replaceChildren();for(const [id,name,ico] of [['all','Все доски','folder']]){const b=document.createElement('button');b.className='libraryNavItem'+(section===id?' active':'');b.innerHTML=icon(ico);b.append(document.createTextNode(name));b.onclick=()=>{section=id;activeFolder=null;renderLibrary();};root.append(b);}
 const folders=$('#projectFolders');folders.replaceChildren();for(const f of data.folders){const b=document.createElement('button');b.className='libraryNavItem'+(section==='folder'&&activeFolder===f.id?' active':'');b.innerHTML=icon('folder');const label=document.createElement('span');label.textContent=f.name;b.append(label);b.onclick=()=>{section='folder';activeFolder=f.id;renderLibrary();};b.ondblclick=async()=>{const n=await ask('Название папки',f.name);if(n?.trim()){f.name=n.trim();persist();renderLibrary();}};folders.append(b);}}
function filteredProjects(){const list=data.projects.filter(p=>(section!=='folder'||p.folder===activeFolder)&&p.name.toLocaleLowerCase('ru').includes(query.toLocaleLowerCase('ru')));return list.sort(sort==='name'?(a,b)=>a.name.localeCompare(b.name,'ru'):(a,b)=>(b.updatedAt||0)-(a.updatedAt||0));}
function dateLabel(n){if(!n)return 'Локальная доска';const d=new Date(n),now=new Date();if(d.toDateString()===now.toDateString())return 'Сегодня, '+d.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});return d.toLocaleDateString('ru-RU',{day:'numeric',month:'long'});}
function renderLibrary(){libraryNavigation();const token=++galleryToken;const title=section==='folder'?(data.folders.find(f=>f.id===activeFolder)?.name||'Папка'):'Все доски';$('#libraryTitle').textContent=title;const list=filteredProjects();$('#libraryCount').textContent=list.length+' / '+data.projects.length;const gallery=$('#gallery');gallery.replaceChildren();$('#galleryEmpty').hidden=!!list.length||!query;$('#galleryEmpty').textContent=query?'По этому запросу ничего не найдено':'Создайте свою первую доску.';
 for(const p of list){const card=document.createElement('article');card.className='projectCard';card.oncontextmenu=e=>{e.preventDefault();projectMenu(e,p);};const open=document.createElement('button');open.className='previewOpen';open.title='Открыть доску «'+p.name+'»';const canvas=document.createElement('canvas');canvas.width=640;canvas.height=259;canvas.setAttribute('aria-label','Превью доски '+p.name);open.append(canvas);open.onclick=()=>openProject(p.id);
 const footer=document.createElement('div');footer.className='projectCardFooter';const name=document.createElement('button');name.className='cardNameButton';name.textContent=p.name;name.onclick=()=>openProject(p.id);const stamp=document.createElement('small');stamp.textContent=dateLabel(p.updatedAt);const more=document.createElement('button');more.className='cardMore';more.textContent='⋯';more.title='Действия с доской';more.onclick=e=>projectMenu(e,p);const folder=data.folders.find(f=>f.id===p.folder);if(folder){const label=document.createElement('small');label.className='projectFolderLabel';label.textContent='Папка: '+folder.name;label.title='Папка: '+folder.name;footer.append(label);}footer.prepend(name,stamp);footer.append(more);card.append(open,footer);gallery.append(card);paintPreview(canvas,p,token);}
 const create=document.createElement('button');create.type='button';create.className='galleryCreate';
 create.innerHTML=icon('plus');create.append(document.createTextNode('Создать доску'));
 create.onclick=createProject;gallery.append(create);
}
function projectMenu(e,p){document.querySelector('.projectMenu')?.remove();const menu=document.createElement('div');menu.className='projectMenu';menu.style.left=Math.min(e.clientX,window.innerWidth-230)+'px';menu.style.top=Math.min(e.clientY,window.innerHeight-240)+'px';
 const action=(text,fn)=>{const b=document.createElement('button');b.textContent=text;b.onclick=async()=>{menu.remove();await fn();};menu.append(b);};
 action('Открыть',()=>openProject(p.id));action('Переименовать…',async()=>{const n=await ask('Название доски',p.name);if(n?.trim()){p.name=n.trim();persist();renderTabs();renderLibrary();}});
 if(p.folder)action('Вынести из папки',()=>{delete p.folder;persist();renderLibrary();});for(const f of data.folders)if(p.folder!==f.id)action('В папку: '+f.name,()=>{p.folder=f.id;persist();renderLibrary();});action('Удалить доску…',()=>requestDeleteProject(p.id));document.body.append(menu);setTimeout(()=>document.addEventListener('pointerdown',ev=>{if(!menu.contains(ev.target))menu.remove();},{once:true}),0);
}
function previewItems(p){const map=new Map(p.items.map(i=>[i.id,i]));function visible(it){return !it.hidden&&(!it.parent||!map.has(it.parent)||visible(map.get(it.parent)));}function walk(parent){return p.items.filter(i=>(i.parent||undefined)===parent).flatMap(i=>i.type==='group'?walk(i.id):[i]);}return walk(undefined).filter(visible);}
async function paintPreview(canvas,p,token){const ctx=canvas.getContext('2d');ctx.fillStyle=p.bg||'#252525';ctx.fillRect(0,0,640,259);const items=previewItems(p);if(!items.length){ctx.fillStyle='#737373';ctx.font='18px Segoe UI';ctx.textAlign='center';ctx.fillText('Пустая доска',320,129);return;}
 const bounds=items.map(i=>i.type==='stroke'?strokeBounds(i):{x:i.x,y:i.y,w:i.w||Math.max(60,...(i.text||'').split('\n').map(s=>s.length*(i.size||22)*.6)),h:i.h||(i.text||'').split('\n').length*(i.size||22)*1.35});const x=Math.min(...bounds.map(b=>b.x)),y=Math.min(...bounds.map(b=>b.y)),w=Math.max(...bounds.map(b=>b.x+b.w))-x,h=Math.max(...bounds.map(b=>b.y+b.h))-y;const scale=Math.min(592/Math.max(1,w),211/Math.max(1,h));ctx.save();ctx.translate((640-w*scale)/2,(259-h*scale)/2);ctx.scale(scale,scale);ctx.translate(-x,-y);
 for(const it of items){if(token!==galleryToken)return;if(it.type==='image'){try{const img=await new Promise((resolve,reject)=>{const im=new Image();im.onload=()=>resolve(im);im.onerror=reject;im.src=it.data;});if(token!==galleryToken)return;ctx.drawImage(img,it.x,it.y,it.w,it.h);}catch{}}
 else if(it.type==='text'){ctx.fillStyle=it.color||'#fff';ctx.textAlign='left';ctx.font=`${it.bold?'bold ':''}${it.size||22}px ${it.font||'Segoe UI'}`;(it.text||'').split('\n').forEach((line,n)=>ctx.fillText(line,it.x,it.y+(it.size||22)*(1+n*1.35)));}else if(it.type==='stroke'&&it.points.length){ctx.beginPath();ctx.strokeStyle=it.color;ctx.lineWidth=it.width;ctx.lineCap='round';it.points.forEach((q,n)=>n?ctx.lineTo(q.x,q.y):ctx.moveTo(q.x,q.y));ctx.stroke();}else if(it.type==='rect'){ctx.fillStyle=it.color;ctx.fillRect(it.x,it.y,it.w,it.h);}}
 ctx.restore();}
for(const id of ['projectSearch','gallerySearch'])$('#'+id).oninput=e=>{query=e.target.value;$('#projectSearch').value=query;$('#gallerySearch').value=query;renderLibrary();};$('#projectSort').onchange=e=>{sort=e.target.value;renderLibrary();};

// Replace typographic placeholder glyphs with consistent small SVG controls.
function decorateLayers(){const filter=layerFilter.value.toLocaleLowerCase('ru');for(const row of document.querySelectorAll('[data-layer]')){const it=byId(row.dataset.layer);if(!it)continue;const eye=row.querySelector('.visibility'),lock=row.querySelector('.lock'),fold=row.querySelector('.fold');eye.innerHTML=it.hidden?'':icon('eye');eye.classList.toggle('off',!!it.hidden);eye.setAttribute('aria-label',eye.title);lock.innerHTML=icon(it.locked?'lock':'unlock');lock.classList.toggle('off',!it.locked);lock.setAttribute('aria-label',lock.title);
 if(it.type==='image'){fold.replaceChildren();const img=document.createElement('img');img.src=it.data;img.alt='';fold.append(img);}else if(it.type==='group'){fold.innerHTML=icon('chevron')+icon('folder');fold.classList.toggle('collapsed',!!it.collapsed);}else fold.innerHTML=it.type==='stroke'?icon('pen'):'T';row.prepend(eye);row.hidden=!!filter&&!((it.name||it.text||'').toLocaleLowerCase('ru').includes(filter));} }
const originalLayers=layers;layers=function(){originalLayers();decorateLayers();};
const originalTextProperties=textProperties;textProperties=function(){originalTextProperties();const bar=$('#textProperties');if(bar&&!options.contains(bar))options.querySelector('#toolOptions').append(bar);};
const originalRender=render;render=function(){originalRender();$('#currentProjectLabel').textContent=current().name;renderTabs();};
const originalCamera=camera;camera=function(){originalCamera();$('#statusZoom').textContent=home?'Готово':Math.round(zoom*100)+'%';};
const signatures=new Map(data.projects.map(p=>[p.id,JSON.stringify([p.name,p.bg,p.customBackground,p.gridColor,p.gridTransparency,p.items])]));const beforeDesktopPersist=persist;
persist=function(){for(const p of data.projects){const value=JSON.stringify([p.name,p.bg,p.customBackground,p.gridColor,p.gridTransparency,p.items]);if(signatures.has(p.id)&&signatures.get(p.id)!==value)p.updatedAt=Date.now();signatures.set(p.id,value);}try{return beforeDesktopPersist();}catch{$('#statusMessage').textContent='Сохраните доску в файл';}};
const originalSetTool=setTool;setTool=function(t){if(editing&&t!=='text')finishEditing();originalSetTool(t);document.querySelectorAll('.tool[data-tool]').forEach(b=>b.classList.toggle('selected',b.dataset.tool===t));workspace.classList.toggle('handMode',t==='hand');$('#toolOptions').dataset.tool=t;textProperties();};
const originalOpenBoard=$('#openBoard').onclick;$('#openBoard').onclick=async()=>{await originalOpenBoard();data.folders ||= [];tabIds=tabIds.filter(id=>data.projects.some(p=>p.id===id));if(!data.projects.some(p=>p.id===data.active))data.active=data.projects[0]?.id||null;showHome();};
$('#projectTitle').ondblclick=async()=>{const p=current(),n=await ask('Название доски',p.name);if(n?.trim()){p.name=n.trim();persist();render();}};
render();showHome();
