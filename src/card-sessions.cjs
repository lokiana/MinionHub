'use strict';

const path = require('node:path');
const {createHash} = require('node:crypto');
const {readJSON,saveJSON,resetAgentFields} = require('./store.cjs');
const {lookupThread,copyThread} = require('./codex-home.cjs');

// Early 1.4 builds did not hash skills. Only reuse those conversations when
// their original skill instructions still match the agent's current profile.
function sameInstructions(prompt,skills,channel) {
  try {
    if (channel==='advice') {
      const previous=JSON.parse(prompt).skills || [];
      return JSON.stringify(previous.map(s=>[s.skillId,s.name,s.description,s.instructions]))===JSON.stringify(skills);
    }
    const section=prompt.split('\n\n').find(text=>text.startsWith('Для вас в Minion hub включены следующие навыки.'));
    const previous=section ? JSON.parse(section.split('\n')[1]) : [];
    return JSON.stringify(previous.map(s=>[s.name,s.description,s.instructions]))===JSON.stringify(skills.map(s=>s.slice(1)));
  } catch { return false; }
}

// Board files can travel between computers. Never resume an arbitrary thread
// from an imported board. Only ids returned by this local app-server are used.
function sessionFor(store,office,task,agent,channel,account,run) {
  const file=path.join(store.workDir(office.id,task.id),'codex-threads.json');
  const reset=resetFor(task,agent)?.id;
  // Resuming replays earlier prompts, including the complete skill instructions.
  const skills=store.activeSkills(office.id,agent.id).map(({id,name,description,body})=>[id,name,description,body]);
  const roleSkills=require('./role-skills.cjs').assigned(agent,store.activeSkills(office.id,agent.id));
  skills.push(...roleSkills.map(s=>[s.id,s.name,s.description,s.body]));
  const profile=account?.home ? [account.id,account.email,account.home] : account;
  const keyFor=(identity,withSkills=true)=>createHash('sha256').update(JSON.stringify([
    office.id, task.id, agent.id, agent.role, channel, identity, store.project(office.id),reset,...(withSkills?[skills]:[]),
    ...(task.referenceEpoch?[task.referenceEpoch]:[])
  ])).digest('hex');
  const key=keyFor(profile);
  const read=()=>readJSON(file,()=>({}));
  const index=read();
  let threadId=index[key]?.threadId,prepare;
  if (!threadId && account?.home) {
    for (const home of [account.home,account.legacyHome].filter(Boolean)) {
      const identity=[account.id,account.email,home];
      const current=index[keyFor(identity)];
      const previous=current || index[keyFor(identity,false)];
      if (!previous) continue;
      const id=previous.threadId;
      const row=lookupThread(home,id);
      if (!current && !sameInstructions(row.first_user_message,skills,channel)) break;
      threadId=id;
      if (home!==account.home) prepare=async destination=>{
        if (destination!==account.home) throw new Error('Изменился профиль Codex.');
        await copyThread(home,destination,id,row.rollout_path);
      };
      break;
    }
  }
  return {
    threadId,prepare,
    opened(threadId,details) {
      if (!threadId || resetFor(task,agent)?.id!==reset) throw new Error('Диалог агента изменился.');
      // Another agent or the read-only advice chat can open while the RPC is pending.
      const index=read();
      if (index[key]?.threadId!==threadId) {
        for (const [k,v] of Object.entries(index)) {
          if (v.agentId===agent.id && v.channel===channel) delete index[k];
        }
        index[key]={agentId:agent.id,channel,threadId};
        saveJSON(file,index);
      }
      if (run) Object.assign(run,{resumed:details.resumed,effort:details.effort,serviceTier:details.serviceTier});
    }
  };
}

function resetContext(store,office,task,agentId,directive) {
  const target=office.agents.find(a=>a.id===agentId);
  if (!target) throw new Error('Агент не найден.');
  // Rotate the namespace atomically. Even a crash before the next start
  // cannot reattach a previous thread or a cached worker snapshot.
  if (directive) {
    store.updateTaskMessages(task,()=>{
      const note=store.addInstruction(task,'Сброшен контекст агента «'+target.name+'». Рабочие файлы сохранены.',directive);
      note.resetAgentId=agentId;
      Object.assign(task,resetAgentFields(task,agentId));
    });
  } else store.saveFields(task,resetAgentFields(task,agentId));
  const file=path.join(store.workDir(office.id,task.id),'codex-threads.json');
  const index=readJSON(file,()=>({}));
  const retained=Object.entries(index).filter(([,v])=>v.agentId!==agentId);
  if (retained.length!==Object.keys(index).length) saveJSON(file,Object.fromEntries(retained));
}

// A card-wide boundary also applies to agents assigned for the first time.
function resetFor(task,agent) {
  return (agent && task.contextResets?.[agent.id]) || task.cardReset;
}

function sinceReset(task,agent,field='comments') {
  const items=task[field] || [];
  const reset=resetFor(task,agent);
  if (!reset) return items;
  const marker=field==='comments'?reset.comment:reset[field];
  if (!marker) return items;
  const pos=items.findIndex(c=>c.id===marker);
  return pos>=0?items.slice(pos+1):items.filter(c=>(c.time||c.startedAt)>reset.time);
}

module.exports={sessionFor,resetContext,sinceReset,resetFor};
