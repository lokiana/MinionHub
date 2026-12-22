'use strict';

const TripoGalleryUI=(()=>{
  const names={
    generation:'Генерация',tripo_text_to_model:'По описанию',tripo_image_to_model:'По изображению',
    tripo_multiview_to_model:'По ракурсам',tripo_export_model:'Экспорт',tripo_texture_model:'Текстурирование',
    tripo_texture_upscale:'Увеличение текстур',tripo_generate_pbr:'Материалы PBR',tripo_uv_unwrap:'UV-развёртка',
    tripo_smart_low_poly_model:'Оптимизация сетки',tripo_segment_model:'Разделение модели',
    tripo_import_model:'Импорт модели',tripo_remesh_model:'Ретопология',tripo_retarget_model:'Перенос анимации',
    tripo_text_to_motion:'Создание движения',tripo_complete_model:'Достройка модели',tripo_rig_model:'Риг'
  };
  const labels={success:'Готово',running:'В работе',queued:'В очереди',failed:'Ошибка',pending:'Ожидание',
    expired:'Срок истёк',cancelled:'Отменено',banned:'Отклонено',unknown:'Нет статуса'};
  const credits=n=>n.toLocaleString('ru-RU',{maximumFractionDigits:2})+' кр.';
  const source=item=>item.mode==='studio'?'Studio MCP':'API';
  const date=value=>new Date(value).toLocaleString('ru-RU',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
  const success=step=>step.status==='success';
  const output=item=>item.steps.findLast(success);
  let current='',history=false,query='',provider='all',observer;
  const thumbnails=new Map();
  let fallback=Promise.resolve();
  function preview(project,id,model) {
    return invoke('tripo.thumbnail',{officeId:project,id}).catch(()=>{
      // Render at most one large GLB at a time when no provider image exists.
      fallback=fallback.then(async()=>{
        if(officeId!==project || view!=='tripo') return null;
        const bytes=await invoke('tripo.preview',{officeId:project,id:model});
        return TaskModelViewer.thumbnail(bytes);
      }).catch(()=>null);
      return fallback;
    });
  }
  function total(steps) {
    const known=steps.filter(s=>s.cost!=null);
    if (!known.length) return 'Расход неизвестен';
    return (known.length<steps.length?'Учтено ':'')+credits(known.reduce((sum,s)=>sum+s.cost,0))+
      (known.some(s=>s.manual)?' · вручную':'');
  }
  function title(item) {
    return `<div class="tg-name">${item.taskId?button(item.cardId,'task','','small',{id:item.taskId}):esc(item.cardId)}
      <span>${source(item)}</span></div><h3 title="${esc(item.title)}">${esc(item.title)}</h3>`;
  }
  function downloads(step) {
    return `<div class="tg-downloads">${['glb','fbx'].map(format=>`<button type="button" class="btn small"
      title="${format==='glb'?'Скачать оригинал Tripo':'Экспортировать исходный GLB локально через Blender'}"
      ${attrs({action:'gallery-download',id:step.id,format})}>${icon('download')}${format.toUpperCase()}</button>`).join('')}</div>`;
  }
  function picture(item) {
    const step=output(item);
    const badge=`<span class="tg-status ${success(item)?'ready':''}">${esc(labels[item.status]||'Нет статуса')}</span>`;
    return `<button type="button" class="tg-picture" ${attrs({action:'gallery-preview',id:step?.id||'',title:item.cardId})}
      aria-label="Открыть 3D-модель ${esc(item.cardId)}" ${step?'':'disabled'}>
      ${icon('cube')}${step?`<img hidden alt="" data-tripo-image="${item.id}"><span class="tg-expand">${icon('expand')} 3D</span>`:''}${badge}</button>`;
  }
  function card(item) {
    const step=output(item);
    return `${picture(item)}<div class="tg-caption">${title(item)}
      <div class="tg-meta">${date(item.created)} · ${esc(names[item.name] || 'Обработка')}</div>
      <footer><span>${total(item.steps)}</span>${step?downloads(step):button('Проверить','gallery-refresh','reload','small',{id:item.id})}</footer>
      ${success(item) && item.taskId ? button('Продолжить в карточках','gallery-reuse','','small',{id:item.taskId}):''}
      </div>`;
  }
  function operation(step) {
    const cost=step.cost!==null && !step.manual ? `<strong>${credits(step.cost)}</strong>` :
      `<div class="tg-cost"><input type="text" inputmode="decimal" aria-label="Расход в кредитах по истории Tripo" placeholder="Кредиты"
        value="${esc(step.cost ?? '')}" maxlength="12">${iconButton('Сохранить расход вручную','gallery-cost','check','icon-btn',{id:step.id})}</div>`;
    return `<li><div><strong>${esc(names[step.name] || 'Обработка')}</strong>
      <small>${date(step.created)}${step.version?' · '+esc(step.version):''}</small></div>
      <span>${esc(labels[step.status]||'Нет статуса')}</span>${cost}
      <div class="tg-step-actions">${success(step) && step.name==='tripo_export_model'?downloads(step):''}
      ${iconButton('Запросить статус без повторной генерации','gallery-refresh','reload','icon-btn',{id:step.id})}</div></li>`;
  }
  function timeline(item) {
    const step=output(item);
    return `${picture(item)}<div class="tg-caption">${title(item)}
      <ol>${item.steps.map(operation).join('')}</ol>
      <footer><span>${total(item.steps)}</span>${step && step.name!=='tripo_export_model'?downloads(step):''}</footer></div>`;
  }
  function renderGallery(o) {
    if(current!==o.id) {current=o.id; history=false; query=''; provider='all';}
    const items=o.tripo?.gallery || [];
    const amounts=['studio','api'].flatMap(mode=>{
      const steps=items.filter(i=>i.mode===mode).flatMap(i=>i.steps);
      return steps.length?[`<span>${source({mode})} · ${total(steps)}</span>`]:[];
    });
    return `<section class="project-workspace tg-page"><div class="tg-header"><div>
       <h1>Галерея Tripo</h1><div class="tg-totals">${amounts.join('')}</div></div>
       ${button('API Usage','gallery-settings','settings','small')}</div>
       ${!items.length?`<div class="tg-empty">${icon('cube')}<h2>Пока нет моделей</h2>
       <p>Здесь появятся модели из 3D-карточек этого проекта, их превью и история операций Tripo.</p></div>`:
       `<div class="tg-tools"><nav aria-label="Представление галереи">${['Модели','История'].map((label,i)=>`<button type="button"
         data-action="gallery-view" data-id="${i}" aria-pressed="${history===!!i}">${icon(i?'history':'cube')}${label}</button>`).join('')}</nav>
         <label>${icon('search')}<input type="search" data-tg-filter placeholder="Номер или название карточки" aria-label="Поиск по карточкам" value="${esc(query)}"></label>
         <select aria-label="Подключение Tripo" data-tg-provider>${[['all','Все подключения'],['studio','Studio MCP'],['api','API']].map(([value,label])=>
           `<option value="${value}" ${value===provider?'selected':''}>${label}</option>`).join('')}</select></div>
       <p class="tg-note">${history?'Если Tripo не передал сумму, укажите списание из Membership → Usage History. Пустое поле означает неизвестную стоимость.':
         'GLB — оригинал Tripo. FBX создаётся из него локально в Blender. Скачивание не запускает генерацию.'}</p>
       <div class="tg-list ${history?'tg-history':''}">${items.map(item=>`<article data-source="${item.mode}"
         data-tg-match="${esc((item.cardId+' '+item.title).toLowerCase())}">${history?timeline(item):card(item)}</article>`).join('')}</div>
       <p class="tg-empty" data-tg-empty hidden>По вашему запросу моделей нет.</p>`}</section>`;
  }
  function filter() {
    let count=0;
    for(const node of $$('.tg-list article',main)) {
      node.hidden=(provider!=='all' && node.dataset.source!==provider) || !node.dataset.tgMatch.includes(query.trim().toLowerCase());
      if(!node.hidden) count++;
    }
    const empty=$('[data-tg-empty]',main);
    if(empty) empty.hidden=!!count;
  }
  function mount() {
    observer?.disconnect();
    if(!$('.tg-page',main)) { thumbnails.clear(); return; }
    filter();
    observer=new IntersectionObserver(entries=>{
      for(const entry of entries) if(entry.isIntersecting) {
        const img=entry.target.querySelector('img');
        observer.unobserve(entry.target);
        const id=img.dataset.tripoImage;
        if(!thumbnails.has(id)) {
          if(thumbnails.size>=36) thumbnails.delete(thumbnails.keys().next().value);
          thumbnails.set(id,preview(officeId,id,img.parentElement.dataset.id));
        }
        thumbnails.get(id).then(url=>{
          if(!img.isConnected) return;
          if(url) { img.src=url; img.hidden=false; }
          else { thumbnails.delete(id); img.parentElement.title='Превью недоступно. Нажмите для просмотра модели в 3D.'; }
        });
      }
    },{rootMargin:'120px'});
    for(const img of $$('[data-tripo-image]',main)) observer.observe(img.parentElement);
  }
  async function act(node) {
    const {action,id,format,title}=node.dataset;
    const payload={officeId,id};
    if(action==='gallery-reuse') { showDialog({type:'tripo-reuse',id}); return; }
    if(action==='gallery-settings') {
      settingsReturnView=view; settingsSection='api'; view='settings'; render(); return;
    }
    if(action==='gallery-view') { history=id==='1'; render(); return; }
    node.disabled=true;
    try {
      if(action==='gallery-preview') {
        const bytes=await invoke('tripo.preview',payload);
        if(officeId!==payload.officeId || view!=='tripo' || modelViewer.open || dialog.open) return;
        $('#model-title').textContent=title+' · Tripo GLB';
        modelViewer.dataset.gallery=officeId;
        modelViewer.showModal();
        return await TaskModelViewer.mount($('#model-full'),bytes,'Tripo.glb');
      }
      if(action==='gallery-download') {
        if(await invoke('tripo.download',{...payload,format})) message('Модель сохранена · '+format.toUpperCase());
        return;
      }
      if(action==='gallery-refresh') {
        await invoke('tripo.status',payload);
        thumbnails.delete(id);
        await refresh();
        mount();
        message('Статус Tripo обновлён');
      }
      if(action==='gallery-cost') {
        const value=$('input',node.closest('.tg-cost')).value.trim().replace(',','.');
        if(value && !/^\d+(?:\.\d{1,2})?$/.test(value)) throw Error('Укажите расход в кредитах, например 12,5.');
        await invoke('tripo.cost',{...payload,cost:value?Number(value):null});
        await refresh();
        message(value?'Расход сохранён':'Ручная сумма удалена');
      }
    } finally {node.disabled=false;}
  }
  document.addEventListener('input',e=>{
    if(e.target.matches('[data-tg-filter]')) {query=e.target.value;filter();}
    if(e.target.matches('[data-tg-provider]')) {provider=e.target.value;filter();}
  });
  return {render:renderGallery,mount,act};
})();
