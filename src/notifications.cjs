'use strict';

const {CLARIFICATION,AWAITING_APPROVAL}=require('./store.cjs');

const line=value=>String(value||'').replace(/\s+/g,' ').trim().slice(0,140);

// One observer in the main process, regardless of how many boards are open.
// Keep only IDs and cursors. Chat text and command details stay in the app.
class OfficeNotifications {
  constructor({Notification,open,failed,visible=()=>false}) {
    this.Notification=Notification;
    this.open=open;
    this.failed=failed;
    this.visible=visible;
    this.live=new Set();
    this.requests=new Map();
    this.cursors=new WeakMap();
    this.started=false;
  }

  show(title,body,target) {
    try {
      if (this.visible(target) || !this.Notification.isSupported()) return;
      const note=new this.Notification({title:line(title),body:line(body)});
      const release=()=>this.live.delete(note);
      note.once('close',release);
      note.once('failed',()=>{release();this.failed(target.kind);});
      note.once('click',()=>{release();this.open(target);});
      this.live.add(note);
      // Some platforms don't report every dismissal.
      if (this.live.size>64) this.live.delete(this.live.values().next().value);
      note.show();
      return note;
    } catch {
      this.failed(target.kind);
    }
  }

  chat(office,chatId,reply,windowId) {
    if (!office || reply?.stopped || !reply?.text?.trim()) return;
    this.show('Ответ в чате · '+office.name,reply.author || 'MinionHub',
      {kind:'chat',officeId:office.id,chatId,windowId});
  }

  sync(offices,approvals) {
    const next=new Map();
    const request=(key,title,body,target)=>{
      const note=this.requests.has(key) ? this.requests.get(key) :
        this.started ? this.show(title,body,target) : undefined;
      next.set(key,note);
    };
    for (const office of offices) {
      for (const task of office.tasks) {
        const {id:taskId,comments=[],cardId}=task;
        const officeId=office.id;
        const card=cardId+' · '+task.title;
        const key=officeId+'/'+taskId+'/';
        const target=kind=>({officeId,taskId,kind});
        if (!task.activeAgentId && !task.pendingFeedback) {
          if (task.status===AWAITING_APPROVAL) {
            request(key+'review','На вашу проверку · '+office.name,card,target('review'));
          } else if (task.status===CLARIFICATION && task.clarification?.commentId) {
            const round=task.clarification.commentId;
            if (comments.find(c=>c.id===round)?.questions?.some(q=>!q.answerId))
              request(key+round,'Нужен ваш ответ · '+office.name,card,target('question'));
          } else if (task.needsDecision) {
            request(key+'decision','Нужно ваше решение · '+office.name,card,target('decision'));
          }
        }
        const alert=task.dutyAlert;
        if (alert?.question && alert.status===task.status && alert.blocked===task.blocked && !task.needsDecision &&
            task.status!==CLARIFICATION && task.status!==AWAITING_APPROVAL)
          request(key+'duty/'+alert.question,'Вопрос дежурного · '+office.name,card,target('question'));

        const prior=this.cursors.get(task);
        const advice=task.advice?.at(-1);
        const answered=advice?.answer ? advice.id : undefined;
        const cursor={length:comments.length,answered};
        this.cursors.set(task,cursor);
        if (!prior) continue;
        for (let i=prior.length;i<comments.length;i++) {
          const comment=comments[i];
          if (comment.source!=='discussion' || !comment.agentId || comment.failed ||
              !comment.replyToId || !comment.text?.trim()) continue;
          const parent=comments.find(c=>c.id===comment.replyToId);
          if (parent?.author!=='Вы' || parent.agentId) continue;
          // Several agents can answer the same @mention. Announce it once.
          if (comments.some((c,index)=>index<i && c.source==='discussion' && c.agentId &&
              !c.failed && c.replyToId===parent.id && c.text?.trim())) continue;
          this.show('Ответ в обсуждении · '+cardId,comment.author+' · '+office.name,target('discussion'));
        }
        if (answered && prior.answered!==answered)
          this.show('Ответ в «Размышлениях» · '+cardId,advice.author+' · '+office.name,target('advice'));
      }
    }
    // The duty admin resolves pre-authorized actions before this snapshot.
    for (const {id,officeId,taskId,permission} of approvals) {
      const office=offices.find(o=>o.id===officeId);
      const task=office?.tasks.find(t=>t.id===taskId);
      if (task) request(id,'Нужно разрешение · '+office.name,task.cardId+' · '+(permission?.title || task.title),
        {officeId,taskId,kind:'permission',approvalId:id});
    }
    for (const [key,note] of this.requests) {
      if (!next.has(key) && note && this.live.delete(note)) {
        try { note.close(); } catch { this.failed('close'); }
      }
    }
    this.requests=next;
    this.started=true;
  }
}

module.exports={OfficeNotifications};
