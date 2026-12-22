const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');

const source=fs.readFileSync(require.resolve('../src/ui/quick-chat.js'),'utf8');

function openChat(storage=new Map()) {
  const calls=[], errors=[], events={};
  const office={id:'office',agents:[{id:'a',name:'Админ',role:'admin'},{id:'r',name:'Ревьюер'}]};
  const ui=vm.createContext({
    crypto, URLSearchParams, location:{search:''}, window:{addEventListener(){}},
    document:{addEventListener(name,callback){events[name]=callback;}},
    localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)},
    view:'board', selectedOffice:()=>office, message:text=>errors.push(text),
    invoke:async(action,data)=>{ assert.equal(action,'chat.ask'); calls.push(data); return {text:'OK'}; }
  });
  vm.runInContext(source,ui);
  ui.selectQuickChatProject(office.id);
  function create() {
    return vm.runInContext('chatHistory.unshift(newQuickChat()); activeChatId=chatHistory[0].id; activeQuickChat()',ui);
  }
  const chat=ui.activeQuickChat() || create();
  function choose(value) {
    events.change({target:{matches:()=>true,value,form:{dataset:{id:chat.id}}}});
  }
  const send=(value,target=chat)=>ui.sendQuickChat({dataset:{id:target.id},elements:{text:{value}}});
  return {chat,office,choose,send,create,calls,errors,ui};
}

test('a default recipient persists even on an empty chat, survives transfer and stays local to that chat',async()=>{
  const storage=new Map();
  const first=openChat(storage);
  first.choose('a');
  assert.equal(first.ui.quickChatTransfer().history[0].defaultAgentId,'a');
  const {chat,office,send,calls,create,ui}=openChat(storage);
  assert.equal(chat.id,first.chat.id);
  office.agents[0].name='Координатор';
  await send('Проверь карточку');
  await send('Привет',create());
  assert.deepEqual(calls.map(call=>call.agentId),['a',undefined]);
  office.id='second';
  ui.selectQuickChatProject(office.id);
  assert.equal(ui.activeQuickChat(),undefined);
});

test('explicit mention overrides only one message, clearing restores ordinary chat',async()=>{
  const storage=new Map();
  const {choose,send,calls,chat}=openChat(storage);
  choose('a');
  await send('@ревьюер, проверь');
  await send('Что осталось?');
  assert.deepEqual(calls.map(call=>[call.agentId,call.latestMessage]),[['r','@ревьюер, проверь'],['a','Что осталось?']]);
  assert.equal(chat.messages[0].mentionedName,'Ревьюер');
  assert.equal(chat.messages[2].mentionedName,undefined);
  choose('');
  const next=openChat(storage);
  await next.send('Привет');
  assert.equal(next.calls[0].agentId,undefined);
});

test('unavailable recipients do not redirect a message or discard its draft',async()=>{
  const {chat,choose,send,office,calls,errors}=openChat();
  choose('a');
  office.agents[1].enabled=false;
  await send('@Ревьюер, проверь');
  office.agents.shift();
  chat.draft='Проверь';
  await send(chat.draft);
  assert.equal(errors.length,2);
  assert.equal(calls.length,0);
  assert.equal(chat.draft,'Проверь');
  office.agents[0].enabled=true;
  await send('@Ревьюер, проверь');
  assert.equal(calls[0].agentId,'r');
});

test('a submitted admin instruction survives a reload without replay and is saved as a draft on failure',async()=>{
  const storage=new Map();
  const first=openChat(storage);
  first.choose('a');
  const pending=Promise.withResolvers();
  first.ui.invoke=()=>pending.promise;
  first.ui.shortError=e=>e.message;
  const text='Составь список задач и укажи порядок запуска';
  const sending=first.send(text);
  const reopened=openChat(storage);
  assert.equal(reopened.chat.messages.at(-1).text,text);
  assert.equal(reopened.calls.length,0);
  pending.reject(Error('Временный сбой'));
  await sending;
  const retry=openChat(storage);
  assert.equal(retry.chat.draft,text);
  assert.equal(retry.chat.messages.length,0);
});

test('draft selection survives reload and follows a one-off admin mention for one reply only',async()=>{
  const storage=new Map();
  const first=openChat(storage);
  const question={agentId:'a',officeId:'office',chatId:first.chat.id,ids:['draft']};
  first.ui.invoke=async()=>({author:'Админ',text:'Какие черновики удалить?',draftQuestion:question});
  await first.send('@Админ, удали черновики');
  const next=openChat(storage);
  await next.send('ВСЕ');
  await next.send('ВСЕ');
  assert.equal(next.calls[0].agentId,'a');
  assert.deepEqual(JSON.parse(JSON.stringify(next.calls[0].draftQuestion)),question);
  assert.equal(next.calls[1].draftQuestion,undefined);
  assert.equal(next.calls[1].agentId,undefined);
});

test('legacy repeated questions recover only the immediately preceding deletion exchange',async()=>{
  const {chat,send,calls,choose}=openChat();
  choose('a');
  const question={role:'assistant',author:'Админ',text:'Уточни, какие черновики нужно удалить.'};
  chat.messages.push({role:'user',text:'Удали черновики'},question,{role:'user',text:'ВСЕ'},question);
  await send('ВСЕ');
  const data=calls[0];
  const {draftDeletion}=require('../src/admin-draft-deletion.cjs');
  const removed=[];
  const opts={office:{id:data.officeId},agent:{name:'Админ',id:data.agentId},latest:data.latestMessage,
    chatId:data.chatId,question:data.draftQuestion,drafts:[{id:'one',cardId:'Test-1'}],
    scheduler:{remove:(...args)=>removed.push(args)},signal:new AbortController().signal};
  await draftDeletion(opts);
  assert.deepEqual(removed,[[data.officeId,['one'],{draftsOnly:true,signal:opts.signal}]]);
  chat.messages.push({role:'user',text:'Не удаляй черновики'},question);
  await send('ВСЕ');
  await draftDeletion({...opts,question:calls[1].draftQuestion});
  assert.equal(removed.length,1);
  chat.messages.push({role:'user',text:'Удали черновики'},question,{role:'user',text:'Стоп'},{role:'assistant',text:'ОК'});
  await send('ВСЕ');
  assert.equal(calls[2].draftQuestion,undefined);
});
