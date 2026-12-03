// Layout measurements follow the approved home and editor mockups.
document.body.append(options);
const menuBar=document.createElement('nav');menuBar.className='appMenu';menuBar.setAttribute('aria-label','Меню приложения');document.body.prepend(menuBar);
const editorHome=uiButton('Все доски','home',()=>{closeAppMenu();showHome();});
editorHome.className='editorHome';
menuBar.append(editorHome);
let menuDismiss;
function closeAppMenu(){document.querySelector('.appMenuPopup')?.remove();if(menuDismiss){document.removeEventListener('pointerdown',menuDismiss,true);menuDismiss=null;}}
function showAppMenu(anchor,entries,context){
 closeAppMenu();
 const popup=document.createElement('div');popup.className='appMenuPopup';
 const rect=anchor.getBoundingClientRect();
 const x=context?.x??rect.left,y=context?.y??rect.bottom;
 if(context){
  popup.classList.add('contextAppMenu');
  const heading=document.createElement('div');heading.className='contextMenuHeading';heading.textContent=context.heading;
  popup.append(heading);
 }
 for(const [label,action,shortcut] of entries){
  const b=document.createElement('button');b.type='button';
  const text=document.createElement('span');text.textContent=label;
  const keys=document.createElement('small');keys.textContent=shortcut||'';
  b.append(text,keys);b.onclick=()=>{closeAppMenu();action();};popup.append(b);
 }
 document.body.append(popup);
 popup.style.left=Math.max(4,Math.min(x,innerWidth-popup.offsetWidth-4))+'px';
 popup.style.top=Math.max(4,Math.min(y,innerHeight-popup.offsetHeight-4))+'px';
 menuDismiss=e=>{if(!popup.contains(e.target)&&!anchor.contains(e.target))closeAppMenu();};
 document.addEventListener('pointerdown',menuDismiss,true);
 if(context){
  const buttons=[...popup.querySelectorAll('button')];
  buttons[0]?.focus({preventScroll:true});
  popup.addEventListener('keydown',event=>{
   const index=buttons.indexOf(document.activeElement);
   if(!['ArrowUp','ArrowDown'].includes(event.key))return;
   event.preventDefault();
   buttons[(index+buttons.length+(event.key==='ArrowDown'?1:-1))%buttons.length]?.focus();
  });
  popup.addEventListener('focusout',event=>{if(event.relatedTarget&&!popup.contains(event.relatedTarget))closeAppMenu();});
  popup.addEventListener('contextmenu',event=>event.preventDefault());
 }
}
window.addEventListener('keydown',event=>{
 if(event.key!=='Escape'||!$('.contextAppMenu'))return;
 event.preventDefault();event.stopImmediatePropagation();closeAppMenu();
},true);
const menuEntries={
 'Файл':()=>[['Новая доска',createProject,'Ctrl+N'],['Открыть доску…',()=>$('#openBoard').click()],['Сохранить доску…',()=>$('#saveBoard').click(),'Ctrl+S'],['Добавить картинки…',()=>$('#addImage').click()],['Экспорт картинок…',()=>$('#exportAll').click()]],
 'Правка':()=>[['Отменить',()=>board.dispatchEvent(new KeyboardEvent('keydown',{key:'z',code:'KeyZ',ctrlKey:true,bubbles:true})),'Ctrl+Z'],['Объединить в папку',()=>$('#addGroup').click(),'Ctrl+G'],['Переименовать слой…',()=>{const it=byId(selected);if(it)renameItem(it);}]],
 'Вид':()=>[['Приблизить',()=>$('#zoomIn').click(),'+'],['Отдалить',()=>$('#zoomOut').click(),'−'],['Масштаб 100%',()=>$('#fit').click()],['Все доски',showHome]],
 'Окно':()=>[['Главная',showHome],...tabIds.map(id=>{const p=data.projects.find(v=>v.id===id);return p?[p.name,()=>openProject(id)]:null;}).filter(Boolean)]
};
for(const name of Object.keys(menuEntries)){const b=document.createElement('button');b.textContent=name;b.onclick=()=>showAppMenu(b,menuEntries[name]());menuBar.append(b);}
const toolIndicator=document.createElement('span');toolIndicator.className='toolIndicator';options.prepend(toolIndicator);
function updateToolIndicator(){toolIndicator.innerHTML=tool==='text'?'T':icon(tool==='pen'?'pen':tool==='hand'?'hand':'arrow');}
const setToolBeforeReference=setTool;setTool=function(t){setToolBeforeReference(t);updateToolIndicator();};
const libraryRenderBeforeReference=renderLibrary;renderLibrary=function(){libraryRenderBeforeReference();const list=filteredProjects();document.querySelectorAll('.projectCard').forEach((card,n)=>card.classList.toggle('current',list[n]?.id===data.active));$('#libraryCount').textContent=list.length+' '+({one:'доска',few:'доски',many:'досок',other:'доски'}[new Intl.PluralRules('ru').select(list.length)]);};
for(const p of data.projects)if(p.bg==='#202329')p.bg='#252525';
updateToolIndicator();render();showHome();
