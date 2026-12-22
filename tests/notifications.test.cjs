const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {OfficeNotifications}=require('../src/notifications.cjs');

function fixture(visible) {
  const notes=[],opened=[],errors=[];
  class Notification extends EventEmitter {
    static isSupported(){return true;}
    constructor(options){super();Object.assign(this,options);}
    show(){notes.push(this);}
    close(){this.closed=true;this.emit('close');}
  }
  const task={id:'task',cardId:'Game-5',title:'Проверить сцену',status:'To Do',comments:[]};
  const office={id:'office',name:'Game',tasks:[task]};
  const service=new OfficeNotifications({Notification,visible,open:t=>opened.push(t),failed:k=>errors.push(k)});
  const sync=(approvals=[])=>service.sync([office],approvals);
  return {task,office,notes,opened,sync,service,errors,Notification};
}

test('no startup replay, internal review or progress notifications, one per handoff to user',()=>{
  const {task,notes,opened,sync}=fixture();
  task.status='Awaiting Approval';
  task.comments.push({id:'msg',author:'Вы'},{source:'discussion',agentId:'agent',replyToId:'msg',text:'Старый ответ'});
  sync();
  sync();
  task.status='In Progress';
  sync();
  task.status='Review / Testing';
  task.comments.push({source:'worker',agentId:'agent',text:'Отчёт'});
  sync();
  task.activeAgentId='reviewer';
  task.status='Awaiting Approval';
  sync();
  assert.equal(notes.length,0);
  delete task.activeAgentId;
  sync();
  sync();
  assert.equal(notes.length,1);
  notes[0].emit('click');
  assert.deepEqual(opened,[{kind:'review',taskId:'task',officeId:'office'}]);
  task.status='Review / Testing';
  sync();
  task.status='Awaiting Approval';
  sync();
  assert.equal(notes.length,2);
  task.status='Done';
  sync();
  assert.equal(notes[1].closed,true);
});

test('one question per clarification round, no duplicate duty alert, no generic pauses',()=>{
  const {task,notes,sync}=fixture();
  sync();
  task.status='Clarification';
  task.clarification={commentId:'round'};
  task.comments.push({id:'round',questions:[{id:'one'},{id:'two'}]});
  task.dutyAlert={status:task.status,text:'Ответьте на вопросы агента в карточке.'};
  sync();
  task.comments[0].questions[0].answerId='yes';
  sync();
  assert.equal(notes.length,1);
  task.status='In Progress';
  task.held=true;
  task.dutyAlert={status:task.status,text:'Остановка'};
  sync();
  assert.equal(notes[0].closed,true);
  assert.equal(notes.length,1);
  task.dutyAlert.question='run';
  sync();
  sync();
  assert.equal(notes.length,2);
});

test('only permissions still awaiting a human, never raw command details',()=>{
  const {notes,opened,sync}=fixture();
  sync();
  const request={id:'manual',officeId:'office',taskId:'task',permission:{title:'Unity GPUProfile'},detail:'private'};
  sync([request]);
  sync([request]);
  assert.equal(notes.length,1);
  assert.match(notes[0].body,/GPUProfile/);
  assert.doesNotMatch(notes[0].body,/private/);
  notes[0].emit('click');
  assert.equal(opened[0].approvalId,'manual');
  sync();
  assert.equal(notes.length,1);
});

test('no agent-to-agent chat, service logs, failure or extra @mention replies',()=>{
  const {task,notes,opened,sync}=fixture();
  sync();
  const reply={agentId:'a',source:'discussion',author:'Ответчик',text:'private'};
  task.comments.push({id:'user',author:'Вы'},{id:'peer',author:'Агент',agentId:'b'},
    {id:'fake',author:'Вы',agentId:'fake'},{...reply,replyToId:'peer'},{...reply,replyToId:'fake'},
    {...reply,replyToId:'user',source:'duty-admin'},{...reply,source:'review'},
    {...reply,source:'unity-test'},reply,{...reply,replyToId:'user',failed:true});
  sync();
  assert.equal(notes.length,0);
  task.comments.push({...reply,replyToId:'user'});
  sync();
  task.comments.push({...reply,agentId:'b',replyToId:'user'});
  sync();
  assert.equal(notes.length,1);
  assert.doesNotMatch(notes[0].body,/private/);
  notes[0].emit('click');
  assert.equal(opened[0].kind,'discussion');
});

test('private advice and project chat notify only for completed replies outside the visible chat',()=>{
  const {service,task,office,notes,opened,sync}=fixture(t=>t.chatId==='visible'||t.kind==='discussion');
  sync();
  task.comments.push({id:'user',author:'Вы'},{agentId:'a',source:'discussion',replyToId:'user',text:'Visible'});
  task.advice=[{id:'turn',author:'Автор',question:'Вопрос'}];
  sync();
  service.chat(office,'other',{stopped:true},3);
  service.chat(office,'other',{text:' '},3);
  service.chat(office,'visible',{text:'secret'},3);
  assert.equal(notes.length,0);
  task.advice[0].answer='secret';
  sync();
  sync();
  service.chat(office,'other',{text:'secret',author:'Автор'},3);
  assert.equal(notes.length,2);
  notes.forEach(note=>note.emit('click'));
  assert.equal(opened[0].kind,'advice');
  assert.deepEqual(opened[1],{kind:'chat',officeId:'office',chatId:'other',windowId:3});
  assert.ok(notes.every(note=>!note.body.includes('secret')));
});

test('unavailable system notifications do not interrupt a chat or trigger retries',()=>{
  const {Notification,service,office,errors,notes}=fixture();
  Notification.isSupported=()=>false;
  service.chat(office,'id',{text:'OK'});
  assert.equal(notes.length,0);
  Notification.isSupported=()=>true;
  service.chat(office,'id',{text:'OK'});
  notes[0].emit('failed',{},'denied');
  assert.deepEqual(errors,['chat']);
  assert.equal(service.live.size,0);
});
