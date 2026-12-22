'use strict';

const chatStorageKey = 'minion-hub.project-chats.';
const quickChatProjects = new Map();
let quickChatProjectId = '';
let chatHistory = [];
let activeChatId;
let sideChat;
let floatingChatOpen=false;
let floatingChatHistory=false;
const detachedQuickChat=new URLSearchParams(location.search).has('detachedChat');
let nativeQuickChatMode='detach';
let quickChatWindowOpen=false;
let quickChatWindowProjectId='';
let floatingChatMode='float';
let floatingChatPosition;
const dockWidthKey='minion-hub.chat-dock-width';
const savedDockWidth=Number(localStorage.getItem(dockWidthKey));
let dockWidth=savedDockWidth>=300 && savedDockWidth<=600?savedDockWidth:342;
const quickChatScroll = new Map();

function loadQuickChatProject(projectId) {
  try { return JSON.parse(localStorage.getItem(chatStorageKey+projectId)||'null'); }
  catch { return null; }
}

function selectQuickChatProject(projectId) {
  if(projectId===quickChatProjectId) return;
  if(quickChatProjectId) {
    if(quickChatWindowProjectId!==quickChatProjectId && !chatHistory.some(chat=>chat.pending)) saveQuickChats();
    quickChatProjects.set(quickChatProjectId,{history:chatHistory,active:activeChatId});
  }
  const project=projectId && (quickChatProjects.get(projectId)||loadQuickChatProject(projectId));
  quickChatProjectId=projectId;
  chatHistory=Array.isArray(project?.history)?project.history:[];
  activeChatId=chatHistory.find(chat=>chat.id===project?.active)?.id || chatHistory[0]?.id;
  sideChat=null;
  floatingChatHistory=false;
  if(floatingChatOpen && !activeChatId && projectId) {
    const chat=newQuickChat();
    chatHistory.push(chat);
    activeChatId=chat.id;
  }
}

function keepQuickChat(chat) {
  return chat.messages.length || chat.defaultAgentId || chat.title || chat.draft || chat.quote || chat.files?.length || draftChatImages(chat).length;
}

function saveQuickChats(projectId=quickChatProjectId) {
  if(!projectId) return;
  const project=projectId===quickChatProjectId?{history:chatHistory,active:activeChatId}:quickChatProjects.get(projectId);
  if(!project) return;
  const {active}=project;
  const history = project.history.filter(keepQuickChat)
    .map(chat=> {
      const {id,title,messages,defaultAgentId,model,effort,draft,quote}=chat;
      return {id,title,messages,defaultAgentId,model,effort,draft,quote,files:chat.files,images:serializableChatImages(chat)};
    });
  const key=chatStorageKey+projectId;
  try { localStorage.setItem(key,JSON.stringify({active,history})); }
  catch {
    const textHistory=history.map(({messages,...chat})=>({
      ...chat,images:[],messages:messages.map(({role,text,quote,author,agentId,draftQuestion,mentionedName,files})=>({role,text,quote,author,agentId,draftQuestion,mentionedName,files}))
    }));
    try {
      localStorage.setItem(key,JSON.stringify({active,history:textHistory}));
      message('История сохранена без изображений: не хватает места.',true);
    } catch { message('Не удалось сохранить историю чата.',true); }
  }
}

function newQuickChat() {
  return {id:crypto.randomUUID(),messages:[],draft:'',quote:'',images:[]};
}

function draftChatImages(chat) { return chat.images ??= chat.image ? [chat.image] : []; }
function sentChatImages(entry) { return entry?.images ?? (entry?.image ? [entry.image] : []); }
function serializableChatImages(chat) {
  return draftChatImages(chat).map(({data,marks,notes})=>({data,marks,notes}));
}
function renderQuickChatFiles(chat, files, draft=false) {
  if(!files?.length) return '';
  return `<div class="quick-chat-files">${files.map(file=>`<div class="quick-chat-file">
    <button type="button" class="chat-file" ${attrs({action:'quick-chat-save-file',id:chat.id,value:file.id})} title="${esc(file.name)}">${icon(draft?'file':'download')}<span>${esc(file.name)}</span></button>
    ${draft?iconButton('Убрать '+file.name,'quick-chat-clear-file','close','icon-btn',{id:chat.id,value:file.id}):''}
    </div>`).join('')}</div>`;
}

function activeQuickChat() { return chatHistory.find(chat=>chat.id===activeChatId); }
function quickChatTransfer() {
  return {active:activeChatId,officeId:quickChatProjectId,showHistory:floatingChatHistory,history:chatHistory.map(({image,...chat})=>({
    ...chat,images:serializableChatImages(chat)
  }))};
}
function acceptQuickChatTransfer(data) {
  if(!data?.officeId || !Array.isArray(data.history)) return;
  if(data.officeId!==quickChatProjectId) {
    quickChatProjects.set(data.officeId,{history:data.history,active:data.active});
    return;
  }
  chatHistory=data.history;
  activeChatId=data.active;
}

function quickChatModeButtons() {
  const busy=chatHistory.some(chat=>chat.pending);
  const docked=!detachedQuickChat && floatingChatMode==='dock';
  const aboveWindows=detachedQuickChat && nativeQuickChatMode==='detach';
  const dockAction=docked?'Открепить от правого края':'Закрепить справа';
  return `<div class="quick-chat-modes" role="group" aria-label="Режим окна">
    <button type="button" data-action="quick-chat-mode" data-value="${docked?'float':'dock'}"
      aria-pressed="${docked}" aria-label="Закрепление справа" title="${dockAction}"
      ${busy && detachedQuickChat?'disabled':''}>${icon('chatDockRight')}</button>
    <button type="button" data-action="quick-chat-mode" data-value="${aboveWindows?'float':'detach'}"
      aria-pressed="${aboveWindows}" aria-label="Поверх других окон"
      title="${aboveWindows?'Вернуть в MinionHub':'Открыть поверх других окон'}"
      ${busy?'disabled':''}>${icon('copy')}</button>
    </div>`;
}
function quickChatTitle(chat) { return chat?.title || chat?.messages[0]?.text.slice(0,52) || 'Новый чат'; }

function renderChatQuote(quote) {
  return `<div class="quick-chat-quote" tabindex="0"><span class="quick-chat-quote-label">1 цитата</span>
    <blockquote class="quick-chat-quote-text">${esc(quote)}</blockquote></div>`;
}

function renderQuickChatConversation(chat, side=false, floating=false) {
  const availableModels=projectAccount().models||[];
  const projectAgents=selectedOffice()?.agents||[];
  const availableAgents=projectAgents.filter(agent=>agent.enabled!==false);
  const admin=availableAgents.find(agent=>agent.role==='admin');
  const recipient=availableAgents.find(agent=>agent.id===chat.defaultAgentId);
  const selectedModel=availableModels.find(model=>model.id===chat.model);
  const profile=recipient||state.base;
  const effectiveModel=selectedModel||availableModels.find(m=>m.id===profile?.model)||availableModels.find(model=>model.isDefault);
  const effectiveEffort=[chat.effort,profile?.effort==='adaptive'?'medium':profile?.effort].find(e=>effectiveModel?.efforts?.includes(e))||effectiveModel?.defaultEffort;
  const effortLabels={minimal:'Минимальное',low:'Лёгкое',medium:'Среднее',high:'Высокое',xhigh:'Очень высокое'};
  return `<section class="quick-chat-conversation" aria-label="${side?'Боковой чат':'Диалог'}">
    <header>
      ${floating?iconButton('К списку чатов','quick-chat-history','back'):''}
      <strong class="quick-chat-heading" title="${esc(quickChatTitle(chat))}">${esc(side?'Боковой чат':quickChatTitle(chat))}</strong>
      ${floating?`<div class="quick-chat-floating-actions">
        ${quickChatModeButtons()}
        ${iconButton('Открыть полный чат','quick-chat','expand')}
        ${iconButton('Закрыть чат','quick-chat-floating','close')}
      </div>`:''}
      ${side?iconButton('Закрыть боковой чат','quick-chat-close-side','close'):''}</header>
    <div class="quick-chat-messages" role="log" data-chat-scroll="${chat.id}">
      <div class="quick-chat-stream">
      ${!chat.messages.length && availableAgents.length?`<p class="subtle">Выберите собеседника рядом с кнопкой @. Чтобы обратиться к другому агенту один раз, упомяните его через @.</p>`:''}
      ${admin && !chat.messages.length?`<p class="subtle">@${esc(admin.name)} может передать указания агенту, снять блокировку карточки или установить навык по ссылке или из SKILL.md.</p>`:''}
      ${chat.messages.map((entry,index)=>`<article class="quick-chat-message ${entry.role==='user'?'own':''}" data-chat-message="${index}">
        ${entry.role==='assistant'?messageAvatar(entry.avatar,'chat','quick-chat-avatar'):''}
        <div class="quick-chat-message-content">
        ${entry.role==='assistant'?`<div class="quick-chat-author">${esc(entry.author||'MinionHub')}</div>`:'<span class="quick-chat-sender">Вы</span>'}
        ${sentChatImages(entry).length?`<div class="quick-chat-sent-images">${sentChatImages(entry).map((data,imageIndex)=>`
          <button type="button" class="quick-chat-image-preview" data-action="quick-chat-open-image" data-id="${chat.id}"
            data-value="${index}" data-image-index="${imageIndex}" aria-label="Открыть изображение ${imageIndex+1}"><img src="${esc(data)}" alt=""></button>`).join('')}</div>`:''}
        ${renderQuickChatFiles(chat,entry.files)}
        ${entry.quote?renderChatQuote(entry.quote):''}
        ${entry.text?`<div class="quick-chat-bubble">
          <div class="quick-chat-text formatted-text">${renderMarkdown(entry.text,entry.role==='user'?
            chatMentionPattern(entry.mentionedName?[{name:entry.mentionedName}]:projectAgents):undefined)}</div>
        </div>`:''}
        ${entry.role==='assistant'?`<div class="quick-chat-message-actions">
          ${iconButton('Копировать','quick-chat-copy','copy','icon-btn',{id:chat.id,value:index})}
          ${selectedOffice()&&!detachedQuickChat?iconButton('Создать карточку','quick-chat-card','plus','icon-btn',{id:chat.id,value:index}):''}
        </div>`:''}
        </div>
      </article>`).join('')}
      ${chat.pending?'<p class="subtle" role="status">Готовлю ответ…</p>':''}
      ${chat.stopped?'<p class="subtle" role="status">Ответ остановлен</p>':''}
      </div>
    </div>
    <form class="quick-chat-composer format-editor" data-form="quick-chat" data-id="${chat.id}">
      ${chat.quote?`<div class="quick-chat-quote-preview">${renderChatQuote(chat.quote)}
        ${iconButton('Убрать цитату','quick-chat-clear-quote','close','icon-btn',{id:chat.id})}</div>`:''}
      ${draftChatImages(chat).length?`<div class="quick-chat-draft quick-chat-draft-images">${draftChatImages(chat).map((image,index)=>`
        <div class="quick-chat-image-draft">
          <button type="button" class="quick-chat-image-preview" data-action="quick-chat-markup" data-id="${chat.id}"
            data-value="${index}" aria-label="Открыть изображение ${index+1}" title="Открыть изображение"><img src="${esc(image.data)}" alt=""></button>
          ${iconButton('Убрать вложение','quick-chat-clear-image','close','icon-btn',{id:chat.id,value:index})}
        </div>`).join('')}</div>`:''}
      ${renderQuickChatFiles(chat,chat.files,true)}
      <textarea name="text" rows="1" aria-label="Сообщение" placeholder="Напишите сообщение…" maxlength="12000" ${chat.pending?'disabled':''}>${esc(chat.draft||'')}</textarea>
      <div class="rich-input quick-chat-editor" spellcheck="true"></div>
      <div class="quick-chat-compose-row">
        ${iconButton('Прикрепить файлы','quick-chat-attach','clip','icon-btn',{id:chat.id})}
        <button type="button" class="icon-btn mention-trigger" data-action="quick-chat-mention" data-id="${chat.id}" aria-label="Упомянуть агента" title="Упомянуть агента">@</button>
        ${availableAgents.length || chat.defaultAgentId?`<label class="quick-chat-recipient" title="Собеседник по умолчанию — ${esc(recipient?.name || (chat.defaultAgentId?'недоступен':'MinionHub'))}. Упоминание через @ действует на одно сообщение.">
          ${icon('user')}
          <select aria-label="Собеседник по умолчанию" ${chat.pending?'disabled':''}>
            <option value="">MinionHub</option>
            ${chat.defaultAgentId && !recipient?'<option disabled selected>Недоступен</option>':''}
            ${availableAgents.map(agent=>`<option value="${esc(agent.id)}" ${agent===recipient?'selected':''}>${esc(agent.name)}</option>`).join('')}
          </select>
        </label>`:''}
        <details class="quick-chat-agents quick-chat-model">
          <summary title="Модель и глубина рассуждения">${esc(selectedModel?.name||selectedModel?.id||effectiveModel?.name||'Авто')}
            ${effectiveModel && effectiveEffort?`<span class="subtle">${esc(effortLabels[effectiveEffort]||effectiveEffort)}</span>`:''}
          </summary>
          <div class="quick-chat-agents-menu quick-chat-model-menu">
            <span class="subtle">Модель</span>
            <div class="quick-chat-model-list">
              ${[{id:'',name:recipient?'Профиль агента':'Base'},...availableModels].map(model=>`<button type="button"
                data-action="quick-chat-model" data-id="${chat.id}" data-value="${esc(model.id)}"
                aria-pressed="${(chat.model||'')===model.id}" ${chat.pending?'disabled':''}>
                ${esc(model.name||model.id)}${(chat.model||'')===model.id?'<span aria-hidden="true">✓</span>':''}</button>`).join('')}
            </div>
            ${effectiveModel?.efforts?.length?`<div class="quick-chat-effort">
              <span class="subtle">Глубина рассуждения</span>
              <div class="quick-chat-effort-options">
                ${effectiveModel.efforts.map(effort=>`<button type="button" data-action="quick-chat-effort"
                  data-id="${chat.id}" data-value="${esc(effort)}" aria-pressed="${effectiveEffort===effort}"
                  ${chat.pending?'disabled':''}>${esc(effortLabels[effort]||effort)}</button>`).join('')}
              </div>
            </div>`:''}
          </div>
        </details>
        ${chat.pending?`<button type="button" class="btn primary quick-chat-stop" data-action="quick-chat-stop" data-id="${chat.id}"
          aria-label="Остановить ответ" title="Остановить ответ" ${chat.stopping?'disabled':''}><span aria-hidden="true"></span></button>`:
          `<button type="submit" class="btn primary" aria-label="Отправить" title="Отправить">${icon('send')}</button>`}
      </div>
      <div class="chat-mentions quick-chat-mentions" hidden></div>
    </form>
  </section>`;
}

function renderQuickChat(office) {
  const chat = activeQuickChat();
  return `${office?projectToolbar(office):''}
    <div class="quick-chat-workspace">
      <aside class="quick-chat-history"><strong>Чаты</strong>
        ${button('Новый чат','quick-chat-new','plus')}
        ${chatHistory.map(item=>`<div class="quick-chat-history-row" data-current="${item===chat}">
          ${item.renaming?`<form data-form="quick-chat-rename" data-id="${item.id}">
            <input name="title" aria-label="Название чата" required maxlength="80" value="${esc(quickChatTitle(item))}">
            <button type="submit" class="icon-btn" aria-label="Сохранить название">${icon('check')}</button>
          </form>`:`<button type="button" data-action="quick-chat-select" data-id="${item.id}"
            aria-current="${item===chat?'true':'false'}" title="${esc(quickChatTitle(item))}">${esc(quickChatTitle(item))}</button>
          <div class="quick-chat-history-actions">
            ${iconButton('Переименовать чат','quick-chat-rename','edit','icon-btn',{id:item.id})}
            ${iconButton('Удалить чат','quick-chat-delete','trash','icon-btn',{id:item.id})}
          </div>`}
        </div>`).join('')}
      </aside>
      ${chat?renderQuickChatConversation(chat):''}
      ${sideChat?renderQuickChatConversation(sideChat,true):''}
    </div>`;
}
function renderFloatingChat() {
  const chat=activeQuickChat();
  if(floatingChatOpen && chat) {
    const panelClass='quick-chat-floating '+(detachedQuickChat?'detached':floatingChatMode);
    const separator=panelClass.endsWith(' dock')?`<div class="quick-chat-dock-resize" role="separator" tabindex="0"
      aria-label="Ширина чата" aria-orientation="vertical" aria-valuemin="300" aria-valuemax="600" aria-valuenow="${dockWidth}"></div>`:'';
    if(floatingChatHistory) return `<aside class="${panelClass}">${separator}
      <section class="quick-chat-conversation" aria-label="Список чатов">
        <header><strong class="quick-chat-heading">Чаты</strong>
          ${quickChatModeButtons()}
          ${iconButton('Закрыть чат','quick-chat-floating','close')}</header>
        <div class="quick-chat-floating-history">
          ${button('Новый чат','quick-chat-floating-new','plus')}
          ${chatHistory.map(item=>`<button type="button" class="quick-chat-floating-row"
            data-action="quick-chat-floating-select" data-id="${item.id}" aria-current="${item===chat}">
            ${icon('chat')}<span><strong>${esc(quickChatTitle(item))}</strong>
            ${item.messages.length?`<small>${esc(item.messages.at(-1).text||'Изображение')}</small>`:''}</span>
          </button>`).join('')}
        </div>
      </section></aside>`;
    return `<aside class="${panelClass}">${separator}${renderQuickChatConversation(chat,false,true)}</aside>`;
  }
  return view==='references' && selectedOffice()?'':iconButton('Открыть быстрый чат','quick-chat-floating','chat','btn quick-chat-launcher');
}

function positionFloatingChat() {
  main.style.setProperty('--chat-dock-width',dockWidth+'px');
  const panel=main.querySelector('.quick-chat-floating.float');
  if(!panel || !floatingChatPosition) return;
  const left=Math.max(8,Math.min(floatingChatPosition.x,innerWidth-panel.offsetWidth-8));
  const top=Math.max(8,Math.min(floatingChatPosition.y,innerHeight-panel.offsetHeight-8));
  panel.style.left=left+'px';
  panel.style.top=top+'px';
}

function resizeQuickChatDock(width,save=false) {
  dockWidth=Math.max(300,Math.min(600,Math.floor(innerWidth*.48),width));
  positionFloatingChat();
  main.querySelector('.quick-chat-dock-resize')?.setAttribute('aria-valuenow',String(dockWidth));
  if(save) localStorage.setItem(dockWidthKey,String(dockWidth));
  syncRefdiHost();
}

document.addEventListener('pointerdown',event=>{
  const separator=event.target.closest('.quick-chat-dock-resize');
  if(event.button===0 && separator) {
    event.preventDefault();
    const width=separator.parentElement.getBoundingClientRect().width, start=event.clientX;
    const controller=new AbortController();
    separator.setPointerCapture(event.pointerId);
    separator.addEventListener('pointermove',move=>resizeQuickChatDock(width+start-move.clientX),{signal:controller.signal});
    separator.addEventListener('lostpointercapture',()=>{
      controller.abort();
      resizeQuickChatDock(dockWidth,true);
    },{once:true});
    return;
  }
  if(event.button!==0 || event.target.closest('button,summary,details')) return;
  const header=event.target.closest('.quick-chat-floating.float header');
  if(!header) return;
  const panel=header.closest('.quick-chat-floating');
  const rect=panel.getBoundingClientRect();
  const dx=event.clientX-rect.left, dy=event.clientY-rect.top;
  const controller=new AbortController();
  const options={signal:controller.signal};
  header.setPointerCapture(event.pointerId);
  header.addEventListener('pointermove',move=>{
    floatingChatPosition={x:move.clientX-dx,y:move.clientY-dy};
    positionFloatingChat();
    syncRefdiHost();
  },options);
  header.addEventListener('lostpointercapture',()=>controller.abort(),{...options,once:true});
});
window.addEventListener('resize',positionFloatingChat);

function chatById(id) { return sideChat?.id===id?sideChat:chatHistory.find(chat=>chat.id===id); }

function chatMentionPattern(agents) {
  const names=agents.map(agent=>agent.name).sort((a,b)=>b.length-a.length);
  if(!names.length) return null;
  return new RegExp(`(^|[\\s([{,;])(@(?:${names.map(name=>RegExp.escape(name)).join('|')}))(?![\\p{L}\\p{N}_-])`,'giu');
}

function restoreQuickChatChips() {
  const pattern=chatMentionPattern(selectedOffice()?.agents||[]);
  if (!pattern) return;
  for (const surface of main.querySelectorAll('.quick-chat-editor')) {
    const walker=document.createTreeWalker(surface,NodeFilter.SHOW_TEXT);
    const nodes=[];
    while(walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const matches=[...node.data.matchAll(pattern)];
      for (const match of matches.reverse()) {
        const offset=match.index+match[1].length;
        const mention=node.splitText(offset);
        mention.splitText(match[2].length);
        const chip=document.createElement('span');
        chip.className='chat-recipient quick-chat-agent-chip';
        chip.contentEditable='false';
        chip.textContent=mention.data;
        mention.replaceWith(chip);
      }
    }
  }
}

function updateQuickChatMentions(field) {
  const menu=field.form.querySelector('.quick-chat-mentions');
  const mention=activeMention(RichText.visible(field));
  const agents=mention?(selectedOffice()?.agents||[]).filter(agent=>agent.enabled!==false &&
    agent.name.toLowerCase().includes(mention.query)).slice(0,12):[];
  menu.hidden=!agents.length;
  menu.innerHTML=renderAgentMentionRows(agents,'quick-chat-agent',field.form.dataset.id);
}

function saveQuickChatScroll() {
  for(const log of main.querySelectorAll('[data-chat-scroll]')) {
    const atEnd=log.scrollHeight-log.clientHeight-log.scrollTop<36;
    quickChatScroll.set(log.dataset.chatScroll,atEnd?null:log.scrollTop);
  }
}

function restoreQuickChatScroll() {
  for(const log of main.querySelectorAll('[data-chat-scroll]')) {
    log.scrollTop=quickChatScroll.get(log.dataset.chatScroll)??log.scrollHeight;
  }
}

function refreshQuickChat(id, focus=false, follow=false) {
  if (view!=='chat' && !floatingChatOpen) return;
  render();
  const form = main.querySelector(`.quick-chat-composer[data-id="${id}"]`);
  const log = form?.previousElementSibling;
  if (log && follow) log.scrollTop=log.scrollHeight;
  if (focus && form) RichText.visible(form.elements.text).focus({preventScroll:true});
}

function chatImageData(blob) {
  return new Promise((resolve,reject)=>{
    const reader = new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function attachQuickChatImages(chat, files) {
  const projectId=quickChatProjectId;
  if (chat.pending || !files.length) return;
  if (files.some(file=>file.size>18000000)) throw new Error('Картинка слишком большая.');
  const added=await Promise.all(files.map(async blob=>({blob,data:await chatImageData(blob)})));
  if (projectId!==quickChatProjectId || chatById(chat.id)!==chat || chat.pending) return;
  const draft=draftChatImages(chat);
  if(draft.length+added.length>10) throw new Error('К одному сообщению можно прикрепить до 10 изображений.');
  draft.push(...added);
  refreshQuickChat(chat.id,true);
}
async function attachQuickChatFiles(chat, files) {
  if(chat.pending || chatById(chat.id)!==chat || !files.length) return;
  const officeId=quickChatProjectId;
  const pictures=files.filter(file=>/^image\/(png|jpeg|webp|gif|bmp|avif)$/i.test(file.type) ||
    /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name));
  const other=files.filter(file=>!pictures.includes(file));
  if (other.length + (chat.files?.length || 0)>10) throw new Error('К одному сообщению можно прикрепить до 10 файлов.');
  const paths=other.map(file=>window.office.fileFromDrop(file)?.path);
  if(paths.some(path=>!path)) throw new Error('Выберите локальный файл через скрепку.');
  const saved=await Promise.all(paths.map(path=>invoke('chat.file.attach',{officeId,chatId:chat.id,path})));
  if(officeId!==quickChatProjectId || chatById(chat.id)!==chat || chat.pending) return;
  if(saved.length + (chat.files?.length || 0)>10) throw new Error('К одному сообщению можно прикрепить до 10 файлов.');
  if(saved.length) {
    (chat.files??=[]).push(...saved);
    saveQuickChats();
    refreshQuickChat(chat.id,true);
  }
  if(pictures.length) await attachQuickChatImages(chat,pictures);
}

function floatChatAboveReferences() {
  if(detachedQuickChat || dialog.open || imageViewer.open || quickChatWindowOpen || view!=='references' || !floatingChatOpen ||
    floatingChatMode!=='float' || chatHistory.some(chat=>chat.pending)) return;
  const rect=main.querySelector('.quick-chat-floating.float')?.getBoundingClientRect();
  const position=rect && {x:rect.left,y:rect.top};
  const projectId=quickChatProjectId;
  quickChatWindowOpen=true;
  quickChatWindowProjectId=projectId;
  invoke('chat.window.open',{...quickChatTransfer(),windowMode:'float',position}).then(()=>{
    if(quickChatProjectId===projectId) floatingChatOpen=false;
    render();
  }).catch(error=>{
    quickChatWindowOpen=false;
    quickChatWindowProjectId='';
    message(shortError(error),true);
  });
}

async function handleQuickChat(node) {
  const {action,id,value}=node.dataset;
  if(!quickChatProjectId) return;
  if(action==='quick-chat-mode' && value===(detachedQuickChat?nativeQuickChatMode:floatingChatMode)) return;
  if(detachedQuickChat && ['quick-chat','quick-chat-mode','quick-chat-floating'].includes(action)) {
    if(chatHistory.some(chat=>chat.pending)) return message('Сначала дождитесь ответа или остановите его.',true);
    if(action==='quick-chat-mode' && ['float','detach'].includes(value)) {
      await invoke('chat.window.mode',{mode:value});
      nativeQuickChatMode=value;
      render();
      return;
    }
    saveQuickChats();
    return invoke('chat.window.return',{...quickChatTransfer(),mode:action==='quick-chat'?'full':
      action==='quick-chat-floating'?'close':value});
  }
  if(quickChatWindowOpen && quickChatWindowProjectId===quickChatProjectId &&
    ['quick-chat','quick-chat-floating'].includes(action)) return invoke('chat.window.open');
  if(action==='quick-chat-mode') {
    if(value==='detach') {
      if(chatHistory.some(chat=>chat.pending)) return;
      if(quickChatWindowOpen) return message('Закройте отдельное окно чата другого проекта.',true);
      quickChatWindowOpen=true;
      quickChatWindowProjectId=quickChatProjectId;
      try { await invoke('chat.window.open',quickChatTransfer()); }
      catch(error) { quickChatWindowOpen=false; quickChatWindowProjectId=''; throw error; }
      if(quickChatWindowProjectId===quickChatProjectId) floatingChatOpen=false;
    } else if(['dock','float'].includes(value)) floatingChatMode=value;
    render();
    return;
  }
  if (action==='quick-chat-floating') {
    floatingChatOpen=!floatingChatOpen;
    floatingChatHistory=false;
    if(floatingChatOpen && !activeQuickChat()) {
      const chat=newQuickChat();
      chatHistory.unshift(chat);
      activeChatId=chat.id;
    }
    if(floatingChatOpen) refreshQuickChat(activeChatId,true);
    else {
      render();
      main.querySelector('.quick-chat-launcher')?.focus({preventScroll:true});
    }
    return;
  }
  if (action==='quick-chat-history' && floatingChatOpen) {
    floatingChatHistory=true;
    render();
    main.querySelector('.quick-chat-floating-row[aria-current="true"]')?.focus({preventScroll:true});
    return;
  }
  if (floatingChatOpen && ['quick-chat-floating-select','quick-chat-floating-new'].includes(action)) {
    if(action==='quick-chat-floating-new') {
      const chat=newQuickChat();
      chatHistory.unshift(chat);
      activeChatId=chat.id;
    } else if(chatById(id)) activeChatId=id;
    floatingChatHistory=false;
    saveQuickChats();
    refreshQuickChat(activeChatId,true);
    return;
  }
  if (['quick-chat','quick-chat-new','quick-chat-select'].includes(action)) {
    if (action==='quick-chat-select' && chatById(id)) activeChatId=id;
    if (!activeQuickChat() || action==='quick-chat-new') {
      chatHistory=chatHistory.filter(chat=>chat.pending || keepQuickChat(chat));
      const chat=newQuickChat();
      chatHistory.unshift(chat);
      activeChatId=chat.id;
    }
    sideChat=null;
    floatingChatOpen=false;
    closeDialog();
    view='chat';
    saveQuickChats();
    refreshQuickChat(activeChatId,true);
    return;
  }
  if (action==='quick-chat-close-side') {
    quickChatScroll.delete(sideChat?.id);
    sideChat=null;
    refreshQuickChat(activeChatId);
    return;
  }
  const chat=chatById(id);
  if (!chat) return;
  if (action==='quick-chat-stop' && chat.pending && !chat.stopping) {
    chat.stopping=true;
    refreshQuickChat(id);
    try { await invoke('chat.stop',{runId:chat.runId}); }
    catch(error) { chat.stopping=false; refreshQuickChat(id); throw error; }
    return;
  }
  if (action==='quick-chat-rename') {
    chat.renaming=true;
    render();
    const field=main.querySelector(`[data-form="quick-chat-rename"][data-id="${id}"] input`);
    field?.focus();
    field?.select();
    return;
  }
  if (action==='quick-chat-delete') {
    showDialog({type:'confirm',operation:'quick-chat-delete',id,
      title:'Удалить чат?'});
    dialog.querySelector('[data-action="confirm-back"]')?.focus();
    return;
  }
  if (action==='quick-chat-delete-confirmed') {
    const projectId=quickChatProjectId;
    if(chat.pending) await invoke('chat.stop',{runId:chat.runId});
    if(projectId!==quickChatProjectId) return;
    chatHistory=chatHistory.filter(item=>item!==chat);
    quickChatScroll.delete(id);
    if (activeChatId===id) {
      if (!chatHistory.length) chatHistory.push(newQuickChat());
      activeChatId=chatHistory[0].id;
      sideChat=null;
    }
    saveQuickChats();
    refreshQuickChat(activeChatId);
    return;
  }
  if (action==='quick-chat-copy') return navigator.clipboard.writeText(chat.messages[Number(value)].text);
  if (action==='quick-chat-card' && selectedOffice()) {
    showDialog({type:'task-new'});
    const field=dialog.querySelector('[name="description"]');
    if (field) {
      field.value=[field.value,chat.messages[Number(value)].text].filter(Boolean).join('\n\n');
      field.dispatchEvent(new Event('input',{bubbles:true}));
    }
    return;
  }
  if(action==='quick-chat-save-file') {
    return invoke('chat.file.save',{officeId:quickChatProjectId,chatId:chat.id,fileId:value});
  }
  if (chat.pending) return;
  if (action==='quick-chat-model' || action==='quick-chat-effort') {
    if (action==='quick-chat-model') { chat.model=value||''; chat.effort=''; }
    else chat.effort=value;
    saveQuickChats();
    refreshQuickChat(id);
    if (action==='quick-chat-model') {
      const modelMenu=main.querySelector(`.quick-chat-composer[data-id="${id}"] .quick-chat-model`);
      if(modelMenu) { modelMenu.open=true; modelMenu.querySelector('[aria-pressed="true"]')?.focus(); }
    }
    return;
  }
  if (action==='quick-chat-mention' || action==='quick-chat-agent') {
    const field=node.closest('form').elements.text;
    const surface=RichText.visible(field);
    surface.focus();
    const selection=getSelection();
    if(!surface.contains(selection.anchorNode)) RichText.end(field);
    if (action==='quick-chat-mention') {
      const prefix=selection.anchorNode?.textContent.slice(0,selection.anchorOffset);
      document.execCommand('insertText',false,prefix && !/\s$/.test(prefix)?' @':'@');
    } else {
      const agent=selectedOffice()?.agents.find(item=>item.id===value && item.enabled!==false);
      const mention=activeMention(surface);
      if (!agent || !mention) return;
      selection.setBaseAndExtent(mention.node,mention.start,mention.node,mention.offset);
      document.execCommand('insertHTML',false,`<span class="chat-recipient quick-chat-agent-chip" contenteditable="false">${esc('@'+agent.name)}</span>&nbsp;`);
    }
    if(action==='quick-chat-agent') field.form.querySelector('.quick-chat-mentions').hidden=true;
    else updateQuickChatMentions(field);
    return;
  }
  if (action==='quick-chat-clear-quote') chat.quote='';
  if (action==='quick-chat-clear-image') draftChatImages(chat).splice(Number(value),1);
  if (action==='quick-chat-clear-file') {
    chat.files=chat.files?.filter(file=>file.id!==value);
    saveQuickChats();
  }
  if (action==='quick-chat-attach') {
    const input=document.createElement('input');
    input.type='file';
    input.multiple=true;
    input.onchange=async()=>{
      try {
        await attachQuickChatFiles(chat,[...input.files]);
      } catch(error) { message(shortError(error),true); }
    };
    input.click();
    return;
  }
  if (action==='quick-chat-markup' || action==='quick-chat-open-image') {
    const inDraft=action==='quick-chat-markup';
    const draft=inDraft?draftChatImages(chat)[Number(value)]:null;
    const original=inDraft?draft:{data:sentChatImages(chat.messages[Number(value)])[Number(node.dataset.imageIndex)]};
    if(!original?.data) return;
    const source=async()=>original.blob||await (await fetch(original.data)).blob();
    imageReader.open('Пометки на изображении',[{url:original.data,sourceId:'chat-image',marks:original.marks}],{
      loadSource:async()=>{
        const blob=await source();
        return {type:blob.type,bytes:await blob.arrayBuffer()};
      },
      async apply(images,cleared) {
        const edited=images[0];
        if(chat.pending || chatById(chat.id)!==chat) throw new Error('Откройте изображение ещё раз.');
        if(!edited && !(inDraft && cleared.length)) return;
        const blob=await source();
        const data=await chatImageData(edited?.blob||blob);
        if(chat.pending || chatById(chat.id)!==chat) throw new Error('Откройте изображение ещё раз.');
        const imagesDraft=draftChatImages(chat);
        const index=imagesDraft.indexOf(draft);
        const replacement={blob,data,marks:edited?.marks,notes:edited?.notes};
        if(inDraft && index<0) throw new Error('Вложение изменилось. Откройте изображение ещё раз.');
        if(inDraft) imagesDraft[index]=replacement;
        else {
          if(imagesDraft.length>=10) throw new Error('К одному сообщению можно прикрепить до 10 изображений.');
          imagesDraft.push(replacement);
        }
        refreshQuickChat(chat.id);
      },
      focusChat:()=>refreshQuickChat(chat.id,true)
    });
    return;
  }
  refreshQuickChat(id,true);
}

function pendingDraftQuestion(chat,office) {
  const last=chat.messages.at(-1);
  if (last?.role!=='assistant') return;
  if (last.draftQuestion) return last.draftQuestion;
  // Older builds stored the canned question as text only. Walk back through
  // consecutive repetitions of that exact exchange, never through other turns.
  const admin=office.agents.find(a=>a.role==='admin' && a.name===last.author);
  if (!admin) return;
  for(let i=chat.messages.length-1;i>0;i-=2) {
    const reply=chat.messages[i], request=chat.messages[i-1];
    if(reply.role!=='assistant' || reply.agentId || reply.author!==admin.name ||
      reply.text!=='Уточни, какие черновики нужно удалить.' || request.role!=='user' || request.quote) return;
    if(!/^\s*(?:вс[её]|all)[!.\s]*$/iu.test(request.text))
      return {officeId:office.id,chatId:chat.id,agentId:admin.id,legacy:request.text};
  }
}

async function sendQuickChat(form) {
  const chat=chatById(form.dataset.id);
  const text=form.elements.text.value.trim();
  if (!chat || chat.pending) return;
  const images=draftChatImages(chat);
  const files=chat.files||[];
  if(!text && !images.length && !files.length) return;
  const office=selectedOffice();
  const projectId=quickChatProjectId;
  if(!office || office.id!==projectId) return;
  const agents=office.agents||[];
  const mention=chatMentionPattern(agents)?.exec(text);
  const draftQuestion=!chat.quote && !images.length && !files.length ? pendingDraftQuestion(chat,office) : undefined;
  const recipient=chat.defaultAgentId || (draftQuestion && /^(?:вс[её](?: черновики)?|all(?: drafts)?|отмена|нет|.+-\d+)[!.]*$/iu.test(text) ? draftQuestion.agentId : undefined);
  const agent=mention ? agents.find(item=>('@'+item.name).toLowerCase()===mention[2].toLowerCase())
    : agents.find(item=>item.id===recipient);
  if ((mention || recipient) && (!agent || agent.enabled===false)) {
    message('Этот агент недоступен. Выберите другого собеседника или измените @упоминание.',true);
    return;
  }
  const entry={role:'user',text,quote:chat.quote,images:images.map(image=>image.data),files,mentionedName:mention?agent.name:undefined};
  const recent=[...chat.messages,entry].slice(-24);
  const context=recent.map(({role,text,quote,files})=>({role,text,quote,files:files?.map(file=>file.name)}));
  const fileIds=[...new Set(recent.reverse().flatMap(item=>(item.files||[]).map(file=>file.id)))].slice(0,10);
  while(context.length>1 && JSON.stringify(context).length>78000) context.shift();
  const notes=images.flatMap((image,index)=>image.notes?.length?[{image:index+1,notes:image.notes}]:[]);
  const prompt='Continue the conversation below. Answer the last user message.\n'+JSON.stringify(context)+
    (notes.length?'\nImage annotations: '+JSON.stringify(notes):'');
  chat.messages.push(entry);
  chat.pending=true;
  chat.runId=crypto.randomUUID();
  chat.stopped=false;
  chat.draft='';
  chat.quote='';
  chat.images=[];
  chat.files=[];
  // Keep the submitted request across renderer reloads. Never replay actions
  // automatically, as an admin may already have modified the board.
  saveQuickChats(projectId);
  refreshQuickChat(chat.id,false,true);
  try {
    const reply=await invoke('chat.ask',{runId:chat.runId,prompt,latestMessage:text,draftQuestion,images:entry.images,chatId:chat.id,fileIds,model:chat.model,effort:chat.effort,officeId:office.id,agentId:agent?.id});
    if (reply?.stopped) chat.stopped=true;
    else {
      if (!reply?.text?.trim()) throw Error('Ответ пуст. Попробуйте ещё раз.');
      chat.messages.push({role:'assistant',text:reply.text,author:reply.author,avatar:reply.avatar,agentId:agent?.id,draftQuestion:reply.draftQuestion});
    }
    saveQuickChats(projectId);
  } catch(error) {
    chat.messages.pop();
    chat.draft=text;
    chat.quote=entry.quote;
    chat.images=images;
    chat.files=files;
    saveQuickChats(projectId);
    if(quickChatProjectId===projectId) message(shortError(error),true);
  } finally {
    chat.pending=false;
    chat.stopping=false;
    chat.runId=null;
    if(quickChatProjectId===projectId) refreshQuickChat(chat.id);
  }
}

document.addEventListener('change',event=>{
  const picker=event.target;
  if (!picker.matches('.quick-chat-recipient select')) return;
  const chat=chatById(picker.form.dataset.id);
  if (!chat || chat.pending) return;
  chat.defaultAgentId=picker.value;
  saveQuickChats();
  refreshQuickChat(chat.id,true);
});

document.addEventListener('input',event=>{
  const form=event.target.closest('.quick-chat-composer');
  if (form && event.target.name==='text') {
    const chat=chatById(form.dataset.id);
    if (chat) chat.draft=event.target.value;
    updateQuickChatMentions(event.target);
  }
});

document.addEventListener('keydown',event=>{
  if(event.target.matches('.quick-chat-dock-resize') && ['ArrowLeft','ArrowRight'].includes(event.key)) {
    event.preventDefault();
    resizeQuickChatDock(dockWidth+(event.key==='ArrowLeft'?16:-16),true);
    return;
  }
  const editor=event.target.closest('.quick-chat-editor');
  if(editor && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const selection=getSelection();
    const node=selection?.anchorNode;
    const item=node?.parentElement?.closest('li');
    if(event.key===' ' && selection?.isCollapsed && node?.nodeType===Node.TEXT_NODE &&
      !item && /^1\.$/.test(node.data) && selection.anchorOffset===node.length &&
      (node.parentElement===editor ? !node.previousSibling : node.parentElement.parentElement===editor && !node.previousSibling)) {
      event.preventDefault();
      selection.setBaseAndExtent(node,0,node,node.length);
      document.execCommand('delete');
      document.execCommand('insertOrderedList');
      return;
    }
    if(event.key==='Enter' && event.shiftKey && item && editor.contains(item)) {
      event.preventDefault();
      document.execCommand('insertParagraph');
      return;
    }
  }
  if(event.key==='Escape' && event.target.form?.dataset.form==='quick-chat-rename') {
    event.preventDefault();
    const chat=chatById(event.target.form.dataset.id);
    if(chat) { chat.renaming=false; render(); }
    return;
  }
  if (['Backspace','Delete'].includes(event.key) && event.target.matches('.quick-chat-editor')) {
    const selection=getSelection();
    if (selection.isCollapsed) {
      const node=selection.anchorNode, offset=selection.anchorOffset;
      const backward=event.key==='Backspace';
      const atEdge=node.nodeType===Node.TEXT_NODE && (backward?!node.data.slice(0,offset).trim():!node.data.slice(offset).trim());
      const chip=node.nodeType===Node.ELEMENT_NODE?node.childNodes[offset+(backward?-1:0)]:
        atEdge?(backward?node.previousSibling:node.nextSibling):null;
      if (chip?.classList?.contains('quick-chat-agent-chip')) {
        event.preventDefault();
        const range=document.createRange();
        range.selectNode(chip);
        if(atEdge && backward) range.setEnd(node,offset);
        if(atEdge && !backward) range.setStart(node,offset);
        selection.removeAllRanges();
        selection.addRange(range);
        document.execCommand('delete');
        return;
      }
    }
  }
  if(event.key==='Escape') {
    const form=event.target.closest('.quick-chat-composer');
    const menu=form?.querySelector('.quick-chat-mentions:not([hidden])');
    const model=form?.querySelector('.quick-chat-model[open]')||main.querySelector('.quick-chat-model[open]');
    if(menu || model) {
      event.preventDefault();
      if(menu) { menu.hidden=true; RichText.visible(form.elements.text).focus(); }
      if(model) { model.open=false; model.querySelector('summary').focus(); }
      return;
    }
  }
  if (event.key==='Enter' && !event.shiftKey && !event.isComposing && event.target.matches('.quick-chat-editor')) {
    event.preventDefault();
    event.target.closest('form').requestSubmit();
  }
});

let quoteMenu;
function captureQuickChatSelection() {
  const selection=getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const owner=selection.anchorNode?.parentElement?.closest('.quick-chat-text');
  if (!owner?.contains(selection.focusNode) || !main.contains(owner)) return;
  return {
    chatId:owner.closest('[data-chat-scroll]').dataset.chatScroll,
    message:owner.closest('[data-chat-message]').dataset.chatMessage,
    text:owner.textContent,
    offsets:RichText.selection(owner),
    showMenu:quoteMenu?.isConnected
  };
}
function restoreQuickChatSelection(saved) {
  const log=[...main.querySelectorAll('[data-chat-scroll]')].find(node=>node.dataset.chatScroll===saved.chatId);
  const owner=log?.querySelector(`[data-chat-message="${saved.message}"] .quick-chat-text`);
  if (!owner || owner.textContent!==saved.text) return;
  RichText.restoreSelection(owner,saved.offsets);
  if (saved.showMenu) updateChatQuoteMenu();
}
function updateChatQuoteMenu() {
  quoteMenu?.remove();
  const selection=window.getSelection();
  if (selection?.isCollapsed || !selection?.rangeCount) return;
  const range=selection.getRangeAt(0);
  const owner=range.startContainer.parentElement?.closest('.quick-chat-text');
  if (!owner?.contains(range.endContainer)) return;
  const quote=selection.toString().trim().slice(0,6000);
  if (!quote) return;
  const rect=range.getBoundingClientRect();
  quoteMenu=document.createElement('div');
  quoteMenu.className='quick-chat-quote-menu';
  const add=(label,openSide)=>{
    const button=document.createElement('button');
    button.type='button';
    button.textContent=label;
    button.onpointerdown=event=>event.preventDefault();
    button.onclick=()=>{
      const chat=openSide?(sideChat=newQuickChat()):activeQuickChat();
      if (chat) chat.quote=quote;
      if(openSide && view!=='chat') {
        view='chat';
        floatingChatOpen=false;
      }
      selection.removeAllRanges();
      refreshQuickChat(chat?.id,true);
    };
    quoteMenu.append(button);
  };
  add('Добавить в чат',false);
  add('Спросить в боковом чате',true);
  document.body.append(quoteMenu);
  quoteMenu.style.left=Math.max(5,Math.min(rect.left,innerWidth-quoteMenu.offsetWidth-5))+'px';
  quoteMenu.style.top=Math.max(5,rect.top-quoteMenu.offsetHeight-5)+'px';
}
document.addEventListener('pointerup',event=>{
  if (!event.target.closest('.quick-chat-quote-menu')) updateChatQuoteMenu();
});
document.addEventListener('pointerdown',event=>{
  if(event.target.closest('.quick-chat-mentions')) event.preventDefault();
  else if(!event.target.closest('.quick-chat-composer')) {
    main.querySelectorAll('.quick-chat-mentions').forEach(menu=>{menu.hidden=true;});
    main.querySelectorAll('.quick-chat-model[open]').forEach(menu=>{menu.open=false;});
  }
});
document.addEventListener('selectionchange',()=>{
  if (window.getSelection()?.isCollapsed) quoteMenu?.remove();
});
