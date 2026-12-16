const test = require('node:test');
const assert = require('node:assert/strict');
const { createComputerUse } = require('../src/computer-use.cjs');

function fixture() {
  const events = [];
  const host = {
    status:()=>({screen:true,accessibility:true}),
    layout:()=>'primary', capture:async()=>({image:'data:image/png;base64,test',frame:{
      layout:'primary',width:720,height:450,bounds:{x:0,y:0,width:1440,height:900}
    }}),
    mouse:(...args)=>events.push(args), key:(...args)=>events.push(args), typeText:text=>events.push(text),
    focusApp:app=>events.push(app)
  };
  return {host,events,desktop:createComputerUse(host)};
}
test('screen, input and shortcuts follow the card approval and screenshot coordinates', async () => {
  const {host,events,desktop} = fixture();
  let approvals = 0;
  const session = desktop.session(new AbortController().signal,async()=>{approvals++;return true;});
  await assert.rejects(session.call({action:'click',x:1,y:1}),/снимок/);
  const shot = await session.call({action:'screenshot'});
  assert.match(shot.image,/^data:image\/png/);
  await session.call({action:'click',x:23,y:7});
  await session.call({action:'drag',x:0,y:0,endX:32,endY:45});
  await session.call({action:'key',key:'Command+Shift+S'});
  await session.call({action:'type',text:'Привет'});
  await assert.rejects(session.call({action:'click',x:720,y:2}),/вне/);
  await session.call({action:'focus_app',app:'Finder'});
  await assert.rejects(session.call({action:'type',text:'x'}),/снимок/);
  assert.deepEqual(events,[['click',46,14,0,0],['drag',0,0,64,90],[1,(1<<20)|(1<<17)],'Привет','Finder']);
  assert.equal(approvals,1);
  host.status=()=>({screen:true,accessibility:false});
  assert.match((await session.call({action:'screenshot'})).image,/^data:image/);
  await assert.rejects(session.call({action:'click',x:1,y:1}),/универсальный доступ/);
  host.status=()=>({screen:false,accessibility:true});
  await assert.rejects(session.call({action:'screenshot'}),/разрешите/);
  session.close();
  await assert.rejects(session.call({action:'screenshot'}),{name:'AbortError'});
});
test('desktop ownership ends on cancellation and denied sessions cannot capture', async () => {
  const {desktop} = fixture();
  const controller = new AbortController();
  const first = desktop.session(controller.signal);
  const second = desktop.session(new AbortController().signal);
  const denied = desktop.session(new AbortController().signal,async()=>false);
  await assert.rejects(denied.call({action:'screenshot'}),/отклонил/);
  await first.call({action:'screenshot'});
  let done = false;
  const waiting = second.call({action:'screenshot'}).then(()=>{done=true;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(done,false);
  controller.abort();
  await waiting;
  second.close();
  denied.close();
});

test('release hands the screen to the waiting card before the first run finishes', async () => {
  const {desktop,host} = fixture();
  const first = desktop.session(new AbortController().signal);
  const states=[];
  const second = desktop.session(new AbortController().signal, null, value=>states.push(value));
  await first.call({action:'screenshot'});
  const waiting = second.call({action:'screenshot'});
  assert.deepEqual(states,[true]);
  await first.call({action:'release'});
  await waiting;
  assert.deepEqual(states,[true,false]);
  host.status = () => ({screen:false,accessibility:false});
  await second.call({action:'release'});
  first.close();
  second.close();
});
