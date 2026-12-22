'use strict';

const {assertIdle}=require('./card-cleanup.cjs');
const Queue=require('./review-queue.cjs');

function upstream(office,task,source) {
  const seen=new Set([task.id]),pending=[task];
  while(pending.length) {
    for(const edge of pending.pop().afterReview || []) {
      if(edge.id===source.id) return true;
      if(seen.has(edge.id)) continue;
      seen.add(edge.id);
      const parent=office.tasks.find(t=>t.id===edge.id);
      if(parent) pending.push(parent);
    }
  }
  return false;
}

function apply(scheduler,office,source,cardIds) {
  if(!source || source.kind!=='3d' || !office.tasks.includes(source) || !Array.isArray(cardIds) ||
      !cardIds.length || cardIds.length>100 || new Set(cardIds).size!==cardIds.length)
    throw Error('Выберите исходную 3D-карточку и от 1 до 100 разных получателей.');
  const rule='Использовать существующую 3D-модель из '+source.cardId+' и её проверенные доработки. Сначала сверить готовые материалы по цепочке. Не генерировать заново персонажа по 2D-артам и не создавать повторно готовые модели или детали. Для ретопологии, рескина, перетекстурирования и анимации можно использовать Tripo, в том числе передавать туда проверенный GLB или FBX для рига, скиннинга и переноса движений. Если по заданию нужно домоделить отсутствующие элементы, создавать в Tripo только эти элементы. Сохранить совместимость с существующим ригом, материалами и Unity.';
  const changes=new Map();
  for(const id of cardIds) {
    const t=office.tasks.find(t=>t.cardId===id);
    if(!t || t===source || t.kind!=='3d' || t.contextTarget || t.status!=='To Do' || !upstream(office,t,source) ||
        (t.tripoSourceId && t.tripoSourceId!==source.id)) throw Error(id+' · нужна 3D-карточка в очереди после '+source.cardId+'.');
    assertIdle(scheduler,office,t,{requirePause:false});
    const append=value=>value?.includes(rule)?value:[value,rule].filter(Boolean).join('\n\n');
    const description=append(t.description),agentContext=append(t.agentContext);
    if(description.length>12000 || agentContext.length>12000) throw Error(id+' · недостаточно места для правила.');
    if(description!==t.description || agentContext!==t.agentContext || !t.tripoSourceId)
      changes.set(t,{description,agentContext,tripoSourceId:source.id});
  }
  if(changes.size) scheduler.store.updateMessageBatch([...changes.keys()],()=>{
    for(const [t,fields] of changes) {
      Object.assign(t,fields);
      scheduler.store.addComment(t,'Офис','В задание и контекст добавлено правило работы с моделью '+source.cardId+'.');
    }
  });
  return changes.size;
}

// Pin the approved ancestor alongside the run's ordinary inputs. Never change
// scheduling edges or use unreviewed output, even for an indirect dependency.
function inputs(office,task,inputs) {
  const source=office.tasks.find(t=>t.id===task.tripoSourceId);
  if(!source || !upstream(office,task,source)) throw Error('Нет исходной карточки Tripo в цепочке зависимостей.');
  const pinned=inputs.find(d=>d.id===source.id);
  if(pinned) return inputs;
  const versionId=Queue.reviewedVersion(source);
  if(!versionId) throw Error('Ожидается проверенная модель '+source.cardId+'.');
  return [...inputs,{id:source.id,cardId:source.cardId,versionId,tripoBase:true}];
}

function base(office,task) {
  const origin=Queue.deliveries(office,task).find(d=>d.source.id===task.tripoSourceId);
  if(!origin) throw Error('Нет проверенной исходной версии Tripo.');
  const {source,version}=origin;
  const models=source.comments.find(c=>c.id===version.id)?.result?.tripoModels;
  const files=version.files.filter(f=>models?.some(m=>m.sha256===f.sha256 && m.glb===f.relativePath));
  if(!files.length || !files.every(f=>task.attachments.some(a=>a.reviewSource?.fileId===f.id &&
      a.reviewSource.id===source.id && a.reviewSource.versionId===version.id && a.sha256===f.sha256)))
    throw Error('Нет доступного проверенного GLB из '+source.cardId+'. Повторная генерация запрещена.');
  return {cardId:source.cardId,versionId:version.id,models:files.map(f=>({glb:f.relativePath,sha256:f.sha256}))};
}

module.exports={apply,inputs,base};
