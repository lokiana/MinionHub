'use strict';

const path = require('node:path');
const {readJSON, saveJSON} = require('./store.cjs');
const {resolveExecution} = require('./execution.cjs');
const {pathAdvice} = require('./project-models.cjs');
const {sinceReset} = require('./card-sessions.cjs');

const dutyTool = {
  name:'office_ask_duty_admin',
  description:'Ask the on-duty administrator for technical help with this card before reporting a blocker. This cannot grant permissions or make user decisions.',
  inputSchema:{type:'object',additionalProperties:false,required:['question'],properties:{question:{type:'string'}}}
};
const response = {type:'object',additionalProperties:false,required:['action','message'],properties:{
  action:{type:'string',enum:['advise','escalate']},message:{type:'string'}
}};
const permissions = {
  location:'Разрешать просмотр текущего пути', listing:'Разрешать список файлов текущей папки',
  unityChecks:'Обычные проверки Unity', unityProjectCheck:'Unity ProjectCheck', unityGPUProfile:'Unity GPUProfile'
};
const actions = ['assist','retry','context','time',...Object.keys(permissions)];
const labels = {minutes:'Время, мин',tokens:'Новые токены и ответ',total:'Токены с кешем'};
const idleMs = 5 * 60000;

// Match the entire argv, never a display string, prefix or shell expression.
function diagnostic(request) {
  if (!['office_read','office_write'].includes(request?.profile)) return;
  const args = request.command;
  if (!Array.isArray(args) || args.some(arg=>typeof arg!=='string')) return;
  const [file,...rest] = args;
  if (process.platform==='win32') {
    const binary = path.join(process.env.SystemRoot,'System32','cmd.exe');
    if (!['cmd','cmd.exe',binary.toLowerCase()].includes(file?.toLowerCase()) ||
        rest.length!==3 || rest[0]!=='/d' || rest[1]!=='/c') return;
    if (rest[2]==='cd') return {key:'location',binary};
    if (rest[2]==='dir') return {key:'listing',binary};
  } else {
    if (['pwd','/bin/pwd'].includes(file) && !rest.length) return {key:'location',binary:'/bin/pwd'};
    if (['ls','/bin/ls'].includes(file) && (!rest.length ||
        (rest.length===1 && ['-l','-a','-la','-al'].includes(rest[0])))) return {key:'listing',binary:'/bin/ls'};
  }
}

function permissionRule({job,request}) {
  if (request?.kind==='unity') {
    const {operation,version,versionChanged}=request;
    const title='Unity '+operation+' · '+version;
    if (!job.unityProject || !version || versionChanged!==false) return {title,manual:'Смена версии Unity требует подтверждения.'};
    if (operation==='ProjectCheck') return {title,key:'unityProjectCheck'};
    if (['Import','Graphics','EditMode','PlayMode'].includes(operation)) return {title,key:'unityChecks'};
    if (operation==='GPUProfile' && request.capture===false) return {title,key:'unityGPUProfile'};
    if (operation==='GPUProfile' && request.capture===true) return {title,manual:'Захват кадра Metal требует вашего подтверждения.'};
    return {title,manual:'Запуск требует вашего подтверждения.'};
  }
  const match=diagnostic(request);
  if (match) return {...match,title:permissions[match.key]};
  if (request?.command) return {title:'Команда · '+path.basename(request.command[0]||'').slice(0,80)};
  const title={worktree:'Рабочее дерево Git',commit:'Коммит Git',desktop:'Управление компьютером'}[request?.kind];
  return {title:title || 'Запрос агента'};
}

class DutyAdmin {
  constructor(scheduler) {
    this.scheduler = scheduler;
    // Permission choices are local to this machine and project binding.
    this.file = path.join(scheduler.store.localRoot,'duty-admin.json');
    try { this.settings = readJSON(this.file,()=>({})) || {}; }
    catch (error) {
      this.settings = {};
      console.warn('Настройки дежурства не прочитаны. Дежурство выключено.',error.message);
    }
  }

  config(office) {
    const entry = this.settings[office.id];
    if (entry && Array.isArray(entry.actions) && entry.project===this.scheduler.store.project(office.id)) return entry;
    return {enabled:false,adminId:office.agents.find(a=>a.role==='admin' && a.enabled!==false)?.id,
      actions:['assist','retry','context']};
  }

  configure(office, input) {
    if (typeof input.enabled!=='boolean' || !Array.isArray(input.actions) ||
        input.actions.some(key=>!actions.includes(key))) throw new Error('Проверьте настройки дежурства.');
    const project = this.scheduler.store.project(office.id);
    if (input.enabled && !project) throw new Error('Сначала привяжите папку проекта.');
    const admin = office.agents.find(a=>a.id===input.adminId && a.role==='admin' && a.enabled!==false);
    if (input.enabled && !admin) throw new Error('Выберите включённого Админа проекта.');
    const entry = {enabled:input.enabled,adminId:admin?.id,actions:[...new Set(input.actions)],project};
    const settings = {...this.settings,[office.id]:entry};
    saveJSON(this.file,settings);
    this.settings = settings;
    for (const job of this.scheduler.running.values()) {
      if (job.office===office) job.dutyController?.abort();
    }
    this.watch(office);
  }

  forget(office) {
    if (!Object.hasOwn(this.settings,office.id)) return;
    delete this.settings[office.id];
    saveJSON(this.file,this.settings);
  }

  active(office, action) {
    const policy = this.config(office);
    if (this.scheduler.stopping || office.paused || policy.enabled!==true ||
        (action && !policy.actions.includes(action)) || this.scheduler.deleting.has(office.id)) return;
    return office.agents.find(a=>a.id===policy.adminId && a.role==='admin' && a.enabled!==false);
  }

  allowed(job, action) {
    if (job.discussion || job.manual || job.controller.signal.aborted || this.scheduler.moving.has(job.task) ||
        job.task.held || job.task.pendingFeedback || job.task.activeAgentId!==job.agent.id) return;
    return this.active(job.office,action);
  }

  record(office, task, type, text, author=this.active(office)) {
    if (!author) return;
    const entry = {time:new Date().toISOString(),taskId:task.id,cardId:task.cardId,admin:author.name,type,text:text.slice(0,1200)};
    office.dutyLog = [...(office.dutyLog||[]),entry].slice(-150);
    this.scheduler.changed();
  }

  alert(office,task,text,admin=this.active(office),question) {
    if (!admin || (task.dutyAlert?.text===text && task.dutyAlert.status===task.status && task.dutyAlert.blocked===task.blocked)) return;
    task.dutyAlert = {text,status:task.status,blocked:task.blocked,...(question && {question})};
    this.record(office,task,'user',text,admin);
  }

  extend(job,key,from,to) {
    if (!this.allowed(job,key==='minutes'?'time':'context')) return false;
    try { this.record(job.office,job.task,'limit',labels[key]+' · '+from+' → '+to); }
    catch (error) {
      console.warn('Не удалось записать продление лимита:',error.message);
      return false;
    }
    return true;
  }

  describe(item) {
    const {job}=item;
    const {title,key,manual}=permissionRule(item);
    const policy=this.config(job.office);
    const reason=!policy.enabled ? 'Дежурство выключено.' :
      job.office.paused ? 'Очередь на паузе.' :
      !this.active(job.office) ? 'Дежурный недоступен.' :
      !this.allowed(job) ? 'Дежурство не действует для этого запроса.' :
      !key ? manual || 'Подтвердите или отклоните действие в карточке.' :
      !policy.actions.includes(key) ? 'В настройках дежурства выключено «'+permissions[key]+'».' :
      'Запрос обрабатывает дежурный.';
    return {kind:item.request?.kind || (item.request?.command?'command':'other'),title,reason,setting:key && permissions[key]};
  }

  approval(item) {
    const {job,request} = item;
    if (!this.allowed(job)) return;
    const rule = permissionRule(item);
    if (rule.key && this.allowed(job,rule.key)) {
      if (rule.binary) request.command[0] = rule.binary;
      const text=rule.binary ? 'Разрешена команда '+request.command.join(' ') : 'Разрешён запуск '+rule.title;
      this.record(job.office,job.task,'allow',text);
      this.scheduler.decideApproval(item.id,true);
    } else if (!item.referred) {
      item.referred = true;
      this.record(job.office,job.task,'user',rule.title+'. '+this.describe(item).reason);
    }
  }

  watch(office) {
    if (!this.active(office)) return;
    for (const item of this.scheduler.pending.values()) if (item.job.office===office) this.approval(item);
    for (const job of this.scheduler.running.values()) {
      if (job.office!==office || !this.allowed(job,'assist') || !job.steer || job.dutyController ||
          job.unityStatus || [...this.scheduler.pending.values()].some(p=>p.job===job)) continue;
      const idle = Date.now() - job.activityAt;
      if (idle<idleMs) continue;
      if (job.nudged) {
        if (idle>=2*idleMs) this.alert(office,job.task,'Агент не сообщил о ходе работы после запроса дежурного. Проверьте запуск.');
        continue;
      }
      job.nudged = true;
      const run = job.activeRun;
      const text = 'Сообщите о ходе работы. Если шаг завис, проверьте его результат перед повтором и продолжите доступные действия в рамках задания. Укажите оставшееся препятствие.';
      void Promise.resolve(job.steer('Дежурный админ. '+text)).then(()=>{
        if (run===job.activeRun && this.allowed(job,'assist')) this.record(office,job.task,'help',text);
      }).catch(()=>{
        if (run===job.activeRun && this.allowed(job,'assist')) this.alert(office,job.task,'Не удалось связаться с агентом. Проверьте запуск.');
      });
    }
  }

  // This is a separate, tool-free conversation. Only the scheduler can approve
  // a command or change a budget. A model reply is always advisory.
  async consult(job,question) {
    const admin = this.allowed(job,'assist');
    if (!admin || job.dutyQuestion || job.dutyController || job.consultations>=2 || admin.id===job.agent.id) return;
    const {office,task,agent} = job;
    const controller = job.dutyController = new AbortController();
    const signal = AbortSignal.any([controller.signal,job.controller.signal,AbortSignal.timeout(90000)]);
    job.consultations = (job.consultations||0)+1;
    const run = job.activeRun;
    const current = ()=>!controller.signal.aborted && job.activeRun===run && this.allowed(job,'assist')===admin;
    try {
      const projectModels = job.modelsForQuestion && await job.modelsForQuestion(question);
      if (!current()) return;
      signal.throwIfAborted();
      const paths = projectModels && pathAdvice(question,projectModels);
      let message = paths;
      if (!message) {
        const result = await job.bridge.run({
          ...resolveExecution({},admin,this.scheduler.getModels(office),'discussion'),
          cwd:this.scheduler.store.workDir(office.id,task.id),signal,chatOnly:true,dutyAdmin:true,writable:false,
          outputSchema:response,onUsage:(usage,id)=>job.guard.count(usage,id),
          prompt:JSON.stringify({cardId:task.cardId,title:task.title,description:task.description.slice(0,8000),
            agentContext:task.agentContext,criteria:task.criteria,projectModels,unityStatus:job.unityStatus,
            agent:agent.name,review:job.review,question:question.slice(0,1500),
            history:sinceReset(task,agent).slice(-8).map(c=>({author:c.author,text:c.text.slice(0,800)}))})
        });
        if (!current()) return;
        signal.throwIfAborted();
        const answer = JSON.parse(result.text);
        if (typeof answer.message!=='string' || !answer.message.trim()) throw new Error();
        message = answer.message.trim().slice(0,1000);
        if (answer.action!=='advise') {
          job.dutyQuestion = message;
          this.alert(office,task,message,admin,run?.id || new Date().toISOString());
          return;
        }
      }
      const comment = this.scheduler.store.addComment(task,admin.name,'Для '+agent.name+' · '+message);
      Object.assign(comment,{agentId:admin.id,source:'duty-admin'});
      this.record(office,task,'help',message);
      return 'Технический совет дежурного в рамках задания и действующих разрешений. '+message;
    } catch {
      if (current()) this.alert(office,task,'Дежурный не смог ответить. Проверьте причину остановки в карточке.');
    } finally {
      delete job.dutyController;
    }
  }
}

module.exports = {DutyAdmin,dutyTool};
