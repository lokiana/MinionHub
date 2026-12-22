'use strict';

const {resultVersions}=require('./results.cjs');
const References=require('./reference-selection.cjs');

function sourcesFor(office,labels,batch) {
  if (!Array.isArray(labels) || labels.some(s=>typeof s!=='string' || !s.trim())) throw Error('Укажите номера предыдущих карточек.');
  const sources=new Set();
  for (const label of labels) {
    const matches=office.tasks.filter(t=>t.cardId.toLowerCase()===label.trim().toLowerCase());
    if (!matches.length) matches.push(...batch.filter(t=>t.title===label.trim()));
    if (matches.length!==1) throw Error('Не удалось однозначно определить предыдущую карточку «'+label+'».');
    sources.add(matches[0]);
  }
  return sources;
}

function resolveDependencies(office,task,labels,batch=[]) {
  const sources=sourcesFor(office,labels,batch);
  const seen=new Set(), pending=[...sources];
  while (pending.length) {
    const current=pending.pop();
    if (current===task) throw Error('Циклическая зависимость карточки '+task.cardId+'.');
    if (seen.has(current)) continue;
    seen.add(current);
    for (const entry of current.afterReview || []) {
      const next=office.tasks.find(t=>t.id===entry.id);
      if (next) pending.push(next);
    }
  }
  return [...sources].map(({id,cardId})=>({id,cardId}));
}

// Personal acceptance is a property of the link, not of the source card.
function withAcceptance(office,links,required,previous=[],batch=[]) {
  const ids=new Set((required===undefined ? previous.filter(d=>d.requireAcceptance) :
    [...sourcesFor(office,required,batch)]).map(d=>d.id));
  if (required!==undefined && [...ids].some(id=>!links.some(d=>d.id===id)))
    throw Error('Для личной приёмки укажите только карточки из списка зависимостей afterReview.');
  return links.map(({id,cardId})=>({id,cardId,...(ids.has(id) && {requireAcceptance:true})}));
}

function setDependencies(office,task,labels,batch,required) {
  const links=resolveDependencies(office,task,labels,batch);
  task.afterReview=withAcceptance(office,links,required,task.afterReview,batch);
  delete task.reviewInputs;
}

function describe(links) {
  return links.map(d=>d.cardId+(d.requireAcceptance?' (только личная приёмка)':' (после ревью или приёмки)')).join(', ') || 'нет';
}

// Explicit acceptance of this delivery supersedes an interrupted or negative review.
// A column change alone or a decision about an older version does not qualify.
function reviewedVersion(task,requireAcceptance=false) {
  if (!task || !['Awaiting Approval','Done'].includes(task.status) || task.activeAgentId ||
      task.held || task.needsDecision || task.pendingFeedback || task.gitHandoff) return;
  const delivery=task.comments.findLastIndex(c=>c.result);
  if (delivery<0) return;
  const versionId=task.comments[delivery].id;
  if (task.status==='Done' && task.humanDecision?.versionId===versionId) return versionId;
  if (requireAcceptance) return;
  const review=task.comments.slice(delivery+1).findLast(c=>c.source==='review');
  if (review?.outcome==='complete' && !review.manualDecision && !review.checks?.some(c=>c.status!=='passed')) return versionId;
}

function canTransfer(task,file,target) {
  const versionId=reviewedVersion(task,target?.afterReview?.some(d=>d.id===task.id && d.requireAcceptance));
  if (!versionId || !References.permitted(task,target,versionId,file.id)) return false;
  const result=task.comments.find(c=>c.id===versionId)?.result;
  return !!result?.batchId && file.batchId===result.batchId;
}

function readiness(office,task) {
  const waiting=[], waitingForAcceptance=[], reviews=[], inputs=[];
  for (const entry of task.afterReview || []) {
    const source=office.tasks.find(t=>t.id===entry.id);
    const versionId=reviewedVersion(source,entry.requireAcceptance);
    if (versionId) inputs.push({...entry,versionId});
    else {
      const label=source?.cardId || entry.cardId+' (удалена)';
      waiting.push(label);
      (entry.requireAcceptance ? waitingForAcceptance : reviews).push(label);
    }
  }
  const reason=[reviews.length && 'Ожидает ревью или вашей приёмки · '+reviews.join(', '),
    waitingForAcceptance.length && 'Ожидает личной приёмки · '+waitingForAcceptance.join(', ')].filter(Boolean).join('. ');
  return {inputs,waiting,waitingForAcceptance,reason};
}

// Pin the delivery for this run, rework and independent review, even if a newer
// revision of its source is published while the dependent card is running.
function deliveries(office,task) {
  return (task.reviewInputs || []).map(({id,versionId,cardId,tripoBase})=>{
    const source=office.tasks.find(t=>t.id===id);
    const version=source && resultVersions(source).find(v=>v.commentId===versionId);
    if (!version) throw Error('Недоступна проверенная версия '+cardId+'. Проверьте очередь.');
    const selected=References.forTransfer(version,task);
    return {source,version:tripoBase ? {...selected,limited:true,body:undefined,
      files:selected.files.filter(f=>/\.(?:glb|blend|fbx)$/i.test(f.name))} : selected};
  });
}

module.exports={resolveDependencies,withAcceptance,setDependencies,describe,readiness,deliveries,canTransfer,reviewedVersion};
