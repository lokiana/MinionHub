const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {chatProjectTools} = require('./chat-project-tools.cjs');
const {sinceReset} = require('./card-sessions.cjs');
const {resolveExecution} = require('./execution.cjs');

function startTaskAdvice({store,scheduler,office,task,bridge,runs,changed,referenceEditor,referenceLibrary,nativeImage},input) {
  const agentId=task.assignedAgentId || task.workerId;
  const agent=office.agents.find(item=>item.id===agentId && item.enabled!==false);
  if (!agent) throw new Error('Для чата нужен назначенный исполнитель карточки.');
  if (!bridge) throw new Error('Выберите авторизованный аккаунт в настройках проекта.');
  const key=office.id+'/'+task.id+'/advice';
  if (runs.has(key)) throw new Error('Исполнитель ещё готовит ответ в этом чате.');
  const turns=task.advice || [];
  const previous=input.retryId && turns.at(-1);
  if (input.retryId && (previous?.id!==input.retryId || previous.answer || previous.agentId!==agent.id)) throw new Error('Сообщение для повтора изменилось.');
  const question=previous ? previous.question : String(input.text || '').trim();
  if (!question || question.length>16000) throw new Error('Введите вопрос длиной до 16 000 символов.');
  const turn={id:previous?.id || randomUUID(), time:previous?.time || new Date().toISOString(), agentId:agent.id, author:agent.name, question};
  store.saveFields(task,{advice:[...(previous ? turns.slice(0,-1) : turns),turn]});
  const controller=new AbortController();
  const {signal}=controller;
  runs.set(key,{officeId:office.id,taskId:task.id,controller});
  changed();

  function finish(fields) {
    if (!office.tasks.includes(task) || !store.state.offices.includes(office)) return;
    store.saveFields(task,{advice:task.advice.map(item=>item.id===turn.id?{...item,...fields}:item)});
  }
  async function reply() {
    let cwd;
    try {
      const {loaded,current,project,allowedRoots,excluded}=await scheduler.adviceContext(office,task,agent,signal);
      cwd=await fs.mkdtemp(path.join(os.tmpdir(),'minion-advice-'));
      const access=chatProjectTools({store,officeId:office.id,agentId,referenceEditor,referenceLibrary,nativeImage,signal,excluded,
        consultation:{task,project,branch:current.branch,allowedRoots}});
      const results=scheduler.resultAccess(office,task,agent,signal);
      const history=sinceReset(task,agent,'advice').filter(item=>item.agentId===agent.id && item.answer).slice(-16).map(({author,question,answer})=>({author,question,answer}));
      const result=await bridge.run({cwd,writable:false,chatOnly:true,taskAdvice:true,
        ...resolveExecution(task,agent,scheduler.getModels(office),'advice'),
        session:scheduler.session(office,task,agent,'advice'),
        signal,dynamicTools:[...access.tools.filter(tool=>!results.tools.some(result=>result.name===tool.name)),...results.tools],
        onTool:(name,args)=>results.tools.some(tool=>tool.name===name)?results.call(name,args):access.call(name,args),
        prompt:JSON.stringify({agent:{name:agent.name,instructions:agent.instructions},cardId:task.cardId,
          roleSkills:require('./role-skills.cjs').assigned(agent,access.skills),skills:access.skills,workerContext:loaded,current,relatedTasks:results.relatedContext,history,question})});
      signal.throwIfAborted();
      if (!result.text?.trim()) throw new Error('Агент вернул пустой ответ.');
      finish({answer:result.text.trim(),answeredAt:new Date().toISOString()});
    } catch (error) {
      finish({error:signal.aborted?'Ответ прерван.':error.message || 'Не удалось получить ответ.'});
    } finally {
      runs.delete(key);
      changed();
      if (cwd) await fs.rm(cwd,{recursive:true,force:true});
    }
  }
  return reply();
}

module.exports={startTaskAdvice};
