'use strict';

const {resultVersions}=require('./results.cjs');

function resolveDependencies(office,task,labels,batch=[]) {
  if (!Array.isArray(labels) || labels.some(s=>typeof s!=='string' || !s.trim())) throw Error('Укажите номера предыдущих карточек.');
  const sources=new Set();
  for (const label of labels) {
    const matches=office.tasks.filter(t=>t.cardId.toLowerCase()===label.trim().toLowerCase());
    if (!matches.length) matches.push(...batch.filter(t=>t.title===label.trim()));
    if (matches.length!==1) throw Error('Не удалось однозначно определить предыдущую карточку «'+label+'».');
    sources.add(matches[0]);
  }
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

function setDependencies(office,task,labels,batch) {
  task.afterReview=resolveDependencies(office,task,labels,batch);
  delete task.reviewInputs;
}

// Explicit acceptance of this delivery supersedes an interrupted or negative review.
// A column change alone or a decision about an older version does not qualify.
function reviewedVersion(task) {
  if (!task || !['Awaiting Approval','Done'].includes(task.status) || task.activeAgentId ||
      task.held || task.needsDecision || task.pendingFeedback || task.gitHandoff) return;
  const delivery=task.comments.findLastIndex(c=>c.result);
  if (delivery<0) return;
  const versionId=task.comments[delivery].id;
  if (task.status==='Done' && task.humanDecision?.versionId===versionId) return versionId;
  const review=task.comments.slice(delivery+1).findLast(c=>c.source==='review');
  if (review?.outcome==='complete' && !review.manualDecision && !review.checks?.some(c=>c.status!=='passed')) return versionId;
}

function canTransfer(task,file) {
  const versionId=reviewedVersion(task);
  if (!versionId) return false;
  const result=task.comments.find(c=>c.id===versionId)?.result;
  return !!result?.batchId && file.batchId===result.batchId;
}

function readiness(office,task) {
  const waiting=[], inputs=[];
  for (const entry of task.afterReview || []) {
    const source=office.tasks.find(t=>t.id===entry.id);
    const versionId=reviewedVersion(source);
    if (versionId) inputs.push({...entry,versionId});
    else waiting.push(source?.cardId || entry.cardId+' (удалена)');
  }
  return {inputs,waiting,reason:waiting.length?'Ожидает ревью или вашей приёмки · '+waiting.join(', '):''};
}

// Pin the delivery for this run, rework and independent review, even if a newer
// revision of its source is published while the dependent card is running.
function deliveries(office,task) {
  return (task.reviewInputs || []).map(({id,versionId,cardId})=>{
    const source=office.tasks.find(t=>t.id===id);
    const version=source && resultVersions(source).find(v=>v.commentId===versionId);
    if (!version) throw Error('Недоступна проверенная версия '+cardId+'. Проверьте очередь.');
    return {source,version};
  });
}

module.exports={resolveDependencies,setDependencies,readiness,deliveries,canTransfer};
