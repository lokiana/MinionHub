'use strict';

// Only the current user's imperative can authorize model-assisted conflict
// resolution. A failed checkout or a quoted instruction is not consent.
function requested(text,agent) {
  let command=text.trim().toLowerCase();
  const mention='@'+agent.name.toLowerCase();
  if (command.startsWith(mention)) command=command.slice(mention.length).replace(/^[\s,:!]+/u,'');
  if (/[?\n]/u.test(command) || /(?:^|\s)(?:не|если|когда|после|пока|без|don't|do not)(?:\s|$)/u.test(command)) return false;
  command=command.replace(/^пожалуйста[, ]+/u,'');
  if (/^(?:(?:разреши|устрани|разрули)(?:те)?|resolve)\s/u.test(command))
    return /конфликт|conflict/u.test(command);
  return /^(?:(?:по|с)?м[её]рж(?:и|ь)(?:те)?|объедини(?:те)?|слей(?:те)?|влей(?:те)?|синхронизируй(?:те)?|merge|sync)(?=\s|[.!]|$)/u.test(command) &&
    /конфликт|рабоч(?:ую|ей) (?:копи|папк)|локальн|conflict|working copy|worktree|правки с ветк|изменения с ветк/u.test(command);
}

const outputSchema={
  type:'object',additionalProperties:false,required:['resolutions','reason'],
  properties:{
    reason:{type:'string'},
    resolutions:{type:'array',items:{type:'object',additionalProperties:false,required:['id','text'],
      properties:{id:{type:'integer'},text:{type:'string'}}}}
  }
};

async function resolveHunks(scheduler,job,message,conflicts,scratch) {
  const {task,agent,controller}=job;
  const result=await scheduler.runModel(job,{...agent,allowSubagents:false},{
    mergeResolution:true,chatOnly:true,writable:false,fullAccess:false,signal:controller.signal,
    cwd:scratch,model:agent.model,effort:agent.effort,outputSchema,readMessages:message.id?[message.id]:[],
    prompt:JSON.stringify({cardId:task.cardId,title:task.title,branch:task.gitBranch,request:message.text,conflicts})
  },true);
  controller.signal.throwIfAborted();
  const {resolutions,reason}=JSON.parse(result.text);
  if (!resolutions?.length) throw Error('Админ не смог безопасно объединить правки. '+String(reason||'Проверьте конфликт вручную.').slice(0,600));
  return resolutions;
}

module.exports={requested,resolveHunks};
