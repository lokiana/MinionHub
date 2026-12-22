'use strict';

const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const {contextMarker}=require('./store.cjs');
const {resultVersions}=require('./results.cjs');

function isIdle(scheduler,office,task,{requirePause=true}={}) {
  return office.tasks.includes(task) && (!requirePause || task.held || task.status==='Created') &&
    task.status!=='Done' && !task.humanDecision && !task.gitHandoff && !task.pendingFeedback &&
    !task.activeAgentId && !scheduler.adviceBusy(office,task) && !scheduler.moving.has(task) &&
    !scheduler.accepting.has(task) && ![...scheduler.running.values()].some(job=>job.task===task) &&
    !scheduler.activeModelRuns.some(run=>run.taskId===task.id);
}

function assertIdle(scheduler,office,task,{requirePause=true}={}) {
  if (!isIdle(scheduler,office,task,{requirePause})) {
    throw Error(task.cardId+' · Нужна свободная карточка'+(requirePause?' на паузе или в черновиках':'')+' без приёмки и незавершённого сохранения.');
  }
}

function resetCard(task) {
  // A queued discussion from before the pause must not restart the old conversation.
  task.comments=task.comments.map(c=>c.discussionPending?.length ? {...c,discussionPending:[]} : c);
  task.contextResets={};
  task.cardReset=contextMarker(task);
}

function cleanupPlan(office,tasks,scheduler) {
  const sources=new Set(tasks.map(task=>task.id));
  const plan=[];
  for (const task of office.tasks) {
    const selected=sources.has(task.id);
    const outputs=selected ? task.outputs || [] : [];
    const stale=new Set(outputs.map(file=>file.id));
    const pinned=task.reviewInputs?.some(entry=>sources.has(entry.id));
    const inputs=task.attachments || [];
    for (const file of inputs) if (sources.has(file.reviewSource?.id)) stale.add(file.id);
    if (!selected && !pinned && !stale.size) continue;
    assertIdle(scheduler,office,task);
    const versions=resultVersions(task).length;
    if (!selected && versions) throw Error(task.cardId+' использует удаляемую версию. Укажите её в том же запросе на очистку, если нужно удалить и её результаты.');
    // Include annotations of an output, including annotations of annotations.
    let size;
    do {
      size=stale.size;
      for (const file of inputs) if (stale.has(file.markupOf)) stale.add(file.id);
    } while (size!==stale.size);
    plan.push({task,selected,versions,outputs,removed:inputs.filter(file=>stale.has(file.id)),
      reviewInputs:task.reviewInputs?.filter(entry=>!sources.has(entry.id))});
  }
  return plan;
}

function clearedTask(store,entry,agent) {
  const {task,selected,versions,removed,reviewInputs}=entry;
  const ids=new Set(removed.map(f=>f.id));
  // Detect legacy text deliveries even when an unlinked file batch masks them.
  const deliveries=new Set(resultVersions({...task,outputs:[]}).map(v=>v.commentId));
  const comments=task.comments.filter(c=>!c.result && !deliveries.has(c.id) &&
    !(c.author==='Офис' && c.text?.startsWith('Агент проверяет результат:'))).map(c=>{
    if (!c.imageBase && !c.markupIds && !c.attachmentIds) return c;
    const copy={...c};
    delete copy.imageBase;
    for (const key of ['markupIds','attachmentIds']) if (copy[key]) copy[key]=copy[key].filter(id=>!ids.has(id));
    return copy;
  });
  const updated={...task,comments,outputs:[],attachments:(task.attachments||[]).filter(f=>!ids.has(f.id))};
  if (selected) Object.assign(updated,{attempts:0,progress:'',blocked:task.held?'Агенты на паузе.':''});
  if (reviewInputs) updated.reviewInputs=reviewInputs;
  if (selected) for (const key of ['latestBatch','revisionRequest','reviewProgress','needsDecision','reworkPending',
      'requestedReviewerId','manualStart','dutyAlert','codeFiles','clarificationCheck','contextDraft']) delete updated[key];
  store.addInstruction(updated,(selected?'Удалено версий результата — '+versions+'. ':'')+
    (removed.length?'Удалено связанных копий и разметок — '+removed.length+'. ':'')+
    'Сброшены диалоги агентов карточки.',{agent,operation:'clear_results'});
  resetCard(updated);
  return updated;
}

function replaceFields(task,fields) {
  for (const key of Object.keys(task)) if (!Object.hasOwn(fields,key)) delete task[key];
  Object.assign(task,fields);
}

// Keep task identity for open UI sessions. Save the batch once. Until that save
// succeeds every file can be restored by a same-directory rename.
function clearResults(store,office,plan,agent) {
  const changes=plan.map(entry=>({task:entry.task,before:{...entry.task},after:clearedTask(store,entry,agent)}));
  const staged=[];
  try {
    for (const {task,outputs,removed} of plan) {
      const caches=[{id:'worker-context.json'},{id:'codex-threads.json'}];
      for (const [kind,files] of [['output',outputs],['input',removed],['cache',caches]]) for (const record of files) {
        const file=store.ownedCardFile(office.id,task.id,record,kind);
        if (!file) continue;
        const tmp=file+'.removing-'+randomUUID();
        fs.renameSync(file,tmp);
        staged.push({file,tmp});
      }
    }
    for (const {task,after} of changes) replaceFields(task,after);
    store.save();
  } catch (error) {
    for (const {task,before} of changes) replaceFields(task,before);
    for (const {file,tmp} of staged.reverse()) fs.renameSync(tmp,file);
    throw error;
  }
  let remainingFiles=0;
  for (const {tmp} of staged) {
    try { fs.rmSync(tmp,{force:true,maxRetries:3}); }
    catch { remainingFiles++; }
  }
  return {remainingFiles,cards:plan.map(({task,versions,outputs,removed,selected})=>({
    cardId:task.cardId,selected,versions,outputs:outputs.length,removedInputs:removed.length,status:task.status,held:!!task.held
  }))};
}

module.exports={isIdle,assertIdle,resetCard,cleanupPlan,clearResults};
