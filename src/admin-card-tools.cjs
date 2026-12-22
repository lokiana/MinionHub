'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {AWAITING_APPROVAL,required,checkDraftWorkspace,releaseDraftWorkspace}=require('./store.cjs');
const {resultVersions}=require('./results.cjs');
const {readCard,cardTools}=require('./card-context.cjs');
const ProjectGit=require('./project-git.cjs');
const Requirements=require('./ui/task-requirements.js');

const REVIEW='Review / Testing';
const string={type:'string'};
const sections=cardTools.find(tool=>tool.name==='office_read_card').inputSchema.properties;
const readTool={
  name:'office_read_card',
  description:'Read current card, files, result, blockers, pendingPermissions, dutyAdmin settings and recent decisions, participants, assignments and available agents. Read overview before managing. Page through discussion, runs, advice, attachments or versions. Use agent for the active input or saved worker context, git for local card status or delivered file diffs. Use gitOperation delivery to check a reviewed commit against the branch before acceptance or rework.',
  inputSchema:{type:'object',additionalProperties:false,required:['cardId'],properties:{
    ...sections,section:{type:'string',enum:[...sections.section.enum,'agent','git']},
    gitOperation:{type:'string',enum:['status','diff','staged','history','delivery']}
  }}
};
const {stages}=require('./card-control.cjs');
const ReviewQueue=require('./review-queue.cjs');
const Cleanup=require('./card-cleanup.cjs');
const {sinceReset}=require('./card-sessions.cjs');
const requireAcceptance={type:'array',items:string,description:'Subset of afterReview requiring personal acceptance of the latest delivery. Omit to keep existing rules. [] explicitly clears personal requirements.'};
const replanTool={
  name:'office_replan_cards',
  description:'Atomically replan idle drafts or To Do cards, or lift manual pauses on To Do cards. Read every target overview first. The user may identify a group by topic, title or range without listing IDs. Use exact IDs from the project. Omit afterReview to keep dependencies. To replace them provide the complete new list including unchanged prerequisites. Can remove obsolete unfinished predecessors. Set resume=true only on explicit request to lift the pause. It keeps all prerequisites and may start ready work. Otherwise holds remain and newly unblocked work pauses.',
  inputSchema:{type:'object',additionalProperties:false,required:['cards'],properties:{
    cards:{type:'array',minItems:1,items:{type:'object',additionalProperties:false,required:['cardId'],
      properties:{cardId:string,afterReview:{type:'array',items:string},requireAcceptance,resume:{type:'boolean'}}}}
  }}
};
const clearTool={
  name:'office_clear_results',
  description:'Only on explicit request to delete previous generations or results. Read every card overview first. Submit all requested card IDs together. Requires local confirmation. Permanently clears all result versions, output files, their annotations and obsolete automatic copies, resets all agent conversations. Keeps manual inputs, assignments, agentContext, status, pause and Git files. Never starts agents.',
  inputSchema:{type:'object',additionalProperties:false,required:['cardIds'],properties:{
    cardIds:{type:'array',minItems:1,items:string}
  }}
};
const actions=['set_references','detach_inputs','edit','merge_branch','set_branch','reset_card_context','reset_context','reset_workspace','schedule','move','pause','steer','revise','restart','review','escalate','answer','retry_git','accept'];
const manageTool={
  name:'office_manage_card',
  description:'Apply one requested intervention immediately after reading the card overview. set_references saves the complete list of output fileIds for onward transfer from the latest versionId, preserving originals and acceptance. detach_inputs removes specific input fileIds from an idle card and prevents reattachment from those same dependency deliveries. Both require explicit user instructions. Neither starts agents. edit replaces only supplied title, description, criteria or agentContext in place. agentContext is the editable card brief for all agents, use an empty string to remove it. reset_card_context starts fresh conversations for all agents on a held card or idle draft, optionally replacing agentContext, retaining files and versions. Provide the full updated value of each changed field. Use criteria=[] to clear custom criteria. Use edit directly for an idle To Do card, including a card waiting for dependencies. It preserves queue position, dependencies and acceptance gates without pausing or starting work. For a held card in any column it keeps the pause and status. For a live worker or reviewer it also delivers the new assignment immediately, without a restart. reset_context needs agentId from contextAgents and an explicit request to forget that agent’s conversation on an idle card. It keeps all files. merge_branch synchronizes the idle card worktree with its assigned branch and resolves text conflicts only on direct user request. No commit, push or dispatch. set_branch sets gitBranch on an idle undelivered card in any column before its own branch or worktree has been created. It does not run Git writes, queue or resume the card. reset_workspace discards only the managed Git worktree and worker context of an idle draft without results, keeping inputs, dependencies and pause. Only on explicit user request to discard working files. For in-place dependency edits use office_replan_cards. schedule puts a draft or queued card in To Do after each afterReview card passes review or its current delivery is accepted by the user. It can resume a held queue entry when explicitly requested. Use [] for immediate dispatch. move transfers any card from any column to status, with optional assignedAgentId for work or reviewerId for review. Set hold=true to prevent dispatch. Done accepts the latest saved delivery and commits it to its Git branch. pause stops work in place. steer sends instruction to the active worker/reviewer. revise queues a correction or resumes a failed card. restart interrupts a stuck run and queues a correction. revise/restart may also replace title, description, criteria or assignedAgentId. review rechecks the current delivery, optionally with reviewerId. escalate hands a disputed result to the user for a manual decision. answer needs the current questionId. retry_git retries a failed reviewed commit. accept requires explicit user acceptance of this card.',
  inputSchema:{type:'object',additionalProperties:false,required:['cardId','operation'],properties:{
    versionId:string,fileIds:{type:'array',items:string,minItems:1},afterReview:{type:'array',items:string},requireAcceptance,cardId:string,operation:{type:'string',enum:actions},status:{type:'string',enum:stages},hold:{type:'boolean'},instruction:{type:'string',description:'Omit for edit and reset_context. Specific guidance or answer for other actions, optional for move, pause, retry_git and accept.'},
    questionId:string,agentId:{type:'string',description:'Only for reset_context. Exact ID from contextAgents.'},assignedAgentId:string,reviewerId:string,gitBranch:string,agentContext:string,title:string,description:string,criteria:{type:'array',items:string}
  }}
};

function requestedResume(latest,task) {
  const text=latest.trim().toLowerCase().replace(/\s+/gu,' ');
  if (/[?]|(?:^|[\s,])(?:не (?:надо |нужно )?(?:сним|сн[ия]т|убир|убер|разблок|возобнов|продолж|запуск|запуст)|нельзя |don't |do not |never |когда |пока |если )/u.test(text)) return false;
  const command=text.match(/(?:^|[\s,])(?:возобнови(?:те)?|продолжи(?:те)?|запусти(?:те)?|разблокируй(?:те)?|(?:сними(?:те)?|убери(?:те)?) (?:с (?:ручной )?паузы|(?:ручн(?:ую|ые) )?(?:пауз[уы]|блокировк[уи]))|resume|unpause|unblock|lift (?:the )?(?:manual )?holds?)(?=$|[\s,.!:])/u);
  if (!command || /(?:^| )после /u.test(text.slice(command.index).split(/[,.;!]/u)[0])) return false;
  // Topic-based selection is resolved by the Admin against inspected overviews.
  // If explicit project numbers are present, respect the list and abbreviated ranges.
  const parts=task.cardId.toLowerCase().match(/^(.+)-(\d+)$/u);
  if (!parts) return false;
  const prefix=RegExp.escape(parts[1])+'-';
  const range=String.raw`\d+(?:\s*[-–—]\s*(?:${prefix})?\d+)?`;
  const lists=text.matchAll(new RegExp(String.raw`(?<![\p{L}\p{N}_-])${prefix}${range}(?:(?:\s*,\s*|\s+(?:и|and)\s+)(?:${prefix})?${range})*`,'gu'));
  let numbered=false, included=false;
  for (const match of lists) {
    const list=match[0];
    const excluded=/(?:кроме|исключая|за исключением|except|excluding) (?:карточ(?:ек|ки) )?$/u.test(text.slice(0,match.index));
    if (!excluded) numbered=true;
    for (const [,start,end] of list.replaceAll(parts[1]+'-','').matchAll(/(\d+)(?:\s*[-–—]\s*(\d+))?/gu))
      if (+parts[2]>=+start && +parts[2]<=+(end || start)) {
        if (excluded) return false;
        included=true;
      }
  }
  return !numbered || included;
}

function dependencyInfo(task,gate) {
  return {afterReview:(task.afterReview || []).map(d=>d.cardId),
    requireAcceptance:(task.afterReview || []).filter(d=>d.requireAcceptance).map(d=>d.cardId),
    waitingForReview:gate.waiting,waitingForAcceptance:gate.waitingForAcceptance};
}

function currentQuestion(task) {
  return task.comments.find(c=>c.id===task.clarification?.commentId)?.questions?.find(q=>!q.answerId);
}

function contextAgents(office,task) {
  const ids=new Set([task.assignedAgentId,task.workerId,task.reviewerId,task.activeAgentId,
    ...(task.modelRuns||[]).map(run=>run.agentId),...(task.advice||[]).map(item=>item.agentId),
    ...task.comments.map(c=>c.agentId)]);
  return office.agents.filter(a=>ids.has(a.id)).map(({id,name,role})=>({id,name,role}));
}

function liveAssignment(task,job) {
  return !!job?.steer && !!job.activeRun && !!job.assignmentFor && job.agent.id===task.activeAgentId &&
    !job.controller.signal.aborted && !job.editingAssignment && !task.held;
}

// Progress events and read receipts may arrive while the admin is considering a card.
function snapshot(task, job) {
  const {progress,modelRuns,advice,comments,...fields}=task;
  return createHash('sha256').update(JSON.stringify([fields,comments.length,comments.at(-1)?.id,
    currentQuestion(task)?.id,job?.activeRun?.id])).digest('hex');
}

function edits(office,task,args) {
  const changes={};
  if (args.agentContext!==undefined) {
    if (typeof args.agentContext!=='string' || args.agentContext.length>12000)
      throw Error('Укажите контекст карточки длиной до 12 000 символов.');
    changes.agentContext=args.agentContext.trim();
  }
  if (args.title!==undefined) changes.title=required(args.title,'Название');
  if (args.description!==undefined) changes.description=required(args.description,'Описание');
  if (args.criteria!==undefined) {
    if (!Array.isArray(args.criteria) || args.criteria.some(item=>typeof item!=='string')) throw new Error('Укажите список критериев.');
    changes.criteria=[...new Set(args.criteria.flatMap(Requirements.criterionLines))].join('\n');
  }
  if (changes.title?.length>180 || changes.description?.length>12000 || changes.criteria?.length>4000) {
    throw new Error('Правки превышают допустимую длину полей карточки.');
  }
  if (args.assignedAgentId!==undefined) {
    const agent=office.agents.find(a=>a.id===args.assignedAgentId);
    if (!Requirements.canAssign(agent) || !Requirements.assignedKinds(agent).includes(task.contextTarget?'context':task.kind)) {
      throw new Error('Выберите доступного исполнителя этого типа задач в текущем офисе.');
    }
    changes.assignedAgentId=agent.id;
  }
  return changes;
}

function acceptanceRequest(latest,agent,cardId) {
  let command=latest.toLowerCase().trim().replace(/\s+/gu,' ').replace(/[.!]+$/u,'');
  const mention='@'+agent.name.toLowerCase();
  if (command.startsWith(mention)) command=command.slice(mention.length).replace(/^[,:!\s]+/u,'');
  const request=command.match(/^(?:прими(?:те)?|принимаю|accept|approve) (?:(?:результат карточки|результат|карточку|задачу|card) )?(.+)$/u);
  const target=cardId.toLowerCase();
  if (request?.[1]===target || request?.[1]===target+' и обнови ветку') return {updateOpenBranch:true};
  const move=command.replace(/[«»"“”]/g,'').match(/^(?:перенеси(?:те)?|перемести(?:те)?|переведи(?:те)?|поставь(?:те)?|отправь(?:те)?|move) (?:карточку |задачу |card )?(.+?) (?:в |to )(?:колонку |столбец )?(?:готово|done)$/u);
  const from=move?.[1].replace(/ из (?:черновиков|очереди|ревью|проверки|уточнения|работы|created|to do|in progress|review \/ testing|awaiting approval|clarification)$/u,'');
  if (move?.[1]===target || from===target) return {updateOpenBranch:true};
  throw new Error('Для приёмки нужна прямая команда «Прими '+cardId+'» или «Перенеси '+cardId+' в Готово» в последнем сообщении.');
}

function adminCardTools({store,officeId,scheduler,adminId,latest,signal,confirmGit,confirmCleanup}) {
  const viewed=new Map();
  const bound=store.project(officeId);
  function check(office) {
    signal?.throwIfAborted();
    const agent=office.agents.find(a=>a.id===adminId && a.enabled!==false && a.role==='admin');
    if (!agent || scheduler.deleting.has(officeId) || scheduler.stopping || store.office(officeId)!==office ||
        store.project(officeId)!==bound) throw new Error('Проект или профиль Админа больше недоступен.');
    return agent;
  }

  function summary(task,office) {
    const {blocked,needsDecision,gitHandoff,activeAgentId,assignedAgentId,workerId,reviewerId}=task;
    const job=scheduler.running.get(office.id+'/'+task.id);
    const activeAgent=job?.activeRun?.name;
    const awaitingPermission=[...scheduler.pending.values()].some(p=>p.officeId===officeId && p.taskId===task.id);
    return {awaitingPermission,held:!!task.held,reviewProgress:task.reviewProgress,blocked,needsDecision,gitHandoff,assignedAgentId,workerId,reviewerId,progress:task.progress,
      activePhase:job?.phase || job?.activeRun?.phase,activeAgentId:job?.activeRun?.agentId,activeAgent,
      reservedAgentId:activeAgent ? undefined : activeAgentId};
  }

  async function read(office,task,args,base) {
    check(office);
    const job=scheduler.running.get(officeId+'/'+task.id);
    const version=resultVersions(task).at(-1);
    const delivery=task.comments.find(c=>c.id===version?.id)?.result;
    if (args.section==='agent') {
      const worker=office.agents.find(a=>a.id===task.workerId);
      const context=job?.cardContext || (worker && scheduler.workerContext(office,task,worker)?.cardContext);
      const text=JSON.stringify(context||null);
      const start=Number.isSafeInteger(args.offset) && args.offset>=0 ? args.offset : 0;
      return JSON.stringify({source:job?.cardContext?'active':context?'lastWorker':'unavailable',
        text:text.slice(start,start+24000),nextOffset:start+24000<text.length?start+24000:null});
    }
    if (args.section==='git') {
      const operation=args.gitOperation||'status';
      const folder=await scheduler.taskWorkspace(office,task);
      check(office);
      if (operation==='delivery') {
        if (!delivery?.gitCommit || !delivery.gitFiles?.length || delivery.gitBranch!==task.gitBranch ||
            delivery.gitProject!==scheduler.projectKey(office,task,true)) throw Error('Нет проверенного коммита этой карточки в текущем проекте.');
        const tip=await ProjectGit.branchTip(bound,task.gitBranch,signal);
        const published=await ProjectGit.acceptedCommit(bound,version.id,tip);
        if (published) return JSON.stringify({branch:task.gitBranch,published});
        const plan=await ProjectGit.reviewedChanges(folder,tip,scheduler.reviewedDelivery(office,task,version,delivery));
        check(office);
        return JSON.stringify({branch:task.gitBranch,versionId:version.id,tip,head:plan.head,
          changes:plan.files.slice(0,100),conflicts:plan.conflicts.slice(0,100),conflictCount:plan.conflicts.length});
      }
      const paths=(delivery?.gitFiles?.map(entry=>entry.file)||task.codeFiles||[]).map(file=>':(literal)'+file);
      if (!paths.length && !['status','history'].includes(operation)) throw new Error('Нет списка сданных файлов для сравнения.');
      const output=await ProjectGit.read(folder,operation,operation==='status'?[]:paths,signal);
      return JSON.stringify({branch:task.gitBranch,scope:'card worktree',operation,output});
    }
    if (args.section && args.section!=='overview') return readCard(task,args);
    // During preparation the scheduler owns the checkout. Use its snapshot once ready.
    const projectModels=job ? job.cardContext?.projectModels : await scheduler.modelsForCard(office,task,check(office),signal);
    check(office);
    viewed.set(task,snapshot(task,job));
    const {enabled,adminId:assigned,actions}=scheduler.duty.config(office);
    const pendingPermissions=scheduler.approvals.filter(p=>p.officeId===officeId && p.taskId===task.id)
      .map(({permission,detail})=>({...permission,...(permission.kind==='unity' && {detail})}));
    const capacity=scheduler.agentCapacity(office);
    const agents=office.agents.map(({id,name,role,tags,enabled,writable,autoRework})=>({
      id,name,role,tags,enabled,writable,autoRework,...capacity.get(id)
    }));
    const participants=scheduler.participants.filter(row=>row.officeId===officeId && row.taskId===task.id && row.status==='running' && !row.endedAt)
      .map(({name,agentId,kind,model,action,activity,updatedAt})=>({name,agentId,kind,model,action,activity,updatedAt}));
    return JSON.stringify({...base,...JSON.parse(readCard(task,{})),...summary(task,office),agents,participants,
      gitBranch:task.gitBranch,hasWorkspace:!!(task.managedWorktreeId || task.worktreeBranch || task.branchWorkspace),attempts:task.attempts,canSteer:!!job?.steer,
      canEditInPlace:canEditInPlace(office,task,job),
      contextAgents:contextAgents(office,task),adviceBusy:scheduler.adviceBusy(office,task),
      ...dependencyInfo(task,ReviewQueue.readiness(office,task)),
      projectModels,unityStatus:job?.unityStatus,pendingPermissions,dutyAdmin:{enabled,active:!!scheduler.duty.active(office),adminId:assigned,actions,
        decisions:office.dutyLog?.filter(row=>row.taskId===task.id).slice(-5)||[]},
      paused:office.paused,pauseReason:office.pauseReason,question:currentQuestion(task),
      revision:task.comments.find(c=>c.id===(task.pendingFeedback||task.revisionRequest))?.text,
      latestReview:sinceReset(task).findLast(c=>c.source==='review')?.text,requestedReviewerId:task.requestedReviewerId,
      referenceFileIds:version?.referenceFileIds,
      versionId:version?.id,acceptedVersionId:task.status==='Done' ? task.humanDecision?.versionId : undefined,gitCommit:task.humanDecision?.gitCommit || delivery?.gitCommit,gitFiles:delivery?.gitFiles?.slice(0,100).map(({file,mixed})=>({file,mixed})),
      relatedCards:office.tasks.filter(t=>task.relatedIds?.includes(t.id)).map(t=>t.cardId),contextTarget:task.contextTarget});
  }

  async function resetWorkspace(office,task,agent) {
    const branch=task.gitBranch, managedId=task.managedWorktreeId;
    const validate=()=>{
      check(office);
      checkDraftWorkspace(task);
      if (!managedId || !branch || (task.branchWorkspace!==branch && task.worktreeBranch!==branch) ||
          store.state.offices.some(o=>o.tasks.some(t=>t!==task && t.managedWorktreeId===managedId))) {
        throw Error('Нет отдельной рабочей папки этой карточки.');
      }
      if (!office.tasks.includes(task) || scheduler.running.has(officeId+'/'+task.id) ||
          scheduler.accepting.has(task) || scheduler.moving.has(task) ||
          scheduler.activeModelRuns.some(run=>run.taskId===task.id) || viewed.get(task)!==snapshot(task)) {
        throw Error('Карточка занята или изменилась. Прочитайте её заново.');
      }
    };
    validate();
    const command=latest.trim().toLowerCase().replace(/[.!]+$/u,'').replace(/\s+/gu,' ');
    const direct=['очисти рабочую папку ','удали рабочую папку ','очисти рабочие файлы ','discard workspace ']
      .some(prefix=>command===prefix+task.cardId.toLowerCase());
    if ((!direct || agent.approvalMode==='ask') && !await confirmGit?.('Удалить изолированную рабочую папку '+task.cardId+' ('+branch+') со всеми незакоммиченными файлами и сбросить контекст исполнителя? Отменить удаление нельзя. Основная папка, ветки и вложения сохранятся.')) {
      throw Error('Очистка не подтверждена. Прямая команда — «Очисти рабочую папку '+task.cardId+'».');
    }
    validate();
    await ProjectGit.mutate(bound,async()=>{
      await ProjectGit.discardCardWorktree({root:store.materialProject(officeId),localRoot:store.localRoot,
        officeId,taskId:task.id,branch,managedId,signal,validate:()=>{
          validate();
          // Persist the unbound draft before deleting files. A failed save must leave Git intact.
          store.saveFields(task,releaseDraftWorkspace(task));
        }});
      const dir=store.workDir(officeId,task.id);
      for (const name of ['git-draft.json','worker-context.json']) fs.rmSync(path.join(dir,name),{force:true});
      store.updateTaskMessages(task,()=>store.addInstruction(task,'Удалена рабочая папка карточки для ветки '+branch+'.',
        {agent,operation:'reset_workspace'}));
    });
    viewed.delete(task);
    scheduler.onChange();
    return JSON.stringify({operation:'reset_workspace',cardId:task.cardId,status:task.status,held:!!task.held,gitBranch:branch,hasWorkspace:false});
  }

  function canEditInPlace(office,task,job) {
    if (job) return liveAssignment(task,job);
    if (task.activeAgentId) return false;
    return !!task.held || (task.status==='To Do' && Cleanup.isIdle(scheduler,office,task,{requirePause:false}));
  }

  async function editInPlace(office,task,agent,job,args) {
    if (Object.keys(args).some(k=>!['cardId','operation','title','description','criteria','agentContext'].includes(k)))
      throw Error('Для правки на месте укажите только название, описание, контекст или критерии.');
    const changes=edits(office,task,args);
    if (!Object.keys(changes).length) throw Error('Укажите поля для изменения.');
    for (const key of Object.keys(changes)) if (changes[key]===task[key]) delete changes[key];
    const changedFields=Object.keys(changes);
    const receipt={operation:'edit',cardId:task.cardId,status:task.status,held:!!task.held,changedFields,delivered:false};
    if (args.agentContext!==undefined && !job) Cleanup.assertIdle(scheduler,office,task,{requirePause:task.status!=='To Do'});
    const draftContext=task.status==='Created' && Object.keys(changes).every(key=>key==='agentContext');
    if (!canEditInPlace(office,task,job) && !(draftContext && !job && !task.activeAgentId))
      throw Error('Для правки на месте нужна свободная карточка в очереди, пауза или активный сеанс исполнителя или ревьюера. Прочитайте карточку заново.');
    viewed.delete(task);
    if (!changedFields.length) return JSON.stringify(receipt);

    const labels={title:'название',description:'задание',criteria:'критерии приёмки',agentContext:'контекст для агентов'};
    const note='Изменены поля карточки — '+changedFields.map(k=>labels[k]).join(', ')+'.';
    const save=()=>store.updateTaskMessages(task,()=>{
      const comment=store.addInstruction(task,note,{agent,operation:'edit',changes});
      if (job) comment.steeredTo=job.agent.id;
    });
    if (!job) {
      save();
    } else {
      const run=job.activeRun;
      const original=[task.title,task.description,task.criteria,task.agentContext];
      const assignment=job.assignmentFor(changes);
      job.editingAssignment=true;
      try {
        await job.steer('Админ по поручению пользователя обновляет карточку '+task.cardId+'. '+note+
          ' Продолжайте текущую работу без перезапуска. Используйте эту редакцию вместо прежнего задания и критериев в пределах текущей роли и прав. '+
          (job.review?'Проверьте все пункты criteriaByNumber с новой нумерацией. ':'')+JSON.stringify(assignment));
        // Progress and discussion may change during turn/steer. Never overwrite
        // another edit or apply the acknowledgement to a replacement turn.
        check(office);
        if (!office.tasks.includes(task) || scheduler.running.get(officeId+'/'+task.id)!==job ||
            job.activeRun!==run || job.controller.signal.aborted || task.activeAgentId!==job.agent.id ||
            task.status!==receipt.status || task.held || task.pendingFeedback || scheduler.moving.has(task) ||
            scheduler.accepting.has(task) || [task.title,task.description,task.criteria,task.agentContext].some((v,i)=>v!==original[i]))
          throw Error('Агент получил уточнение, но карточка или сеанс изменились. Поля не перезаписаны. Проверьте карточку.');
        try { save(); }
        catch (error) {
          throw Error('Агент получил уточнение, но не удалось сохранить поля карточки. '+error.message,{cause:error});
        }
        receipt.delivered=true;
        receipt.agentId=job.agent.id;
        try { job.refreshAssignment(changes); }
        catch (error) {
          receipt.warning='Изменения сохранены и переданы агенту, но не удалось обновить сохранённую копию задания. '+error.message;
        }
      } finally {
        delete job.editingAssignment;
      }
    }
    scheduler.onChange();
    return JSON.stringify(receipt);
  }

  async function setBranch(office,task,agent,args) {
    if (Object.keys(args).some(key=>!['cardId','operation','gitBranch'].includes(key)))
      throw Error('Укажите только новую ветку карточки.');
    const gitBranch=ProjectGit.checkName(required(args.gitBranch,'Ветка Git'));
    const root=store.materialProject(officeId);
    const automatic='task/'+task.id;
    const previous=task.gitBranch || automatic;
    const validate=()=>{
      check(office);
      Cleanup.assertIdle(scheduler,office,task,{requirePause:false});
      if (viewed.get(task)!==snapshot(task) || store.materialProject(officeId)!==root)
        throw Error('Карточка изменилась. Прочитайте её заново.');
      if (task.contextTarget || task.managedWorktreeId || task.branchWorkspace || task.worktreeBranch ||
          task.needsDecision || resultVersions(task).length || task.codeFiles?.length)
        throw Error('У карточки уже есть рабочая папка, результат или привязка. Планируемую ветку сменить нельзя.');
    };
    validate();
    return ProjectGit.mutate(root,async()=>{
      const branches=await ProjectGit.branches(root,signal);
      validate();
      const existing=[previous,automatic].find(name=>branches.includes(name));
      if (existing) throw Error('Ветка '+existing+' уже создана. Привязка сохранена.');
      for (const name of new Set([previous,automatic,gitBranch])) {
        const dir=ProjectGit.cardDirectory(root,store.localRoot,officeId,task.id,name);
        if (fs.lstatSync(dir,{throwIfNoEntry:false})) throw Error('Для карточки уже существует рабочая папка Git.');
      }
      const changes={gitBranch,gitCreate:false,gitCreateIfMissing:false,gitBase:''};
      const {description}=ProjectGit.draftFields(task.description,task.gitBranch);
      if (description!==task.description) changes.description=description;
      store.updateTaskMessages(task,()=>{
        store.addInstruction(task,'Назначена ветка для следующего запуска — '+gitBranch+'.',
          {agent,operation:'set_branch',changes});
      });
      viewed.delete(task);
      scheduler.onChange();
      return JSON.stringify({operation:'set_branch',cardId:task.cardId,gitBranch,exists:branches.includes(gitBranch),
        status:task.status,held:!!task.held});
    });
  }

  async function clear(office,tasks) {
    const validate=()=>{
      check(office);
      if (!latest?.trim() || !tasks.length || new Set(tasks).size!==tasks.length || ProjectGit.busy(bound))
        throw Error('Нужно поручение пользователя и список разных карточек свободного проекта.');
      for (const task of tasks) if (!office.tasks.includes(task) || viewed.get(task)!==snapshot(task))
        throw Error('Сначала прочитайте актуальную карточку '+task.cardId+' через office_read_card.');
      return Cleanup.cleanupPlan(office,tasks,scheduler);
    };
    const plan=validate();
    const count=plan.reduce((sum,row)=>sum+row.versions,0);
    if (!count) throw Error('На выбранных карточках нет сохранённых результатов.');
    const signature=rows=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    const before=signature(plan);
    const details=plan.map(({task,versions,outputs,removed,selected})=>
      task.cardId+' · '+(selected?'версий — '+versions+', файлов — '+outputs.length:'зависимая карточка')+
      (removed.length?', копий и разметок — '+removed.length:'')).join('\n');
    if (!await confirmCleanup?.('Удалить все версии результатов ('+count+') и сбросить диалоги всех агентов перечисленных карточек?\n\n'+
      details+'\n\nИсходные вложения, текст контекста, задания, пауза, файлы проекта и Git сохранятся. Отменить удаление нельзя.'))
      throw Error('Удаление результатов не подтверждено.');
    const current=validate();
    if (before!==signature(current)) throw Error('Состав карточек изменился. Проверьте результаты заново.');
    const receipt=Cleanup.clearResults(store,office,current,check(office));
    for (const row of current) viewed.delete(row.task);
    scheduler.onChange();
    return JSON.stringify(receipt);
  }

  function replan(office,rows) {
    const agent=check(office);
    if (!latest?.trim() || ProjectGit.busy(bound)) throw Error('Для перепланирования нужны поручение пользователя и свободный проект.');
    const tasks=rows.map(row=>row.task);
    if (new Set(tasks).size!==tasks.length) throw Error('Укажите каждую карточку один раз.');
    for (const {task,resume} of rows) {
      Cleanup.assertIdle(scheduler,office,task,{requirePause:false});
      if (!['Created','To Do'].includes(task.status) || task.needsDecision || task.reworkPending)
        throw Error(task.cardId+' · Перепланировать можно свободный черновик или карточку в очереди.');
      if (resume && (task.status!=='To Do' || !requestedResume(latest,task)))
        throw Error(task.cardId+' · Для снятия паузы в очереди нужно прямое поручение продолжить карточку или группу.');
      if (viewed.get(task)!==snapshot(task)) throw Error(task.cardId+' · Прочитайте актуальную карточку через office_read_card.');
    }
    const cards=[];
    store.updateMessageBatch(tasks,()=>{
      // Remove all replaced edges first. A valid reversal may otherwise look cyclic halfway through.
      const previous=tasks.map(task=>({links:task.afterReview || [],reason:ReviewQueue.readiness(office,task).reason}));
      for (const {task,afterReview} of rows) if (afterReview!==undefined) task.afterReview=[];
      for (const [i,{task,afterReview,requireAcceptance,resume}] of rows.entries()) {
        const {links,reason}=previous[i];
        const next=afterReview===undefined ? links : ReviewQueue.resolveDependencies(office,task,afterReview);
        task.afterReview=ReviewQueue.withAcceptance(office,next,requireAcceptance,links);
        if (resume && links.some(link=>!task.afterReview.some(d=>d.id===link.id && (!link.requireAcceptance || d.requireAcceptance))))
          throw Error(task.cardId+' · Снятие паузы сохраняет зависимости. Измените или уберите прежние условия отдельным перепланированием.');
        const changed=links.length!==task.afterReview.length || links.some((link,j)=>link.id!==task.afterReview[j].id ||
          !!link.requireAcceptance!==!!task.afterReview[j].requireAcceptance);
        if (changed) delete task.reviewInputs;
        const gate=ReviewQueue.readiness(office,task);
        const resumed=!!resume && !!task.held;
        const autoHeld=!resume && task.status==='To Do' && !task.held && !!reason && !gate.reason;
        if (resumed) {
          task.held=false;
          task.blocked=gate.reason;
          task.progress=gate.reason?'':'Ожидает исполнителя';
          store.addInstruction(task,'Ручная пауза снята. '+(gate.reason || 'Карточка в очереди.'),{agent,operation:'resume'});
        } else if (autoHeld) {
          task.held=true;
          task.blocked='После перепланирования ожидание снято. Для запуска продолжите работу.';
        } else if (!task.held && task.status==='To Do' && (!task.blocked || task.blocked===reason)) {
          task.blocked=gate.reason;
        }
        const before=links.map(d=>d.cardId);
        if (changed) store.addInstruction(task,'Зависимости изменены · '+ReviewQueue.describe(links)+' → '+ReviewQueue.describe(task.afterReview)+
          (autoHeld?' · '+task.blocked:''),{agent,operation:'replan'});
        cards.push({cardId:task.cardId,status:task.status,held:!!task.held,autoHeld,resumed,changed,before,
          ...dependencyInfo(task,gate),blocked:task.blocked,paused:office.paused});
      }
    });
    for (const task of tasks) viewed.delete(task);
    scheduler.onChange();
    return JSON.stringify({cards});
  }

  async function manage(office,task,args) {
    const agent=check(office);
    const job=scheduler.running.get(officeId+'/'+task.id);
    const {operation}=args;
    if (!latest?.trim() || !actions.includes(operation)) throw new Error('Нужно поручение пользователя в чате офиса.');
    if (viewed.get(task)!==snapshot(task,job)) throw new Error('Сначала прочитайте актуальную карточку через office_read_card.');
    if (scheduler.accepting.has(task) || scheduler.moving.has(task) || ProjectGit.busy(bound) || (task.pendingFeedback && !['pause','move'].includes(operation)) || job?.controller.signal.aborted) {
      throw new Error('Уже выполняется сохранение или изменение этой карточки.');
    }
    if (operation==='detach_inputs' || operation==='set_references') {
      const detach=operation==='detach_inputs';
      if (Object.keys(args).some(k=>!['cardId','operation','fileIds',...(detach?[]:['versionId'])].includes(k)) ||
          !Array.isArray(args.fileIds) || !args.fileIds.length || args.fileIds.some(id=>typeof id!=='string' || !id))
        throw Error('Укажите точные ID файлов этой карточки.');
      if (job || task.activeAgentId || scheduler.adviceBusy(office,task)) throw Error('Карточка занята. Дождитесь остановки.');
      if (detach) Cleanup.assertIdle(scheduler,office,task,{requirePause:false});
      else if (!args.versionId || resultVersions(task).at(-1)?.id!==args.versionId)
        throw Error('Прочитайте актуальную версию результата.');
      const cards=detach ? store.detachInputs(office,task,args.fileIds,agent) :
        store.selectReferences(office,task,args.versionId,args.fileIds);
      viewed.delete(task);
      scheduler.onChange();
      return JSON.stringify({operation,cardId:task.cardId,status:task.status,held:!!task.held,fileIds:args.fileIds,cards});
    }
    if (operation==='merge_branch') {
      if (Object.keys(args).some(key=>!['operation','cardId'].includes(key))) throw Error('Для слияния укажите только номер карточки.');
      const controller={signal:signal || new AbortController().signal};
      const reply=await scheduler.mergeCard({office,task,agent,controller,discussion:true,bridge:scheduler.getBridge(office)},
        {text:latest},()=>check(office));
      store.updateTaskMessages(task,()=>store.addInstruction(task,reply,{agent,operation}));
      viewed.delete(task);
      scheduler.onChange();
      return JSON.stringify({operation,cardId:task.cardId,reply,status:task.status,held:!!task.held});
    }
    if (operation==='set_branch') return setBranch(office,task,agent,args);
    if (args.gitBranch!==undefined) throw Error('Для смены ветки используйте set_branch.');
    if (operation==='edit') return editInPlace(office,task,agent,job,args);
    if (operation==='reset_card_context') {
      if (Object.keys(args).some(k=>!['cardId','operation','agentContext'].includes(k)))
        throw Error('Для сброса всей карточки можно указать только новый контекст.');
      Cleanup.assertIdle(scheduler,office,task);
      const changes=edits(office,task,args);
      store.updateTaskMessages(task,()=>{
        store.addInstruction(task,'Сброшены диалоги всех агентов карточки. Результаты сохранены.',{agent,operation,changes});
        Cleanup.resetCard(task);
      });
      viewed.delete(task);
      scheduler.onChange();
      return JSON.stringify({operation,cardId:task.cardId,status:task.status,held:!!task.held,agentContext:task.agentContext});
    }
    if (args.agentContext!==undefined) throw Error('Контекст можно изменить через edit или reset_card_context.');
    if (operation==='reset_context') {
      if (Object.keys(args).some(k=>!['cardId','operation','agentId'].includes(k)))
        throw Error('Сброс контекста выполняется отдельно от других действий.');
      const target=contextAgents(office,task).find(a=>a.id===args.agentId);
      if (!target) throw Error('Выберите одного агента из списка контекстов этой карточки.');
      scheduler.resetContext(office,task,target.id,{agent,operation});
      viewed.delete(task);
      return JSON.stringify({operation,cardId:task.cardId,agentId:target.id,status:task.status,held:!!task.held});
    }
    if (args.agentId!==undefined) throw Error('Параметр agentId применяется только для сброса контекста.');
    if (operation==='reset_workspace') return resetWorkspace(office,task,agent);
    const gate=ReviewQueue.readiness(office,task);
    const launch=operation==='schedule' || operation==='revise' || operation==='restart' ||
      (operation==='move' && !args.hold && ['To Do','In Progress',REVIEW].includes(args.status));
    if (launch && task.held && !requestedResume(latest,task))
      throw Error('Ручная пауза. Для продолжения нужно прямое поручение снять паузу с карточки или группы. Для изменения зависимостей без запуска используйте office_replan_cards.');
    if (gate.reason && launch && operation!=='schedule') throw Error(gate.reason);
    if (operation==='schedule') {
      if (gate.reason && task.afterReview.some(d=>!args.afterReview?.includes(d.cardId)))
        throw Error('Нельзя пропустить предыдущий этап. '+gate.reason+' Для перепланирования по поручению пользователя используйте office_replan_cards.');
      if (!['Created','To Do'].includes(task.status) || job || task.activeAgentId || task.gitHandoff || task.needsDecision)
        throw Error('Настроить порядок можно только для свободной карточки в черновиках или очереди.');
      store.updateTaskMessages(task,()=>{
        const previous=task.afterReview || [];
        ReviewQueue.setDependencies(office,task,args.afterReview,[],args.requireAcceptance);
        if (previous.some(link=>link.requireAcceptance && !task.afterReview.some(d=>d.id===link.id && d.requireAcceptance)))
          throw Error('Для изменения условия личной приёмки используйте office_replan_cards.');
        store.queueTask(task,agent.name);
        task.blocked=ReviewQueue.readiness(office,task).reason;
        store.addInstruction(task,task.afterReview.length ? 'Условия запуска · '+ReviewQueue.describe(task.afterReview) : 'Запуск без ожидания предыдущих этапов.',{agent,operation});
      });
      viewed.delete(task);
      scheduler.onChange();
      return JSON.stringify({operation,cardId:task.cardId,status:task.status,...dependencyInfo(task,ReviewQueue.readiness(office,task)),blocked:task.blocked});
    }
    if (['move','pause','accept'].includes(operation)) {
      const pause=operation==='pause';
      const status=pause?task.status:operation==='accept'?'Done':args.status;
      if (!stages.includes(status)) throw new Error('Укажите колонку назначения.');
      if (status==='Done' && !pause) {
        acceptanceRequest(latest,agent,task.cardId);
        if (args.hold) throw new Error('Перенос в «Готово» требует приёмки.');
      }
      if (args.title!==undefined || args.description!==undefined || args.criteria!==undefined ||
          (args.reviewerId && status!==REVIEW) || (args.assignedAgentId && !['To Do','In Progress'].includes(status)))
        throw new Error('Недопустимые параметры перемещения.');
      const versionId=resultVersions(task).at(-1)?.id;
      viewed.delete(task);
      await scheduler.route(office,task,{status,pause:pause || args.hold===true,
        agentId:args.reviewerId || args.assignedAgentId,versionId,author:agent.name});
      check(office);
      if (status!=='Done') store.updateTaskMessages(task,()=>store.addInstruction(task,
        args.instruction?.trim() || (task.held?'Агенты остановлены. ':'Назначена работа. ')+status,{agent,operation}));
      scheduler.onChange();
      return JSON.stringify({operation,cardId:task.cardId,status:task.status,held:!!task.held,assignedAgentId:task.assignedAgentId,
        reviewerId:task.requestedReviewerId,gitCommit:task.humanDecision?.gitCommit,paused:office.paused});
    }
    const revision=['revise','restart'].includes(operation);
    if ((!revision && ['assignedAgentId','title','description','criteria'].some(key=>args[key]!==undefined)) ||
        (operation!=='review' && args.reviewerId!==undefined)) throw new Error('Эти поля не применяются при выбранном действии.');
    const instruction=['retry_git','accept'].includes(operation)?'':required(args.instruction,'Указание');
    if (instruction.length>12000) throw new Error('Сократите указание до 12 000 символов.');
    const directive={agent,operation};
    const version=resultVersions(task).at(-1);
    const note=text=>store.updateTaskMessages(task,()=>store.addInstruction(task,text,directive));
    viewed.delete(task);
    if (operation==='steer') {
      if (!job?.steer || job.agent.id!==task.activeAgentId) throw new Error('Нет активного сеанса для передачи указаний.');
      await job.steer('Уточнение от Админа по поручению пользователя для карточки '+task.cardId+'. Учитывайте его в текущей роли и в пределах имеющихся прав.\n'+instruction);
      if (office.tasks.includes(task)) note(instruction);
    } else if (revision) {
      if (operation==='restart' ? !job?.activeRun : task.activeAgentId || job) {
        throw new Error('Для работающего агента используйте steer или restart. Для свободной карточки используйте revise.');
      }
      directive.changes=edits(office,task,args);
      store.sendFeedback(officeId,task,instruction,[],[],directive);
      if (job) {
        job.restarting=true;
        job.controller.abort();
        await job.promise;
      }
    } else if (operation==='answer') {
      store.answerClarification(task,args.questionId,instruction,[],[],directive);
    } else if (operation==='escalate') {
      const index=task.comments.findIndex(c=>c.id===version?.id);
      const review=task.comments.slice(index+1).findLast(c=>c.source==='review');
      if (job || task.activeAgentId || index<0 || task.status!==REVIEW || !task.needsDecision ||
          task.gitHandoff || review?.outcome!=='changes') throw new Error('Нет спорной версии, ожидающей решения после ревью.');
      store.updateTaskMessages(task,()=>{
        store.addInstruction(task,instruction,directive);
        task.status=AWAITING_APPROVAL;
        task.blocked='Ревьюер запросил изменения. Админ передал решение вам.';
        task.progress='Ожидает вашего решения';
        delete task.needsDecision;
        delete task.projectLock;
      });
    } else if (operation==='review') {
      if (!version) throw new Error('Нет доступного для повторной проверки результата.');
      const reviewer=office.agents.find(a=>a.id===args.reviewerId);
      if (args.reviewerId && (reviewer?.role!=='reviewer' || reviewer.enabled===false || reviewer.id===task.workerId ||
          !task.tags.every(tag=>reviewer.tags.includes(tag)))) throw new Error('Выберите отдельного ревьюера со всеми тегами карточки.');
      await scheduler.route(office,task,{status:REVIEW,agentId:args.reviewerId,author:agent.name});
      check(office);
      note(instruction);
    } else if (operation==='retry_git') {
      await scheduler.retryGitHandoff(office,task);
      if (task.gitHandoff || task.status!==AWAITING_APPROVAL) throw new Error(task.blocked || 'Git не подтвердил сохранение.');
      note('Повторил сохранение проверенного результата в Git.');
    }
    scheduler.onChange();
    return JSON.stringify({operation,cardId:task.cardId,status:task.status,blocked:task.blocked,paused:office.paused,
      assignedAgentId:task.assignedAgentId,nextQuestion:currentQuestion(task),gitCommit:task.humanDecision?.gitCommit ||
        task.comments.find(c=>c.id===version?.id)?.result?.gitCommit});
  }

  return {readTool,manageTool,clearTool,clear,replanTool,replan,summary,read,manage,check,hasRead:task=>viewed.has(task)};
}

module.exports={adminCardTools};
