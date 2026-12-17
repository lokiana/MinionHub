const test = require('node:test')
const assert = require('node:assert/strict')
const Control = require('../src/card-control.cjs')
const {assigned} = require('../src/role-skills.cjs')

function start(t,runLimits) {
  const job={controller:new AbortController(),agent:{runLimits}}
  const guard=Control.guard(job,()=>job.controller.abort())
  t.after(()=>guard.close())
  return {job,guard}
}

test('a resumed thread only spends new requests, including separate child usage',t=>{
  const {guard,job}=start(t,{tokens:40})
  const last={inputTokens:100,cachedInputTokens:90,outputTokens:5,totalTokens:105}
  const total={inputTokens:1100,cachedInputTokens:990,outputTokens:55,totalTokens:1155}
  guard.count({total,last},'worker')
  guard.count({total,last},'worker')
  guard.count({total:last,last},'child')
  assert.equal(guard.usage.requests,2)
  assert.equal(guard.usage.newInputTokens,20)
  assert.equal(guard.usage.totalTokens,210)
  assert.ok(!job.stopReason)
  guard.count({total:{...total,inputTokens:1110,totalTokens:1165}},'worker')
  assert.match(job.stopReason,/токенов/)
  assert.equal(guard.usage.outputTokens,10)
  const next=start(t,{total:100})
  next.guard.count({total,last})
  assert.ok(next.job.controller.signal.aborted)
  assert.throws(()=>Control.limits({tokens:0}))
})

test('nested approvals suspend the clock only until both replies arrive',t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']})
  const {guard,job}=start(t,{minutes:1})
  t.mock.timers.tick(30000)
  guard.wait()
  guard.wait()
  guard.ready()
  t.mock.timers.tick(200000)
  guard.ready()
  t.mock.timers.tick(29999)
  assert.ok(!job.stopReason)
  t.mock.timers.tick(1)
  assert.match(job.stopReason,/времени/)
})

test('classify recoverable failures without treating diagnostics as task blockers or logging private output',()=>{
  assert.equal(Control.toolFailure('команда','no matches'),undefined)
  assert.equal(Control.toolFailure('office_read_project','aborted','ABORT_ERR'),undefined)
  for (const [tool,text,code,expected] of [
    ['команда','permission denied: private-data',undefined,/границы доступа/],
    ['команда','command not found: private-data',undefined,/аналог/],
    ['office_read_project','ENOENT: private-data','ENOENT',/office_list_project/],
    ['office_read_project','private-data','PROJECT_SCOPE',/officeContext/],
    ['office_git','ETIMEDOUT private-data',undefined,/дубликатов/],
    ['office_unity_check','private-data','UNITY_DENIED',/не запускайте Unity/],
    ['office_unity_check','private-data','UNITY_LICENSE',/не запускайте Unity/],
    ['office_unity_check','Metal unavailable: private-data',undefined,/другой/]
  ]) {
    const issue=Control.toolFailure(tool,text,code)
    assert.match(issue.hint,expected)
    assert.doesNotMatch(JSON.stringify(issue),/private-data/)
  }
})

test('card context is page-scoped, rejects a foreign id and respects the requesting agent reset',()=>{
  const comments=Array.from({length:25},(_,id)=>({id:String(id),text:'step '+id,author:'a'}))
  const task={cardId:'A-1',comments,contextResets:{one:{comment:'12'}}}
  const read=(id,offset)=>JSON.parse(Control.contextPage(task,{id},{offset}))
  assert.equal(read('one',0).next,10)
  assert.deepEqual(read('one',10).history.map(row=>row.text),['step 14','step 13'])
  assert.equal(read('two',20).history.length,5)
  assert.throws(()=>Control.contextPage(task,{id:'one'},{cardId:'B-1'}))
})

test('progress counts distinct criteria, unavailable conditions stop rework',()=>{
  const card={}
  const update=(a,b)=>Control.recordReview(card,{outcome:'changes',checks:[a,b].map((status,index)=>
    ({number:index+1,status,evidence:'receipt'}))},{},['a','b'])
  assert.equal(update('failed','failed'),undefined)
  assert.equal(update('passed','failed'),undefined)
  assert.match(update('passed','failed'),/без роста/)
  assert.match(update('passed','blocked'),/недоступна/)
  assert.match(Control.recordReview(card,{outcome:'complete',checks:[]},{},['a']),/не охватывает/)
})

test('all default profiles load role instructions, with opt-out and custom overrides',()=>{
  const expected={Текст:['edit-copy'],Код:['verify-code'],Изображения:['image-direction','image-review'],
    Контекст:['grill-me'],'3D':['blender-cli','blender-volume','blender-mesh-check','unity-cli-minionhub'],
    FX:['fx-preview','unity-cli-minionhub'],admin:['plan-cards'],reviewer:['verify-acceptance']}
  for (const [tag,names] of Object.entries(expected)) {
    const profile={role:['admin','reviewer'].includes(tag)?tag:'worker',tags:[tag]}
    assert.deepEqual(assigned(profile).map(s=>s.name),names)
    assert.ok(assigned(profile).every(s=>s.body.trim().length>100))
    assert.deepEqual(assigned({...profile,useRoleSkills:false}),[])
    assert.deepEqual(assigned(profile,[{name:names[0]}]).map(s=>s.name),names.slice(1))
  }
})

test('without criteria, the same review twice also stops the card',()=>{
  const task={}
  const review=summary=>Control.recordReview(task,{outcome:'changes',summary,checks:[]},{},[])
  assert.equal(review('Исправить ошибку'),undefined)
  assert.match(review('исправить   ошибку'),/повторил/)
})

test('one time extension respects suspended approvals and the original profile',t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']})
  const job={controller:new AbortController(),agent:{runLimits:{minutes:1}}}
  const extensions=[]
  const guard=Control.guard(job,()=>job.controller.abort(),(...args)=>extensions.push(args))
  t.after(()=>guard.close())
  t.mock.timers.tick(60000)
  assert.deepEqual(extensions,[['minutes',1,2]])
  guard.wait()
  t.mock.timers.tick(100000)
  guard.ready()
  t.mock.timers.tick(59999)
  assert.ok(!job.stopReason)
  t.mock.timers.tick(1)
  assert.match(job.stopReason,/2 мин/)
  assert.equal(job.agent.runLimits.minutes,1)
})
