const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { Store } = require('../src/store.cjs')
const { Scheduler } = require('../src/scheduler.cjs')
const { resultVersions } = require('../src/results.cjs')

const accepted = (summary = 'Готовый текст', files = []) => ({
  text: JSON.stringify({ outcome: 'complete', summary, files }), images: []
})
function passedReview(opts, summary='Проверено') {
  const {criteriaByNumber}=JSON.parse(opts.prompt.split('\n\n').at(-1))
  assert.ok(opts.outputSchema.required.includes('checks'))
  const checks=criteriaByNumber.map((item,i)=>({number:i+1,status:'passed',evidence:'Проверен пункт '+item}))
  return {text:JSON.stringify({outcome:'complete',summary,files:[],questions:[],checks}),images:[]}
}
const rejected = () => ({ text: JSON.stringify({ outcome: 'changes', summary: 'Исправьте результат', files: [] }) })
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmWQAAAAASUVORK5CYII='

function fixture(t, execute, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentoffice-test-'))
  const store = new Store(path.join(root, 'data'), path.join(root, 'local'))
  const office = store.state.offices[0]
  const project = path.join(root, 'project')
  fs.mkdirSync(project)
  store.bind(office.id, project)
  const calls = []
  const scheduler = new Scheduler({ ...options, store, bridge: { run: async options => {
    calls.push(options)
    return execute ? execute(options, calls.length) : accepted()
  } } })
  t.after(async () => {
    await scheduler.stop()
    assert.equal(path.dirname(root), os.tmpdir())
    fs.rmSync(root, { recursive: true, force: true })
  })
  function card(fields = {}, owner = office) {
    const { id } = store.saveTask(owner.id, { title: 'Тестовая задача', description: 'Подготовьте результат.',
      tags: ['Текст'], kind: 'text', ...fields })
    const task = store.task(owner.id, id)
    task.status = 'To Do'
    return task
  }
  return { store, office, project, calls, scheduler, card }
}

function markReviewed(task) {
  for (const file of task.outputs) file.batchId='reviewed'
  task.comments.push({id:'delivery',author:'Worker',result:{batchId:'reviewed'}},{id:'review',author:'Reviewer',source:'review',outcome:'complete'})
}

test('discussion mentions route replies and only a direct Admin request creates linked drafts', async t => {
  const draft = { title:'Черновик следующего шага', description:'Подготовить общий вид.', kind:'image',
    assignedAgentId:'unknown', criteria:['Виден старт трассы.','Видно три препятствия.'], audience:'', textFormat:'',
    referenceUrls:['https://example.com/catalog/pack','https://example.com/unverified'] }
  const f = fixture(t,opts=>{
    assert.equal(opts.writable,false)
    const input=JSON.parse(opts.prompt.split('\n\n').at(-1))
    if (input.executors) {
      assert.equal(opts.model,'assigned-admin-model')
      assert.equal(opts.effort,'high')
      assert.ok(input.executors.some(agent=>agent.kinds.includes('image')))
      assert.deepEqual(input.sourceMaterials,['Обзор.md','Палитра.png'])
      assert.equal(opts.images.length,1)
    } else {
      assert.equal(opts.model,'gpt-6.1-terra')
      assert.equal(opts.effort,'low')
    }
    return { text: JSON.stringify({ reply:'Короткий ответ.', drafts:[draft] }) }
  }, { getModels:()=>[{id:'gpt-6.1-terra',efforts:['low']}], referencePreview:async url=>{
    assert.equal(url,'https://example.com/catalog/pack')
    return { name:'Превью.png', bytes:Buffer.from(png,'base64') }
  } })
  const task = f.card()
  const report = path.join(f.project,'source.md')
  const photo = path.join(f.project,'reference.png')
  fs.writeFileSync(report,'Ссылка на пак: https://example.com/catalog/pack')
  fs.writeFileSync(photo,Buffer.from(png,'base64'))
  task.status = 'Created'
  f.store.addFile(f.office.id,task.id,photo,'Палитра.png',false)
  f.store.addOutput(f.office.id,task.id,report,'Обзор.md')
  markReviewed(task)
  task.status = 'Awaiting Approval'
  const editor = f.office.agents.find(agent=>agent.name==='Редактор текста')
  const admin = f.office.agents.find(agent=>agent.role==='admin')
  Object.assign(admin,{model:'assigned-admin-model',effort:'high'})
  f.store.sendComment(task,{ text:'@Редактор текста, почему так? @Админ, какие могут быть задачи?', discuss:true })
  const message = task.comments.at(-1)
  assert.deepEqual(new Set(message.discussionPending),new Set([editor.id,admin.id]))
  assert.equal(message.readAt,undefined)
  await f.scheduler.tick()
  assert.ok(task.comments.find(comment=>comment.id===message.id).readAt)
  const reopened = new Store(f.store.dataRoot, f.store.localRoot)
  assert.ok(reopened.task(f.office.id,task.id).comments.find(comment=>comment.id===message.id).readAt)
  await f.scheduler.tick()
  assert.equal(f.office.tasks.length,1)
  assert.equal(task.comments.filter(comment=>comment.replyToId===message.id).length,2)
  f.store.sendComment(task,{ text:'@Админ оформи новые задачи по обсуждению.', discuss:true })
  await f.scheduler.tick()
  const created = f.office.tasks.at(-1)
  assert.equal(created.title,draft.title)
  assert.equal(created.status,'Created')
  assert.equal(created.assignedAgentId,f.office.agents.find(agent=>agent.name==='Генератор изображений').id)
  assert.equal(created.criteria,draft.criteria.join('\n'))
  assert.deepEqual(created.relatedIds,[task.id])
  assert.deepEqual(created.refs,['https://example.com/catalog/pack'])
  assert.deepEqual(created.attachments.map(file=>file.name),['Обзор.md','Палитра.png','Превью.png'])
  assert.deepEqual(fs.readFileSync(f.store.file(f.office.id,created.id,created.attachments[1].id,'input')),fs.readFileSync(photo))
  assert.equal(task.status,'Awaiting Approval')
  assert.match(task.comments.at(-1).text,new RegExp(created.title))
  f.store.sendComment(task,{ text:'А почему выбрали общий вид?', discuss:true })
  await f.scheduler.tick()
  assert.equal(task.comments.at(-1).agentId,admin.id)
  assert.equal(f.office.tasks.length,2)
})

test('a full-access discussion commits in the card checkout and honors the profile command mode', async t => {
  const {execFileSync}=require('node:child_process')
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
  const f=fixture(t,opts=>{
    assert.equal(opts.cwd,checkout)
    assert.equal(opts.writable,true)
    assert.equal(opts.fullAccess,true)
    assert.equal(opts.approvalMode,'ask')
    assert.equal(opts.model,'worker-model')
    assert.equal(git(opts.cwd,'branch','--show-current'),task.gitBranch)
    git(opts.cwd,'-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','Card update','--','feature.txt')
    return {text:JSON.stringify({reply:git(opts.cwd,'rev-parse','HEAD'),drafts:[]})}
  })
  git(f.project,'init','-q','-b','main')
  fs.writeFileSync(path.join(f.project,'feature.txt'),'base')
  git(f.project,'add','feature.txt')
  git(f.project,'-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','base')
  const base=git(f.project,'rev-parse','HEAD')
  const task=f.card({kind:'code'})
  task.status='Awaiting Approval'
  task.gitBranch=task.branchWorkspace='feature'
  task.managedWorktreeId=null
  const {folder:checkout}=await require('../src/project-git.cjs').cardWorktree({root:f.project,localRoot:f.store.localRoot,
    officeId:f.office.id,taskId:task.id,name:'feature',create:true})
  fs.writeFileSync(path.join(checkout,'feature.txt'),'updated')
  const agent=f.office.agents.find(a=>a.name==='Разработчик')
  Object.assign(agent,{writable:true,fullAccess:true,approvalMode:'ask',model:'worker-model'})
  f.store.sendComment(task,{text:'@Разработчик сделай коммит',discuss:true})
  await f.scheduler.tick()
  assert.equal(git(f.project,'rev-parse','HEAD'),base)
  assert.notEqual(git(checkout,'rev-parse','HEAD'),base)
  assert.equal(task.comments.at(-1).text,git(checkout,'rev-parse','HEAD'))
  assert.equal(task.status,'Awaiting Approval')
})

test('Admin adds references to the existing card and executes a confirmed bulk draft request once', async t => {
  const url='https://example.com/catalog/trees'
  const f=fixture(t,opts=>{
    const input=JSON.parse(opts.prompt.split('\n\n').at(-1))
    if(input.attachmentTarget) {
      assert.equal(input.attachmentTarget,task.cardId)
      assert.ok(input.documents.some(document=>document.text.includes(url)))
      return {text:JSON.stringify({reply:'Приложу материалы.',drafts:[],attachmentUrls:[url]})}
    }
    assert.match(input.instruction,/сделай карточки/i)
    return {text:JSON.stringify({reply:'Длинный список не должен попасть в ответ.',attachmentUrls:[],
      drafts:Array.from({length:16},(_,i)=>({title:'Референс '+(i+1),description:'Показать нужный предмет.',
        kind:'image',criteria:['Предмет полностью виден.'],referenceUrls:[]}))})}
  },{referencePreview:async()=>({name:'Деревья.png',bytes:Buffer.from(png,'base64')})})
  const report=f.card({title:'Обзор'})
  report.status='Done'
  const reportFile=path.join(f.project,'review.md')
  fs.writeFileSync(reportFile,'Фото деревьев: '+url)
  f.store.addOutput(f.office.id,report.id,reportFile,'Обзор.md')
  markReviewed(report)
  const task=f.card({title:'Готовое ТЗ',relatedIds:[report.id]})
  task.status='Awaiting Approval'
  f.store.sendComment(task,{text:'@Админ приложи обзор и фото',discuss:true})
  await f.scheduler.tick()
  assert.equal(f.office.tasks.length,2)
  assert.equal(task.status,'Awaiting Approval')
  assert.deepEqual(task.attachments.map(file=>file.name),['Обзор.md','Деревья.png'])
  f.store.sendComment(task,{text:'@Админ приложи обзор и фото',discuss:true})
  await f.scheduler.tick()
  assert.equal(task.attachments.length,2)
  f.store.sendComment(task,{text:'сделай карточки',discuss:false})
  f.store.sendComment(task,{text:'@Админ Делай',discuss:true})
  await f.scheduler.tick()
  assert.equal(f.office.tasks.filter(card=>card.status==='Created').length,16)
  assert.equal(task.comments.at(-1).text,'Черновики созданы (16).')
  f.store.sendComment(task,{text:'@Админ Делай',discuss:true})
  await f.scheduler.tick()
  assert.equal(f.office.tasks.length,18)
  assert.equal(task.comments.at(-1).text,'Последнее поручение уже выполнено.')
})

test('manual review keeps objections for the user without scheduling rework', async t => {
  const {card,office,store,scheduler,calls}=fixture(t,(_options,n)=>n===2?rejected():accepted());
  const reviewer=office.agents.find(agent=>agent.role==='reviewer');
  store.saveAgent(office.id,{...reviewer,autoRework:false});
  const task=card();
  await scheduler.tick();
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(task.status,'Awaiting Approval');
  assert.equal(calls.length,2);
  assert.equal(task.comments.findLast(comment=>comment.source==='review')?.manualDecision,true);
  assert.equal(task.revisionRequest,undefined);
});

test('the worker and reviewer receive filled task parameters and the selected acceptance criteria', async t => {
  const f=fixture(t,opts=>{
    const brief=JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.deepEqual(brief.requirements,{'Вид текста':'Бриф','Кто будет читать текст':'3D-художник'})
    assert.match(brief.acceptance,/Отдельно описать анимацию/)
    assert.doesNotMatch(brief.acceptance,/орфографию|Формат|объём/)
    return opts.outputSchema.properties.checks ? passedReview(opts) : accepted()
  })
  const task=f.card({parameters:{genre:'Бриф',audience:'3D-художник',length:'1–2 страницы',format:' '},suggestedCriteria:['length'],criteria:'Отдельно описать анимацию.'})
  await f.scheduler.tick()
  await f.scheduler.tick()
  assert.equal(task.status,'Awaiting Approval')
  assert.equal(f.calls.length,2)
})

test('a named executor gets the assigned card while a separate reviewer still checks it', async t => {
  const {store,office,scheduler,calls}=fixture(t)
  const picked=store.saveAgent(office.id,{name:'Выбранный исполнитель',role:'worker',tags:['Текст','Изображения']}).id
  const image=office.agents.find(agent=>agent.role==='worker' && agent.tags.includes('Изображения') && agent.id!==picked)
  const reviewer=office.agents.find(agent=>agent.role==='reviewer')
  const inferred=store.saveTask(office.id,{title:'Нарисовать',assignedAgentId:image.id,kind:'text'})
  assert.equal(store.task(office.id,inferred.id).kind,'image')
  assert.deepEqual(store.task(office.id,inferred.id).tags,['Изображения'])
  assert.throws(()=>store.saveTask(office.id,{title:'Проверить',assignedAgentId:reviewer.id}),/доступного исполнителя/)
  assert.throws(()=>store.saveTask(office.id,{title:'Смоделировать',assignedAgentId:picked,kind:'3d'}),/тип работы/)
  const {id}=store.saveTask(office.id,{title:'Написать',assignedAgentId:picked,kind:'text'})
  const task=store.task(office.id,id)
  task.status='To Do'
  await scheduler.tick()
  assert.equal(task.workerId,picked)
  assert.match(calls[0].prompt,/Выбранный исполнитель/)
  await scheduler.tick()
  assert.equal(task.reviewerId,reviewer.id)
  assert.equal(task.status,'Awaiting Approval')
  const waiting=store.saveTask(office.id,{title:'Следующая задача',assignedAgentId:picked,kind:'text'})
  const queued=store.task(office.id,waiting.id)
  queued.status='To Do'
  const worker=office.agents.find(agent=>agent.id===picked)
  store.saveAgent(office.id,{...worker,enabled:false})
  await scheduler.tick()
  assert.equal(queued.status,'To Do')
  assert.match(queued.blocked,/выбранного исполнителя/)
  assert.equal(calls.length,2)
})

test('one image generator starts two isolated cards and leaves the third queued', async t => {
  const bothStarted = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const f = fixture(t, async (options, index) => {
    if (index === 2) bothStarted.resolve()
    if (index <= 2) await finish.promise
    return options.writable ? { ...accepted(), images: [{ base64: png }] } : accepted()
  })
  const tasks = [1, 2, 3].map(index => f.card({ title: 'Изображение ' + index, kind: 'image', tags: ['Изображения'] }))
  const first = f.scheduler.tick()
  try {
    assert.deepEqual(tasks.map(task => task.status), ['In Progress', 'In Progress', 'To Do'])
    assert.equal(tasks[0].activeAgentId, tasks[1].activeAgentId)
    await bothStarted.promise
    assert.notEqual(f.calls[0].cwd, f.calls[1].cwd)
  } finally {
    finish.resolve()
    await first
  }
  assert.deepEqual(tasks.map(task => task.status), ['Review / Testing', 'Review / Testing', 'To Do'])
  await f.scheduler.tick()
  assert.equal(tasks[0].status, 'Awaiting Approval')
  assert.equal(tasks[1].status, 'Review / Testing')
  assert.equal(tasks[2].status, 'Review / Testing')
})

test('a reviewed Markdown delivery keeps both file versions and the human revision request after restart', async t => {
  const name = 'brief.md'
  let revision = 0
  const { scheduler, store, office, project, card } = fixture(t, opts => {
    if (!opts.outputSchema.required.includes('resultText')) return accepted('Проверено')
    ++revision
    if (revision === 2) assert.match(opts.prompt, /Добавить палитру/)
    fs.writeFileSync(path.join(opts.cwd, name), 'Документ ' + revision)
    return accepted('Обновил документ', [name])
  })
  const task = card({ kind: 'code', tags: ['Код'] })
  await scheduler.tick()
  await scheduler.tick()
  const feedback = store.addComment(task, 'Вы', 'Добавить палитру')
  store.addComment(task, 'Исполнитель', 'Понял задачу.')
  store.requestRevision(office.id, task, '', [], [], undefined, feedback.id)
  assert.equal(task.revisionRequest, feedback.id)
  assert.throws(() => store.requestRevision(office.id, task, 'Повтор'), /Дождитесь результата/)
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
  const loaded = new Store(store.dataRoot, store.localRoot)
  const saved = loaded.task(office.id, task.id)
  const versions = resultVersions(saved)
  assert.equal(versions.length, 2)
  assert.equal(saved.comments.find(c => c.id === versions[1].request).text, 'Добавить палитру')
  assert.equal(fs.readFileSync(path.join(project, name), 'utf8'), 'Документ 2')
  for (const [index, version] of versions.entries()) {
    const [file] = version.files
    assert.equal(file.relativePath, name)
    assert.equal(fs.readFileSync(loaded.file(office.id, task.id, file.id, 'output'), 'utf8'), 'Документ ' + (index + 1))
  }
})

test('legacy Markdown links preserve the pre-revision file and exclude clarification messages from result history', t => {
  const { store, office, project, card } = fixture(t)
  const task = card({ kind: 'code', tags: ['Код'] })
  Object.assign(task, { status: 'Done', codeFiles: ['ТЗ.md'] })
  const worker = office.agents.find(a => a.role === 'worker')
  const report = text => { store.addComment(task, worker.name, text); task.comments.at(-1).agentId = worker.id }
  report('Нужно уточнение')
  store.addComment(task, 'Офис', 'Требуется уточнение: …')
  report('Исходное ТЗ')
  store.addComment(task, 'Офис', 'Агент проверяет результат: Ревьюер.')
  fs.writeFileSync(path.join(project, 'ТЗ.md'), 'Первоначальный файл')
  assert.equal(resultVersions(task).length, 1)
  assert.throws(() => store.projectResultFile(office.id, task, '../outside.md'))
  store.requestRevision(office.id, task, 'Уточни требования')
  fs.writeFileSync(path.join(project, 'ТЗ.md'), 'Новая редакция')
  const [first] = resultVersions(task)
  assert.equal(first.body, 'Исходное ТЗ')
  assert.ok(first.capturedAt)
  assert.equal(fs.readFileSync(store.file(office.id, task.id, first.files[0].id, 'output'), 'utf8'), 'Первоначальный файл')
})

test('Unity tests target applied code, scoped work waits for review and other cards keep the sandbox', { skip: process.platform !== 'win32' }, async t => {
  const { project, calls, scheduler, card } = fixture(t)
  fs.mkdirSync(path.join(project, 'ProjectSettings'))
  fs.mkdirSync(path.join(project, 'Assets'))
  fs.writeFileSync(path.join(project, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.3.23f1\n')
  fs.writeFileSync(path.join(project, 'Assets', 'Example.cs'), '// fixture')
  const scoped = card({ kind: 'code', tags: ['Код'], refs: ['Assets/Example.cs'] })
  const hasTool = run => run.dynamicTools.some(tool => tool.name === 'office_unity_tests')
  await scheduler.tick()
  assert.equal(scoped.status, 'Review / Testing')
  assert.equal(calls[0].unityProject, true)
  assert.equal(hasTool(calls[0]), false)
  scoped.comments.push(
    { author: 'Офис', text: 'obsolete-test-receipt', source: 'unity-test', attempt: 1, queuedAt: 'previous-queue' },
    { author: 'Офис', text: 'outdated-attempt', source: 'unity-test', attempt: 0, queuedAt: '' },
    { author: 'Офис', text: 'current-test-receipt', source: 'unity-test', attempt: scoped.attempts, queuedAt: '' }
  )
  await scheduler.tick()
  assert.equal(scoped.status, 'Awaiting Approval')
  assert.equal(hasTool(calls[1]), true)
  assert.match(calls[1].prompt, /current-test-receipt/)
  assert.doesNotMatch(calls[1].prompt, /obsolete-test-receipt|outdated-attempt/)
  card({ kind: 'code', tags: ['Код'] })
  card({ kind: 'text', tags: ['Текст'] })
  await scheduler.tick()
  assert.ok(calls.slice(2).every(run => run.unityProject))
  assert.ok(calls.slice(2).some(run => run.cwd === fs.realpathSync.native(project) && hasTool(run)))
  assert.ok(calls.slice(2).some(run => run.cwd !== fs.realpathSync.native(project) && !hasTool(run)))
})

test('only To Do is claimed, all tags must match, project binding is required', async t => {
  const { store, office, calls, scheduler, card } = fixture(t)
  const created = card()
  created.status = 'Created'
  const partial = card({ tags: ['Изображения', 'Текст'] })
  const noTags = card({ tags: [] })
  const text = card()
  const unboundOffice = store.office(store.createOffice('Без проекта').id)
  const unbound = card({}, unboundOffice)
  await scheduler.tick()
  assert.equal(created.status, 'Created')
  assert.equal(partial.status, 'To Do')
  assert.match(partial.blocked, /тегами/)
  assert.equal(noTags.status, 'To Do')
  assert.equal(unbound.status, 'To Do')
  assert.match(unbound.blocked, /папку/)
  assert.equal(text.status, 'Review / Testing')
  await scheduler.tick()
  assert.equal(text.status, 'Awaiting Approval')
  assert.notEqual(text.workerId, text.reviewerId)
  assert.equal(calls.length, 2)
  assert.equal(text.comments.filter(c => office.agents.some(a => a.name === c.author)).length, 2)
})

test('workers and reviewers of a scoped card see shared office instructions and goals', async t => {
  const f = fixture(t, async opts => {
    assert.match(opts.prompt, /Сделать офисный прототип/)
    const {officeContext}=JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.ok(officeContext.documents.some(d=>d.path==='Инструкции/brief.md' && d.text==='Общий формат проекта'))
    assert.match(opts.prompt, /"path":"Инструкции","hasMaterials":true/)
    assert.ok(opts.dynamicTools.some(tool => tool.name === 'office_read_project'))
    const result = JSON.parse(await opts.onTool('office_read_project', { path: 'Инструкции/brief.md' }))
    assert.equal(result.text, 'Общий формат проекта')
    await assert.rejects(opts.onTool('office_read_project', { path: 'private.md' }), /только папки материалов/)
    return accepted()
  })
  const { store, office, project, card, scheduler } = f
  fs.writeFileSync(path.join(project, 'main.js'), '// test')
  fs.writeFileSync(path.join(project, 'private.md'), 'out of scope')
  fs.writeFileSync(path.join(project, 'Инструкции', 'brief.md'), 'Общий формат проекта')
  store.saveOfficeProfile(office.id, { name:office.name, description:'Сделать офисный прототип' })
  const task = card({ kind:'code', tags:['Код'], refs:['main.js'] })
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
  assert.equal(f.calls.length, 2)
})

test('only an enabled worker with the exact unordered tag set can claim a card', async t => {
  const { office, scheduler, card, calls } = fixture(t)
  const [worker, reviewer] = office.agents
  const tags = ['Код', 'FX']
  const exact = { ...worker, id: 'exact', tags: [...tags].reverse(), enabled: false }
  office.agents = [
    { ...worker, id: 'broad', tags: [...tags, '3D'] },
    { ...worker, id: 'partial', tags: ['Код'] },
    { ...reviewer, id: 'review-only', tags },
    { ...worker, id: 'unknown-role', role: 'image', tags },
    exact, reviewer
  ]
  const task = card({ tags })
  await scheduler.tick()
  assert.equal(task.status, 'To Do')
  assert.match(task.blocked, /точно такими же тегами/)
  assert.equal(calls.length, 0)
  exact.enabled = true
  await scheduler.tick()
  assert.equal(task.workerId, exact.id)
  assert.equal(task.status, 'Review / Testing')
  office.agents.find(a => a.id === 'review-only').enabled = false
  await scheduler.tick()
  assert.equal(task.reviewerId, reviewer.id)
  assert.equal(task.status, 'Awaiting Approval')
})

test('rework waits when the original worker no longer has the exact tags', async t => {
  const { office, scheduler, card, calls } = fixture(t, (_options, n) => n === 2 ? rejected() : accepted())
  const task = card({ tags: ['Код'] })
  await scheduler.tick()
  const worker = office.agents.find(a => a.id === task.workerId)
  await scheduler.tick()
  assert.equal(task.reworkPending, true)
  worker.tags.push('3D')
  office.agents.push({ ...worker, id: 'another-worker', tags: ['Код'] })
  await scheduler.tick()
  assert.equal(calls.length, 2)
  assert.match(task.blocked, /прежнего исполнителя/)
  worker.tags = ['Код']
  await scheduler.tick()
  assert.equal(task.workerId, worker.id)
  assert.equal(task.status, 'Review / Testing')
})

test('scoped code retains an exclusive project lock across offices through review and rework', async t => {
  let revisions = 0
  const ctx = fixture(t, async (opts, call) => {
    assert.equal(fs.existsSync(path.join(opts.cwd, 'unrelated.txt')), false)
    if (opts.writable) {
      revisions++
      fs.writeFileSync(path.join(opts.cwd, 'target.txt'), 'v' + revisions)
    }
    return call === 2 ? rejected() : accepted()
  })
  const { card, store, project, scheduler, calls } = ctx
  fs.writeFileSync(path.join(project, 'target.txt'), 'original')
  fs.writeFileSync(path.join(project, 'unrelated.txt'), 'private')
  const fields = { kind: 'code', tags: ['Код'], refs: ['target.txt'] }
  const a = card(fields)
  const bOffice = store.office(store.createOffice('Второй').id)
  store.bind(bOffice.id, project)
  const b = card(fields, bOffice)
  await scheduler.tick()
  assert.equal(calls.length, 1)
  assert.equal(b.status, 'To Do')
  assert.match(a.projectLock, /^[0-9a-f]{64}$/)
  assert.equal(fs.readFileSync(path.join(project, 'target.txt'), 'utf8'), 'v1')
  await scheduler.tick()
  assert.equal(a.status, 'In Progress')
  assert.equal(b.status, 'To Do')
  await scheduler.tick()
  assert.equal(a.status, 'Review / Testing')
  assert.equal(a.attempts, 2)
  await scheduler.tick()
  assert.equal(a.status, 'Awaiting Approval')
  assert.equal(a.projectLock, undefined)
  await scheduler.tick()
  assert.equal(b.status, 'Review / Testing')
})

test('missing code paths use the whole physical project with a fresh worker and independent review', async t => {
  const { card, scheduler, calls, project } = fixture(t, opts => {
    assert.equal(opts.cwd, fs.realpathSync.native(project))
    assert.ok(!opts.dynamicTools.some(t => t.name === 'ask_office_agent'))
    if (opts.writable) fs.writeFileSync(path.join(opts.cwd, 'new.txt'), 'whole-project edit')
    else assert.equal(fs.readFileSync(path.join(opts.cwd, 'new.txt'), 'utf8'), 'whole-project edit')
    return accepted('Проверка', ['new.txt'])
  })
  const task = card({ kind: 'code', tags: ['Код'] })
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
  assert.equal(calls.length, 2)
})

test('project list/read tools preserve scoped outputs, skip linked and nested runtime/state files and accept attachments as references', async t => {
  const f = fixture(t, async opts => {
    assert.notEqual(opts.cwd, project)
    assert.equal(opts.projectReadRoot, project)
    const listed = JSON.parse(await opts.onTool('office_list_project', { path: '.' })).entries.map(e => e.name)
    assert.ok(listed.includes('source.txt'))
    assert.ok(!listed.includes('runtime') && !listed.includes('data') && !listed.includes('local') && !listed.includes('link'))
    await assert.rejects(opts.onTool('office_read_project', { path: 'data/office.json' }), /Служебная/)
    await assert.rejects(opts.onTool('office_read_project', { path: 'runtime/private.txt' }), /Служебная/)
    await assert.rejects(opts.onTool('office_read_project', { path: '../other' }), /относительный/)
    await assert.rejects(opts.onTool('office_read_project', { path: 'link/office.json' }), /ссылка/)
    assert.equal(JSON.parse(await opts.onTool('office_read_project', { path: 'source.txt' })).text, 'project contents')
    const staged = JSON.parse(await opts.onTool('office_read_project', { path: 'source.txt', copyToWorkspace: true })).file
    assert.equal(fs.readFileSync(path.join(opts.cwd, staged), 'utf8'), 'project contents')
    assert.ok(opts.prompt.includes('attached.txt'))
    return accepted()
  })
  const project = fs.realpathSync.native(path.dirname(f.store.dataRoot))
  f.store.bind(f.office.id, project)
  f.scheduler.runtimeRoot = path.join(project, 'runtime')
  fs.mkdirSync(f.scheduler.runtimeRoot)
  fs.writeFileSync(path.join(project, 'runtime', 'private.txt'), 'not a project input')
  fs.writeFileSync(path.join(project, 'source.txt'), 'project contents')
  fs.symlinkSync(f.store.dataRoot, path.join(project, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  const task = f.card({ refs: ['https://example.org/brief'] })
  task.status = 'Created'
  f.store.addFile(f.office.id, task.id, path.join(project, 'source.txt'), 'attached.txt', false)
  task.status = 'To Do'
  await f.scheduler.tick()
  assert.equal(task.status, 'Review / Testing', task.blocked)
})

test('native code uses a nested portable project, and a colocated runtime leaves user resources accessible', async t => {
  let didWrite = false
  const f = fixture(t, async opts => {
    assert.equal(opts.cwd, project)
    if (f.scheduler.runtimeRoot === project) {
      const listed = JSON.parse(await opts.onTool('office_list_project', { path: 'resources' })).entries.map(e => e.name)
      assert.deepEqual(listed, ['textures'])
    } else {
      assert.ok(opts.excludedRoots.includes(runtime))
      assert.ok(opts.prompt.includes('minion-runtime'))
    }
    if (opts.writable) { fs.writeFileSync(path.join(opts.cwd, 'result'), 'result'); didWrite = true }
    return accepted()
  })
  const project = fs.realpathSync.native(f.project), runtime = path.join(project, 'minion-runtime')
  fs.mkdirSync(runtime)
  f.scheduler.runtimeRoot = runtime
  const task = f.card({ kind: 'code', tags: ['Код'] })
  await f.scheduler.tick()
  assert.ok(didWrite)
  assert.equal(task.status, 'Review / Testing', task.blocked)
  f.scheduler.runtimeRoot = project
  for (const name of ['app','codex','textures']) fs.mkdirSync(path.join(project, 'resources', name), { recursive: true })
  await f.scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval', task.blocked)
})

test('real backend participants keep their origin, models, activity and approvals through review', async t => {
  const ready = Promise.withResolvers()
  const f = fixture(t, async (opts, n) => {
    const root = n === 1 ? 'worker-thread' : 'reviewer-thread'
    opts.onParticipant({ id: root, kind: 'agent', model: n === 1 ? 'worker-model' : 'review-model', status: 'running', activity: 'Работает' })
    if (n === 1) {
      assert.equal(opts.allowSubagents, true)
      assert.equal(opts.subagentModel, 'child-model')
      opts.onParticipant({ id: 'child', parentId: root, kind: 'subagent', name: 'Проверка текста', model: 'child-model', status: 'running', activity: 'Читает', action: 'read' })
      const answer = opts.onApproval('cmd /c ver', 'child')
      ready.resolve()
      assert.equal(await answer, true)
      opts.onParticipant({ id: 'child', parentId: root, kind: 'subagent', status: 'done', activity: 'Готово' })
    } else assert.equal(opts.allowSubagents, false)
    opts.onParticipant({ id: root, kind: 'agent', status: 'done', activity: 'Готово' })
    return accepted()
  })
  const worker = f.office.agents[0]
  f.store.saveAgent(f.office.id, { ...worker, model: 'worker-model', allowSubagents: true, subagentModel: 'child-model' })
  const task = f.card()
  const tick = f.scheduler.tick()
  await ready.promise
  const child = f.scheduler.participants.find(p => p.id === 'child')
  assert.equal(child.taskId, task.id)
  assert.equal(child.parentId, 'worker-thread')
  assert.equal(child.status, 'running')
  assert.equal(child.action, 'wait')
  assert.equal(child.model, 'child-model')
  assert.deepEqual(f.scheduler.activeModelRuns[0].models, ['worker-model','child-model'])
  const [approval] = f.scheduler.approvals
  assert.equal(approval.participantId, 'child')
  f.scheduler.decideApproval(approval.id, true)
  await tick
  assert.equal(task.status, 'Review / Testing')
  await f.scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
  assert.equal(f.scheduler.participants.length, 3)
  assert.ok(f.scheduler.participants.every(p => p.status === 'done' && p.endedAt))
  assert.equal(f.scheduler.participants.find(p => p.id === 'reviewer-thread').model, 'review-model')
  assert.equal(f.scheduler.activeModelRuns.length,0)
  const reopened = new Store(f.store.dataRoot,f.store.localRoot).task(f.office.id,task.id)
  assert.deepEqual(reopened.modelRuns.map(run=>[run.phase,run.models]), [
    ['worker',['worker-model','child-model']], ['review',['review-model']]
  ])
  assert.ok(reopened.modelRuns.every(run=>Date.parse(run.endedAt)>=Date.parse(run.startedAt)))
  assert.deepEqual(new Scheduler({ store: f.store, bridge: {} }).participants, [])
})

test('cancellation stops the actual worker and its children and a late bridge callback cannot reactivate them', async t => {
  const ready = Promise.withResolvers()
  let late
  const f = fixture(t, async opts => {
    late = opts.onParticipant
    late({ id: 'root', kind: 'agent', status: 'running' })
    late({ id: 'child', kind: 'subagent', parentId: 'root', status: 'running' })
    const stopped = new Promise(resolve => opts.signal.addEventListener('abort', resolve, { once: true }))
    ready.resolve()
    await stopped
    opts.signal.throwIfAborted()
  })
  f.office.agents[0].allowSubagents = true
  f.office.agents[0].subagentModel = 'chosen'
  const task = f.card()
  const tick = f.scheduler.tick()
  await ready.promise
  await f.scheduler.cancelTask(f.office.id, task.id)
  await tick
  late({ id:'child', kind:'subagent', status:'running' })
  assert.equal(task.status, 'Created')
  assert.equal(f.scheduler.participants.length, 2)
  assert.ok(f.scheduler.participants.every(p => p.status === 'cancelled'))
})

test('image-tagged worker starts fresh using its own card and requires a valid image file', async t => {
  const { office, card, store, scheduler, calls } = fixture(t, (opts, n) => {
    assert.ok(!opts.dynamicTools.some(tool => tool.name === 'ask_office_agent'))
    assert.ok(!opts.prompt.includes('UNRELATED-CONTEXT'))
    return n === 2 ? { ...accepted(), images: [{ base64: png }] } : accepted()
  })
  const previous = card({ title: 'UNRELATED-CONTEXT' })
  previous.status = 'Done'
  office.agents.find(a => a.role === 'worker' && a.tags.includes('Изображения')).shared = false
  const task = card({ kind: 'image', tags: ['Изображения'] })
  await scheduler.tick()
  assert.equal(task.status, 'Created')
  assert.match(task.blocked, /готовый файл/)
  task.status = 'To Do'
  await scheduler.tick()
  assert.equal(task.status, 'Review / Testing')
  assert.notEqual(calls[0].cwd, calls[1].cwd)
  const file = store.file(office.id, task.id, task.outputs[0].id, 'output')
  assert.equal(fs.readFileSync(file).toString('base64'), png)
  await scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
})

for (const enabled of [true, false]) {
  test(`image reviewers can opt ${enabled ? 'in to' : 'out of'} peer consultations and always read linked notes`, async t => {
    const { office, card, store, scheduler, calls } = fixture(t, async opts => {
      if (!opts.outputSchema) return { text: 'PEER-ANSWER' }
      if (opts.writable) return { ...accepted('GENERATOR-RESULT'), images: [{ base64: png }] }
      const ask = opts.dynamicTools.find(tool => tool.name === 'ask_office_agent')
      if (ask) await opts.onTool(ask.name, { agent_id: peer.id, question: 'Какой цвет согласован?' })
      return accepted('REVIEW-RESULT')
    })
    const [peer, reviewer, generator] = office.agents
    peer.shared = true
    generator.shared = true
    store.saveAgent(office.id, { ...reviewer, shared: enabled })
    const previous = card()
    previous.status = 'Done'
    previous.workerId = peer.id
    scheduler.agentComment(previous, peer, 'AGREED-COLOR')
    const task = card({ kind: 'image', tags: ['Изображения'], relatedIds: [previous.id] })
    await scheduler.tick()
    await scheduler.tick()
    assert.equal(task.status, 'Awaiting Approval')
    assert.equal(task.reviewerId, reviewer.id)
    assert.equal(task.workerId, generator.id)
    assert.equal(calls[0].prompt.includes('AGREED-COLOR'), true)
    assert.equal(task.comments.find(c => c.text === 'GENERATOR-RESULT').shared, true)
    assert.equal(calls[1].prompt.includes('AGREED-COLOR'), true)
    const ask = calls[1].dynamicTools.find(tool => tool.name === 'ask_office_agent')
    assert.deepEqual(ask?.inputSchema.properties.agent_id.enum ?? [], enabled ? office.agents.filter(a=>a.enabled && a.id!==reviewer.id).map(a=>a.id) : [])
    assert.equal(task.comments.some(c => c.agentId === peer.id && c.text.includes('PEER-ANSWER')), enabled)
    assert.equal(task.comments.find(c => c.text === 'REVIEW-RESULT').shared, enabled)
  })
}

test('native and staged outputs coexist, file names and dependencies survive review and revisions', async t => {
  const { card, scheduler } = fixture(t, (opts, n) => {
    if (n === 2) {
      const instructions = JSON.parse(opts.prompt.split('\n\n').at(-1))
      for (const material of instructions.materials) assert.ok(fs.statSync(path.join(opts.cwd, material)).isFile())
      assert.ok(instructions.materials.includes(path.join('deliverables', 'textures', 'skin.bin')))
      assert.ok(instructions.materials.includes(path.join('deliverables', 'model.obj')))
      return rejected()
    }
    if (opts.writable) {
      const folder = path.join(opts.cwd, 'deliverables')
      if (n === 3) assert.equal(fs.readFileSync(path.join(folder, 'textures', 'skin.bin'), 'utf8'), 'material 1')
      fs.mkdirSync(path.join(folder, 'textures'), { recursive: true })
      fs.writeFileSync(path.join(folder, 'model.obj'), 'v 0 0 0\n')
      fs.writeFileSync(path.join(folder, 'textures', 'skin.bin'), 'material ' + n)
    }
    return accepted()
  })
  const task = card({ kind: '3d', tags: ['3D'] })
  await scheduler.tick()
  assert.equal(task.status, 'Review / Testing')
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(task.outputs.length, 4)
  assert.equal(new Set(task.outputs.map(f => f.id)).size, 4)
  assert.equal(new Set(task.outputs.map(f => f.batchId)).size, 2)
  await scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
})

test('unchanged rework snapshots never publish duplicate revisions or pass independent review', async t => {
  const { card, scheduler, calls } = fixture(t, (opts, n) => {
    const file = path.join(opts.cwd, 'deliverables', 'color.frag')
    if (n === 1) fs.writeFileSync(file, '#version 330 core\nvoid main() {}\n')
    if (n > 1) assert.ok(fs.statSync(file).isFile())
    return n === 2 ? rejected() : accepted()
  })
  const task = card({ kind: 'fx', tags: ['FX'] })
  for (let i = 0; i < 5; i++) await scheduler.tick()
  assert.equal(calls.length, 4)
  assert.equal(task.outputs.length, 1)
  assert.equal(task.status, 'Review / Testing')
  assert.ok(task.needsDecision)
  assert.match(task.blocked, /совпадают/)
})

test('image revisions check the actual image even if a worker calls the revision changes', async t => {
  const original = Buffer.from(png, 'base64')
  const revision = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOoMDrxHwAFCgJyBK2doAAAAABJRU5ErkJggg==', 'base64')
  const { card, office, store, scheduler, project } = fixture(t, (opts, n) => {
    const isWorker = opts.outputSchema.required.includes('resultText')
    const dir = path.join(opts.cwd, 'deliverables')
    const {imageMaterials} = JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.equal(imageMaterials.references.length, 2)
    for (const reference of imageMaterials.references) {
      assert.ok(opts.images.includes(path.join(opts.cwd, reference)))
    }
    assert.deepEqual(imageMaterials.deliverables, n===1 ? [] : [path.join('deliverables','avatar.png')])
    if (isWorker) assert.deepEqual(opts.outputSchema.properties.outcome.enum, ['complete', 'needs_input','blocked'])
    if (n === 1) {
      fs.writeFileSync(path.join(dir, 'avatar.png'), original)
      return accepted('Первое изображение', ['avatar.png'])
    }
    if (n === 2 || n === 5) {
      assert.equal(isWorker, false)
      assert.match(opts.prompt, /Возвращайте changes только за конкретное несоответствие/)
      assert.match(opts.prompt, /видимый дефект, мешающий использовать кадр как референс/)
      assert.match(opts.prompt, /Выбор художественного направления оставьте пользователю/)
      const deliveredImage = path.join(dir, 'avatar.png')
      assert.ok(opts.images.includes(deliveredImage))
      assert.deepEqual(fs.readFileSync(deliveredImage), n === 2 ? original : revision)
      if (n === 5) {
        assert.match(opts.prompt, /"revisionRequest":"Сделай в аниме-стиле"/)
        assert.deepEqual(fs.readFileSync(path.join(dir, 'avatar.png')), revision)
      }
      return accepted('Проверено')
    }
    assert.equal(isWorker, true)
    assert.match(opts.prompt, /"revisionRequest":"Сделай в аниме-стиле"/)
    assert.deepEqual(fs.readFileSync(path.join(dir, 'avatar.png')), original)
    if (n === 3) {
      fs.renameSync(path.join(dir, 'avatar.png'), path.join(dir, 'anime.png'))
      fs.writeFileSync(path.join(dir, 'note.txt'), 'Итог')
    } else fs.writeFileSync(path.join(dir, 'avatar.png'), revision)
    return { text: JSON.stringify({ outcome: 'changes', summary: 'Перерисовал аватар', files: [] }) }
  })
  const task = card({ kind: 'image', tags: ['Изображения'] })
  task.status = 'Created'
  for (const name of ['roads.png','lights.png']) {
    const file = path.join(project,name)
    fs.writeFileSync(file,original)
    store.addFile(office.id,task.id,file,name,false)
  }
  task.status = 'To Do'
  await scheduler.tick()
  await scheduler.tick()
  store.requestRevision(office.id, task, 'Сделай в аниме-стиле')
  const requestId = task.revisionRequest
  await scheduler.tick()
  assert.equal(task.status, 'In Progress')
  assert.equal(resultVersions(task).length, 1)
  assert.equal(task.revisionRequest, requestId)
  await scheduler.tick()
  assert.equal(task.status, 'Review / Testing')
  await scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
  const versions = resultVersions(task)
  assert.equal(versions.length, 2)
  assert.equal(versions[1].request, requestId)
  for (const [index, version] of versions.entries()) {
    const file = store.file(office.id, task.id, version.files[0].id, 'output')
    assert.deepEqual(fs.readFileSync(file), index === 0 ? original : revision)
  }
})

test('an image revision can remove an extra file without redrawing the approved variants', async t => {
  const image = Buffer.from(png, 'base64')
  const { card, scheduler } = fixture(t, (opts, n) => {
    const dir = path.join(opts.cwd, 'deliverables')
    if (n === 1) {
      for (const name of ['portrait.png', 'collage.png']) fs.writeFileSync(path.join(dir, name), image)
      return accepted('Два файла', ['deliverables/portrait.png', 'deliverables/collage.png'])
    }
    if (n === 2) return rejected()
    if (n === 3) {
      fs.unlinkSync(path.join(dir, 'collage.png'))
      assert.deepEqual(fs.readFileSync(path.join(dir, 'portrait.png')), image)
      return accepted('Коллаж исключён', ['portrait.png'])
    }
    assert.deepEqual(fs.readdirSync(dir), ['portrait.png'])
    assert.deepEqual(fs.readFileSync(path.join(dir, 'portrait.png')), image)
    return accepted('Принято')
  })
  const task = card({ kind: 'image', tags: ['Изображения'] })
  for (let i = 0; i < 4; i++) await scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
  assert.deepEqual(resultVersions(task).map(version => version.files.map(file => file.name)),
    [['portrait.png', 'collage.png'], ['portrait.png']])
})

test('continuing an older image edits only the selected variant and appends a version', async t => {
  const original = Buffer.from(png, 'base64')
  const latest = Buffer.concat([original, Buffer.from('latest')])
  const updated = Buffer.concat([original, Buffer.from('updated')])
  const { card, office, store, scheduler } = fixture(t, (opts, call) => {
    const dir = path.join(opts.cwd, 'deliverables')
    if (call === 1) {
      fs.writeFileSync(path.join(dir, 'first.png'), original)
      fs.writeFileSync(path.join(dir, 'chosen.png'), original)
      return accepted('Первая серия', ['first.png', 'chosen.png'])
    }
    if (call === 2 || call === 4) return passedReview(opts,'Принято')
    if (call === 3) {
      for (const name of ['first.png', 'chosen.png']) fs.writeFileSync(path.join(dir, name), latest)
      return accepted('Обновлённая серия', ['first.png', 'chosen.png'])
    }
    const brief = JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.equal(brief.requirements['Количество'], 1)
    assert.deepEqual(brief.imageBase, { version: 1, variant: 2 })
    assert.equal(brief.revisionRequest, 'Измени освещение')
    assert.equal(brief.selectedEditRequest, 'Измени освещение')
    assert.equal(opts.images[0], path.resolve(opts.cwd, brief.imageMaterials.editSource))
    assert.deepEqual(fs.readFileSync(opts.images[0]), original)
    assert.ok(!brief.imageMaterials.references.includes(brief.imageMaterials.editSource))
    assert.ok(!JSON.stringify(brief.comments).includes('Обнови всю серию'))
    assert.deepEqual(fs.readdirSync(dir), ['chosen.png'])
    const output = path.join(dir, 'chosen.png')
    if (call === 5) {
      assert.deepEqual(fs.readFileSync(output), original)
      return accepted('Изображение не изменилось', ['chosen.png'])
    }
    if (call === 6) {
      assert.deepEqual(fs.readFileSync(output), original)
      fs.writeFileSync(output, updated)
      return accepted('Освещение обновлено', ['chosen.png'])
    }
    assert.deepEqual(fs.readFileSync(output), updated)
    assert.ok(opts.images.some(file => file.includes('source-variant') && fs.readFileSync(file).equals(original)))
    return passedReview(opts)
  })
  const task = card({ kind: 'image', tags: ['Изображения'], parameters: { count: 2 } })
  await scheduler.tick()
  await scheduler.tick()
  store.requestRevision(office.id, task, 'Обнови всю серию')
  await scheduler.tick()
  await scheduler.tick()
  const [first, second] = resultVersions(task)
  const selected = first.files[1]
  assert.throws(() => store.requestImageRevision(office.id, task, { versionId: second.id, fileId: selected.id, text: 'Правка' }), /недоступно/)
  assert.throws(() => store.requestImageRevision(office.id, task, { versionId: first.id, fileId: selected.id, text: '' }), /Заполните/)
  store.requestImageRevision(office.id, task, { versionId: first.id, fileId: selected.id, text: 'Измени освещение' })
  await scheduler.tick()
  assert.equal(resultVersions(task).at(-1).id, second.id)
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
  const versions = resultVersions(task)
  assert.deepEqual(versions.map(version => version.files.length), [2, 2, 1])
  assert.deepEqual(versions.at(-1).imageBase, { versionId: first.id, fileId: selected.id, number: 1, variant: 2 })
  assert.equal(task.parameters.count, 2)
  assert.deepEqual(fs.readFileSync(store.file(office.id, task.id, selected.id, 'output')), original)
})

test('an image delivery prefers the named final files to additional native renders', async t => {
  const image = Buffer.from(png, 'base64')
  const { card, scheduler } = fixture(t, opts => {
    const dir = path.join(opts.cwd, 'deliverables')
    fs.writeFileSync(path.join(dir, 'portrait.png'), image)
    fs.writeFileSync(path.join(dir, 'test.png'), image)
    return { ...accepted('Готовый портрет', ['.\\deliverables\\portrait.png']),
      images: [{ base64: Buffer.concat([image, Buffer.from('render')]).toString('base64') }] }
  })
  const task = card({ kind: 'image', tags: ['Изображения'] })
  await scheduler.tick()
  assert.equal(task.status, 'Review / Testing')
  assert.deepEqual(resultVersions(task).at(-1).files.map(file => file.name), ['portrait.png'])
})

test('two different failed reworks require a user decision and stop autonomous claims', async t => {
  const { card, office, scheduler, calls } = fixture(t, (_o, n) => n % 2 ? accepted() :
    {text:JSON.stringify({outcome:'changes',summary:'Замечание '+n,files:[],checks:[]})})
  const task = card()
  for (let i = 0; i < 8; i++) await scheduler.tick()
  assert.equal(calls.length, 6)
  assert.equal(task.attempts, 3)
  assert.equal(task.status, 'Review / Testing')
  assert.ok(task.needsDecision)
  await scheduler.cancelTask(office.id, task.id)
  assert.equal(task.status, 'Created')
  assert.equal(task.needsDecision, undefined)
  task.status = 'To Do'
  await scheduler.tick()
  assert.equal(task.attempts, 1)
})

test('quota suspends dispatch without losing review stage or consuming a new attempt', async t => {
  const { office, card, scheduler, calls } = fixture(t, (_o, n) => {
    if (n === 2) throw Object.assign(new Error('quota'), { code: 'RATE_LIMIT' })
    return accepted()
  })
  const task = card()
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(office.paused, true)
  assert.equal(task.status, 'Review / Testing')
  assert.equal(task.attempts, 1)
  await scheduler.tick()
  assert.equal(calls.length, 2)
  office.paused = false
  await scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
})

test('a shared worker consults an enabled colleague about an unlinked task with other tags', async t => {
  const { office, store, card, scheduler, calls } = fixture(t, async opts => {
    if (!opts.outputSchema) {
      assert.equal(opts.model, 'peer-model')
      assert.ok(opts.prompt.includes('проверенный факт 17'))
      return { text: 'Число 17 из прошлой работы.' }
    }
    const tool = opts.dynamicTools.find(item => item.name === 'ask_office_agent')
    assert.ok(tool)
    assert.ok(tool.inputSchema.properties.agent_id.enum.includes(peer.id))
    assert.match(await opts.onTool(tool.name, { agent_id: peer.id, question: 'Какое число?' }), /17/)
    return accepted()
  })
  const worker = office.agents[0]
  worker.shared = true
  const peer = { ...worker, id: 'peer', name: 'Консультант', model: 'peer-model', shared:false }
  office.agents.push(peer)
  const older = card({tags:['FX']})
  older.status = 'Done'
  older.workerId = peer.id
  scheduler.agentComment(older, peer, 'проверенный факт 17')
  const task = card()
  await scheduler.tick()
  assert.equal(calls.length, 2)
  assert.equal(task.status, 'Review / Testing')
  assert.ok(task.comments.some(comment => comment.author === peer.name && comment.text.includes('Число 17')))
})

test('cancelling a pending approval denies it, preserves full command detail and releases the task', async t => {
  const command = 'cmd ' + 'x'.repeat(4000) + ' end'
  const ready = Promise.withResolvers()
  const { office, card, scheduler } = fixture(t, async opts => {
    const answer = opts.onApproval(command)
    ready.resolve()
    assert.equal(await answer, false)
    opts.signal.throwIfAborted()
  })
  const task = card()
  const tick = scheduler.tick()
  await ready.promise
  assert.equal(scheduler.approvals[0].detail, command)
  await scheduler.cancelTask(office.id, task.id)
  await tick
  assert.equal(task.status, 'Created')
  assert.equal(scheduler.approvals.length, 0)
  assert.equal(task.activeAgentId, undefined)
})

test('preserves external edits when a staged patch conflicts with project files', async t => {
  const { card, project, scheduler } = fixture(t, options => {
    fs.writeFileSync(path.join(options.cwd, 'main.py'), 'agent edit')
    fs.writeFileSync(path.join(project, 'main.py'), 'user edit')
    return accepted()
  })
  fs.writeFileSync(path.join(project, 'main.py'), 'original')
  const task = card({ kind: 'code', tags: ['Код'], description: 'Исправьте вычисление в main.py.' })
  await scheduler.tick()
  assert.equal(task.status, 'Created')
  assert.match(task.blocked, /изменён/)
  assert.equal(fs.readFileSync(path.join(project, 'main.py'), 'utf8'), 'user edit')
  assert.equal(task.projectLock, undefined)
})

test('explicit links expose all agents’ delivery notes and human comments', async t => {
  const { card, store, office, scheduler, calls } = fixture(t)
  const worker = office.agents[0]
  const older = card()
  older.status = 'Done'
  scheduler.agentComment(older, worker, 'PRIVATE-SUMMARY')
  worker.shared = true
  scheduler.agentComment(older, worker, 'SHARED-SUMMARY')
  store.addComment(older, 'Вы', 'USER-NOTE')
  const task = card({ relatedIds: [older.id] })
  await scheduler.tick()
  assert.equal(task.status, 'Review / Testing')
  assert.ok(calls[0].prompt.includes('SHARED-SUMMARY'))
  assert.ok(calls[0].prompt.includes('USER-NOTE'))
  assert.ok(calls[0].prompt.includes('PRIVATE-SUMMARY'))
})

test('restart parks interrupted changes and schedules interrupted review from its preserved result', async t => {
  const { card, office, scheduler, calls } = fixture(t)
  const interrupted = card()
  interrupted.status = 'In Progress'
  interrupted.activeAgentId = office.agents[0].id
  interrupted.projectLock = 'old'
  const review = card()
  review.status = 'Review / Testing'
  review.activeAgentId = office.agents[1].id
  review.workerId = office.agents[0].id
  scheduler.recover()
  assert.equal(interrupted.status, 'Created')
  assert.equal(interrupted.projectLock, undefined)
  assert.equal(review.status, 'Review / Testing')
  assert.equal(review.activeAgentId, undefined)
  await scheduler.tick()
  assert.equal(review.status, 'Awaiting Approval')
  assert.equal(calls.length, 1)
})

test('each model call receives only its selected skill instructions and staged supporting files', async t => {
  const loaded = []
  const { card, store, office, project, scheduler } = fixture(t, async opts => {
    const owner = opts.outputSchema ? (opts.writable ? worker : reviewer) : peer
    const key = 'SKILL-' + owner.id
    assert.ok(opts.prompt.includes(key))
    assert.equal(opts.prompt.includes('SKILL-' + (owner === peer ? worker.id : peer.id)), false)
    assert.equal(opts.prompt.includes('SKILL-' + (owner === reviewer ? worker.id : reviewer.id)), false)
    const section = opts.prompt.split('\n\n').find(text => text.startsWith('Для вас в Minion hub'))
    const [staged] = JSON.parse(section.slice(section.indexOf('\n') + 1))
    const dir = path.resolve(opts.cwd, staged.path)
    assert.ok(fs.statSync(path.join(dir, 'SKILL.md')).isFile())
    assert.equal(fs.readFileSync(path.join(dir, 'guide.txt'), 'utf8'), owner.id)
    loaded.push(owner.id)
    if (owner === worker) {
      const answer = await opts.onTool('ask_office_agent', { agent_id: peer.id, question: 'Есть уточнение?' })
      assert.match(answer, /Ответ коллеги/)
    }
    return opts.outputSchema ? accepted() : { text: 'Ответ коллеги.' }
  })
  const [worker, reviewer] = office.agents
  worker.shared = true
  const peer = { ...worker, id: 'peer', name: 'Консультант' }
  office.agents.push(peer)
  for (const agent of [worker, peer, reviewer]) {
    const folder = path.join(project, 'source-' + agent.id)
    fs.mkdirSync(folder)
    const definition = path.join(folder, 'SKILL.md')
    fs.writeFileSync(definition, '---\nname: worker-skill\ndescription: Проверка\n---\nSKILL-' + agent.id)
    fs.writeFileSync(path.join(folder, 'guide.txt'), agent.id)
    const { id } = store.importSkill(definition)
    store.setSkillEnabled(office.id, id, true)
    store.saveAgent(office.id, { ...agent, skillIds: [id] })
  }
  const task = card()
  await scheduler.tick()
  assert.equal(task.status, 'Review / Testing')
  await scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
  assert.deepEqual(loaded, [worker.id, peer.id, reviewer.id])
  assert.equal(task.outputs.length, 0)
})

test('a locked scratch directory never changes the actual result and is pruned before the next run', async t => {
  const { card, scheduler, calls } = fixture(t)
  const task = card()
  const warning = t.mock.method(console, 'warn', () => {})
  const remove = t.mock.method(fs.promises, 'rm', async () => {
    throw Object.assign(new Error('locked'), { code: 'EPERM' })
  })
  await scheduler.tick()
  assert.equal(task.status, 'Review / Testing')
  assert.ok(warning.mock.callCount() > 0)
  assert.ok(fs.existsSync(calls[0].cwd))
  remove.mock.restore()
  await scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
  assert.equal(fs.existsSync(calls[0].cwd), false)
})

const proposal = supplement => ({ text: JSON.stringify({
  outcome: 'complete', summary: 'Подготовлено дополнение.', supplement, files: []
}) })

function contextCards(f, targetStatus = 'Created') {
  const target = f.card({ title: 'Меню проекта', description: 'Сохранить исходное описание.', criteria: 'Доступно с клавиатуры.' })
  target.status = targetStatus
  const task = f.card({ contextTarget: target.cardId, tags: [], title: 'Подготовить контекст', description: 'Учтите горячие клавиши.' })
  assert.equal(task.contextTarget, target.cardId)
  assert.deepEqual(task.tags, ['Контекст'])
  return { task, target }
}

test('a reviewed supplement is appended once to the addressed card, with its existing stage and other fields intact', async t => {
  const extra = 'Для быстрого открытия меню используйте клавишу F3.'
  const f = fixture(t, (opts, n) => {
    assert.equal(opts.writable, false)
    const payload = JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.equal(payload.cardId, task.cardId)
    assert.equal(payload.targetCard.cardId, target.cardId)
    assert.equal(payload.targetCard.status, 'Done')
    assert.equal(payload.targetCard.criteria, 'Доступно с клавиатуры.')
    assert.equal(payload.targetCard.description, 'Сохранить исходное описание.')
    assert.ok(!opts.prompt.includes('UNRELATED-SECRET'))
    assert.deepEqual(opts.dynamicTools.map(t=>t.name), ['office_card_context','office_find_cards','office_read_card'])
    assert.equal(fs.readFileSync(path.join(opts.cwd, payload.materials.find(p => p.endsWith('bindings.txt'))), 'utf8'), 'F3')
    if (n === 1) {
      assert.ok(opts.outputSchema.required.includes('supplement'))
      return proposal(extra)
    }
    assert.equal(payload.proposedSupplement, extra)
    return accepted('Рекомендация подтверждена вложением.')
  })
  const { target, task } = contextCards(f, 'Done')
  const unrelated = f.card({ title: 'UNRELATED-SECRET' })
  unrelated.status = 'Done'
  const agent = f.office.agents.find(a => a.role === 'worker' && a.tags.includes('Контекст'))
  agent.writable = true
  fs.writeFileSync(path.join(f.project, 'bindings.txt'), 'F3')
  target.refs = ['bindings.txt']
  await f.scheduler.tick()
  assert.equal(task.status, 'Review / Testing')
  assert.equal(task.contextDraft.supplement, extra)
  assert.equal(target.description, 'Сохранить исходное описание.')
  await f.scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
  assert.equal(target.description, 'Сохранить исходное описание.')
  f.scheduler.acceptResult(f.office, task, task.comments.findLast(c => c.result).id)
  assert.equal(task.status, 'Done')
  assert.equal(target.status, 'Done')
  assert.equal(target.description, 'Сохранить исходное описание.\n\n' + extra)
  assert.equal(target.criteria, 'Доступно с клавиатуры.')
  assert.equal(target.contextReceipts.length, 1)
  assert.ok(target.comments.some(c => c.text.includes(task.cardId)))
  assert.ok(task.comments.some(c => c.text.includes(target.cardId)))
  assert.ok(task.workerId !== task.reviewerId)
  task.status = 'To Do'
  await f.scheduler.tick()
  assert.equal(f.calls.length, 2)
  assert.equal(task.status, 'Done')
  assert.equal(target.contextReceipts.length, 1)
  assert.equal(target.description.split(extra).length, 2)
})

test('an in-flight Created to To Do transition or human edit parks the helper without touching the target', async t => {
  const f = fixture(t, (_opts, n) => {
    if (n === 1) return proposal('Добавка исполнителя.')
    target.status = 'To Do'
    target.description = 'Самостоятельная правка пользователя.'
    return accepted()
  })
  const { target, task } = contextCards(f)
  await f.scheduler.tick()
  assert.equal(task.status, 'Review / Testing')
  await f.scheduler.tick()
  assert.equal(task.status, 'Created')
  assert.match(task.blocked, /изменилась/)
  assert.equal(target.status, 'To Do')
  assert.equal(target.description, 'Самостоятельная правка пользователя.')
  assert.equal(target.contextReceipts, undefined)
})

test('editing a completed context request creates a new reviewed supplement; queue movements alone do not', async t => {
  const f = fixture(t, (opts, n) => opts.outputSchema.required.includes('supplement') ?
    proposal(n === 1 ? 'Уточнение про меню.' : 'Уточнение про фокус.') : accepted())
  const { task, target } = contextCards(f)
  await f.scheduler.tick()
  await f.scheduler.tick()
  f.scheduler.acceptResult(f.office, task, task.comments.findLast(c => c.result).id)
  await f.scheduler.cancelTask(f.office.id, task.id)
  task.status = 'To Do'
  f.store.addComment(task, 'Вы', 'Отправлено в To Do.')
  await f.scheduler.tick()
  assert.equal(f.calls.length, 2)
  await f.scheduler.cancelTask(f.office.id, task.id)
  f.store.saveTask(f.office.id, { ...task, description: 'Уточните правила возврата фокуса.' })
  task.status = 'To Do'
  await f.scheduler.tick()
  await f.scheduler.tick()
  assert.equal(f.calls.length, 4)
  f.scheduler.acceptResult(f.office, task, task.comments.findLast(c => c.result).id)
  assert.equal(task.status, 'Done')
  assert.equal(target.description, 'Сохранить исходное описание.\n\nУточнение про меню.\n\nУточнение про фокус.')
  assert.equal(target.contextReceipts.length, 2)
})

test('needs_input and invalid cross-office or self references cannot edit descriptions', async t => {
  const f = fixture(t, () => ({ text: JSON.stringify({ outcome: 'needs_input', summary: 'Какую клавишу использовать?', files: [], supplement: '' }) }))
  const { task, target } = contextCards(f)
  await f.scheduler.tick()
  assert.equal(task.status, 'Clarification')
  const { questions } = task.comments.find(c => c.id === task.clarification.commentId)
  assert.equal(questions[0].text, 'Какую клавишу использовать?')
  await assert.rejects(f.scheduler.cancelTask(f.office.id, task.id), /все вопросы/)
  f.store.answerClarification(task, questions[0].id, 'Escape')
  assert.equal(task.status, 'To Do')
  const other = f.store.office(f.store.createOffice('Соседний').id)
  const foreign = f.card({}, other)
  foreign.status = 'Done'
  for (const invalid of [foreign, task]) {
    task.contextTarget = invalid.cardId
    task.contextTargetId = invalid.id
    task.status = 'To Do'
    await f.scheduler.tick()
    assert.equal(task.status, 'Created')
  }
  assert.equal(target.description, 'Сохранить исходное описание.')
  assert.equal(f.calls.length, 1)
})

test('clarification answers survive restart and resume the worker only after the final answer', async t => {
  const detailedOption = 'PNG со следующими параметрами:\n' + 'Оставить прозрачный фон и сохранить исходные размеры. '.repeat(7).trim()
  const request = { outcome: 'needs_input', summary: 'Нужно выбрать параметры.', files: [], questions: [
    { text: 'Какой формат?', options: ['PNG', 'WebP', 'PNG', detailedOption.replace('\n', '\r\n')] },
    { text: 'Какие акценты?', options: [] }
  ] }
  const f = fixture(t, () => ({ text: JSON.stringify(request) }))
  const task = f.card()
  await f.scheduler.tick()
  assert.equal(task.status, 'Clarification')
  const [first, second] = task.comments.find(c => c.id === task.clarification.commentId).questions
  assert.deepEqual(first.options, ['PNG', 'WebP', detailedOption])
  assert.throws(() => f.store.answerClarification(task, second.id, 'Фиолетовые'), /Вопрос уже изменился/)
  f.store.answerClarification(task, first.id, 'PNG')
  assert.throws(() => f.store.answerClarification(task, first.id, 'WebP'), /Вопрос уже изменился/)
  assert.throws(() => f.store.sendFeedback(f.office.id, task, 'Переделать'), /текущий вопрос/)
  assert.equal(task.status, 'Clarification')
  await f.scheduler.tick()
  assert.equal(f.calls.length, 1)

  const reopened = new Store(f.store.dataRoot, f.store.localRoot)
  const restored = reopened.task(f.office.id, task.id)
  let runs = 0
  const scheduler = new Scheduler({ store: reopened, bridge: { run: async opts => {
    runs++
    assert.match(opts.prompt, /"question":"Какой формат\?","answer":"PNG"/)
    assert.match(opts.prompt, /"question":"Какие акценты\?","answer":"Фиолетовые"/)
    return accepted()
  } } })
  await scheduler.tick()
  assert.equal(runs, 0)
  assert.equal(restored.status, 'Clarification')
  reopened.answerClarification(restored, second.id, 'Фиолетовые')
  assert.equal(restored.status, 'To Do')
  await scheduler.tick()
  assert.equal(runs, 2)
  assert.equal(restored.attempts, 1)
  await scheduler.tick()
  assert.equal(restored.status, 'Awaiting Approval')
})

test('clarification and resumed review see the delivered PNG and can open earlier numbered variants', async t=>{
  const bytes=Buffer.from(png,'base64')
  let stage='first'
  const f=fixture(t,async opts=>{
    const ctx=JSON.parse(opts.prompt.split('\n\n').at(-1))
    if (stage==='first' || stage==='revised') {
      const names=stage==='first'?['02.png','03.png']:['final.png']
      for (const name of names) fs.writeFileSync(path.join(opts.cwd,'deliverables',name),Buffer.concat([bytes,Buffer.from(name)]))
      return accepted(stage==='first'?'Исходники':'Стрелки и подсветка объединены',names)
    }
    if (stage==='first review') return opts.outputSchema.properties.checks ? passedReview(opts) : accepted()
    if (stage==='question') return {text:JSON.stringify({outcome:'needs_input',summary:'Какой вариант?',questions:[]})}
    assert.equal(ctx.resultHistory.count,2)
    assert.equal(ctx.resultHistory.recent[1].summary,'Стрелки и подсветка объединены')
    assert.ok(ctx.clarificationAnswers.some(a=>a.answer==='Сдать итоговый PNG второй версии'))
    assert.ok(opts.images.some(file=>path.basename(file)==='final.png'))
    const tool='office_read_result_version'
    assert.ok(opts.dynamicTools.some(t=>t.name===tool))
    const list=JSON.parse(await opts.onTool(tool,{version:1}))
    assert.equal(list.files[1].variant,2)
    assert.match((await opts.onTool(tool,{version:1,variant:2})).text,/03.png$/)
    await assert.rejects(opts.onTool(tool,{version:2,fileId:list.files[1].fileId}),/отсутствует/)
    return opts.outputSchema.properties.checks ? passedReview(opts) : accepted()
  },{readResultFile:async (file,name)=>{assert.ok(fs.readFileSync(file).subarray(0,bytes.length).equals(bytes));return {text:name}}})
  const task=f.card({kind:'image',tags:['Изображения'],parameters:{count:2}})
  await f.scheduler.tick()
  stage='first review'
  await f.scheduler.tick()
  f.store.requestRevision(f.office.id,task,'Объедини оба варианта')
  stage='revised'
  await f.scheduler.tick()
  stage='question'
  await f.scheduler.tick()
  const round=task.comments.find(c=>c.id===task.clarification.commentId)
  f.store.answerClarification(task,round.questions[0].id,'Сдать итоговый PNG второй версии')
  stage='verify'
  const before=f.calls.length
  await f.scheduler.tick()
  assert.equal(task.status,'Awaiting Approval',task.blocked)
  assert.equal(f.calls.length,before+2)
})

test('a worker without deliveries receives the linked reference and can read older versions only from linked cards', async t=>{
  const image=Buffer.from(png,'base64')
  const tool='office_read_result_version'
  let checked=false
  const f=fixture(t,async opts=>{
    const ctx=JSON.parse(opts.prompt.split('\n\n').at(-1))
    const [linked]=ctx.relatedTasks
    assert.equal(ctx.resultHistory,undefined)
    assert.deepEqual(ctx.relatedTasks.map(item=>item.cardId),[source.cardId])
    assert.equal(linked.referenceVersion,3)
    assert.equal(linked.resultHistory.count,4)
    assert.equal(linked.resultText,'Published concept 3')
    const [ref]=linked.referenceImages
    assert.equal(ref.variant,1)
    const input=path.resolve(opts.cwd,ref.path)
    assert.ok(opts.images.includes(input))
    assert.deepEqual(fs.readFileSync(input),Buffer.concat([image,Buffer.from([3])]))
    assert.ok(opts.dynamicTools.some(item=>item.name===tool))
    const first=JSON.parse(await opts.onTool(tool,{cardId:source.cardId,version:1}))
    assert.equal(first.files[0].name,'concept-1.png')
    assert.equal(await opts.onTool(tool,{cardId:source.cardId,version:1,variant:1}),'concept-1.png')
    await assert.rejects(opts.onTool(tool,{cardId:source.cardId,version:3,fileId:first.files[0].fileId}),/отсутствует/)
    await assert.rejects(opts.onTool(tool,{cardId:unrelated.cardId,version:1}),/недоступны/)
    checked=true
    return accepted()
  },{readResultFile:async (file,name)=>{assert.ok(fs.existsSync(file));return name}})
  const source=f.card({kind:'image',tags:['Изображения']})
  source.status='Done'
  const unrelated=f.card()
  unrelated.status='Done'
  for (let n=1;n<=4;n++) {
    const name='concept-'+n+'.png'
    const file=path.join(f.project,name)
    fs.writeFileSync(file,Buffer.concat([image,Buffer.from([n])]))
    const record=f.store.addOutput(f.office.id,source.id,file,name,false)
    record.batchId='batch-'+n
    source.comments.push({id:'delivery-'+n,author:'Artist',text:name,result:{batchId:record.batchId,body:'Published concept '+n}})
  }
  source.humanDecision={versionId:'delivery-3'}
  const worker=f.office.agents.find(a=>a.role==='worker' && a.tags.includes('Текст'))
  worker.shared=false
  const task=f.card({relatedIds:[source.id],assignedAgentId:worker.id})
  await f.scheduler.tick()
  assert.equal(checked,true,task.blocked)
  assert.equal(task.status,'Review / Testing',task.blocked)
})

test('a fresh image worker, its reviewer and card chats can read the handed-off version with sharing off',async t=>{
  const tool='office_read_result_version'
  const text='Brief '.repeat(2100)+'End of the brief.'
  const steps=[]
  const f=fixture(t,async opts=>{
    const data=JSON.parse(opts.prompt.split('\n\n').at(-1))
    const [linked]=data.relatedTasks
    assert.equal(linked.cardId,parent.cardId)
    assert.equal(linked.referenceVersion,1)
    assert.ok(linked.comments.some(message=>message.text==='PRIVATE-NOTE'))
    assert.ok(opts.dynamicTools.some(item=>item.name===tool))
    const args={cardId:parent.cardId,version:linked.referenceVersion}
    const manifest=JSON.parse(await opts.onTool(tool,args))
    const more=JSON.parse(await opts.onTool(tool,{...args,offset:manifest.nextOffset}))
    assert.equal(manifest.body+more.body,text)
    assert.equal(more.nextOffset,null)
    const contents=await opts.onTool(tool,{...args,fileId:manifest.files[0].fileId})
    assert.equal(contents,'Use violet arrows')
    if (data.question) {
      steps.push(opts.taskAdvice?'advice':'discussion')
      return {text:opts.taskAdvice?'Violet.':JSON.stringify({reply:'Violet.',drafts:[]})}
    }
    steps.push(opts.writable?'work':'review')
    return opts.writable?{...accepted(),images:[{base64:png}]}:accepted()
  },{readResultFile:async filename=>fs.readFileSync(filename,'utf8')})
  const parent=f.card()
  parent.status='Done'
  const filename=path.join(f.project,'design.md')
  fs.writeFileSync(filename,'Use violet arrows')
  const file=f.store.addOutput(f.office.id,parent.id,filename,'design.md')
  file.batchId='brief'
  const delivery=f.store.addComment(parent,'Author','Final brief')
  delivery.result={batchId:'brief',body:text}
  f.store.addComment(parent,'Вы','PRIVATE-NOTE')
  f.store.createFollowUps(f.office.id,parent,{versionId:delivery.id,requestId:'handoff',includeFiles:false,
    items:[{title:'Draw arrows',description:'Use the handed-off design',kind:'image'}]})
  const task=f.office.tasks.at(-1)
  const newer=f.store.addComment(parent,'Author','New draft')
  newer.result={body:'Later proposal'}
  task.status='To Do'
  await f.scheduler.tick()
  assert.equal(task.status,'Review / Testing',task.blocked)
  await f.scheduler.tick()
  assert.equal(task.status,'Awaiting Approval',task.blocked)
  const worker=f.office.agents.find(agent=>agent.id===task.workerId)
  assert.equal(worker.shared,false)
  f.store.sendComment(task,{text:'@'+worker.name+' Which color?',discuss:true})
  await f.scheduler.tick()
  const {startTaskAdvice}=require('../src/task-advice.cjs')
  await startTaskAdvice({store:f.store,scheduler:f.scheduler,office:f.office,task,runs:new Map(),changed:()=>{},
    bridge:f.scheduler.getBridge(f.office)}, {text:'Which color?'})
  assert.equal(task.advice.at(-1).answer,'Violet.',task.advice.at(-1).error)
  assert.deepEqual(steps,['work','review','discussion','advice'])
})

test('card discovery, history and file reads enforce the current office and direct links on each call',async t=>{
  const f=fixture(t,undefined,{readResultFile:async file=>fs.readFileSync(file,'utf8')})
  const task=f.card()
  const reverse=f.card({relatedIds:[task.id]})
  const remote=f.card({relatedIds:[reverse.id]})
  remote.status='Created'
  const doc=path.join(f.project,'notes.txt')
  fs.writeFileSync(doc,'Full source')
  const input=f.store.addFile(f.office.id,remote.id,doc,'notes.txt',false)
  const output=f.store.addOutput(f.office.id,remote.id,doc,'result.txt')
  output.batchId='one'
  f.store.addComment(remote,'Author','Delivered').result={body:'Delivered text',batchId:'one'}
  for(let n=0;n<20;n++) f.store.addComment(remote,'Author','Work note '+n)
  const agent=f.office.agents[0]
  const {call}=f.scheduler.resultAccess(f.office,task,agent,new AbortController().signal)
  const ids=async()=>JSON.parse(await call('office_find_cards',{})).cards.map(c=>c.cardId)
  const args={cardId:remote.cardId}
  const fileArgs={...args,id:input.id,kind:'input'}
  const readFile=()=>call('office_read_card_file',fileArgs)
  const readVersion=()=>call('office_read_result_version',{...args,version:1})
  assert.deepEqual(await ids(),[task.cardId,reverse.cardId])
  for(const attempt of [readFile,readVersion,()=>call('office_read_card',args)]) await assert.rejects(attempt(),/недоступны/)
  agent.shared=true
  assert.ok((await ids()).includes(remote.cardId))
  const first=JSON.parse(await call('office_read_card',{...args,section:'discussion'}))
  const next=JSON.parse(await call('office_read_card',{...args,section:'discussion',offset:first.nextOffset}))
  assert.equal(next.items.at(-1).text,'Work note 19')
  assert.equal(JSON.parse(await readVersion()).body,'Delivered text')
  assert.equal(await readFile(),'Full source')
  await assert.rejects(call('office_read_card',{cardId:'OutsideOffice-1'}),/недоступны/)
  agent.shared=false
  await assert.rejects(readFile(),/недоступны/)
  task.relatedIds=[remote.id]
  assert.equal(await readFile(),'Full source')
  task.relatedIds=[]
  await assert.rejects(readVersion(),/недоступны/)
})

test('a reviewer can resume the same context proposal after clarification', async t => {
  const f = fixture(t, (_opts, n) => {
    if (n === 1) return proposal('Выход по Escape.')
    if (n === 2) return { text: JSON.stringify({ outcome: 'needs_input', summary: 'Закрывать и подменю?', files: [], questions: [] }) }
    return accepted()
  })
  const { task, target } = contextCards(f)
  await f.scheduler.tick()
  await f.scheduler.tick()
  assert.equal(task.status, 'Clarification')
  assert.equal(target.description, 'Сохранить исходное описание.')
  const { questions: [question] } = task.comments.find(c => c.id === task.clarification.commentId)
  f.store.answerClarification(task, question.id, 'Да')
  assert.equal(task.status, 'Review / Testing')
  await f.scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
  f.scheduler.acceptResult(f.office, task, task.comments.findLast(c => c.result).id)
  assert.equal(task.status, 'Done')
  assert.equal(target.description, 'Сохранить исходное описание.\n\nВыход по Escape.')
  assert.equal(f.calls.length, 4)
})

test('unclear answers reopen clarification without starting the worker or changing project files', async t => {
  const need = (text, options = []) => ({ text: JSON.stringify({ outcome: 'needs_input',
    summary: 'Нужно уточнение.', questions: [{ text, options }], files: [] }) })
  const f = fixture(t, (opts, n) => {
    if (n === 1) return need('Какой результат нужен?', ['Описание', 'Готовая модель'])
    if (n === 2) {
      assert.equal(opts.writable, false)
      assert.equal(opts.allowSubagents, false)
      assert.match(opts.prompt, /Нужна модель, формат потом/)
      return need('В каком формате нужна модель?', ['GLB', 'FBX'])
    }
    assert.match(opts.prompt, /"question":"В каком формате нужна модель\?","answer":"GLB"/)
    fs.writeFileSync(path.join(opts.cwd, 'model.md'), 'Готово')
    return accepted('Результат готов', ['model.md'])
  })
  const task = f.card({ kind: 'code', tags: ['Код'] })
  const current = () => task.comments.find(c => c.id === task.clarification.commentId).questions[0]
  await f.scheduler.tick()
  f.store.answerClarification(task, current().id, 'Да хз!')
  await f.scheduler.tick()
  assert.equal(task.status, 'Clarification')
  assert.equal(f.calls.length, 1)
  assert.equal(task.attempts, 0)
  assert.equal(current().text, 'Какой результат нужен?')
  assert.equal(resultVersions(task).length, 0)
  f.store.answerClarification(task, current().id, 'Нужна модель, формат потом')
  await f.scheduler.tick()
  assert.equal(task.status, 'Clarification')
  assert.equal(current().text, 'В каком формате нужна модель?')
  assert.equal(task.attempts, 0)
  assert.equal(fs.existsSync(path.join(f.project, 'model.md')), false)
  await f.scheduler.tick()
  assert.equal(f.calls.length, 2)
  f.store.answerClarification(task, current().id, 'GLB')
  await f.scheduler.tick()
  assert.equal(f.calls.length, 3)
  assert.equal(task.status, 'Review / Testing')
  assert.equal(task.attempts, 1)
  assert.equal(fs.existsSync(path.join(f.project, 'model.md')), true)
})

test('sending feedback keeps a running job intact and queues the next delivery with all messages', async t => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const f = fixture(t, (opts, n) => {
    if (n === 1) {
      started.resolve()
      return finish.promise
    }
    assert.match(opts.prompt, /Нужна новая обложка/)
    assert.match(opts.prompt, /Добавь заголовок/)
    return accepted()
  })
  const task = f.card()
  const running = f.scheduler.tick()
  await started.promise
  try {
    f.store.sendFeedback(f.office.id, task, 'Нужна новая обложка')
    f.store.sendFeedback(f.office.id, task, 'Добавь заголовок')
    assert.equal(task.status, 'In Progress')
    assert.ok(task.activeAgentId)
  } finally { finish.resolve(accepted()) }
  await running
  assert.equal(task.status, 'To Do')
  assert.equal(task.pendingFeedback, undefined)
  assert.equal(task.comments.find(c => c.id === task.revisionRequest).text, 'Добавь заголовок')
  await f.scheduler.tick()
  await f.scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
  f.store.sendFeedback(f.office.id, task, 'Исправь заголовок')
  assert.equal(task.status, 'To Do')
  assert.equal(task.comments.find(c => c.id === task.revisionRequest).text, 'Исправь заголовок')
})

test('only the revised proposal survives quota pause and restart to be applied after approval', async t => {
  const f = fixture(t, (_opts, n) => {
    if (n === 1) return proposal('Старое предложение.')
    if (n === 2) return rejected()
    if (n === 3) return proposal('Исправленное предложение.')
    throw Object.assign(new Error('quota'), { code: 'RATE_LIMIT' })
  })
  const { task, target } = contextCards(f)
  for (let i = 0; i < 4; i++) await f.scheduler.tick()
  assert.equal(task.status, 'Review / Testing')
  assert.equal(task.attempts, 2)
  assert.equal(f.office.paused, true)
  assert.equal(target.description, 'Сохранить исходное описание.')
  const reopened = new Store(f.store.dataRoot, f.store.localRoot)
  const office = reopened.office(f.office.id)
  const restored = reopened.task(office.id, task.id)
  assert.equal(restored.contextDraft.supplement, 'Исправленное предложение.')
  office.paused = false
  const scheduler = new Scheduler({ store: reopened, bridge: { run: async opts => {
    assert.match(opts.prompt, /Исправленное предложение/)
    return accepted()
  } } })
  await scheduler.tick()
  const amended = reopened.task(office.id, target.id)
  assert.equal(restored.status, 'Awaiting Approval')
  scheduler.acceptResult(office, restored, restored.comments.findLast(c => c.result).id)
  assert.equal(amended.description, 'Сохранить исходное описание.\n\nИсправленное предложение.')
  assert.equal(amended.status, 'Created')
  assert.equal(restored.status, 'Done')
})

test('concurrent preparations for the same target cannot append a proposal based on superseded content', async t => {
  const f = fixture(t, (opts, n) => opts.outputSchema.required.includes('supplement') ? proposal('Уточнение номер ' + n + '.') : accepted())
  const { target, task } = contextCards(f)
  const another = f.card({ contextTarget: target.cardId, title: 'Вторая подготовка', tags: [] })
  const specialist = f.office.agents.find(a => a.role === 'worker' && a.tags.includes('Контекст'))
  f.office.agents.push({ ...specialist, id: 'second-specialist', name: 'Второй специалист' })
  await f.scheduler.tick()
  assert.equal(task.status, 'Review / Testing')
  assert.equal(another.status, 'Review / Testing')
  await f.scheduler.tick()
  await f.scheduler.tick()
  assert.equal(task.status, 'Awaiting Approval')
  assert.equal(another.status, 'Awaiting Approval')
  f.scheduler.acceptResult(f.office, task, task.comments.findLast(c => c.result).id)
  assert.throws(() => f.scheduler.acceptResult(f.office, another, another.comments.findLast(c => c.result).id), /изменилась/)
  assert.equal(target.contextReceipts.length, 1)
})

test('workers and reviewers receive their own profile instructions and selected skills', async t => {
  const {store,office,scheduler,card}=fixture(t,options=>{
    const payload=JSON.parse(options.prompt.split('\n\n').at(-1))
    if (options.outputSchema.required.includes('resultText')) {
      assert.equal(payload.agentInstructions,'Составьте краткое описание.')
      assert.match(options.prompt,/Проверьте названия материалов/)
    } else {
      assert.equal(payload.agentInstructions,'Сверьте описание с материалами.')
      assert.doesNotMatch(options.prompt,/Проверьте названия материалов/)
    }
    return accepted()
  })
  const worker=office.agents.find(agent=>agent.role==='worker' && agent.tags.includes('Текст'))
  const reviewer=office.agents.find(agent=>agent.role==='reviewer')
  const {id}=store.saveSkill({name:'Материалы',body:'Проверьте названия материалов.'})
  store.setSkillEnabled(office.id,id,true)
  store.saveAgent(office.id,{...worker,instructions:'Составьте краткое описание.',skillIds:[id]})
  store.saveAgent(office.id,{...reviewer,instructions:'Сверьте описание с материалами.'})
  const saved=new Store(store.dataRoot,store.localRoot)
  assert.equal(saved.office(office.id).agents.find(agent=>agent.id===worker.id).instructions,'Составьте краткое описание.')
  const task=card()
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(task.status,'Awaiting Approval')
})

test('desktop control is exposed only for an opted-in card participant and follows the saved profile', async t => {
  const calls = [];
  const computerUse = {session:() => ({call:async args => {calls.push(args.action); return 'captured'},close:()=>calls.push('closed')})}
  const f = fixture(t, async opts => {
    const tool = opts.dynamicTools.find(t=>t.name==='office_computer')
    if(tool) assert.equal(await opts.onTool(tool.name,{action:'screenshot'}),'captured')
    calls.push(tool ? 'enabled' : 'disabled')
    return accepted()
  }, {computerUse})
  const worker=f.office.agents.find(a=>a.role==='worker' && a.tags.length===1 && a.tags[0]==='Текст')
  f.store.saveAgent(f.office.id,{...worker,computerUse:true})
  const reopened=new Store(f.store.dataRoot,f.store.localRoot)
  assert.equal(reopened.office(f.office.id).agents.find(a=>a.id===worker.id).computerUse,true)
  f.card()
  await f.scheduler.tick()
  await f.scheduler.tick()
  assert.deepEqual(calls,['screenshot','enabled','closed','disabled'])
})

test('assigned Admin creates linked board cards with source materials and real IDs for independent review', async t => {
  const draft = {title:'Подготовить иллюстрацию',description:'Собрать иллюстрацию по приложенному брифу.',kind:'image',criteria:['Фон прозрачный.']}
  let child
  const f = fixture(t, async opts => {
    const tool=opts.dynamicTools.find(spec=>spec.name==='office_create_card')
    const context=JSON.parse(opts.prompt.split('\n\n').at(-1))
    if (tool) {
      assert.equal(opts.outputSchema.properties.createdCardIds.type,'array')
      const input={...draft,assignedAgentId:context.executors.find(a=>a.role==='worker' && a.kinds.includes('image')).id}
      child=JSON.parse(await opts.onTool(tool.name,input))
      assert.deepEqual(JSON.parse(await opts.onTool(tool.name,input)),child)
      return {text:JSON.stringify({outcome:'complete',summary:'Карточка создана.',files:[],resultText:'',createdCardIds:[child.cardId]})}
    }
    assert.equal(context.linkedDrafts[0].cardId,child.cardId)
    assert.equal(context.linkedDrafts[0].criteria,draft.criteria[0])
    return accepted()
  })
  const admin=f.office.agents.find(a=>a.role==='admin')
  const parent=f.card({title:'Создай карточку для иллюстрации',assignedAgentId:admin.id,kind:'image'})
  const file=path.join(f.project,'brief.md')
  fs.writeFileSync(file,'Задача художника')
  parent.status='Created'
  f.store.addFile(f.office.id,parent.id,file,'Бриф.md',false)
  f.store.queueTask(parent,'Вы')
  await f.scheduler.tick()
  assert.equal(parent.workerId,admin.id)
  assert.equal(parent.status,'Review / Testing')
  const stored=new Store(f.store.dataRoot,f.store.localRoot)
  const saved=stored.task(f.office.id,child.id)
  assert.deepEqual(saved.relatedIds,[parent.id])
  assert.equal(saved.status,'Created')
  assert.equal(saved.attachments[0].name,'Бриф.md')
  assert.equal(saved.assignedAgentId,f.office.agents.find(a=>a.name==='Генератор изображений').id)
  assert.ok(parent.relatedIds.includes(saved.id))
  assert.equal(f.office.tasks.length,2)
  assert.match(parent.comments.find(c=>c.result).result.body,new RegExp(child.cardId))
  await f.scheduler.tick()
  assert.equal(parent.status,'Awaiting Approval')
  assert.notEqual(parent.reviewerId,admin.id)
})

test('handoff from clarification preserves context and a failed draft write can be retried', async t => {
  const f=fixture(t)
  const source=f.card({title:'Создай задачи по брифу'})
  const admin=f.office.agents.find(a=>a.role==='admin')
  const worker=f.office.agents.find(a=>a.role==='worker')
  const context=f.store.addComment(source,worker.name,'Контекст из предыдущего запуска')
  source.status='Clarification'
  source.clarification={commentId:context.id,resume:'To Do'}
  assert.throws(()=>f.store.assignAdmin(f.office,source,worker.id),/Админа/)
  f.store.assignAdmin(f.office,source,admin.id)
  assert.equal(source.status,'To Do')
  assert.equal(source.assignedAgentId,admin.id)
  assert.ok(source.comments.includes(context))
  assert.equal(source.clarification,undefined)
  const input={title:'Проверить требования',description:'Сверить бриф.',kind:'text',criteria:['Требования сверены.']}
  assert.throws(()=>f.store.createAssignedDraft(f.office,source,admin,input),/назначенному/)
  source.status='In Progress'
  source.activeAgentId=admin.id
  const save=f.store.save.bind(f.store)
  f.store.save=()=>{throw new Error('test disk full')}
  assert.throws(()=>f.store.createAssignedDraft(f.office,source,admin,input),/disk full/)
  assert.equal(f.office.tasks.length,1)
  assert.deepEqual(source.relatedIds,[])
  f.store.save=save
  const created=f.store.createAssignedDraft(f.office,source,admin,input)
  const restarted=new Store(f.store.dataRoot,f.store.localRoot)
  const persisted=restarted.office(f.office.id)
  assert.equal(restarted.createAssignedDraft(persisted,restarted.task(persisted.id,source.id),admin,input).id,created.id)
  assert.equal(persisted.tasks.length,2)
})

test('a card requests a branch before staging its file, commits it and gets reviewed on the same branch', async t => {
  const {execFileSync}=require('node:child_process')
  const git=(...args)=>execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  const f=fixture(t,async opts=>{
    if (opts.branchPlanning) return {text:JSON.stringify({action:'create',branch:'feature/card',base:'main'})}
    const status=JSON.parse(await opts.onTool('office_git',{operation:'status'}))
    assert.equal(status.branch,'feature/card')
    if (!opts.writable) return accepted('Проверено')
    assert.notEqual(opts.cwd,f.project)
    assert.equal(fs.readFileSync(path.join(opts.cwd,'code.txt'),'utf8'),'base')
    fs.writeFileSync(path.join(opts.cwd,'code.txt'),'implemented')
    await opts.onTool('office_request_commit',{message:'Implement card'})
    return accepted('Готово',['code.txt'])
  })
  git('init','-q','-b','main')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  fs.writeFileSync(path.join(f.project,'code.txt'),'base')
  git('add','--','code.txt')
  git('commit','-qm','Initial')
  const card=f.card({kind:'code',tags:['Код'],description:'Создай ветку feature/card от main, измени code.txt и сделай коммит.'})
  await f.scheduler.tick()
  assert.equal(card.status,'Review / Testing',card.blocked)
  assert.equal(git('branch','--show-current'),'main')
  assert.equal(git('show','main:code.txt'),'base')
  assert.equal(git('show','feature/card:code.txt'),'implemented')
  assert.equal(git('status','--porcelain'),'')
  assert.ok(card.comments.some(c=>c.text.includes(git('rev-parse','--short','feature/card'))))
  await f.scheduler.tick()
  assert.equal(card.status,'Awaiting Approval',card.blocked)
  const committed=git('rev-parse','feature/card')
  await f.scheduler.acceptResult(f.office,card,card.comments.findLast(c=>c.result).id)
  assert.equal(card.status,'Done')
  assert.ok(committed.startsWith(card.humanDecision.gitCommit))
  assert.equal(git('rev-parse','feature/card'),committed)
  assert.equal(new Store(f.store.dataRoot,f.store.localRoot).task(f.office.id,card.id).gitBranch,'feature/card')
})

test('Git keeps existing work on a new branch and stages and commits only selected paths', async t=>{
  const Git=require('../src/project-git.cjs')
  const {execFileSync}=require('node:child_process')
  const f=fixture(t)
  const root=f.project
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  git('init','-q','-b','main')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  fs.writeFileSync(path.join(root,'tracked.txt'),'one')
  git('add','tracked.txt')
  git('commit','-qm','Initial')
  const extra='[note].txt'
  fs.writeFileSync(path.join(root,extra),'unrelated')
  await Git.checkout(root,'feature/local',true)
  await Git.stage(root,extra,'feature/local')
  fs.unlinkSync(path.join(root,'tracked.txt'))
  await assert.rejects(Git.checkout(root,'main',false),/изменения/)
  const hash=await Git.commit(root,'Delete tracked','feature/local',['tracked.txt'])
  assert.equal(git('rev-parse','--short','HEAD'),hash)
  assert.equal(git('diff','--cached','--name-only'),extra)
  fs.writeFileSync(path.join(root,'new.txt'),'card file')
  await Git.commit(root,'Create card file','feature/local',['new.txt'])
  assert.equal(git('show','HEAD:new.txt'),'card file')
  assert.equal(git('diff','--cached','--name-only'),extra)
  await Git.commit(root,'Save note','feature/local')
  await Git.checkout(root,'main',false)
  assert.equal(fs.readFileSync(path.join(root,'tracked.txt'),'utf8'),'one')
  assert.equal(fs.existsSync(path.join(root,extra)),false)
  await assert.rejects(Git.checkout(root,'@{-1}',false),/имя/)
  assert.equal((await Git.inspect(root)).branch,'main')
})


test('a Git card stays queued until its assigned developer finishes the previous card', async t=>{
  const {execFileSync}=require('node:child_process')
  const finish=Promise.withResolvers()
  const f=fixture(t,async opts=>{
    await finish.promise
    const file='result.txt'
    fs.writeFileSync(path.join(opts.cwd,file),'done')
    return accepted('Готово',[file])
  })
  const git=(...args)=>execFileSync('git',args,{cwd:f.project})
  git('init','-qb','main')
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial')
  const developer=f.office.agents.find(a=>a.role==='worker' && a.tags.includes('Код'))
  const card=()=>f.card({kind:'code',tags:['Код'],assignedAgentId:developer.id})
  const first=card()
  const running=f.scheduler.tick()
  const next=card()
  try {
    const dispatch=f.scheduler.tick()
    assert.equal(first.status,'In Progress')
    assert.equal(next.status,'To Do')
    assert.equal(next.activeAgentId,undefined)
    assert.match(next.blocked,/занят/)
    await dispatch
  } finally {
    finish.resolve()
    await running
  }
  assert.equal(first.status,'Review / Testing',first.blocked)
  await f.scheduler.tick()
  assert.equal(next.status,'Review / Testing',next.blocked)
  assert.equal(next.workerId,developer.id)
})

test('parallel Git cards keep independent worktrees, index and dirty results across restart and review', async t=>{
  const {execFileSync}=require('node:child_process')
  const git=(root,...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  const started=new Map()
  let release
  const both=new Promise(resolve=>{release=resolve})
  const f=fixture(t,async opts=>{
    const {cardId}=JSON.parse(opts.prompt.split('\n\n').at(-1))
    started.set(cardId,opts.cwd)
    if (started.size===2) release()
    let timer
    try { await Promise.race([both,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('cards ran sequentially')),2500)})]) }
    finally {clearTimeout(timer)}
    assert.notEqual(opts.cwd,f.project)
    assert.equal(fs.readFileSync(path.join(opts.cwd,'shared'),'utf8'),'committed')
    assert.match(await opts.onTool('office_read_project',{path:'@office/Инструкции/brief.txt'}),/shared brief/)
    const context=JSON.parse(opts.prompt.split('\n\n').at(-1)).officeContext
    assert.ok(context.documents.some(d=>d.path==='README.md' && d.text==='Local office documentation'))
    assert.match(await opts.onTool('office_read_project',{path:'@office/README.md'}),/Local office documentation/)
    fs.writeFileSync(path.join(opts.cwd,'shared'),cardId)
    return accepted('Готово',['shared'])
  })
  git(f.project,'init','-q','-b','main')
  git(f.project,'config','user.name','Test')
  git(f.project,'config','user.email','test@example.invalid')
  fs.writeFileSync(path.join(f.project,'shared'),'committed')
  git(f.project,'add','shared')
  git(f.project,'commit','-qm','Initial')
  fs.writeFileSync(path.join(f.project,'shared'),'staged in primary')
  git(f.project,'add','shared')
  fs.writeFileSync(path.join(f.project,'shared'),'dirty in primary')
  fs.writeFileSync(path.join(f.project,'Инструкции','brief.txt'),'shared brief')
  fs.writeFileSync(path.join(f.project,'README.md'),'Local office documentation')
  const developer=f.office.agents.find(a=>a.role==='worker' && a.tags.includes('Код'))
  const second=f.store.saveAgent(f.office.id,{...developer,id:undefined,name:'Developer 2'})
  const cards=[developer,second].map(a=>f.card({kind:'code',tags:['Код'],assignedAgentId:a.id}))
  await f.scheduler.tick()
  assert.deepEqual(cards.map(c=>c.status),['Review / Testing','Review / Testing'],cards.map(c=>c.blocked).join('; '))
  assert.equal(new Set(started.values()).size,2)
  assert.equal(new Set(cards.map(c=>c.gitBranch)).size,2)
  assert.equal(git(f.project,'branch','--show-current'),'main')
  assert.equal(git(f.project,'show',':shared'),'staged in primary')
  assert.equal(fs.readFileSync(path.join(f.project,'shared'),'utf8'),'dirty in primary')
  const store=new Store(f.store.dataRoot,f.store.localRoot)
  const scheduler=new Scheduler({store,bridge:{run:async opts=>{
    const {cardId}=JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.equal(opts.cwd,started.get(cardId))
    assert.equal(fs.readFileSync(path.join(opts.cwd,'shared'),'utf8'),cardId)
    return accepted('Проверено')
  }}})
  t.after(()=>scheduler.stop())
  await scheduler.tick()
  await scheduler.tick()
  for (const card of cards) assert.equal(store.task(f.office.id,card.id).status,'Awaiting Approval')
})

test('a legacy card with a closed external checkout resumes on the attached branch',async t=>{
  const {execFileSync}=require('node:child_process')
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
  let folder
  const f=fixture(t,opts=>{
    folder ??= opts.cwd
    assert.equal(opts.cwd,folder)
    assert.notEqual(folder,fs.realpathSync.native(f.project))
    assert.equal(git(folder,'branch','--show-current'),'feature/bombs')
    assert.equal(fs.readFileSync(path.join(folder,'source.cs'),'utf8'),'selected branch')
    if (opts.writable) fs.writeFileSync(path.join(folder,'result.cs'),'isolated changes')
    else assert.equal(fs.readFileSync(path.join(folder,'result.cs'),'utf8'),'isolated changes')
    return accepted('Готово',['result.cs'])
  })
  git(f.project,'init','-qb','main')
  git(f.project,'config','user.name','Test')
  git(f.project,'config','user.email','test@example.invalid')
  git(f.project,'commit','--allow-empty','-qm','Initial')
  git(f.project,'switch','-qc','feature/bombs')
  fs.writeFileSync(path.join(f.project,'source.cs'),'selected branch')
  git(f.project,'add','source.cs')
  git(f.project,'commit','-qm','Branch source')
  const card=f.card({kind:'code',tags:['Код'],gitBranch:'feature/bombs'})
  card.branchWorkspace=card.gitBranch
  card.managedWorktreeId=null
  git(f.project,'switch','-q','main')
  fs.writeFileSync(path.join(f.project,'source.cs'),'private local edit')
  await f.scheduler.tick(); await f.scheduler.tick()
  assert.equal(card.status,'Awaiting Approval',card.blocked)
  assert.equal(await f.scheduler.taskWorkspace(f.office,card),folder)
  assert.equal(card.gitBranch,'feature/bombs')
  assert.equal(git(f.project,'branch','--show-current'),'main')
  assert.equal(git(f.project,'branch','--list','task/*'),'')
  assert.equal(fs.readFileSync(path.join(f.project,'source.cs'),'utf8'),'private local edit')
})

test('cards on the same existing branch reuse one attached checkout and report a removed folder',async t=>{
  const Git=require('../src/project-git.cjs')
  const {execFileSync}=require('node:child_process')
  const f=fixture(t)
  const git=(...args)=>execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  git('init','-q','-b','main')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  git('config','worktree.useRelativePaths','true')
  git('commit','--allow-empty','-qm','Initial')
  git('branch','existing')
  const args={root:f.project,localRoot:f.store.localRoot,officeId:f.office.id,name:'existing',taskId:'one'}
  const tree=await Git.cardWorktree(args)
  const fork=await Git.cardWorktree({...args,taskId:'two'})
  assert.equal(fork.folder,tree.folder)
  assert.equal(await Git.current(tree.folder),'existing')
  assert.equal(tree.branch,'existing')
  assert.equal(fork.branch,'existing')
  assert.equal(git('branch','--show-current'),'main')
  git('worktree','remove',tree.folder)
  await assert.rejects(Git.branchFolder(f.project,'existing'),/больше не открыта/)
  assert.equal(fs.existsSync(tree.folder),false)
})

test('failed Git handoff can be retried without reviewing again or accepting the card',async t=>{
  const {execFileSync}=require('node:child_process')
  const git=(root,...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  let folder
  const f=fixture(t,async opts=>{
    folder=opts.cwd
    if (opts.writable) {
      fs.writeFileSync(path.join(folder,'edit'),'from agent')
      fs.writeFileSync(path.join(folder,'new file'),'new')
      fs.unlinkSync(path.join(folder,'obsolete'))
    }
    return accepted('Готово',[]) // File attribution does not depend on the model listing every file.
  })
  git(f.project,'init','-q','-b','main')
  git(f.project,'config','user.name','Test')
  git(f.project,'config','user.email','test@example.invalid')
  for(const name of ['edit','obsolete']) fs.writeFileSync(path.join(f.project,name),'old')
  git(f.project,'add','edit','obsolete')
  git(f.project,'commit','-qm','Initial')
  const base=git(f.project,'rev-parse','HEAD')
  const card=f.card({kind:'code',tags:['Код'],title:'Реализовать FX взрыва'})
  await f.scheduler.tick()
  assert.equal(card.status,'Review / Testing',card.blocked)
  const version=card.comments.findLast(c=>c.result).id
  fs.writeFileSync(path.join(folder,'unrelated'),'my staged note')
  git(folder,'add','unrelated')
  fs.writeFileSync(path.join(folder,'edit'),'manual change after delivery')
  await f.scheduler.tick()
  assert.equal(card.status,'Review / Testing')
  assert.equal(card.gitHandoff,version)
  assert.match(card.blocked,/Не удалось создать коммит после ревью.*после сдачи/)
  assert.equal(git(folder,'rev-parse','HEAD'),base)
  assert.throws(()=>f.scheduler.acceptResult(f.office,card,version),/Результат изменился/)
  await f.scheduler.tick()
  assert.equal(f.calls.length,2)
  assert.equal(git(folder,'rev-parse','HEAD'),base)
  fs.writeFileSync(path.join(folder,'edit'),'from agent')
  git(folder,'config','user.name','')
  await f.scheduler.retryGitHandoff(f.office,card)
  assert.equal(card.status,'Review / Testing')
  assert.equal(card.gitHandoff,version)
  assert.equal(git(folder,'diff','--cached','--name-only'),'unrelated')
  git(folder,'config','user.name','Test')
  await f.scheduler.retryGitHandoff(f.office,card)
  assert.equal(card.status,'Awaiting Approval',card.blocked)
  assert.equal(card.gitHandoff,undefined)
  assert.equal(f.calls.length,2)
  const save=f.store.save
  f.store.save=()=>{throw Error('board write interrupted')}
  await assert.rejects(f.scheduler.acceptResult(f.office,card,version),/interrupted/)
  assert.equal(card.status,'Awaiting Approval')
  const hash=git(folder,'rev-parse','HEAD')
  assert.notEqual(hash,base)
  assert.equal(git(folder,'show','-s','--format=%s',hash),card.title)
  f.store.save=save
  await Promise.all([f.scheduler.acceptResult(f.office,card,version),f.scheduler.acceptResult(f.office,card,version)])
  await f.scheduler.acceptResult(f.office,card,version)
  assert.equal(card.status,'Done')
  assert.equal(card.humanDecision.gitCommit,hash)
  assert.equal(git(folder,'rev-parse','HEAD'),hash)
  assert.equal(git(folder,'diff','--cached','--name-only'),'unrelated')
  assert.equal(git(folder,'diff','--name-only','HEAD~','HEAD'),'edit\nnew file\nobsolete')
  assert.equal(git(f.project,'rev-parse','HEAD'),base)
})

test('accept reuses externally committed files while preserving newer staged and working edits', async t=>{
  for (const partial of [false,true]) {
    const {execFileSync}=require('node:child_process')
    const f=fixture(t,opts=>{
      if (opts.writable) {
        fs.writeFileSync(path.join(opts.cwd,'first.cs'),'reviewed')
        fs.writeFileSync(path.join(opts.cwd,'second.cs'),'another reviewed file')
      }
      return accepted('Готово',['first.cs','second.cs'])
    })
    const git=(...args)=>execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
    git('init','-q','-b','feature')
    git('config','user.name','Test')
    git('config','user.email','test@example.invalid')
    git('commit','--allow-empty','-qm','Initial')
    const card=f.card({kind:'code',tags:['Код'],gitBranch:'feature'})
    await f.scheduler.tick()
    // Results produced by older builds were handed off without a commit.
    card.status='Awaiting Approval'
    const version=card.comments.findLast(c=>c.result)
    card.managedWorktreeId=null
    fs.writeFileSync(path.join(f.project,'first.cs'),'reviewed')
    fs.writeFileSync(path.join(f.project,'second.cs'),'another reviewed file')
    git('add','first.cs',...(partial?[]:['second.cs']))
    git('commit','-qm','Manual commit without a Hub trailer')
    const external=git('rev-parse','HEAD')
    // Old manifests sometimes contained the preceding revision's stamp.
    version.result.gitFiles.find(e=>e.file==='first.cs').stamp='file:'+'0'.repeat(64)
    fs.writeFileSync(path.join(f.project,'first.cs'),'later staged work')
    git('add','first.cs')
    fs.writeFileSync(path.join(f.project,'first.cs'),'later unstaged work')
    await f.scheduler.acceptResult(f.office,card,version.id)
    assert.equal(card.status,'Done')
    assert.equal(git('show',':first.cs'),'later staged work')
    assert.equal(fs.readFileSync(path.join(f.project,'first.cs'),'utf8'),'later unstaged work')
    assert.equal(git('show','HEAD:first.cs'),'reviewed')
    if (partial) assert.equal(git('diff','--name-only','HEAD~','HEAD'),'second.cs')
    else assert.equal(card.humanDecision.gitCommit,external)
    assert.ok(git('rev-parse','HEAD').startsWith(card.humanDecision.gitCommit))
  }
})

test('review saves directly to the selected branch and acceptance needs no extra checkout', async t=>{
  const {execFileSync}=require('node:child_process')
  const git=(root,...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  const f=fixture(t,opts=>{
    if (opts.writable) {
      fs.writeFileSync(path.join(opts.cwd,'work.cs'),'worker delivery')
    }
    return accepted('Готово',['work.cs'])
  })
  git(f.project,'init','-q','-b','feature')
  git(f.project,'config','user.name','Test')
  git(f.project,'config','user.email','test@example.invalid')
  git(f.project,'commit','--allow-empty','-qm','Initial')
  const card=f.card({kind:'code',tags:['Код'],gitBranch:'feature'})
  await f.scheduler.tick()
  const folder=await f.scheduler.taskWorkspace(f.office,card)
  const base=git(f.project,'rev-parse','HEAD')
  assert.equal(git(folder,'rev-parse','HEAD'),base)
  await f.scheduler.tick()
  assert.equal(card.status,'Awaiting Approval',card.blocked)
  const version=card.comments.findLast(c=>c.result)
  const receipt=git(folder,'rev-parse','HEAD')
  assert.ok(receipt.startsWith(version.result.gitCommit))
  assert.ok(card.comments.some(c=>c.author==='Git' && c.text.includes(version.result.gitCommit)))
  assert.equal(folder,fs.realpathSync.native(f.project))
  assert.equal(git(f.project,'rev-parse','HEAD'),receipt)
  git(f.project,'switch','-qc','other')
  await f.scheduler.acceptResult(f.office,card,version.id,{updateOpenBranch:false})
  assert.equal(card.humanDecision.gitCommit,receipt)
  assert.equal(git(f.project,'branch','--show-current'),'other')
  assert.equal(git(f.project,'rev-parse','feature'),receipt)
})

async function waitForParallel(promise) {
  let timer
  try {
    await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error('parallel sessions did not start')),7000)
    })])
  } finally { clearTimeout(timer) }
}

test('a named 3D branch remains reserved through review but not personal acceptance',async t=>{
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  const started=Promise.withResolvers(),finish=Promise.withResolvers()
  const f=fixture(t,async (opts,n)=>{
    if (n===2) { started.resolve(); await finish.promise }
    assert.equal(JSON.parse(await opts.onTool('office_git',{operation:'status'})).branch,'Models')
    if (opts.writable) fs.writeFileSync(path.join(opts.cwd,'deliverables','model.obj'),'v 0 0 0\n')
    return accepted()
  })
  git('init','-qb','Models')
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial')
  const add=()=>f.card({kind:'3d',tags:['3D'],gitBranch:'Models'})
  const first=add()
  await f.scheduler.tick()
  assert.equal(first.status,'Review / Testing',first.blocked)
  const second=add(),third=add()
  const ticking=f.scheduler.tick()
  try {
    await waitForParallel(started.promise)
    await f.scheduler.tick()
    assert.equal(f.scheduler.activeModelRuns.length,1)
    assert.equal((await adminChat(f,first).read()).activePhase,'review')
    for (const waiting of [second,third]) {
      assert.equal(waiting.status,'To Do')
      assert.equal(waiting.activeAgentId,undefined)
      assert.ok(waiting.blocked.includes(first.cardId))
      assert.match(waiting.blocked,/Models/)
    }
  } finally { finish.resolve(); await ticking }
  assert.equal(first.status,'Awaiting Approval',first.blocked)
  await f.scheduler.tick()
  assert.equal(second.status,'Review / Testing',second.blocked)
  assert.equal(third.status,'To Do')
  assert.equal(f.scheduler.workspaceRuns.size,0)
  assert.equal(git('status','--porcelain'),'')
})

test('named FX cards share the real checkout, see local edits and serialize across restart',async t=>{
  const f=fixture(t,async opts=>{
    assert.equal(opts.cwd,fs.realpathSync.native(f.project))
    assert.equal(fs.readFileSync(path.join(opts.cwd,'local-source'),'utf8'),'in progress')
    const {cardId}=JSON.parse(opts.prompt.split('\n\n').at(-1))
    fs.writeFileSync(path.join(opts.cwd,cardId+'.frag'),'void main() {}')
    return accepted('Готово',[cardId+'.frag'])
  })
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  git('init','-qb','fx-target')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  git('commit','--allow-empty','-qm','Initial')
  fs.writeFileSync(path.join(f.project,'local-source'),'in progress')
  git('add','local-source')
  const artist=f.office.agents.find(a=>a.role==='worker' && a.tags.includes('FX'))
  const other=f.store.saveAgent(f.office.id,{...artist,id:undefined,name:'FX 2'})
  const cards=[artist,other].map(a=>f.card({kind:'fx',assignedAgentId:a.id,tags:['FX'],gitBranch:'fx-target'}))
  await f.scheduler.tick()
  assert.equal(cards[0].status,'Review / Testing',cards[0].blocked)
  assert.equal(cards[1].status,'To Do')
  const store=new Store(f.store.dataRoot,f.store.localRoot)
  const scheduler=new Scheduler({store,bridge:{run:async opts=>{
    if (opts.outputSchema.required.includes('resultText')) return f.scheduler.getBridge(f.office).run(opts)
    assert.equal(opts.cwd,fs.realpathSync.native(f.project))
    return accepted('Проверено')
  }}})
  t.after(()=>scheduler.stop())
  const office=store.office(f.office.id)
  office.tasks.reverse()
  await scheduler.tick()
  assert.equal(store.task(office.id,cards[1].id).status,'To Do')
  await scheduler.tick()
  await scheduler.tick()
  for (const {id} of cards) {
    const task=store.task(office.id,id)
    assert.equal(task.status,'Awaiting Approval',task.blocked)
    assert.equal(await scheduler.taskWorkspace(office,task),fs.realpathSync.native(f.project))
    const delivery=task.comments.findLast(c=>c.result)
    assert.deepEqual(delivery.result.gitFiles.map(e=>e.file),[task.cardId+'.frag'])
    assert.equal(git('show',delivery.result.gitCommit+':'+task.cardId+'.frag'),'void main() {}')
  }
  assert.equal(git('rev-list','--count','HEAD'),'3')
  assert.equal(git('diff','--cached','--name-only'),'local-source')
  assert.equal(git('worktree','list','--porcelain').match(/worktree /g).length,1)
})

test('FX acceptance includes generated files on a clean branch and only the delivered files on a dirty branch', async t=>{
  for (const startsClean of [true,false]) {
    const {execFileSync}=require('node:child_process')
    const f=fixture(t,opts=>{
      if (opts.outputSchema.required.includes('resultText')) {
        fs.writeFileSync(path.join(opts.cwd,'effect.shader'),'reviewed')
        fs.writeFileSync(path.join(opts.cwd,'effect.shader.meta'),'generated')
      }
      return accepted('Готово',['effect.shader'])
    })
    const git=(...args)=>execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
    git('init','-q','-b','main')
    git('config','user.name','Test')
    git('config','user.email','test@example.invalid')
    fs.writeFileSync(path.join(f.project,'effect.shader'),'base')
    git('add','effect.shader')
    git('commit','-qm','Initial')
    git('branch','fx')
    const card=f.card({kind:'fx',tags:['FX'],gitBranch:'fx'})
    const folder=path.join(path.dirname(f.project),'fx')
    git('worktree','add','-q',folder,'fx')
    if (!startsClean) {
      fs.writeFileSync(path.join(folder,'effect.shader'),'earlier work')
      fs.writeFileSync(path.join(folder,'other.txt'),'separate')
      execFileSync('git',['add','other.txt'],{cwd:folder})
    }
    await f.scheduler.tick(); await f.scheduler.tick()
    if (startsClean) assert.equal(card.status,'Awaiting Approval',card.blocked)
    const version=card.comments.findLast(c=>c.result)
    const expected=startsClean?['effect.shader','effect.shader.meta']:['effect.shader']
    assert.deepEqual(version.result.gitFiles.map(e=>e.file).sort(),expected)
    assert.equal(!!version.result.gitFiles.find(e=>e.file==='effect.shader').mixed,!startsClean)
    if (startsClean) assert.ok(version.result.gitCommit)
    else {
      assert.equal(version.result.gitCommit,undefined)
      assert.match(card.blocked,/правки, сделанные до запуска карточки/)
      assert.equal(card.status,'Review / Testing')
      assert.equal(card.gitHandoff,version.id)
      assert.throws(()=>f.scheduler.acceptResult(f.office,card,version.id),/Результат изменился/)
      continue
    }
    await f.scheduler.acceptResult(f.office,card,version.id)
    assert.equal(card.status,'Done')
    assert.deepEqual(git('diff-tree','--no-commit-id','--name-only','-r','fx').split('\n'),expected)
    assert.equal(git('show','fx:effect.shader'),'reviewed')
    assert.equal(execFileSync('git',['diff','--cached','--name-only'],{cwd:folder,encoding:'utf8'}).trim(),startsClean?'':'other.txt')
  }
})

test('full-access code works across the selected branch and its read-only reviewer sees the same files', async t=>{
  const {execFileSync}=require('node:child_process')
  const f=fixture(t,async (opts,call)=>{
    assert.equal(opts.cwd,fs.realpathSync.native(linked))
    assert.notEqual(opts.cwd,fs.realpathSync.native(f.project))
    assert.deepEqual(JSON.parse(opts.prompt.split('\n\n').at(-1)).scopedPaths,[])
    assert.equal(opts.fullAccess,call===1)
    assert.equal(opts.writable,call===1)
    const read=async file=>JSON.parse(await opts.onTool('office_read_project',{path:file})).text
    assert.equal(await read('backend.txt'),'external uncommitted change')
    if (call===1) fs.writeFileSync(path.join(opts.cwd,'client.cs'),'new client')
    else assert.equal(await read('client.cs'),'new client')
    return accepted('Готово',['client.cs'])
  })
  const git=(...args)=>execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  git('init','-q','-b','main')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  fs.writeFileSync(path.join(f.project,'README.md'),'project docs')
  git('add','README.md')
  git('commit','-qm','Initial')
  const linked=path.join(path.dirname(f.project),'friends')
  git('worktree','add','-qb','feature/friends',linked)
  fs.writeFileSync(path.join(linked,'backend.txt'),'committed in branch')
  execFileSync('git',['add','backend.txt'],{cwd:linked})
  execFileSync('git',['commit','-qm','Backend'],{cwd:linked})
  fs.writeFileSync(path.join(linked,'backend.txt'),'external uncommitted change')
  const worker=f.office.agents.find(a=>a.role==='worker' && a.tags.includes('Код'))
  worker.fullAccess=true
  const card=f.card({kind:'code',tags:['Код'],gitBranch:'feature/friends',assignedAgentId:worker.id,
    description:'Реализовать систему друзей по `README.md`.',refs:['README.md']})
  await f.scheduler.tick()
  assert.equal(card.status,'Review / Testing',card.blocked)
  assert.deepEqual(card.comments.findLast(c=>c.result).result.gitFiles.map(entry=>entry.file),['client.cs'])
  await f.scheduler.tick()
  assert.equal(card.status,'Awaiting Approval',card.blocked)
  assert.equal(fs.existsSync(path.join(f.project,'client.cs')),false)
  assert.equal(git('branch','--show-current'),'main')
})

test('slash-separated gameplay terms and an issue URL leave the code card in its full branch checkout', async t=>{
  const {execFileSync}=require('node:child_process')
  const git=(...args)=>execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  const f=fixture(t,async opts=>{
    assert.equal(execFileSync('git',['branch','--show-current'],{cwd:opts.cwd,encoding:'utf8'}).trim(),'CK-1756-HydroBlast')
    assert.deepEqual(JSON.parse(opts.prompt.split('\n\n').at(-1)).scopedPaths,[])
    assert.equal(fs.readFileSync(path.join(opts.cwd,'Assets','Abilities.cs'),'utf8'),'// abilities')
    return accepted()
  })
  git('init','-q','-b','main')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  fs.mkdirSync(path.join(f.project,'Assets'))
  fs.writeFileSync(path.join(f.project,'Assets','Abilities.cs'),'// abilities')
  git('add','Assets')
  git('commit','-qm','Initial')
  const card=f.card({kind:'code',tags:['Код'],gitBranch:'CK-1756-HydroBlast',gitCreate:true,
    description:String.raw`Стек распадается на отдельные чашки\\тарелки. Игроки/ингредиенты/контейнеры отталкиваются.`,
    refs:['https://example.org/browse/CK-1756']})
  await f.scheduler.tick()
  assert.equal(card.status,'Review / Testing',card.blocked)
  await f.scheduler.tick()
  assert.equal(card.status,'Awaiting Approval',card.blocked)
})

test('Admin discussion can copy a delivered file into current project instructions', async t => {
  const f=fixture(t,opts=>{
    assert.equal(opts.cwd,fs.realpathSync.native(f.project))
    assert.equal(opts.writable,true)
    assert.equal(opts.fullAccess,true)
    const brief=JSON.parse(opts.prompt.split('\n\n').at(-1))
    const source=brief.sourceFiles.find(file=>file.name==='Live2D.md')
    assert.ok(source)
    const target=path.join(opts.cwd,'Инструкции','Live2D.md')
    fs.mkdirSync(path.dirname(target),{recursive:true})
    fs.copyFileSync(source.path,target)
    return {text:JSON.stringify({reply:'Файл добавлен.',drafts:[]})}
  })
  const task=f.card()
  const source=path.join(f.project,'Live2D.md')
  fs.writeFileSync(source,'Точная инструкция Live2D')
  f.store.addOutput(f.office.id,task.id,source,'Live2D.md')
  markReviewed(task)
  task.status='Awaiting Approval'
  const admin=f.office.agents.find(agent=>agent.role==='admin')
  Object.assign(admin,{writable:false,fullAccess:false})
  f.store.sendComment(task,{text:'@Админ добавь этот файл в инструкции проекта',discuss:true})
  await f.scheduler.tick()
  assert.equal(fs.readFileSync(path.join(f.project,'Инструкции','Live2D.md'),'utf8'),'Точная инструкция Live2D')
  assert.equal(task.status,'Awaiting Approval')
})

test('Admin understands a request to turn the delivered plan into image cards without a trigger phrase', async t=>{
  const draft={title:'Концепт скамейки',description:'Создать отдельное изображение скамейки по плану.',
    kind:'image',assignedAgentId:'',criteria:['Скамейка показана целиком.'],audience:'',textFormat:'',referenceUrls:[]};
  const f=fixture(t,opts=>{
    const input=JSON.parse(opts.prompt.split('\n\n').at(-1));
    assert.ok(input.executors.some(executor=>executor.kinds.includes('image')));
    assert.ok(input.documents.some(document=>document.name==='План.md' && document.text.includes('Скамейка')));
    const direct=input.question.includes('Отправь это в качестве карточек');
    return {text:JSON.stringify({reply:direct?'Задания подготовлены.':'Объясняю план.',createDrafts:direct,drafts:[draft],attachmentUrls:[]})};
  });
  const task=f.card();
  const filename=path.join(f.project,'План.md');
  fs.writeFileSync(filename,'Скамейка — отдельный концепт. Палитра зелёная.');
  f.store.addOutput(f.office.id,task.id,filename,'План.md');
  markReviewed(task)
  task.status='Awaiting Approval';
  f.store.sendComment(task,{text:'@Админ Отправь это в качестве карточек генерацию картинок',discuss:true});
  await f.scheduler.tick();
  assert.equal(f.office.tasks.length,2);
  const created=f.office.tasks.at(-1);
  assert.equal(created.kind,'image');
  assert.equal(created.title,draft.title);
  assert.ok(created.attachments.some(file=>file.name==='План.md'));
  assert.ok(created.relatedIds.includes(task.id));
  assert.ok(task.comments.at(-1).text.includes(created.cardId));
  f.store.sendComment(task,{text:'@Админ почему план предлагает скамейку?',discuss:true});
  await f.scheduler.tick();
  assert.equal(f.office.tasks.length,2);
})

test('a newly created named checkout stays attached and preserves the card files and index through resume and review',async t=>{
  const Git=require('../src/project-git.cjs')
  const {execFileSync}=require('node:child_process')
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
  let folder
  const f=fixture(t,opts=>{
    assert.equal(git(opts.cwd,'branch','--show-current'),'feature/card')
    if (opts.writable) {
      folder=opts.cwd
      fs.writeFileSync(path.join(folder,'result.txt'),'submitted')
      fs.writeFileSync(path.join(folder,'separate.txt'),'staged')
      git(folder,'add','separate.txt')
      fs.writeFileSync(path.join(folder,'separate.txt'),'unstaged')
      fs.writeFileSync(path.join(folder,'local.cache'),'ignored')
    }
    return accepted('Готово',['result.txt'])
  })
  git(f.project,'init','-qb','main')
  git(f.project,'config','user.name','Test')
  git(f.project,'config','user.email','test@example.invalid')
  fs.writeFileSync(path.join(f.project,'.gitignore'),'*.cache\n')
  fs.writeFileSync(path.join(f.project,'separate.txt'),'original')
  git(f.project,'add','.')
  git(f.project,'commit','-qm','Initial')
  const card=f.card({kind:'code',tags:['Код'],gitCreate:true,gitBranch:'feature/card'})
  await f.scheduler.tick()
  assert.equal(card.status,'Review / Testing',card.blocked)
  assert.equal(await Git.current(folder),'feature/card')
  await Git.releaseIdleWorktrees(f.project,f.store.localRoot)
  assert.equal(await f.scheduler.taskWorkspace(f.office,card),folder)
  assert.equal(await Git.current(f.project),'main')
  await f.scheduler.tick()
  assert.equal(card.status,'Review / Testing')
  assert.equal(card.gitHandoff,card.comments.findLast(c=>c.result).id)
  assert.match(card.blocked,/индексе подготовлена другая версия файла/)
  assert.equal(await Git.current(folder),'feature/card')
  assert.equal(git(folder,'show',':separate.txt'),'staged')
  assert.equal(fs.readFileSync(path.join(folder,'separate.txt'),'utf8'),'unstaged')
  assert.equal(fs.readFileSync(path.join(folder,'local.cache'),'utf8'),'ignored')
  assert.equal(fs.readFileSync(path.join(folder,'result.txt'),'utf8'),'submitted')
})

// Reproduce the detached checkout left by a pre-migration MinionHub.
function legacyCheckout(f,task) {
  const Git=require('../src/project-git.cjs')
  const folder=Git.cardDirectory(f.project,f.store.localRoot,f.office.id,task.id,task.gitBranch)
  require('node:child_process').execFileSync('git',['worktree','add','-q','--detach',folder,task.gitBranch],{cwd:f.project})
  fs.writeFileSync(folder+'.branch',task.gitBranch)
  return folder
}

test('a clean project and conflicting changes in a parked card checkout report where the edits are',async t=>{
  const Git=require('../src/project-git.cjs')
  const {execFileSync}=require('node:child_process')
  const f=fixture(t)
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
  git(f.project,'init','-qb','feature')
  git(f.project,'config','user.name','Test')
  git(f.project,'config','user.email','test@example.invalid')
  fs.writeFileSync(path.join(f.project,'effect.txt'),'initial')
  git(f.project,'add','effect.txt')
  git(f.project,'commit','-qm','Initial')
  const card=f.card({kind:'fx',tags:['FX'],gitBranch:'feature'})
  const folder=legacyCheckout(f,card)
  card.branchWorkspace=card.gitBranch
  card.managedWorktreeId=path.basename(folder)
  const base=git(folder,'rev-parse','HEAD')
  fs.writeFileSync(path.join(folder,'effect.txt'),'previous card delivery')
  fs.writeFileSync(path.join(f.project,'effect.txt'),'new branch version')
  git(f.project,'commit','-qam','Update branch')
  const tip=git(f.project,'rev-parse','HEAD')
  assert.equal(git(f.project,'status','--porcelain'),'')
  await f.scheduler.tick()
  assert.equal(card.status,'Created')
  assert.match(card.blocked,/в изолированной папке карточки/)
  assert.ok(card.blocked.includes(base.slice(0,9)))
  assert.ok(card.blocked.includes(tip.slice(0,9)))
  assert.equal(f.calls.length,0)
  assert.equal(git(folder,'rev-parse','HEAD'),base)
  assert.equal(fs.readFileSync(path.join(folder,'effect.txt'),'utf8'),'previous card delivery')
  assert.equal(git(f.project,'status','--porcelain'),'')
})

test('a prior shared checkout stays in place and preserves other staged edits', async t=>{
  const Git=require('../src/project-git.cjs')
  const {execFileSync}=require('node:child_process')
  const git=(...args)=>execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  const f=fixture(t,opts=>{
    assert.equal(opts.cwd,fs.realpathSync.native(f.project))
    assert.equal(fs.readFileSync(path.join(opts.cwd,'effect.shader'),'utf8'),'submitted')
    assert.equal(fs.readFileSync(path.join(opts.cwd,'notes.txt'),'utf8'),'my unrelated edit')
    return accepted('FX ready',['effect.shader'])
  })
  git('init','-qb','feature/effect')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  fs.writeFileSync(path.join(f.project,'effect.shader'),'initial')
  git('add','effect.shader')
  git('commit','-qm','Initial')
  const card=f.card({kind:'fx',tags:['FX'],gitBranch:'feature/effect'})
  card.managedWorktreeId=null
  card.branchWorkspace=card.gitBranch
  fs.writeFileSync(path.join(f.project,'effect.shader'),'submitted')
  const stamp=await Git.fileStamp(f.project,'effect.shader')
  f.store.addComment(card,'FX','Previous delivery').result={gitBranch:card.gitBranch,gitFiles:[{file:'effect.shader',stamp}]}
  fs.writeFileSync(path.join(f.project,'notes.txt'),'my unrelated edit')
  git('add','notes.txt')
  await f.scheduler.tick()
  assert.equal(card.status,'Review / Testing',card.blocked)
  assert.equal(git('diff','--cached','--name-only'),'notes.txt')
  assert.equal(git('branch','--show-current'),card.gitBranch)
  assert.equal(fs.readFileSync(path.join(f.project,'effect.shader'),'utf8'),'submitted')
})

test('review objections leave the result uncommitted even when a manual decision is requested',async t=>{
  const {execFileSync}=require('node:child_process')
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
  const f=fixture(t,opts=>{
    if (!opts.writable) return rejected()
    fs.writeFileSync(path.join(opts.cwd,'review.txt'),'to revise')
    return accepted('Готово',['review.txt'])
  })
  git(f.project,'init','-qb','main')
  git(f.project,'-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial')
  const reviewer=f.office.agents.find(a=>a.role==='reviewer')
  f.store.saveAgent(f.office.id,{...reviewer,autoRework:false})
  const card=f.card({kind:'code',tags:['Код']})
  await f.scheduler.tick(); await f.scheduler.tick()
  const folder=await f.scheduler.taskWorkspace(f.office,card)
  assert.equal(card.status,'Awaiting Approval',card.blocked)
  assert.equal(card.comments.findLast(c=>c.result).result.gitCommit,undefined)
  assert.equal(git(folder,'rev-parse','HEAD'),git(f.project,'rev-parse','HEAD'))
  assert.equal(git(folder,'status','--porcelain'),'?? review.txt')
})

test('a Unity mesh asset survives a failed FX submission and is committed after successful review',async t=>{
  const {execFileSync}=require('node:child_process')
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
  const file='HydroGun.asset'
  const content='%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n--- !u!43 &4300000\nMesh:\n  m_Name: HydroGun\n'
  const f=fixture(t,(opts,index)=>{
    if (index===1) {
      fs.writeFileSync(path.join(opts.cwd,file),content)
      throw new Error('Response interrupted before submission')
    }
    assert.equal(fs.readFileSync(path.join(opts.cwd,file),'utf8'),content)
    return accepted('Готово',[file])
  })
  git(f.project,'init','-qb','main')
  git(f.project,'config','user.name','Test')
  git(f.project,'config','user.email','test@example.invalid')
  git(f.project,'commit','--allow-empty','-qm','Initial')
  git(f.project,'branch','hydro')
  const card=f.card({kind:'fx',tags:['FX'],gitBranch:'hydro'})
  await f.scheduler.tick()
  assert.equal(card.status,'Created',card.blocked)
  f.store.queueTask(card,'Вы')
  await f.scheduler.tick()
  assert.equal(card.status,'Review / Testing',card.blocked)
  const version=card.comments.findLast(c=>c.result)
  assert.deepEqual(version.result.gitFiles.map(entry=>[entry.file,Boolean(entry.mixed)]),[[file,false]])
  await f.scheduler.tick()
  assert.equal(card.status,'Awaiting Approval',card.blocked)
  assert.ok(git(f.project,'rev-parse','hydro').startsWith(version.result.gitCommit))
  assert.equal(git(f.project,'show','hydro:'+file),content.trimEnd())
})

function adminChat(f,card,latest='@Админ разбери блокировку и исправь её',extra={}) {
  const admin=f.office.agents.find(a=>a.role==='admin')
  const tools=require('../src/chat-project-tools.cjs').chatProjectTools({store:f.store,officeId:f.office.id,
    scheduler:f.scheduler,admin:true,adminId:admin.id,latest,...extra})
  const call=async (name,args)=>JSON.parse(await tools.call(name,{cardId:card.cardId,...args}))
  return {tools,read:(section,args)=>call('office_read_card',{section,...args}),
    manage:(operation,args)=>call('office_manage_card',{operation,...args})}
}

test('only an enabled chat admin can change inspected current-office work',async t=>{
  const f=fixture(t)
  const card=f.card(), admin=f.office.agents.find(a=>a.role==='admin')
  const other=f.store.createOffice('Другой проект')
  const foreign=f.card({},f.store.office(other.id))
  const chat=adminChat(f,card)
  for (const extra of [{admin:false},{consultation:{task:card,project:f.project}}]) {
    const restricted=adminChat(f,card,undefined,extra)
    assert.ok(!restricted.tools.tools.some(t=>['office_manage_card','office_replan_cards'].includes(t.name)))
    await assert.rejects(restricted.manage('revise'),/недоступен/)
  }
  const change={instruction:'Сократи до страницы',description:'Краткий отчёт',criteria:['Одна страница']}
  await assert.rejects(chat.manage('revise',change),/прочитайте/)
  await assert.rejects(chat.read('overview',{cardId:foreign.cardId}),/текущем проекте/)
  await chat.read()
  card.description='Пользователь успел изменить текст'
  await assert.rejects(chat.manage('revise',change),/прочитайте/)
  await chat.read()
  await assert.rejects(chat.manage('revise',{...change,assignedAgentId:f.office.agents.find(a=>a.role==='reviewer').id}),/исполнителя/)
  await chat.read()
  admin.enabled=false
  await assert.rejects(chat.manage('revise',change),/Админа/)
  admin.enabled=true
  const controller=new AbortController()
  const stopped=adminChat(f,card,undefined,{signal:controller.signal})
  await stopped.read()
  controller.abort()
  await assert.rejects(stopped.manage('revise',change),{name:'AbortError'})
  assert.equal(card.description,'Пользователь успел изменить текст')
  assert.equal(card.comments.length,0)
  assert.equal(foreign.comments.length,0)
})

test('direct text reaches the current card turn once, other recipients and late messages stay queued',async t=>{
  const sent=[]
  const ready=Promise.withResolvers(), finish=Promise.withResolvers()
  const f=fixture(t,async opts=>{
    opts.onSteerReady(async text=>{
      if (text.endsWith('Поздно')) throw new Error('Turn ended')
      sent.push(text)
    })
    opts.onParticipant({id:'worker',status:'running'})
    opts.onEvent({type:'commentary',message:'Проверяю источник'})
    opts.onEvent({type:'commandExecution',message:'Чтение'})
    ready.resolve()
    await finish.promise
    return accepted()
  })
  const task=f.card()
  const work=f.scheduler.tick()
  await ready.promise
  try {
    const [worker]=f.office.agents
    const send=text=>f.scheduler.sendComment(f.office,task,{text})
    assert.equal(f.scheduler.activeModelRuns[0].liveUpdate.text,'Проверяю источник')
    await send('Уточни число')
    const message=task.comments.at(-1)
    assert.equal(message.steeredTo,worker.id)
    assert.ok(message.readAt)
    assert.deepEqual(message.discussionPending,[])
    await send('@Админ проверь очередь')
    assert.deepEqual(task.comments.at(-1).discussionPending,[f.office.agents.find(a=>a.role==='admin').id])
    await send('@'+worker.name+' Поздно')
    assert.deepEqual(task.comments.at(-1).discussionPending,[worker.id])
    assert.equal(task.comments.at(-1).readAt,undefined)
    assert.equal(sent.length,1)
    assert.match(sent[0],/Уточни число/)
  } finally {
    finish.resolve()
    await work
  }
  assert.equal(task.status,'Review / Testing',task.blocked)
  assert.equal(task.modelRuns[0].liveUpdate,undefined)
})

test('admin edits held cards in all columns without moving, requeuing or discarding results',async t=>{
  const f=fixture(t)
  for(const status of require('../src/card-control.cjs').stages) {
    const card=f.card({criteria:'Исходный пункт'})
    card.status=status
    f.scheduler.hold(card,'Пользователь остановил работу')
    const before={status,held:card.held,blocked:card.blocked,queuedAt:card.queuedAt,attempts:card.attempts}
    const chat=adminChat(f,card,'Обнови задание и критерии без запуска')
    assert.ok((await chat.read()).canEditInPlace)
    const result=await chat.manage('edit',{description:'Новое задание',criteria:['1. Сохранить экспорт','Сохранить экспорт','• Пример']})
    assert.equal(result.delivered,false)
    assert.deepEqual(result.changedFields,['description','criteria'])
    assert.equal(card.title,'Тестовая задача')
    assert.equal(card.criteria,'Сохранить экспорт\nПример')
    assert.equal(card.comments.at(-1).operation,'edit')
    assert.equal(card.comments.at(-1).source,'admin-chat')
    for (const [k,v] of Object.entries(before)) assert.equal(card[k],v)
    await chat.read()
    await chat.manage('edit',{title:'Новый заголовок',criteria:[]})
    assert.equal(card.criteria,'')
    assert.equal(card.description,'Новое задание')
    assert.equal(card.held,true)
  }
  const reloaded=new Store(f.store.dataRoot,f.store.localRoot).office(f.office.id)
  assert.ok(reloaded.tasks.every(task=>task.title==='Новый заголовок' && task.held))
  assert.equal(f.calls.length,0)
})

test('admin edits idle queued assignments without lifting gates or starting workers',async t=>{
  const f=fixture(t)
  const source=f.card()
  f.scheduler.hold(source,'Ожидает проверки')
  const targets=[f.card(),f.card()]
  const chat=adminChat(f,targets[0],'Укажи по одному варианту в обеих карточках в очереди')
  for(const [index,card] of targets.entries()) {
    card.afterReview=[{id:source.id,cardId:source.cardId,requireAcceptance:index===0}]
    card.blocked='Ожидает предыдущую задачу'
    const {comments,...before}=structuredClone(card)
    assert.equal((await chat.read('overview',{cardId:card.cardId})).canEditInPlace,true)
    const changes={description:'Один вариант',criteria:['Одна модель'],agentContext:'Один комплект'}
    const receipt=await chat.manage('edit',{cardId:card.cardId, ...changes})
    assert.equal(receipt.delivered,false)
    const {comments:log,...after}=card
    assert.deepEqual(after,{...before,...changes,criteria:'Одна модель'})
    assert.equal(log.at(-1).operation,'edit')
    assert.equal(log.length,comments.length+1)
    await chat.read('overview',{cardId:card.cardId})
    await assert.rejects(chat.manage('reset_card_context',{cardId:card.cardId}),/паузе/)
  }
  await f.scheduler.tick()
  assert.equal(f.calls.length,0)
  const saved=new Store(f.store.dataRoot,f.store.localRoot)
  for(const card of targets) {
    const current=saved.task(f.office.id,card.id)
    assert.equal(current.description,'Один вариант')
    assert.equal(current.status,'To Do')
    assert.deepEqual(current.afterReview,card.afterReview)
    assert.ok(!current.held)
  }
})

test('queued edit rejects a task claimed after overview or busy with another operation',async t=>{
  const f=fixture(t),card=f.card(),chat=adminChat(f,card)
  assert.equal((await chat.read()).canEditInPlace,true)
  card.activeAgentId='worker'
  await assert.rejects(chat.manage('edit',{title:'Новое'}),/прочитайте/)
  delete card.activeAgentId
  f.scheduler.moving.add(card)
  assert.equal((await chat.read()).canEditInPlace,false)
  await assert.rejects(chat.manage('edit',{title:'Новое'}),/изменение/)
  f.scheduler.moving.delete(card)
  assert.equal(card.title,'Тестовая задача')
})

test('admin refuses stale or invalid in-place edits and rolls back a failed save',async t=>{
  const f=fixture(t),card=f.card(),chat=adminChat(f,card)
  f.scheduler.hold(card,'Стоп')
  await chat.read()
  card.title='Изменено вручную'
  await assert.rejects(chat.manage('edit',{title:'Затереть'}),/прочитайте/)
  for(const args of [{},{criteria:[7]},{title:' '},{description:'x'.repeat(12001)},{assignedAgentId:'other',description:'new'}]){
    await chat.read()
    await assert.rejects(chat.manage('edit',args))
  }
  const comments=card.comments.slice()
  await chat.read()
  const save=t.mock.method(f.store,'save',()=>{throw Error('disk full')})
  await assert.rejects(chat.manage('edit',{title:'Новое'}),/disk full/)
  save.mock.restore()
  assert.deepEqual(card.comments,comments)
  assert.equal(card.title,'Изменено вручную')
  assert.ok(card.held)
})

test('admin delivers edits to the live worker and reviewer with updated criteria and no restart',async t=>{
  const turns=[Promise.withResolvers(),Promise.withResolvers()]
  const release=[Promise.withResolvers(),Promise.withResolvers()]
  const sent=[]
  const f=fixture(t,async(opts,n)=>{
    opts.onSteerReady(async text=>sent.push(text))
    turns[n-1].resolve()
    opts.signal.addEventListener('abort',()=>release[n-1].reject(opts.signal.reason),{once:true})
    return release[n-1].promise
  })
  const card=f.card({criteria:'Исходный пункт'})
  const chat=adminChat(f,card,'Обнови задание и критерии на ходу')
  const work=f.scheduler.tick()
  await turns[0].promise
  const active=await chat.read()
  assert.equal(active.canEditInPlace,true)
  assert.equal(active.activeAgentId,card.workerId)
  const result=await chat.manage('edit',{title:'Новый план',description:'Проверь таблицу',criteria:['Два столбца']})
  assert.equal(result.delivered,true)
  assert.equal(result.agentId,active.activeAgentId)
  assert.equal(card.activeAgentId,active.activeAgentId)
  assert.equal(card.comments.at(-1).steeredTo,card.workerId)
  assert.match(sent[0],/Проверь таблицу/)
  assert.match(sent[0],/Два столбца/)
  assert.equal(JSON.parse((await chat.read('agent')).text).instructions,card.description)
  assert.equal(f.calls[0].signal.aborted,false)
  release[0].resolve(accepted())
  await work
  assert.equal(card.status,'Review / Testing',card.blocked)
  assert.equal(JSON.parse((await chat.read('agent')).text).title,'Новый план')
  const review=f.scheduler.tick()
  await turns[1].promise
  assert.equal((await chat.read()).activeAgentId,card.reviewerId)
  const reviewed=await chat.manage('edit',{criteria:['Два столбца','Заголовок']})
  assert.equal(reviewed.agentId,card.reviewerId)
  assert.deepEqual(JSON.parse(sent[1].slice(sent[1].indexOf('{'))).criteriaByNumber,['Два столбца','Заголовок'])
  const context=JSON.parse((await chat.read('agent')).text)
  assert.deepEqual(context.criteriaByNumber,['Два столбца','Заголовок'])
  release[1].resolve(passedReview({...f.calls[1],prompt:JSON.stringify(context)}))
  await review
  assert.equal(card.status,'Awaiting Approval',card.blocked)
  assert.equal(f.calls.length,2)
  assert.equal(sent.length,2)
})

test('a supervised retry uses the latest assignment after a live edit',async t=>{
  const f=fixture(t,async(opts,n)=>{
    if(n===1) {
      opts.onSteerReady(async()=>{})
      const chat=adminChat(f,card,'Уточни задание')
      await chat.read()
      await chat.manage('edit',{description:'Проверь CSV',criteria:['Два столбца']})
      throw Object.assign(Error('too long'),{code:'CONTEXT_WINDOW_EXCEEDED'})
    }
    return accepted()
  })
  const card=f.card()
  enableDuty(f,'context')
  await f.scheduler.tick()
  assert.equal(f.calls.length,2,card.blocked)
  const restarted=JSON.parse(f.calls[1].prompt.split('\n\n').at(-1))
  assert.equal(restarted.instructions,'Проверь CSV')
  assert.equal(restarted.acceptance,'Два столбца')
})

test('failed or concurrent live delivery cannot overwrite card fields',async t=>{
  const ready=Promise.withResolvers(),release=Promise.withResolvers()
  let steer
  const f=fixture(t,async opts=>{
    opts.onSteerReady(text=>steer(text))
    ready.resolve()
    opts.signal.addEventListener('abort',()=>release.reject(opts.signal.reason),{once:true})
    return release.promise
  })
  const card=f.card(),chat=adminChat(f,card)
  const work=f.scheduler.tick()
  await ready.promise
  await chat.read()
  await assert.rejects(chat.manage('reset_context',{agentId:card.workerId}),/остановите/)
  steer=async()=>{throw Error('turn closed')}
  await assert.rejects(chat.manage('edit',{title:'Новое'}),/turn closed/)
  assert.equal(card.title,'Тестовая задача')
  const ack=Promise.withResolvers()
  steer=()=>ack.promise
  await chat.read()
  const editing=chat.manage('edit',{title:'Новое'})
  const second=adminChat(f,card)
  await second.read()
  await assert.rejects(second.manage('edit',{title:'Второе'}),/пауз|изменение/)
  card.title='Ручная правка'
  ack.resolve()
  await assert.rejects(editing,/не перезаписаны/)
  assert.equal(card.title,'Ручная правка')
  assert.ok(!card.comments.some(c=>c.operation==='edit'))
  release.resolve(accepted())
  await work
})

test('admin resets only the selected context on an idle card and keeps files, versions, history and pause',async t=>{
  let busy=true
  const f=fixture(t,null,{adviceBusy:()=>busy})
  const card=f.card(),office=f.office
  const worker=office.agents.find(a=>a.role==='worker'), reviewer=office.agents.find(a=>a.role==='reviewer')
  Object.assign(card,{workerId:worker.id,reviewerId:reviewer.id,gitBranch:'topic',managedWorktreeId:'keep'})
  markReviewed(card)
  f.scheduler.hold(card,'Остановлено')
  const dir=f.store.workDir(office.id,card.id)
  const file=path.join(dir,'important.txt')
  fs.writeFileSync(file,'keep me')
  const session=(agent,channel)=>f.scheduler.session(office,card,agent,channel)
  session(worker,'work').opened('previous',{})
  session(worker,'advice').opened('advice',{})
  session(reviewer,'review').opened('review',{})
  const chat=adminChat(f,card,'Сбрось контекст исполнителя '+card.cardId)
  const overview=await chat.read()
  assert.ok(overview.contextAgents.some(a=>a.id===worker.id))
  assert.ok(overview.adviceBusy)
  await assert.rejects(chat.manage('reset_context',{agentId:'missing'}),/Выберите/)
  await assert.rejects(chat.manage('reset_context',{agentId:worker.id}),/ответа/)
  assert.equal(session(worker,'work').threadId,'previous')
  busy=false
  await chat.read()
  await chat.manage('reset_context',{agentId:worker.id})
  assert.equal(session(worker,'work').threadId,undefined)
  assert.equal(session(worker,'advice').threadId,undefined)
  assert.equal(session(reviewer,'review').threadId,'review')
  assert.equal(card.managedWorktreeId,'keep')
  assert.equal(card.gitBranch,'topic')
  assert.equal(fs.readFileSync(file,'utf8'),'keep me')
  assert.ok(card.held)
  assert.equal(card.status,'To Do')
  assert.equal(card.comments.at(-1).resetAgentId,worker.id)
  assert.ok(card.comments.some(c=>c.id==='delivery'))
  assert.ok(card.comments.some(c=>c.id==='review'))
})

test('admin steers live work, restarts a stuck agent and preserves guidance on reassignment',async t=>{
  const ready=Promise.withResolvers()
  let sent
  const f=fixture(t,async (opts,n)=>{
    if (n===1) {
      opts.onSteerReady(async text=>{sent=text})
      opts.onParticipant({id:'worker',status:'running',activity:'Проверяет файлы'})
      ready.resolve()
      return new Promise((resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason)))
    }
    return accepted()
  })
  const card=f.card()
  const worker=f.office.agents.find(a=>a.role==='worker' && a.tags.includes('Текст'))
  const second=f.store.saveAgent(f.office.id,{...worker,id:undefined,name:'Второй редактор'})
  const chat=adminChat(f,card)
  const work=f.scheduler.tick()
  await ready.promise
  const live=await chat.read()
  assert.equal(live.canSteer,true)
  assert.equal(live.participants[0].activity,'Проверяет файлы')
  assert.equal(JSON.parse((await chat.read('agent')).text).instructions,card.description)
  card.progress='Новый статус'
  await chat.manage('steer',{instruction:'Сверь таблицу'})
  assert.match(sent,/Сверь таблицу/)
  assert.equal(card.activeAgentId,worker.id)
  assert.equal(card.comments.at(-1).source,'admin-chat')
  await chat.read()
  await chat.manage('restart',{instruction:'Оставь только выводы',assignedAgentId:second.id,description:'Резюме',criteria:['Кратко']})
  await work
  assert.equal(card.status,'To Do')
  assert.equal(card.activeAgentId,undefined)
  assert.equal(card.modelRuns.at(-1).status,'cancelled')
  assert.equal(card.comments.find(c=>c.id===card.revisionRequest).author,'Админ')
  await f.scheduler.tick()
  assert.equal(card.workerId,second.id)
  const input=JSON.parse(f.calls[1].prompt.split('\n\n').at(-1))
  assert.equal(input.revisionRequest,'Оставь только выводы')
  assert.equal(input.instructions,'Резюме')
  assert.equal(input.acceptance,'Кратко')
  assert.equal((await chat.read('agent')).source,'lastWorker')
  assert.equal((await chat.read('runs')).items.length,2)
})

test('admin can reopen a disputed delivery with a separate reviewer and only accept on direct request',async t=>{
  const f=fixture(t,(_,n)=>n===2?rejected():accepted())
  const card=f.card()
  const reviewer=f.office.agents.find(a=>a.role==='reviewer')
  const second=f.store.saveAgent(f.office.id,{...reviewer,id:undefined,name:'Независимое ревью'})
  const chat=adminChat(f,card)
  await f.scheduler.tick()
  card.attempts=3
  await f.scheduler.tick()
  const disputed=await chat.read()
  assert.equal(disputed.needsDecision,true)
  assert.equal(disputed.latestReview,'Исправьте результат')
  const instruction='Проверь только согласованный объём'
  await assert.rejects(chat.manage('review',{instruction,reviewerId:card.workerId}),/ревьюера/)
  await chat.read()
  await chat.manage('review',{instruction,reviewerId:second.id})
  await f.scheduler.tick()
  assert.equal(card.reviewerId,second.id)
  assert.equal(card.status,'Awaiting Approval',card.blocked)
  assert.equal(JSON.parse(f.calls.at(-1).prompt.split('\n\n').at(-1)).reviewInstruction,instruction)
  assert.equal(resultVersions(card).length,1)
  for (const request of ['Прими '+card.cardId+'0','Не прими '+card.cardId,'Как принять '+card.cardId+'?','Исправь Git']) {
    const check=adminChat(f,card,request)
    await check.read()
    await assert.rejects(check.manage('accept'),/прямая команда/)
  }
  const accept=adminChat(f,card,'@Админ, прими '+card.cardId)
  await accept.read()
  await accept.manage('accept')
  assert.equal(card.status,'Done')
  assert.equal(card.humanDecision.versionId,disputed.versionId)
})

test('admin answers the exact open question, then can resume a failed card with new instructions',async t=>{
  const f=fixture(t,async (_,n)=>{if(n===1) throw Error('Сбой агента');return accepted()})
  const card=f.card(),chat=adminChat(f,card)
  const comment=f.store.addComment(card,'Редактор','Уточните язык')
  f.store.askClarification(card,comment,[{text:'Язык?',options:['Русский','Английский']}],'To Do',0)
  const {question}=await chat.read()
  await assert.rejects(chat.manage('answer',{instruction:'Русский',questionId:'stale'}),/изменился/)
  await chat.read()
  await chat.manage('answer',{instruction:'Русский',questionId:question.id})
  assert.equal(card.status,'To Do')
  assert.equal(card.comments.find(c=>c.questionId===question.id).source,'admin-chat')
  await f.scheduler.tick()
  assert.equal(card.status,'Created')
  assert.match((await chat.read()).blocked,/Сбой агента/)
  await chat.manage('revise',{instruction:'Повтори по частям',title:'Новый заголовок'})
  assert.equal(card.blocked,'')
  await f.scheduler.tick()
  assert.equal(card.title,'Новый заголовок')
  assert.equal(card.status,'Review / Testing',card.blocked)
  assert.match(f.calls.at(-1).prompt,/Повтори по частям/)
})

test('chat admin retries a reviewed commit and ordinary acceptance updates an open branch',async t=>{
  const git=(root,...args)=>require('node:child_process').execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  const f=fixture(t,opts=>{
    if (opts.writable) fs.writeFileSync(path.join(opts.cwd,'item.txt'),'worker')
    return accepted('Готово',['item.txt'])
  })
  git(f.project,'init','-q','-b','feature')
  git(f.project,'config','user.name','Test')
  git(f.project,'config','user.email','test@example.invalid')
  git(f.project,'commit','--allow-empty','-qm','Initial')
  const initial=git(f.project,'rev-parse','HEAD')
  const card=f.card({kind:'code',tags:['Код'],gitBranch:'feature'})
  await f.scheduler.tick()
  const folder=await f.scheduler.taskWorkspace(f.office,card)
  fs.writeFileSync(path.join(folder,'item.txt'),'manual')
  await f.scheduler.tick()
  const chat=adminChat(f,card)
  assert.ok((await chat.read()).gitHandoff)
  assert.match((await chat.read('git')).output,/item.txt/)
  await assert.rejects(chat.manage('retry_git'),/после сдачи/)
  assert.equal(fs.readFileSync(path.join(folder,'item.txt'),'utf8'),'manual')
  fs.writeFileSync(path.join(folder,'item.txt'),'worker')
  await chat.read()
  const saved=await chat.manage('retry_git')
  assert.ok(saved.gitCommit)
  assert.equal(saved.status,'Awaiting Approval')
  assert.equal(f.calls.length,2)
  const ordinary=adminChat(f,card,'@Админ прими '+card.cardId)
  assert.notEqual(git(f.project,'rev-parse','HEAD'),initial)
  assert.equal(git(f.project,'show','HEAD:item.txt'),'worker')
  const manual=path.join(f.project,'item.txt')
  fs.writeFileSync(manual,'user')
  await ordinary.read()
  const result=await ordinary.manage('accept')
  assert.equal(result.status,'Done')
  assert.equal(git(f.project,'rev-parse','HEAD'),result.gitCommit)
  assert.equal(fs.readFileSync(manual,'utf8'),'user')
})

test('handing a review dispute to the user requires an actual rejection and leaves acceptance open',async t=>{
  const f=fixture(t,(_,n)=>n===2?rejected():accepted())
  const card=f.card()
  const chat=adminChat(f,card,'@Админ передай спорную версию мне на решение')
  await f.scheduler.tick()
  const version=(await chat.read()).versionId
  const args={instruction:'Передаю решение пользователю с замечаниями ревьюера'}
  await assert.rejects(chat.manage('escalate',args),/спорной версии/)
  card.attempts=3
  await f.scheduler.tick()
  await chat.read()
  await chat.manage('escalate',args)
  assert.equal(card.status,'Awaiting Approval')
  assert.equal(card.humanDecision,undefined)
  assert.equal(resultVersions(card).at(-1).id,version)
  assert.match(card.blocked,/Ревьюер/)
  assert.equal(card.comments.findLast(c=>c.source==='review').outcome,'changes')
})

test('restarting an interrupted Git worker keeps its pending files in the reviewed delivery',async t=>{
  const ready=Promise.withResolvers()
  const f=fixture(t,async (opts,n)=>{
    if (n===1) {
      fs.writeFileSync(path.join(opts.cwd,'partial.txt'),'first')
      ready.resolve()
      return new Promise((resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason)))
    }
    if (n===2) fs.writeFileSync(path.join(opts.cwd,'second.txt'),'second')
    return accepted()
  })
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  git('init','-q','-b','main')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  git('commit','--allow-empty','-qm','Initial')
  const card=f.card({kind:'code',tags:['Код']})
  const work=f.scheduler.tick()
  await ready.promise
  const chat=adminChat(f,card)
  await chat.read()
  await chat.manage('restart',{instruction:'Продолжи с сохранёнными правками'})
  await work
  await f.scheduler.tick()
  await f.scheduler.tick()
  assert.equal(card.status,'Awaiting Approval',card.blocked)
  assert.equal(git('show',card.gitBranch+':partial.txt'),'first')
  assert.equal(git('show',card.gitBranch+':second.txt'),'second')
})

test('a 3D task infers a missing target, switches project HEAD and keeps local edits outside the review',async t=>{
  const {execFileSync}=require('node:child_process')
  const git=(...args)=>execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  const f=fixture(t,opts=>{
    if (opts.branchPlanning) return {text:JSON.stringify({action:'switch',branch:'Models',base:''})}
    const context=JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.equal(context.gitBranch,'Models')
    assert.equal(context.detachedWorktree,undefined)
    assert.equal(git('branch','--show-current'),'Models')
    if (opts.writable) fs.writeFileSync(path.join(opts.cwd,'deliverables','model.obj'),'v 0 0 0\n')
    return accepted()
  })
  git('init','-qb','develop')
  const file=path.join(f.project,'scene')
  fs.writeFileSync(file,'committed')
  git('add','scene')
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','Initial')
  fs.writeFileSync(file,'staged')
  git('add','scene')
  fs.writeFileSync(file,'unstaged')
  fs.writeFileSync(path.join(f.project,'concept.png'),'untracked')
  const task=f.card({kind:'3d',tags:['3D'],description:'Рабочая Git-ветка — Models.'})
  await f.scheduler.tick()
  assert.equal(task.status,'Review / Testing',task.blocked)
  assert.equal(task.gitBranch,'Models')
  await f.scheduler.tick()
  assert.equal(task.status,'Awaiting Approval',task.blocked)
  assert.equal(git('rev-parse','HEAD'),git('rev-parse','develop'))
  assert.equal(git('show',':scene'),'staged')
  assert.equal(fs.readFileSync(file,'utf8'),'unstaged')
  assert.equal(fs.readFileSync(path.join(f.project,'concept.png'),'utf8'),'untracked')
  assert.equal(fs.readFileSync(path.join(await f.scheduler.taskWorkspace(f.office,task),'scene'),'utf8'),'unstaged')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  await f.scheduler.acceptResult(f.office,task,task.comments.findLast(c=>c.result).id)
  assert.equal(git('show','Models:model.obj'),'v 0 0 0')
  assert.equal(git('show','HEAD:scene'),'committed')
  assert.equal(git('show',':scene'),'staged')
  assert.equal(fs.readFileSync(file,'utf8'),'unstaged')
})

test('missing branch fallback requires write permission and does not recreate deleted review branches',async t=>{
  const {execFileSync}=require('node:child_process')
  const f=fixture(t)
  const git=(...args)=>execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  git('init','-qb','main')
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial')
  const task=f.card({gitBranch:'Models'})
  const job={office:f.office,task,isolated:true,controller:new AbortController(),before:{},agent:{writable:false}}
  await assert.rejects(f.scheduler.prepareWorktree(job,f.project),/ветка не найдена/)
  job.agent.writable=true
  await assert.rejects(f.scheduler.prepareWorktree({...job,review:true},f.project),/ветка не найдена/)
  assert.equal(git('branch','--show-current'),'main')
  await f.scheduler.prepareWorktree(job,f.project)
  assert.equal(git('branch','--show-current'),'Models')
  git('switch','-q','main')
  git('branch','-d','Models')
  await assert.rejects(f.scheduler.execute({...job,review:true}),/ветка больше не существует/)
  assert.equal(git('branch','--show-current'),'main')
  assert.equal(git('branch','--list','Models'),'')
})

for (const mode of ['open','free','conflict']) {
  test('accepting sibling reviews preserves both versions on a shared branch: '+mode,async t=>{
    const git=(root,...args)=>require('node:child_process').execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
    const f=fixture(t,opts=>{
      const {cardId}=JSON.parse(opts.prompt.split('\n\n').at(-1))
      const file=mode==='conflict'?'same.frag':cardId+'.frag'
      if (opts.outputSchema.required.includes('resultText')) fs.writeFileSync(path.join(opts.cwd,file),cardId)
      return accepted('Готово',[file])
    })
    git(f.project,'init','-qb','Shared')
    git(f.project,'config','user.name','Test')
    git(f.project,'config','user.email','test@example.invalid')
    git(f.project,'commit','--allow-empty','-qm','Initial')
    const artist=f.office.agents.find(a=>a.role==='worker' && a.tags.includes('FX'))
    const second=f.store.saveAgent(f.office.id,{...artist,id:undefined,name:'Second FX'})
    const cards=[artist,second].map(a=>f.card({kind:'fx',assignedAgentId:a.id,tags:['FX'],gitBranch:'Shared'}))
    for (let i=0;i<4;i++) await f.scheduler.tick()
    for (const card of cards) assert.equal(card.status,'Awaiting Approval',card.blocked)
    assert.equal(git(f.project,'rev-list','--count','HEAD'),'3')
    if (mode==='free') git(f.project,'switch','-qc','main')
    const accept=card=>f.scheduler.acceptResult(f.office,card,card.comments.findLast(c=>c.result).id,{updateOpenBranch:mode!=='free'})
    const tip=git(f.project,'rev-parse','Shared')
    await Promise.all(cards.map(accept))
    assert.equal(git(f.project,'rev-parse','Shared'),tip)
    for (const card of cards) {
      assert.equal(card.status,'Done')
      const file=mode==='conflict'?'same.frag':card.cardId+'.frag'
      const hash=card.comments.findLast(c=>c.result).result.gitCommit
      assert.equal(git(f.project,'show',hash+':'+file),card.cardId)
      assert.ok(git(f.project,'merge-base','Shared',hash).startsWith(hash))
      assert.equal(git(f.project,'show','Shared:'+file),mode==='conflict'?cards[1].cardId:card.cardId)
    }
    assert.equal(git(f.project,'status','--porcelain'),'')
    assert.equal(git(f.project,'branch','--show-current'),mode==='free'?'main':'Shared')
  })
}

test('changing the limit during a run fills free slots and never aborts active tasks',async t=>{
  const first=Promise.withResolvers(),others=Promise.withResolvers()
  const f=fixture(t,async (opts,n)=>{
    await (n===1?first:others).promise
    return accepted()
  })
  const agent=f.office.agents.find(a=>a.role==='worker' && a.tags.includes('Текст'))
  f.office.agents.find(a=>a.role==='reviewer').enabled=false
  const cards=Array.from({length:5},()=>f.card({assignedAgentId:agent.id}))
  const capacity=()=>f.scheduler.agentCapacity(f.office).get(agent.id)
  const initial=f.scheduler.tick()
  let extra
  try {
    assert.deepEqual(capacity(),{runningTasks:1,maxParallelTasks:1})
    f.store.setAgentTaskLimit(f.office.id,agent.id,4)
    extra=f.scheduler.tick()
    assert.deepEqual(capacity(),{runningTasks:4,maxParallelTasks:4})
    assert.equal(cards[4].status,'To Do')
    f.store.setAgentTaskLimit(f.office.id,agent.id,1)
    first.resolve()
    await initial
    assert.deepEqual(capacity(),{runningTasks:3,maxParallelTasks:1})
    await f.scheduler.tick()
    assert.equal(cards[4].status,'To Do')
    assert.equal(f.calls.length,4)
    assert.ok(f.calls.every(call=>!call.signal.aborted))
  } finally {
    first.resolve()
    others.resolve()
    await Promise.all([initial,extra])
  }
  await f.scheduler.tick()
  assert.equal(cards[4].status,'Review / Testing',cards[4].blocked)
  assert.equal(f.calls.length,5)
})

test('an admin and a reviewer have independent limits across explicitly assigned cards',async t=>{
  const f=fixture(t)
  const admin=f.office.agents.find(a=>a.role==='admin')
  const reviewer=f.office.agents.find(a=>a.role==='reviewer')
  f.store.setAgentTaskLimit(f.office.id,admin.id,4)
  f.store.setAgentTaskLimit(f.office.id,reviewer.id,3)
  const cards=Array.from({length:5},()=>f.card({assignedAgentId:admin.id}))
  await f.scheduler.tick()
  assert.equal(cards.filter(c=>c.status==='Review / Testing').length,4)
  await f.scheduler.tick()
  assert.equal(cards.filter(c=>c.status==='Awaiting Approval' && c.reviewerId===reviewer.id).length,3)
  assert.equal(cards.filter(c=>c.status==='Review / Testing').length,2)
  assert.ok(cards.every(c=>c.workerId===admin.id))
})

test('a configured developer fills slots on distinct branches and leaves a duplicate queued',async t=>{
  const {execFileSync}=require('node:child_process')
  const started=Promise.withResolvers(),finish=Promise.withResolvers()
  const f=fixture(t,async (opts,n)=>{
    const context=JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.equal(execFileSync('git',['branch','--show-current'],{cwd:opts.cwd,encoding:'utf8'}).trim(),context.gitBranch)
    if (n===3) started.resolve()
    await finish.promise
    fs.writeFileSync(path.join(opts.cwd,'result.txt'),String(n))
    return accepted('Готово',['result.txt'])
  })
  const git=(...args)=>execFileSync('git',args,{cwd:f.project})
  git('init','-qb','Models')
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial')
  const dev=f.office.agents.find(a=>a.role==='worker' && a.tags.includes('Код'))
  f.store.setAgentTaskLimit(f.office.id,dev.id,3)
  git('branch','Other')
  git('branch','Third')
  const cards=['Models','Models','Other','Third'].map(gitBranch=>f.card({kind:'code',tags:['Код'],gitBranch,assignedAgentId:dev.id}))
  const running=f.scheduler.tick()
  try {
    await waitForParallel(started.promise)
    assert.equal(new Set(f.calls.map(call=>call.cwd)).size,3)
    assert.equal(cards[1].status,'To Do')
    assert.ok(cards[1].blocked.includes(cards[0].cardId))
    assert.equal(cards[1].activeAgentId,undefined)
    const profile=(await adminChat(f,cards[0]).read()).agents.find(a=>a.id===dev.id)
    assert.equal(profile.maxParallelTasks,3)
    assert.equal(profile.runningTasks,3)
  } finally { finish.resolve(); await running }
  assert.equal(f.scheduler.workspaceRuns.size,0)
  assert.ok(fs.existsSync(path.join(f.project,'result.txt')))
})

async function modelDelivery(t,mode) {
  const f=fixture(t,opts=>{
    if (opts.writable) {
      const {cardId}=JSON.parse(opts.prompt.split('\n\n').at(-1))
      const dest=path.join(opts.cwd,'deliverables','Assets',mode==='conflict'?'same':cardId)
      fs.mkdirSync(dest,{recursive:true})
      fs.writeFileSync(path.join(dest,'model.obj'),'v 0 0 0\n')
      fs.writeFileSync(path.join(dest,'model.obj.meta'),cardId)
    }
    return accepted()
  })
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  git('init','-qb','Models')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  fs.writeFileSync(path.join(f.project,'.gitignore'),'*.obj\n')
  git('add','.gitignore')
  git('commit','-qm','Initial')
  const cards=Array.from({length:mode?2:1},()=>f.card({kind:'3d',tags:['3D'],gitBranch:'Models'}))
  for (let i=0;i<5 && cards.some(c=>c.status!=='Awaiting Approval');i++) await f.scheduler.tick()
  for (const card of cards) assert.equal(card.status,'Awaiting Approval',card.blocked)
  const accept=card=>f.scheduler.acceptResult(f.office,card,card.comments.findLast(c=>c.result).id)
  return {...f,git,cards,accept}
}

test('3D acceptance delivers only the reviewed archive and preserves local files',async t=>{
  const {project,git,cards:[card],accept,scheduler}=await modelDelivery(t)
  const file='Assets/'+card.cardId+'/model.obj'
  const local=path.join(project,file)
  fs.mkdirSync(path.dirname(local),{recursive:true})
  fs.writeFileSync(local,'ignored user model')
  await assert.rejects(accept(card),/model.obj/)
  assert.equal(card.status,'Awaiting Approval')
  assert.equal(git('rev-list','--count','HEAD'),'1')
  assert.equal(fs.readFileSync(local,'utf8'),'ignored user model')
  fs.unlinkSync(local)
  fs.writeFileSync(path.join(project,'notes'),'untracked')
  await Promise.all([accept(card),accept(card)])
  await accept(card)
  assert.equal(card.status,'Done')
  assert.equal(card.humanDecision.gitCommit,git('rev-parse','HEAD'))
  assert.equal(git('rev-list','--count','HEAD'),'2')
  assert.equal(git('-c','core.quotePath=false','diff','--name-only','HEAD^','HEAD'),file+'\n'+file+'.meta')
  assert.equal(fs.readFileSync(local,'utf8'),'v 0 0 0\n')
  assert.equal(git('show','HEAD:'+file+'.meta'),card.cardId)
  assert.equal(git('status','--porcelain'),'?? notes')
  delete card.humanDecision.gitCommit
  await scheduler.recoverResultCommits()
  assert.equal(card.humanDecision.gitCommit,git('rev-parse','HEAD'))
})

test('3D acceptance rejects changed archives, unsafe paths and stale branches',async t=>{
  const {store,office,git,cards:[card],accept}=await modelDelivery(t)
  const file=card.outputs.at(-1)
  const original=file.relativePath
  for (const rel of ['../outside','.git/config','C:\\dir\\file','/tmp/file']) {
    file.relativePath=rel
    await assert.rejects(accept(card),/путь результата/)
  }
  file.relativePath=original
  card.gitBranch='other'
  await assert.rejects(accept(card),/ветка результата/)
  card.gitBranch='Models'
  fs.writeFileSync(store.file(office.id,card.id,file.id,'output'),Buffer.alloc(file.size))
  await assert.rejects(accept(card),/изменился/)
  assert.equal(card.status,'Awaiting Approval')
  assert.equal(git('rev-list','--count','HEAD'),'1')
})

for (const mode of ['free','conflict']) test('3D sibling acceptance on a shared branch: '+mode,async t=>{
  const {project,git,cards,accept}=await modelDelivery(t,mode)
  if (mode==='free') {
    git('switch','-qc','main')
    await Promise.all(cards.map(accept))
    assert.equal(git('branch','--show-current'),'main')
    assert.equal(git('rev-list','--count','HEAD'),'1')
    assert.equal(git('rev-list','--count','Models'),'3')
    assert.equal(fs.existsSync(path.join(project,'Assets')),false)
    for (const card of cards) assert.equal(git('show','Models:Assets/'+card.cardId+'/model.obj.meta'),card.cardId)
  } else {
    await accept(cards[0])
    await assert.rejects(accept(cards[1]),/тот же файл/)
    assert.equal(cards[1].status,'Awaiting Approval')
    assert.equal(git('show','HEAD:Assets/same/model.obj.meta'),cards[0].cardId)
  }
})

test('an interrupted 3D acceptance recovers its own commit after another change without importing other batches',async t=>{
  const {project,store,git,cards:[card],accept}=await modelDelivery(t)
  card.outputs.unshift({name:'obsolete.obj',id:'old',batchId:'prior',relativePath:'obsolete.obj'})
  const save=store.save
  store.save=()=>{ throw new Error('interrupted') }
  await assert.rejects(accept(card),/interrupted/)
  store.save=save
  assert.equal(card.status,'Awaiting Approval')
  const commit=git('rev-parse','HEAD')
  assert.equal(fs.existsSync(path.join(project,'obsolete.obj')),false)
  git('commit','--allow-empty','-qm','sibling')
  await accept(card)
  assert.equal(card.humanDecision.gitCommit,commit)
  assert.equal(git('rev-list','--count','HEAD'),'3')
})

test('manual stop aborts in place, holds across recovery and the admin can dispatch a specific worker and reviewer',async t=>{
  let started
  const first=new Promise(resolve=>{started=resolve})
  let history
  const f=fixture(t,async (opts,n)=>{
    if(n===1) return new Promise((resolve,reject)=>{
      opts.signal.addEventListener('abort',()=>reject(opts.signal.reason),{once:true})
      started()
    })
    if(n===3) history=JSON.parse(await opts.onTool('office_card_context',{}))
    return accepted('Контекст сдачи '+n)
  })
  const task=f.card()
  const chat=adminChat(f,task)
  const run=f.scheduler.tick()
  await first
  await chat.read()
  await chat.manage('pause')
  await run
  assert.equal(task.status,'In Progress')
  assert.equal(task.held,true)
  assert.ok(!task.activeAgentId)
  const reopened=new Store(f.store.dataRoot,f.store.localRoot)
  assert.ok(reopened.task(f.office.id,task.id).held)
  await f.scheduler.tick()
  assert.equal(f.calls.length,1)
  const worker=f.office.agents.find(a=>a.id===task.workerId)
  const second=f.store.saveAgent(f.office.id,{...worker,id:undefined,name:'Второй редактор'})
  await chat.read()
  await assert.rejects(chat.manage('move',{status:'In Progress',assignedAgentId:second.id}),/Ручная пауза/)
  const resume=adminChat(f,task,'Продолжи '+task.cardId+' со вторым редактором')
  await resume.read()
  await resume.manage('move',{status:'In Progress',assignedAgentId:second.id})
  await f.scheduler.tick()
  assert.equal(task.workerId,second.id)
  assert.equal(task.status,'Review / Testing',task.blocked)
  assert.match(f.calls[1].prompt,/edit-copy/)
  await f.scheduler.route(f.office,task,{status:'Created'})
  const reviewer=f.office.agents.find(a=>a.role==='reviewer')
  await chat.read()
  await chat.manage('review',{reviewerId:reviewer.id,instruction:'Проверь актуальную сдачу'})
  await f.scheduler.tick()
  assert.equal(task.status,'Awaiting Approval',task.blocked)
  assert.equal(task.reviewerId,reviewer.id)
  assert.equal(history.cardId,task.cardId)
  assert.ok(history.history.some(c=>c.text.includes('Контекст сдачи 2')))
  assert.match(f.calls[2].prompt,/verify-acceptance/)
})

test('admin moves between all columns, Done accepts and commits the latest delivery exactly once',async t=>{
  const f=fixture(t,opts=>{
    fs.writeFileSync(path.join(opts.cwd,'change.cs'),'delivered')
    return accepted('Готово',['change.cs'])
  })
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  git('init','-q','-b','feature')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  git('commit','--allow-empty','-qm','Initial')
  const task=f.card({kind:'code',tags:['Код'],gitBranch:'feature'})
  await assert.rejects(f.scheduler.route(f.office,task,{status:'Done'}),/верс/)
  await f.scheduler.tick()
  const versionId=resultVersions(task).at(-1).id
  const chat=adminChat(f,task,'Перенеси '+task.cardId+' в «Готово»')
  for (const status of ['Clarification','To Do','Review / Testing','In Progress','Awaiting Approval','Created']) {
    await chat.read()
    await chat.manage('move',{status,hold:true})
    assert.equal(task.status,status)
    await f.scheduler.tick()
    assert.equal(f.calls.length,1)
  }
  const other=adminChat(f,task,'Перенеси '+task.cardId+'1 в Готово')
  await other.read()
  await assert.rejects(other.manage('move',{status:'Done'}),/прямая команда/)
  await assert.rejects(f.scheduler.route(f.office,task,{status:'Done',versionId:'stale'}),/верс/)
  await assert.rejects(f.scheduler.route(f.office,task,{status:'Done',versionId,pause:true}),/приёмки/)
  await chat.read()
  const done=await chat.manage('move',{status:'Done'})
  assert.equal(done.status,'Done')
  assert.equal(done.gitCommit,git('rev-parse','HEAD'))
  assert.equal(git('show','HEAD:change.cs'),'delivered')
  await f.scheduler.route(f.office,task,{status:'Done',versionId})
  assert.equal(git('rev-list','--count','HEAD'),'2')
  await f.scheduler.route(f.office,task,{status:'Created'})
  assert.equal(task.status,'Created')
  f.scheduler.publishResult=async()=>{throw new Error('Git unavailable')}
  await assert.rejects(f.scheduler.route(f.office,task,{status:'Done',versionId}),/Git unavailable/)
  assert.equal(task.status,'Awaiting Approval')
  assert.match(task.blocked,/Git unavailable/)
})

test('an exhausted budget still stops late completion and redispatch',async t=>{
  const f=fixture(t,opts=>{
    opts.onUsage({total:{totalTokens:5000000,inputTokens:5000000,cachedInputTokens:5000000}})
    return accepted()
  })
  const task=f.card()
  await f.scheduler.tick()
  assert.ok(task.held,task.blocked)
  assert.equal(resultVersions(task).length,0)
  await f.scheduler.tick()
  assert.equal(f.calls.length,1)
})

test('a paused card resumes once, recovers from failed tools and reaches review',async t=>{
  const f=fixture(t,async opts=>{
    for (let i=0;i<3;i++) {
      assert.match(opts.onFailure('office_unity_check','Metal unavailable'),/другой/)
      assert.match(opts.onFailure('команда','permission denied: private-data'),/границы доступа/)
    }
    assert.ok(!opts.signal.aborted)
    return accepted()
  })
  const task=f.card()
  task.status='In Progress'
  task.held=true
  task.blocked='Одинаковая ошибка дважды (office_read_project).'
  const resume=()=>f.scheduler.route(f.office,task,{status:task.status,resume:true,agentId:f.office.agents[0].id})
  await resume()
  await assert.rejects(resume(),/уже продолжена/)
  await f.scheduler.tick()
  assert.equal(task.status,'Review / Testing',task.blocked)
  assert.equal(resultVersions(task).length,1)
  assert.deepEqual(task.modelRuns.at(-1).toolIssues.map(row=>row.count),[3,3])
  assert.doesNotMatch(JSON.stringify(task.modelRuns),/private-data/)
})

test('a restricted consultant failing to read two different project files cannot interrupt its caller',async t=>{
  const f=fixture(t,async opts=>{
    if (!opts.outputSchema) {
      assert.match(opts.prompt,/materialFolders/)
      for (const file of ['ProjectSettings/ProjectVersion.txt','Assets/Scene.unity']) {
        assert.throws(()=>opts.onTool('office_read_project',{path:file}),error=>{
          assert.equal(error.code,'PROJECT_SCOPE')
          assert.match(opts.onFailure('office_read_project',error.message,error.code),/officeContext/)
          return true
        })
      }
      const doc=JSON.parse(await opts.onTool('office_read_project',{path:'Инструкции/brief.md'}))
      return {text:doc.text}
    }
    const answer=await opts.onTool('ask_office_agent',{agent_id:peer.id,question:'Что доступно?'})
    assert.equal(answer,'Доступная инструкция')
    assert.equal(opts.signal.aborted,false)
    return accepted()
  })
  const [worker,peer]=f.office.agents
  worker.shared=true
  fs.mkdirSync(path.join(f.project,'Инструкции'),{recursive:true})
  fs.writeFileSync(path.join(f.project,'Инструкции/brief.md'),'Доступная инструкция')
  const task=f.card()
  await f.scheduler.tick()
  assert.equal(task.status,'Review / Testing',task.blocked)
  assert.equal(task.modelRuns.find(r=>r.agentId===peer.id).toolIssues[0].count,2)
  assert.equal(task.modelRuns.find(r=>r.agentId===worker.id).toolIssues,undefined)
  assert.ok(!task.held)
})

test('the second identical failed criterion stops automatic rework even if the worker changed the delivery',async t=>{
  const f=fixture(t,(_,n)=>n%2?accepted('Версия '+n):{text:JSON.stringify({outcome:'changes',summary:'Нужна правка '+n,
    checks:[{number:1,status:'failed',evidence:'Нет подписи'}],files:[]})})
  const task=f.card({criteria:'Добавить подпись'})
  for(let i=0;i<6;i++) await f.scheduler.tick()
  assert.equal(f.calls.length,4,task.blocked)
  assert.equal(task.held,true)
  assert.match(task.blocked,/без роста/)
  assert.equal(resultVersions(task).length,2)
})

test('blocked and incomplete reviews leave the delivery available without assigning rework',async t=>{
  for (const report of [
    {outcome:'blocked',checks:[],summary:'Не получены данные счётчика GPU'},
    {outcome:'complete',summary:'Все готово'},
    {outcome:'changes',summary:'Доступ',checks:[{number:1,status:'blocked',evidence:'Нужен доступ к Metal'}]}
  ]) {
    const f=fixture(t,(_,n)=>n===1?accepted():{text:JSON.stringify({...report,files:[]})})
    const task=f.card({criteria:'Проверить GPU'})
    for (let i=0;i<4;i++) await f.scheduler.tick()
    assert.equal(f.calls.length,2)
    assert.equal(resultVersions(task).length,1)
    assert.ok(task.held)
    assert.ok(!task.reworkPending)
  }
})

for (const scoped of [false,true]) test('macOS Unity uses only selected paths and keeps a blocked draft in the card worktree ('+(scoped?'selected':'auto')+')',
  {skip:process.platform!=='darwin'},async t=>{
    const marker='ProjectSettings/ProjectVersion.txt', scene='Assets/Main.unity'
    const old='m_EditorVersion: 6000.3.23f1', next='m_EditorVersion: 6000.3.30f1'
    let observation
    const f=fixture(t,async opts=>{
      fs.writeFileSync(path.join(opts.cwd,marker),next)
      const status=JSON.parse(await opts.onTool('office_git',{operation:'status'}))
      const diff=await opts.onTool('office_git',{operation:'diff'})
      observation={status,diff,scene:fs.existsSync(path.join(opts.cwd,scene)),
        paths:JSON.parse(opts.prompt.split('\n\n').at(-1)).scopedPaths,fullAccess:opts.fullAccess}
      return {text:JSON.stringify({outcome:'blocked',summary:'Ожидаю проверку',files:[]}),images:[]}
    })
    const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
    git('init','-qb','main')
    git('config','user.name','Test')
    git('config','user.email','test@example.invalid')
    for (const [file,text] of [[marker,old],[scene,'scene']]) {
      fs.mkdirSync(path.dirname(path.join(f.project,file)),{recursive:true})
      fs.writeFileSync(path.join(f.project,file),text)
    }
    git('add','.')
    git('commit','-qm','Initial')
    const task=f.card({kind:'code',tags:['Код'],gitBranch:'main',refs:scoped?[marker]:[],
      description:'Поменять '+marker+'. Проверить '+scene+' и Review/RunLocal.py.'})
    await f.scheduler.tick()
    assert.ok(observation,task.blocked)
    assert.equal(observation.scene,!scoped)
    assert.ok(!observation.fullAccess)
    assert.deepEqual(observation.paths,scoped?[marker]:[])
    assert.equal((scoped?observation.status.pendingWorkspace:observation.status.changes)[0].file,marker)
    assert.ok(observation.diff.includes(marker))
    assert.ok(task.held,task.blocked)
    const draft=JSON.parse(fs.readFileSync(path.join(f.store.workDir(f.office.id,task.id),'git-draft.json')))
    assert.deepEqual(draft.files.map(f=>f.file),[marker])
    assert.equal(fs.readFileSync(path.join(draft.project,marker),'utf8'),next)
    assert.equal(fs.readFileSync(path.join(f.project,marker),'utf8'),next)
    assert.match(git('status','--porcelain'),/ProjectVersion.txt/)
    await f.scheduler.tick()
    assert.equal(f.calls.length,1)
  })

function enableDuty(f, ...actions) {
  const adminId=f.office.agents.find(a=>a.role==='admin').id
  f.scheduler.duty.configure(f.office,{enabled:true,adminId,actions})
}

test('duty is local, scoped to a project, disabled by default and requires an enabled admin',t=>{
  const f=fixture(t)
  const {scheduler,office,store}=f
  assert.equal(scheduler.duty.config(office).enabled,false)
  assert.throws(()=>enableDuty(f,'all'))
  assert.throws(()=>scheduler.duty.configure(office,{enabled:true,adminId:office.agents[0].id,actions:[]}))
  enableDuty(f,'assist','listing')
  const reopened=new Scheduler({store})
  const admin=reopened.duty.active(office,'listing')
  assert.equal(admin.role,'admin')
  assert.ok(!reopened.duty.active(office,'time'))
  admin.enabled=false
  assert.ok(!reopened.duty.active(office))
  admin.enabled=true
  const another=path.join(f.project,'another')
  fs.mkdirSync(another)
  store.bind(office.id,another)
  assert.equal(reopened.duty.config(office).enabled,false)
})

test('duty picks up an existing approval, pins the executable and leaves untrusted requests with the user', async t=>{
  const ready=Promise.withResolvers(), manual=Promise.withResolvers()
  const command=process.platform==='win32'?['cmd','/d','/c','dir']:['ls','-la']
  const f=fixture(t,async opts=>{
    const approve=(detail,request)=>opts.onApproval(detail,'participant',opts.signal,request)
    ready.resolve()
    const first=await approve('listing',{command,profile:'office_write'})
    const remaining=[
      approve('fake\n'+JSON.stringify(command)),
      approve('extra',{command:[...command,'x'],profile:'office_read'}),
      approve('full',{command,profile:':danger-full-access'}),
      approve('desktop')
    ]
    manual.resolve(first)
    await Promise.all(remaining)
    return accepted()
  })
  const task=f.card()
  const work=f.scheduler.tick()
  await ready.promise
  assert.equal(f.scheduler.approvals.length,1)
  enableDuty(f,'listing')
  assert.equal(await manual.promise,true)
  assert.ok(path.isAbsolute(command[0]))
  await f.scheduler.tick()
  assert.equal(f.scheduler.approvals.length,4)
  assert.deepEqual(f.office.dutyLog.map(row=>row.type),['allow','user','user','user','user'])
  for (const item of f.scheduler.approvals) f.scheduler.decideApproval(item.id,false)
  await work
  assert.equal(task.status,'Review / Testing')
})

test('duty advises a worker directly without shared access or admin tools, then assists a blocked reviewer once',async t=>{
  let answer
  const f=fixture(t,async (opts,n)=>{
    if (opts.dutyAdmin) return {text:JSON.stringify({action:'advise',message:'Сверьте формат файла.'})}
    if (n===1) {
      answer=await opts.onTool('office_ask_duty_admin',{question:'Как проверить формат?'})
      return accepted()
    }
    if (n===3) return {text:JSON.stringify({outcome:'blocked',summary:'Не могу проверить формат.'})}
    return passedReview(opts)
  })
  const task=f.card()
  enableDuty(f,'assist','retry')
  await f.scheduler.tick()
  assert.match(answer,/Сверьте формат/)
  assert.ok(f.calls[0].dynamicTools.some(tool=>tool.name==='office_ask_duty_admin'))
  assert.equal(f.calls[1].writable,false)
  assert.equal(f.calls[1].chatOnly,true)
  assert.equal(f.calls[1].dynamicTools,undefined)
  await f.scheduler.tick()
  assert.equal(f.calls.length,5)
  assert.match(f.calls[4].prompt,/Сверьте формат/)
  assert.equal(f.calls[4].cwd,f.calls[2].cwd)
  assert.equal(task.status,'Awaiting Approval')
  assert.equal(task.attempts,1)
  assert.equal(task.comments.filter(c=>c.source==='duty-admin').length,2)
  assert.deepEqual(f.office.dutyLog.map(r=>r.type),['help','help','retry'])
})

test('duty retries one disconnected turn and keeps the original token budget across recovery',async t=>{
  const f=fixture(t,async (opts,n)=>{
    opts.onUsage({total:{totalTokens:10,inputTokens:10}},'stream-'+n)
    throw new Error('HTTP 503')
  })
  const task=f.card()
  f.office.agents[0].runLimits={tokens:10}
  enableDuty(f,'retry','context')
  await f.scheduler.tick()
  assert.equal(f.calls.length,2)
  assert.ok(task.held)
  assert.match(task.dutyAlert.text,/токенов/)
  assert.deepEqual(f.office.dutyLog.map(r=>r.type),['limit','retry','user'])
  assert.equal(f.office.agents[0].runLimits.tokens,10)
  await f.scheduler.tick()
  assert.equal(f.calls.length,2)
})

test('context overflow starts a fresh worker session and preserves the card and other channels',async t=>{
  const f=fixture(t,async (opts,n)=>{
    if (n===1) throw Object.assign(new Error('too long'),{code:'CONTEXT_WINDOW_EXCEEDED'})
    opts.session.opened('new',{resumed:false})
    return accepted()
  })
  const task=f.card(), agent=f.office.agents[0]
  const session=channel=>f.scheduler.session(f.office,task,agent,channel)
  session('work').opened('previous',{})
  session('discussion').opened('other',{})
  f.store.addComment(task,'Вы','Сохранить заголовок')
  enableDuty(f,'context')
  await f.scheduler.tick()
  assert.equal(f.calls[0].session.threadId,'previous')
  assert.equal(f.calls[1].session.threadId,undefined)
  assert.match(f.calls[1].prompt,/Сохранить заголовок/)
  assert.equal(session('work').threadId,'new')
  assert.equal(session('discussion').threadId,'other')
  assert.equal(task.status,'Review / Testing')
})

test('duty escalates a user decision, respects manual holds and never retries a subscription limit',async t=>{
  const f=fixture(t,opts=>{
    if (opts.dutyAdmin) return {text:JSON.stringify({action:'escalate',message:'Уточните вариант.'})}
    if (f.calls.length===1) return {text:JSON.stringify({outcome:'blocked',summary:'Неясны требования.'})}
    throw new Error('usage limit')
  })
  enableDuty(f,'assist','retry','time','context')
  const task=f.card()
  await f.scheduler.tick()
  assert.equal(f.calls.length,2)
  assert.ok(task.held)
  assert.ok(f.office.dutyLog.some(row=>row.text==='Уточните вариант.'))
  const paused=f.card()
  await f.scheduler.route(f.office,paused,{status:'In Progress',pause:true})
  const quota=f.card()
  await f.scheduler.tick()
  assert.equal(f.calls.length,3)
  assert.ok(paused.held && !paused.dutyAlert)
  assert.ok(f.office.paused)
  assert.match(quota.blocked,/лимит подписки/)
  assert.ok(!f.office.dutyLog.some(row=>row.type==='retry'))
})

test('duty nudges an idle live turn only once and ignores an office pause',async t=>{
  const ready=Promise.withResolvers(), finish=Promise.withResolvers(), messages=[]
  const f=fixture(t,async opts=>{
    opts.onSteerReady(async text=>{messages.push(text)})
    ready.resolve()
    await finish.promise
    return accepted()
  })
  enableDuty(f,'assist')
  const task=f.card()
  const work=f.scheduler.tick()
  await ready.promise
  const job=[...f.scheduler.running.values()][0]
  job.activityAt=Date.now()-301000
  f.office.paused=true
  await f.scheduler.tick()
  assert.equal(messages.length,0)
  f.office.paused=false
  await f.scheduler.tick()
  await f.scheduler.tick()
  assert.equal(messages.length,1)
  job.activityAt-=301000
  await f.scheduler.tick()
  assert.match(task.dutyAlert.text,/Проверьте запуск/)
  finish.resolve()
  await work
  assert.equal(task.dutyAlert,undefined)
})

test('disabling duty during an admin consultation discards stale advice and prevents a restart',async t=>{
  const started=Promise.withResolvers(), release=Promise.withResolvers()
  const f=fixture(t,async opts=>{
    if (!opts.dutyAdmin) return {text:JSON.stringify({outcome:'blocked',summary:'Не могу проверить.'})}
    started.resolve(opts.signal)
    await release.promise
    return {text:JSON.stringify({action:'advise',message:'Запоздалый ответ'})}
  })
  const task=f.card()
  enableDuty(f,'assist','retry')
  const work=f.scheduler.tick()
  const signal=await started.promise
  f.scheduler.duty.configure(f.office,{enabled:false,actions:[]})
  assert.ok(signal.aborted)
  release.resolve()
  await work
  assert.ok(task.held)
  assert.equal(f.calls.length,2)
  assert.equal(f.office.dutyLog,undefined)
  assert.ok(!task.comments.some(c=>c.source==='duty-admin'))
})

test('duty does not repeat a denied action or answer a clarification for the user',async t=>{
  const ready=Promise.withResolvers()
  const f=fixture(t,async (opts,n)=>{
    if (n===1) {
      ready.resolve()
      await opts.onApproval('Запустить редактор?')
      return {text:JSON.stringify({outcome:'blocked',summary:'Запуск отклонён.'})}
    }
    return {text:JSON.stringify({outcome:'needs_input',summary:'Какой размер?'})}
  })
  enableDuty(f,'assist','retry','context','listing','location')
  const first=f.card()
  const work=f.scheduler.tick()
  await ready.promise
  f.scheduler.decideApproval(f.scheduler.approvals[0].id,false)
  await work
  assert.equal(f.calls.length,1)
  assert.ok(first.held)
  const second=f.card()
  await f.scheduler.tick()
  assert.equal(second.status,'Clarification')
  assert.ok(second.dutyAlert)
  assert.equal(f.calls.length,2)
})

test('duty records an assignment blocker once and removes the journal entries with the card',async t=>{
  const f=fixture(t)
  enableDuty(f,'assist')
  const task=f.card()
  task.tags=[]
  await f.scheduler.tick()
  await f.scheduler.tick()
  assert.equal(f.office.dutyLog.length,1)
  assert.equal(task.dutyAlert.text,task.blocked)
  await f.scheduler.remove(f.office.id,task.id)
  assert.deepEqual(f.office.dutyLog,[])
  await f.scheduler.remove(f.office.id)
  assert.ok(!f.scheduler.duty.config(f.office).enabled)
})

test('3D brief with one full path stages both model families and duty resolves missing files in the card branch',async t=>{
  const git=(cwd,...args)=>require('node:child_process').execFileSync('git',args,{cwd})
  const paths=['Assets/Models/One_Game.fbx','Assets/Models/Two_Game.fbx','Assets/One/One.fbx','Assets/Two/Two.fbx','ArtSource/Two.usdz']
  const f=fixture(t,async (opts,n)=>{
    const card=JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.deepEqual(card.scopedPaths,[])
    assert.deepEqual(card.projectModels.map(m=>m.path).sort(),[...paths].sort())
    for (const model of card.projectModels) {
      assert.ok(card.materials.includes(model.file))
      assert.equal(fs.readFileSync(path.resolve(opts.cwd,model.file),'utf8'),'in branch')
    }
    const {file}=JSON.parse(await opts.onTool('office_read_project',{path:'Assets/Other.blend',copyToWorkspace:true}))
    assert.equal(fs.readFileSync(path.resolve(opts.cwd,file),'utf8'),'other')
    if (n===1) {
      const advice=await opts.onTool('office_ask_duty_admin',{question:'Где Other.blend?'})
      assert.match(advice,/Assets\/Other.blend/)
      return {text:JSON.stringify({outcome:'blocked',summary:'Нужны Two_Game.fbx, One.fbx и Two.fbx в рабочей папке.'})}
    }
    assert.match(opts.prompt,/Проверьте найденные модели[\s\S]*Two_Game\.fbx/)
    fs.writeFileSync(path.join(opts.cwd,'deliverables','model.obj'),'v 0 0 0\n')
    return accepted()
  })
  git(f.project,'init','-q','-b','main')
  git(f.project,'config','user.name','Test')
  git(f.project,'config','user.email','test@example.invalid')
  for (const rel of [...paths,'Assets/Other.blend','Library/Two.fbx']) {
    fs.mkdirSync(path.dirname(path.join(f.project,rel)),{recursive:true})
    fs.writeFileSync(path.join(f.project,rel),rel.endsWith('.blend')?'other':'in branch')
  }
  git(f.project,'add','.')
  git(f.project,'commit','-qm','Initial')
  fs.writeFileSync(path.join(f.project,paths[1]),'different in primary')
  enableDuty(f,'assist','retry')
  const task=f.card({kind:'3d',tags:['3D'],description:'Обновить Assets/Models/One_Game.fbx и Two_Game.fbx.',execution:{mode:'base',workspace:'auto'}})
  await f.scheduler.tick()
  assert.equal(task.status,'Review / Testing',task.blocked)
  assert.equal(f.calls.length,2)
  assert.deepEqual(f.office.dutyLog.map(row=>row.type),['help','help','retry'])
  assert.deepEqual(task.outputs.map(f=>f.name),['model.obj'])
})

test('paused cards answer new discussion questions with verified model paths and stay paused',async t=>{
  const f=fixture(t,opts=>{
    const data=JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.equal(opts.writable,false)
    assert.equal(opts.fullAccess,false)
    assert.equal(data.executors,undefined)
    assert.deepEqual(data.projectModels.map(item=>item.path),['Models/Archer.fbx'])
    return {text:JSON.stringify({reply:'Models/Archer.fbx',drafts:[]})}
  })
  fs.mkdirSync(path.join(f.project,'Models'))
  fs.writeFileSync(path.join(f.project,'Models/Archer.fbx'),'model')
  fs.symlinkSync(path.join(f.project,'Models'),path.join(f.project,'link'),'junction')
  const task=f.card({kind:'3d',tags:['3D'],description:'Обновить Archer_Game.fbx'})
  f.store.sendComment(task,{text:'@Админ, старое поручение',discuss:true})
  f.scheduler.hold(task,'Остановлено вручную.')
  await f.scheduler.tick()
  assert.equal(f.calls.length,0)
  f.store.sendComment(task,{text:'@Админ, где исходник?',discuss:true})
  await f.scheduler.tick()
  assert.equal(task.comments.at(-1).text,'Models/Archer.fbx')
  assert.ok(task.held)
  assert.equal(f.calls.length,1)
})

for (const workspace of ['auto','isolated']) test('3D respects selected paths in '+workspace,async t=>{
  const f=fixture(t,async opts=>{
    const data=JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.equal(data.projectModels,undefined)
    assert.deepEqual(data.scopedPaths,['Archer_Game.fbx'])
    await assert.rejects(opts.onTool('office_read_project',{path:'Models/Archer.fbx',copyToWorkspace:true}),/только папки материалов/)
    fs.writeFileSync(path.join(opts.cwd,'deliverables','model.obj'),'v 0 0 0\n')
    return accepted()
  })
  fs.writeFileSync(path.join(f.project,'Archer_Game.fbx'),'model')
  fs.mkdirSync(path.join(f.project,'Models'))
  fs.writeFileSync(path.join(f.project,'Models/Archer.fbx'),'model')
  fs.writeFileSync(path.join(f.project,'Инструкции','brief.md'),'details')
  const task=f.card({kind:'3d',tags:['3D'],description:'Обновить Archer_Game.fbx',
    refs:workspace==='auto'?['Archer_Game.fbx']:[],execution:{mode:'base',workspace}})
  await f.scheduler.tick()
  assert.equal(task.status,'Review / Testing',task.blocked)
})

test('Admin can give 3D paths without waiting for the active worker to release the checkout',async t=>{
  const started=Promise.withResolvers(),finish=Promise.withResolvers()
  const f=fixture(t,async opts=>{
    if (opts.writable) {
      started.resolve()
      await finish.promise
      fs.writeFileSync(path.join(opts.cwd,'deliverables','model.obj'),'v 0 0 0\n')
      return accepted()
    }
    const {projectModels}=JSON.parse(opts.prompt.split('\n\n').at(-1))
    return {text:JSON.stringify({reply:projectModels[0].path,drafts:[]})}
  })
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:f.project})
  git('init','-qb','main')
  fs.mkdirSync(path.join(f.project,'Models'))
  fs.writeFileSync(path.join(f.project,'Models/Archer.fbx'),'model')
  git('add','Models')
  git('-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','Initial')
  const task=f.card({kind:'3d',tags:['3D'],description:'Обновить Archer_Game.fbx'})
  const tick=f.scheduler.tick()
  try {
    await waitForParallel(started.promise)
    f.store.sendComment(task,{text:'@Админ так укажи ссылки на исходники',discuss:true})
    await waitForParallel(f.scheduler.tick())
    assert.equal(task.comments.at(-1).text,'Models/Archer.fbx')
    assert.ok(task.activeAgentId)
  } finally { finish.resolve(); await tick }
})

test('schedule waits for all latest reviews, stages pinned versions and never accepts them',async t=>{
  const f=fixture(t,opts=>{
    const data=JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.equal(data.reviewedInputs.length,2)
    const input=data.reviewedInputs[0]
    assert.equal(input.versionId,'v1')
    assert.equal(fs.readFileSync(path.resolve(opts.cwd,input.folder,input.files[0]),'utf8'),'previous')
    return opts.writable?accepted():passedReview(opts)
  })
  const a=f.card(),b=f.card(),end=f.card()
  const file=path.join(f.project,'a.txt')
  fs.writeFileSync(file,'previous')
  const record=f.store.addOutput(f.office.id,a.id,file,'a.txt')
  record.batchId='batch'
  for(const item of [a,b]) {
    item.status='Awaiting Approval'
    item.comments.push({id:'v1',result:{batchId:'batch',body:'result'},author:'Worker'})
  }
  a.comments.push({source:'review',outcome:'complete'})
  b.comments.push({source:'review',outcome:'changes'})
  f.scheduler.hold(end,'Остановлено вручную.')
  const admin=adminChat(f,end,'Продолжи '+end.cardId+' с учётом ревью обеих задач')
  await admin.read()
  await admin.manage('schedule',{afterReview:[a.cardId,b.cardId]})
  assert.deepEqual((await admin.read()).waitingForReview,[b.cardId])
  await f.scheduler.tick()
  assert.equal(f.calls.length,0)
  assert.ok(end.blocked.includes(b.cardId))
  b.comments.push({source:'review',outcome:'complete'})
  b.gitHandoff='v1'
  await f.scheduler.tick()
  assert.equal(f.calls.length,0)
  assert.equal(end.attachments.length,0)
  delete b.gitHandoff
  await f.scheduler.tick()
  assert.equal(end.status,'Review / Testing',end.blocked)
  assert.deepEqual(end.attachments.map(item=>item.reviewSource.cardId),[a.cardId,b.cardId])
  const pinned=end.attachments.map(item=>item.id)
  assert.deepEqual(pinned.map(id=>fs.readFileSync(f.store.file(f.office.id,end.id,id,'input'),'utf8')),['previous','result'])
  const reopened=new Store(f.store.dataRoot,f.store.localRoot)
  assert.deepEqual(reopened.task(f.office.id,end.id).attachments.map(item=>item.id),pinned)
  assert.equal(a.status,'Awaiting Approval')
  assert.equal(b.status,'Awaiting Approval')
  a.comments.push({id:'v2',result:{body:'newer'},author:'Worker'})
  await f.scheduler.tick()
  assert.equal(end.status,'Awaiting Approval',end.blocked)
  assert.deepEqual(end.attachments.map(item=>item.id),pinned)
  assert.equal(f.calls.length,2)
})

test('admin cannot schedule a cycle and a missing predecessor never silently releases work',async t=>{
  const f=fixture(t)
  const a=f.card(), b=f.card()
  const first=adminChat(f,a),second=adminChat(f,b)
  await first.read()
  await first.manage('schedule',{afterReview:[b.cardId]})
  await second.read()
  await assert.rejects(second.manage('schedule',{afterReview:[a.cardId]}),/Циклическая/)
  assert.equal(b.afterReview,undefined)
  f.office.tasks.splice(f.office.tasks.indexOf(b),1)
  await f.scheduler.tick()
  assert.match(a.blocked,/удалена/)
  assert.equal(f.calls.length,0)
})

test('admin replans five cards in place after a merged unfinished step, preserving holds and the queue',async t=>{
  const f=fixture(t)
  const queue=require('../src/review-queue.cjs')
  const [base,merged,other,a,b,c,d,e]=Array.from({length:8},()=>f.card())
  for (const task of [base,merged,other,a,b]) Object.assign(task,{held:true,blocked:'Личная приёмка'})
  const rows=[[a,base,other],[b,base,a,other],[c,base,a],[d,base,b,c],[e,base,b,d,other]]
  const cards=rows.map(([task,...sources])=>{
    const afterReview=sources.map(t=>t.cardId)
    queue.setDependencies(f.office,task,[...afterReview,merged.cardId])
    if (!task.held) task.blocked=queue.readiness(f.office,task).reason
    task.queuedAt='2026-01-02T03:04:05.000Z'
    return {cardId:task.cardId,afterReview}
  })
  const chat=adminChat(f,a,'перепланируй')
  for (const {cardId} of cards) await chat.read('overview',{cardId})
  const receipt=JSON.parse(await chat.tools.call('office_replan_cards',{cards}))
  assert.deepEqual(receipt.cards.map(row=>row.held),[true,true,false,false,false])
  assert.deepEqual(receipt.cards.map(row=>row.waitingForReview),cards.map(row=>row.afterReview))
  await f.scheduler.tick()
  assert.equal(f.calls.length,0)
  const reopened=new Store(f.store.dataRoot,f.store.localRoot)
  for (const [i,[task]] of rows.entries()) {
    const saved=reopened.task(f.office.id,task.id)
    assert.equal(saved.status,'To Do')
    assert.equal(saved.queuedAt,'2026-01-02T03:04:05.000Z')
    assert.equal(!!saved.held,i<2)
    assert.equal(saved.blocked,i<2?'Личная приёмка':queue.readiness(f.office,task).reason)
    assert.deepEqual(saved.afterReview.map(d=>d.cardId),cards[i].afterReview)
    assert.equal(saved.comments.at(-1).operation,'replan')
  }
  assert.ok(merged.held)
  assert.equal(merged.status,'To Do')
})

test('admin replan validates the final graph, rolls back the batch and pauses newly unblocked work',async t=>{
  const f=fixture(t)
  const a=f.card(),b=f.card()
  a.status='Created'
  b.afterReview=[{id:a.id,cardId:a.cardId}]
  const chat=adminChat(f,a,'Поменяй порядок этапов')
  const apply=(first=[b.cardId],second=[])=>chat.tools.call('office_replan_cards',{cards:[
    {cardId:a.cardId,afterReview:first},{cardId:b.cardId,afterReview:second}]})
  await chat.read()
  await assert.rejects(apply(),/актуальную/)
  await chat.read('overview',{cardId:b.cardId})
  b.description='Изменено'
  await assert.rejects(apply(),/актуальную/)
  await chat.read('overview',{cardId:b.cardId})
  const before=structuredClone([a,b])
  await assert.rejects(apply([b.cardId],[a.cardId]),/Циклическая/)
  await assert.rejects(apply([],['missing']),/предыдущую/)
  assert.deepEqual([a,b],before)
  const save=f.store.save
  f.store.save=()=>{throw Error('disk full')}
  try { await assert.rejects(apply(),/disk full/) } finally { f.store.save=save }
  assert.deepEqual([a,b],before)
  const receipt=JSON.parse(await apply())
  assert.equal(receipt.cards[1].autoHeld,true)
  assert.equal(a.status,'Created')
  assert.equal(a.afterReview[0].id,b.id)
  assert.ok(b.held)
  assert.deepEqual(b.afterReview,[])
  await f.scheduler.tick()
  assert.equal(f.calls.length,0)
  await assert.rejects(apply(),/актуальную/)
})

test('admin replan keeps pinned inputs on a retry and refreshes only changed dependency lists',async t=>{
  const f=fixture(t)
  const a=f.card(),b=f.card()
  a.held=true
  a.afterReview=[{id:b.id,cardId:b.cardId}]
  a.reviewInputs=[{...a.afterReview[0],versionId:'saved'}]
  const chat=adminChat(f,a,'Перепланируй')
  const apply=async afterReview=>{
    await chat.read()
    return JSON.parse(await chat.tools.call('office_replan_cards',{cards:[{cardId:a.cardId,afterReview}]})).cards[0]
  }
  const count=a.comments.length
  assert.equal((await apply([b.cardId])).changed,false)
  assert.equal(a.reviewInputs[0].versionId,'saved')
  assert.equal(a.comments.length,count)
  assert.equal((await apply([])).changed,true)
  assert.equal(a.reviewInputs,undefined)
  assert.equal(a.held,true)
})

test('admin replan refuses busy cards, duplicates and extra operations',async t=>{
  const f=fixture(t)
  const a=f.card()
  const chat=adminChat(f,a,'Перепланируй')
  const row={cardId:a.cardId,afterReview:[]}
  const apply=(...cards)=>chat.tools.call('office_replan_cards',{cards})
  await chat.read()
  await assert.rejects(apply(row,row),/один раз/)
  await assert.rejects(apply({...row,hold:false}),/только/)
  a.activeAgentId='worker'
  await assert.rejects(apply(row),/свободная/)
  delete a.activeAgentId
  a.status='Review / Testing'
  await chat.read()
  await assert.rejects(apply(row),/черновик/)
  assert.equal(a.afterReview,undefined)
})

test('admin lifts topic holds and sets personal gates atomically while other links allow review',async t=>{
  const f=fixture(t)
  const [concept,tech,strict,ready,other]=Array.from({length:5},()=>f.card())
  const file=path.join(f.project,'art.md')
  fs.writeFileSync(file,'concept')
  const record=f.store.addOutput(f.office.id,concept.id,file,'art.md')
  for (const task of [concept,tech]) {
    task.status='Awaiting Approval'
    markReviewed(task)
  }
  for (const task of [strict,ready,other]) {
    f.scheduler.hold(task,'Остановлено вручную.')
    task.afterReview=[concept,tech].map(({id,cardId})=>({id,cardId}))
    task.queuedAt='saved'
  }
  f.office.paused=true
  const chat=adminChat(f,strict,'По карточкам, относящимся к герою, сними ручную блокировку, для концепта оставь только ручное принятие')
  const apply=async(...cards)=>JSON.parse(await chat.tools.call('office_replan_cards',{cards}))
  const one={cardId:strict.cardId,resume:true,requireAcceptance:[concept.cardId]}
  const two={cardId:ready.cardId,resume:true}
  await chat.read()
  await assert.rejects(apply(one,two),/актуальную/)
  await chat.read('overview',two)
  await assert.rejects(apply(one,{...two,requireAcceptance:[other.cardId]}),/из списка зависимостей/)
  assert.ok(strict.held && ready.held)
  assert.equal(strict.afterReview[0].requireAcceptance,undefined)
  const {cards}=await apply(one,two)
  assert.ok(cards.every(row=>row.resumed && !row.held && row.paused))
  assert.deepEqual(cards[0].waitingForAcceptance,[concept.cardId])
  assert.deepEqual(cards[1].waitingForReview,[])
  assert.match(strict.blocked,/личной приёмки/)
  assert.equal(ready.queuedAt,'saved')
  assert.equal(ready.blocked,'')
  assert.equal(other.held,true)
  const restored=new Store(f.store.dataRoot,f.store.localRoot).task(f.office.id,strict.id)
  assert.ok(!restored.held)
  assert.equal(restored.afterReview[0].requireAcceptance,true)
  assert.equal(restored.afterReview[1].requireAcceptance,undefined)
  assert.deepEqual((await chat.read()).requireAcceptance,[concept.cardId])
  await assert.rejects(chat.tools.call('office_attach_file',{cardId:strict.cardId,sourceCardId:concept.cardId,kind:'output',fileId:record.id}),/личная приёмка/)
  await f.scheduler.tick()
  assert.equal(f.calls.length,0)
  f.office.paused=false
  await f.scheduler.tick()
  assert.equal(ready.status,'Review / Testing',ready.blocked)
  assert.equal(strict.status,'To Do')
  assert.equal(strict.attachments.length,0)
  f.scheduler.hold(ready,'Пауза')
  concept.status='Done'
  concept.humanDecision={versionId:'outdated'}
  await f.scheduler.tick()
  assert.equal(strict.status,'To Do')
  concept.humanDecision={versionId:'delivery'}
  await f.scheduler.tick()
  assert.equal(strict.status,'Review / Testing',strict.blocked)
  assert.equal(strict.attachments[0].reviewSource.versionId,'delivery')
  assert.equal(other.held,true)
})

test('admin resumes abbreviated lists and ranges without skipping unresolved dependencies',async t=>{
  const f=fixture(t)
  const [source,a,b,c,d,e,excluded]=Array.from({length:7},()=>f.card())
  source.status='Created'
  for (const task of [a,b,c,d,e,excluded]) {
    f.scheduler.hold(task,'Пауза')
    task.afterReview=[{id:source.id,cardId:source.cardId}]
  }
  const chat=adminChat(f,a,'Возобнови '+a.cardId+', 3 и 4–6 с сохранением зависимостей')
  const apply=(tasks,fields={})=>chat.tools.call('office_replan_cards',{cards:tasks.map(({cardId})=>({cardId,resume:true,...fields}))})
  for(const task of [a,b,c,d,e,excluded]) await chat.read('overview',{cardId:task.cardId})
  await assert.rejects(apply([a,excluded]),/поручение/)
  await assert.rejects(apply([b],{afterReview:[]}),/сохраняет зависимости/)
  assert.ok(a.held && b.held && excluded.held)
  const receipt=JSON.parse(await apply([a,b,c,d,e]))
  assert.ok(receipt.cards.every(row=>row.resumed && row.waitingForReview[0]===source.cardId))
  assert.ok(excluded.held)
  await f.scheduler.tick()
  assert.equal(f.calls.length,0)
})

test('admin can lift a group hold with an explicit exclusion and keeps existing personal gates',async t=>{
  const f=fixture(t)
  const [a,b]=[f.card(),f.card()]
  a.held=b.held=true
  a.afterReview=[{id:b.id,cardId:b.cardId,requireAcceptance:true}]
  const chat=adminChat(f,a,'Сними с ручной паузы все карточки героя, кроме '+b.cardId)
  for (const {cardId} of [a,b]) await chat.read('overview',{cardId})
  const apply=(...tasks)=>chat.tools.call('office_replan_cards',{cards:tasks.map(({cardId})=>({cardId,resume:true}))})
  await assert.rejects(apply(a,b),/поручение/)
  assert.ok(a.held && b.held)
  await apply(a)
  assert.equal(a.held,false)
  assert.equal(b.held,true)
  assert.match(a.blocked,/личной приёмки/)
})

test('admin keeps personal rules on rescheduling and ordinary edits, and refuses implicit resume',async t=>{
  const f=fixture(t)
  const a=f.card(),b=f.card()
  a.status='Awaiting Approval'
  markReviewed(a)
  b.afterReview=[{id:a.id,cardId:a.cardId,requireAcceptance:true}]
  b.held=true
  for (const latest of ['Перепланируй','Сними паузу с группы?','Не снимай ручную блокировку','Продолжи после проверки']) {
    const chat=adminChat(f,b,latest)
    await chat.read()
    await assert.rejects(chat.tools.call('office_replan_cards',{cards:[{cardId:b.cardId,resume:true}]}),/поручение/)
    assert.equal(b.held,true)
  }
  const chat=adminChat(f,b,'Возобнови работу с героем')
  await chat.read()
  await chat.manage('schedule',{afterReview:[a.cardId]})
  assert.match(b.blocked,/личной приёмки/)
  await chat.read()
  await chat.tools.call('office_replan_cards',{cards:[{cardId:b.cardId,afterReview:[a.cardId]}]})
  assert.ok(b.afterReview[0].requireAcceptance)
  const edit=adminChat(f,b,'Сними требование личной приёмки')
  await edit.read()
  await edit.tools.call('office_replan_cards',{cards:[{cardId:b.cardId,requireAcceptance:[]}]})
  assert.equal(b.afterReview[0].requireAcceptance,undefined)
  assert.ok(b.held)
})

test('a held rig cannot be handed a draft, started early or resumed by a review event',async t=>{
  const f=fixture(t)
  const source=f.card(),rig=f.card()
  const file=path.join(f.project,'unreviewed.md')
  fs.writeFileSync(file,'draft')
  const output=f.store.addOutput(f.office.id,source.id,file,'model.md')
  output.batchId='version'
  source.comments.push({id:'worker',author:'Worker',result:{batchId:'version'}})
  source.status='Awaiting Approval'
  assert.deepEqual(f.store.discussionDraftMaterials(f.office,source),[])
  const admin=adminChat(f,rig,'Продолжи '+rig.cardId)
  await admin.read()
  await admin.manage('schedule',{afterReview:[source.cardId]})
  await f.scheduler.route(f.office,rig,{status:'To Do',pause:true})
  await admin.read()
  await assert.rejects(admin.manage('move',{status:'In Progress'}),/ревью/)
  await assert.rejects(admin.manage('schedule',{afterReview:[]}),/ревью/)
  source.comments.push({source:'review',outcome:'complete'})
  await f.scheduler.tick()
  assert.equal(f.calls.length,0)
  assert.ok(rig.held)
  for(const request of ['Не запускай, не продолжи '+rig.cardId,'Продолжи '+rig.cardId+'0','Продолжи '+rig.cardId+' после проверки']) {
    const other=adminChat(f,rig,request)
    await other.read()
    await assert.rejects(other.manage('move',{status:'In Progress'}),/Ручная пауза/)
  }
  assert.equal(f.store.discussionDraftMaterials(f.office,source).length,1)
  await admin.read()
  await admin.manage('move',{status:'To Do'})
  await f.scheduler.tick()
  assert.equal(f.calls.length,1)
  assert.equal(source.status,'Awaiting Approval')
})

for (const laterEdit of [false,true]) test('admin reconciles a reviewed chain with CRLF assets and a pinned code input, later edit: '+laterEdit,async t=>{
  const git=(root,...args)=>require('node:child_process').execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  const f=fixture(t,opts=>{
    const data=JSON.parse(opts.prompt.split('\n\n').at(-1))
    if (!opts.writable) return passedReview(opts)
    const next=data.cardId===second.cardId
    if (next) {
      const input=data.reviewedInputs[0]
      assert.equal(fs.readFileSync(path.resolve(opts.cwd,input.folder,'last-result/avatar.meta'),'utf8'),'asset\r\n')
    }
    fs.writeFileSync(path.join(opts.cwd,'avatar.meta'),'asset\r\n')
    fs.writeFileSync(path.join(opts.cwd,'panel.cs'),next?'second':'first')
    if (next) fs.writeFileSync(path.join(opts.cwd,'extra.cs'),'extra')
    return accepted('Сдано',['panel.cs','avatar.meta',...(next?['extra.cs']:[])])
  })
  const repo=(...args)=>git(f.project,...args)
  repo('init','-qb','shared')
  repo('config','user.name','Test')
  repo('config','user.email','test@example.invalid')
  fs.writeFileSync(path.join(f.project,'.gitattributes'),'*.meta text eol=crlf\n')
  repo('add','.gitattributes')
  repo('commit','-qm','Initial')
  const first=f.card({kind:'code',tags:['Код'],gitBranch:'shared'})
  const second=f.card({kind:'code',tags:['Код'],gitBranch:'shared'})
  const admin=adminChat(f,second)
  await admin.read()
  await admin.manage('schedule',{afterReview:[first.cardId]})
  for (let i=0;i<4;i++) await f.scheduler.tick()
  for(const task of [first,second]) assert.equal(task.status,'Awaiting Approval',task.blocked)
  const accept=async task=>{
    const chat=adminChat(f,task,'Прими '+task.cardId)
    await chat.read()
    return chat.manage('accept')
  }
  await accept(first)
  if (laterEdit) {
    fs.writeFileSync(path.join(f.project,'panel.cs'),'user')
    repo('commit','-qam','user change')
  }
  const preview=await admin.read('git',{gitOperation:'delivery'})
  assert.ok(preview.published.startsWith(second.comments.findLast(c=>c.result).result.gitCommit))
  const base=repo('rev-parse','HEAD')
  await accept(second)
  assert.equal(second.status,'Done')
  assert.equal(repo('show','HEAD:panel.cs'),laterEdit?'user':'second')
  assert.equal(repo('show',preview.published+':panel.cs'),'second')
  assert.equal(repo('show','HEAD:extra.cs'),'extra')
  assert.equal(repo('rev-parse','HEAD'),base)
  assert.equal(repo('status','--porcelain'),'')
})

test('dispatch replaces obsolete reviewed attachments atomically and keeps manual files',async t=>{
  const f=fixture(t)
  const a=f.card(),b=f.card(),end=f.card()
  end.status='Created'
  const file=path.join(f.project,'asset.txt')
  fs.writeFileSync(file,'manual')
  const manual=f.store.addFile(f.office.id,end.id,file,'asset.txt',false)
  function result(task,id,text) {
    fs.writeFileSync(file,text)
    const record=f.store.addOutput(f.office.id,task.id,file,'asset.txt')
    Object.assign(record,{batchId:id,relativePath:'nested/asset.txt'})
    task.comments.push({id,author:'Worker',result:{batchId:id}},{source:'review',outcome:'complete'})
    task.status='Awaiting Approval'
    return record
  }
  result(a,'v1','first')
  result(b,'other','second')
  const queue=require('../src/review-queue.cjs')
  queue.setDependencies(f.office,end,[a.cardId,b.cardId])
  const pin=()=>f.store.attachReviewInputs(f.office,end,queue.readiness(f.office,end).inputs)
  pin()
  const initial=end.attachments.slice()
  const contents=()=>end.attachments.map(item=>fs.readFileSync(f.store.file(f.office.id,end.id,item.id,'input'),'utf8'))
  assert.deepEqual(contents(),['manual','first','second'])
  pin()
  assert.deepEqual(end.attachments,initial)
  result(a,'v2','updated')
  const missing=result(b,'new','replacement')
  const source=f.store.file(f.office.id,b.id,missing.id,'output')
  fs.unlinkSync(source)
  assert.throws(pin,/ENOENT/)
  assert.deepEqual(end.attachments,initial)
  assert.equal(fs.readdirSync(path.join(f.store.taskDir(f.office.id,end.id),'inputs')).length,3)
  fs.writeFileSync(source,'replacement')
  pin()
  assert.deepEqual(contents(),['manual','updated','replacement'])
  assert.equal(end.attachments[0],manual)
  assert.equal(end.attachments[1].reviewSource.versionId,'v2')
  assert.equal(end.attachments[2].reviewSource.cardId,b.cardId)
  assert.equal(fs.readdirSync(path.join(f.store.taskDir(f.office.id,end.id),'inputs')).length,3)
})

test('user acceptance interrupting review starts the next card with exactly the accepted files',async t=>{
  const started=Promise.withResolvers()
  const f=fixture(t,async opts=>{
    if (!opts.writable) {
      started.resolve()
      await new Promise(resolve=>opts.signal.addEventListener('abort',resolve,{once:true}))
      opts.signal.throwIfAborted()
    }
    const data=JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.equal(data.cardId,next.cardId)
    assert.equal(data.reviewedInputs[0].versionId,'current')
    return accepted()
  })
  const source=f.card(),next=f.card(),paused=f.card()
  const queue=require('../src/review-queue.cjs')
  for (const item of [next,paused]) queue.setDependencies(f.office,item,[source.cardId])
  f.scheduler.hold(paused,'Остановлено вручную.')
  const file=path.join(f.project,'result.txt')
  for (const id of ['old','current']) {
    fs.writeFileSync(file,id)
    f.store.addOutput(f.office.id,source.id,file,'result.txt').batchId=id
    source.comments.push({id,author:'Worker',result:{batchId:id}})
  }
  source.status='Review / Testing'
  source.latestBatch='current'
  const tick=f.scheduler.tick()
  await waitForParallel(started.promise)
  assert.deepEqual((await adminChat(f,next).read()).waitingForReview,[source.cardId])
  await f.scheduler.route(f.office,source,{status:'Done',versionId:'current'})
  await tick
  assert.equal(source.comments.some(c=>c.source==='review'),false)
  assert.equal((await adminChat(f,source).read()).acceptedVersionId,'current')
  assert.deepEqual((await adminChat(f,next).read()).waitingForReview,[])
  await f.scheduler.tick()
  assert.equal(next.status,'Review / Testing',next.blocked)
  assert.equal(next.attachments.length,1)
  assert.equal(fs.readFileSync(f.store.file(f.office.id,next.id,next.attachments[0].id,'input'),'utf8'),'current')
  assert.equal(paused.held,true)
  assert.equal(paused.attachments.length,0)
})

test('only a matching final human decision overrides a negative review',()=>{
  const queue=require('../src/review-queue.cjs')
  const source={id:'s',cardId:'Source',status:'Done',comments:[
    {id:'v1',result:{batchId:'old'}},
    {id:'v2',result:{batchId:'current'}},
    {source:'review',outcome:'changes',manualDecision:true,checks:[{status:'failed'}]}
  ]}
  const ready=()=>queue.readiness({tasks:[source]},{afterReview:[{id:'s'}]}).inputs.map(i=>i.versionId)
  assert.deepEqual(ready(),[])
  source.humanDecision={versionId:'v1'}
  assert.deepEqual(ready(),[])
  source.humanDecision={versionId:'v2'}
  assert.deepEqual(ready(),['v2'])
  assert.equal(queue.canTransfer(source,{batchId:'old'}),false)
  assert.equal(queue.canTransfer(source,{batchId:'current'}),true)
  for(const flag of ['held','gitHandoff','pendingFeedback','activeAgentId','needsDecision']) {
    source[flag]=true
    assert.deepEqual(ready(),[])
    delete source[flag]
  }
  source.status='Awaiting Approval'
  assert.deepEqual(ready(),[])
})

test('admin plans branches outside drafts before checkout without changing Git or resuming work',async t=>{
  const f=fixture(t)
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  git('init','-qb','main')
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial')
  git('branch','Mobs3DArt')
  const original=git('worktree','list','--porcelain')
  for (const status of ['Created','To Do','In Progress','Clarification','Review / Testing','Awaiting Approval']) {
    const card=f.card({gitBranch:'planned',gitCreate:true})
    Object.assign(card,{status,held:true})
    const chat=adminChat(f,card,'Назначь ветку Mobs3DArt')
    await assert.rejects(chat.manage('set_branch',{gitBranch:'Mobs3DArt'}),/прочитайте/)
    await chat.read()
    await assert.rejects(chat.manage('set_branch',{gitBranch:'../bad'}),/имя/)
    const result=await chat.manage('set_branch',{gitBranch:'Mobs3DArt'})
    assert.equal(result.exists,true)
    assert.equal(card.gitBranch,'Mobs3DArt')
    assert.equal(card.gitCreate,false)
    assert.equal(card.status,status)
    assert.equal(card.held,true)
    await chat.read()
    await assert.rejects(chat.manage('set_branch',{gitBranch:'other'}),/уже создана/)
  }
  const task=f.card()
  const chat=adminChat(f,task,'Назначь ветку future')
  const update=async()=>{await chat.read();return chat.manage('set_branch',{gitBranch:'future'})}
  task.activeAgentId=f.office.agents[0].id
  await assert.rejects(update(),/свободная/)
  delete task.activeAgentId
  task.managedWorktreeId='existing'
  await assert.rejects(update(),/рабочая папка/)
  delete task.managedWorktreeId
  git('branch','task/'+task.id)
  await assert.rejects(update(),/уже создана/)
  git('branch','-D','task/'+task.id)
  assert.equal((await update()).exists,false)
  assert.equal(task.gitBranch,'future')
  assert.equal(git('branch','--list','future'),'')
  assert.equal(git('worktree','list','--porcelain'),original)
  assert.equal(f.calls.length,0)
})

test('admin replaces the card brief and resets all conversations separately from result deletion',async t=>{
  const f=fixture(t),task=f.card()
  const [a,b]=f.office.agents
  const session=agent=>f.scheduler.session(f.office,task,agent,'work')
  session(a).opened('old',{})
  markReviewed(task)
  f.scheduler.hold(task,'Пауза')
  const chat=adminChat(f,task,'Обнови контекст карточки')
  await chat.read()
  await chat.manage('edit',{agentContext:'Только иллюстрации'})
  assert.equal((await chat.read()).agentContext,'Только иллюстрации')
  assert.equal(session(a).threadId,'old')
  await chat.manage('reset_card_context',{agentContext:'Без текста'})
  assert.equal(session(a).threadId,undefined)
  assert.equal(task.agentContext,'Без текста')
  assert.equal(resultVersions(task).length,1)
  assert.deepEqual(require('../src/card-sessions.cjs').sinceReset(task,b),[])
  assert.equal(task.held,true)
  await chat.read()
  await chat.manage('edit',{agentContext:''})
  assert.equal(task.agentContext,'')
  assert.equal(f.calls.length,0)
})

test('admin clears selected versions and pinned copies together, preserves manual inputs and delivers fresh context',async t=>{
  const f=fixture(t,null,{readResultFile:()=>{throw Error('old file')}})
  const source=f.card(),task=f.card(),dependent=f.card()
  const {store,office,scheduler}=f
  const file=path.join(f.project,'input.txt')
  fs.writeFileSync(file,'example')
  const add=(task,output,name)=>store.addFile(office.id,task.id,file,name,output)
  const output=add(source,true,'generated.txt')
  markReviewed(source)
  source.status='Awaiting Approval'
  const pin={id:source.id,cardId:source.cardId,versionId:'delivery'}
  for (const card of [task,dependent]) {
    card.status='Created'
    card.afterReview=[{id:source.id,cardId:source.cardId}]
    store.attachReviewInputs(office,card,[pin])
  }
  const cache=path.join(store.workDir(office.id,task.id),'worker-context.json')
  fs.writeFileSync(cache,JSON.stringify({cardContext:{instructions:'OLD_INSTRUCTIONS'}}))
  const pinned=store.file(office.id,dependent.id,dependent.attachments[0].id,'input')
  const manual=add(task,false,'manual.txt')
  const generated=add(task,true,'old-image.png')
  const markup=add(task,false,'marked.png')
  markup.markupOf=generated.id
  const stale=[pinned,cache,store.file(office.id,source.id,output.id,'output'),store.file(office.id,task.id,generated.id,'output'),
    store.file(office.id,task.id,markup.id,'input')]
  const old=store.addComment(task,'Вы','OLD_NOTE')
  old.imageBase={fileId:generated.id}
  old.markupIds=[markup.id]
  old.discussionPending=['previous']
  task.advice=[{id:'a',answer:'OLD_ADVICE'}]
  task.modelRuns=[{id:'r',summary:'OLD_RUN'}]
  markReviewed(task)
  task.comments.find(c=>c.result).result.body='OLD_DELIVERY'
  task.comments.find(c=>c.source==='review').text='OLD_REVIEW'
  Object.assign(task,{status:'Review / Testing',reviewProgress:{count:1},revisionRequest:old.id,latestBatch:'reviewed',
    agentContext:'Новый замысел',attempts:3,needsDecision:true})
  for (const card of [task,source,dependent]) scheduler.hold(card,'Пауза')
  let confirmation
  const chat=adminChat(f,task,'Удали старые поколения',{confirmCleanup:async detail=>{confirmation=detail;return true}})
  const clear=()=>chat.tools.call('office_clear_results',{cardIds:[task.cardId,source.cardId]})
  await chat.read()
  await assert.rejects(clear(),/прочитайте/)
  await chat.read('overview',{cardId:source.cardId})
  const result=JSON.parse(await clear())
  assert.ok(confirmation.includes(dependent.cardId))
  assert.equal(result.remainingFiles,0)
  assert.equal(result.cards.length,3)
  assert.equal(result.cards.reduce((sum,c)=>sum+c.versions,0),2)
  assert.ok(stale.every(file=>!fs.existsSync(file)))
  assert.deepEqual(task.attachments,[manual])
  assert.deepEqual(dependent.attachments,[])
  assert.deepEqual(dependent.reviewInputs,[])
  assert.equal(task.afterReview[0].id,source.id)
  assert.equal(task.status,'Review / Testing')
  assert.equal(task.held,true)
  assert.equal(task.reviewProgress,undefined)
  assert.equal(task.revisionRequest,undefined)
  assert.equal(task.attempts,0)
  assert.equal(resultVersions(task).length,0)
  assert.equal(f.calls.length,0)
  const agent=office.agents.find(a=>a.role==='worker')
  const access=scheduler.resultAccess(office,task,agent,new AbortController().signal)
  for (const section of ['discussion','advice','runs','versions'])
    assert.deepEqual(JSON.parse(await access.call('office_read_card',{section})).items,[])
  await assert.rejects(access.call('office_read_card_file',{kind:'output',id:generated.id}),/отсутствует/)
  await scheduler.tick()
  assert.equal(f.calls.length,0)
  await assert.rejects(scheduler.route(office,task,{status:'Review / Testing',resume:true}),/Нет результата/)
  await scheduler.route(office,source,{status:'To Do'})
  await scheduler.tick()
  assert.equal(f.calls.length,1,source.blocked)
  assert.equal(source.status,'Review / Testing',source.blocked)
  source.status='Awaiting Approval'
  source.comments.push({id:'new-review',source:'review',outcome:'complete',text:'Approved'})
  await scheduler.route(office,task,{status:'To Do'})
  await scheduler.tick()
  assert.equal(f.calls.length,2,task.blocked)
  const prompt=f.calls[1].prompt
  assert.ok(prompt.includes('Новый замысел'))
  assert.ok(prompt.includes('manual.txt'))
  assert.doesNotMatch(prompt,/OLD_|old-image.png|marked.png|generated.txt/)
})

test('admin cleanup fails closed on cancellation, stale confirmation, busy cards and save errors',async t=>{
  const f=fixture(t),task=f.card()
  const file=path.join(f.project,'old.txt')
  fs.writeFileSync(file,'old')
  const record=f.store.addOutput(f.office.id,task.id,file,'old.txt')
  const saved=f.store.file(f.office.id,task.id,record.id,'output')
  f.scheduler.hold(task,'Пауза')
  let confirm=()=>false
  const chat=adminChat(f,task,'Удали результат',{confirmCleanup:()=>confirm()})
  for (const extra of [{admin:false},{consultation:{task,project:f.project}}]) {
    assert.ok(!adminChat(f,task,undefined,extra).tools.tools.some(tool=>tool.name==='office_clear_results'))
  }
  const clear=async()=>{await chat.read();return chat.tools.call('office_clear_results',{cardIds:[task.cardId]})}
  await assert.rejects(clear(),/не подтверждено/)
  confirm=()=>{task.description='new assignment';return true}
  await assert.rejects(clear(),/прочитайте|изменил/)
  confirm=()=>true
  task.activeAgentId=f.office.agents[0].id
  await assert.rejects(clear(),/свободная/)
  delete task.activeAgentId
  const before=JSON.stringify(task)
  const save=f.store.save
  f.store.save=()=>{throw Error('disk full')}
  try { await assert.rejects(clear(),/disk full/) } finally {f.store.save=save}
  assert.equal(JSON.stringify(task),before)
  assert.equal(fs.readFileSync(saved,'utf8'),'old')
})

async function mergeFixture(t,execute) {
  const Git=require('../src/project-git.cjs')
  const f=fixture(t,execute)
  const git=(cwd,...args)=>require('node:child_process').execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
  const main=(...args)=>git(f.project,...args)
  main('init','-qb','feature')
  main('config','user.name','Test')
  main('config','user.email','test@example.invalid')
  const save=(root,file,text)=>fs.writeFileSync(path.join(root,file),text)
  for(const name of ['effect.txt','same.txt','local.txt','staged.txt']) save(f.project,name,'top\nunchanged\nbase\n')
  main('add','.')
  main('commit','-qm','Initial')
  const task=f.card({kind:'fx',tags:['FX'],gitBranch:'feature'})
  task.status='Created'
  const folder=legacyCheckout(f,task)
  task.branchWorkspace=task.gitBranch
  task.managedWorktreeId=path.basename(folder)
  const work=(...args)=>git(folder,...args)
  const base=work('rev-parse','HEAD')
  const write=(file,text)=>save(folder,file,text)
  const read=file=>fs.readFileSync(path.join(folder,file),'utf8')
  write('effect.txt','top\nunchanged\nlocal\n')
  write('same.txt','identical\n')
  write('local.txt','mine\n')
  write('staged.txt','staged\n')
  work('add','staged.txt')
  write('staged.txt','unstaged\n')
  write('untracked.txt','keep')
  const advance=(text='top\nunchanged\nbranch\n')=>{
    save(f.project,'effect.txt',text)
    save(f.project,'same.txt','identical\n')
    main('commit','-qam','Branch update')
    return main('rev-parse','HEAD')
  }
  const sync=(merge)=>Git.attachBranch(f.project,f.store.localRoot,folder,'feature',undefined,{allowDetached:true,merge})
  const discuss=async(text='@Админ помержи локальную копию файлов с веткой.')=>{
    f.store.sendComment(task,{text,discuss:true})
    await f.scheduler.tick()
    return task.comments.at(-1)
  }
  return {...f,Git,main,work,base,advance,write,read,sync,discuss,folder,task}
}

test('three-way checkout merges independent lines, carries matching drafts and preserves the partial index',async t=>{
  const f=await mergeFixture(t)
  const tip=f.advance('incoming\nunchanged\nbase\n')
  const draft=path.join(f.store.workDir(f.office.id,f.task.id),'git-draft.json')
  const files=await Promise.all(['same.txt','effect.txt'].map(async file=>({file,stamp:await f.Git.fileStamp(f.folder,file)})))
  fs.writeFileSync(draft,JSON.stringify({branch:'feature',project:f.folder,files}))
  let called=false
  await f.scheduler.inCardSession(f.office,f.task,f.folder,async active=>{
    called=true
    assert.equal(active,'')
    assert.equal(f.work('rev-parse','HEAD'),tip)
    assert.equal(f.read('effect.txt'),'incoming\nunchanged\nlocal\n')
  },new AbortController().signal)
  assert.ok(called)
  assert.equal(f.work('show',':staged.txt'),'staged')
  assert.equal(f.read('staged.txt'),'unstaged\n')
  assert.equal(f.read('local.txt'),'mine\n')
  assert.equal(f.read('untracked.txt'),'keep')
  assert.equal(f.work('diff','--name-only','--','same.txt'),'')
  assert.deepEqual(JSON.parse(fs.readFileSync(draft)).files,[{file:'effect.txt',stamp:await f.Git.fileStamp(f.folder,'effect.txt')}])
  assert.equal(f.main('status','--porcelain'),'')
  assert.equal(f.calls.length,0)
})

test('card Admin resolves hunks before checkout, only on an explicit merge request',async t=>{
  const f=await mergeFixture(t,opts=>{
    assert.equal(opts.mergeResolution,true)
    assert.equal(opts.session,undefined)
    assert.equal(opts.writable,false)
    assert.equal(f.work('rev-parse','HEAD'),f.base)
    assert.equal(f.read('same.txt'),'identical\n')
    const {conflicts}=JSON.parse(opts.prompt)
    assert.equal(conflicts.length,1)
    assert.deepEqual([conflicts[0].local,conflicts[0].base,conflicts[0].branch],['local\n','base\n','branch\n'])
    return {text:JSON.stringify({resolutions:[{id:1,text:'local and branch\n'}],reason:''})}
  })
  const tip=f.advance()
  for (const text of ['@Админ что за конфликт?','@Админ не мержи локальную копию с веткой.']) {
    const reply=await f.discuss(text)
    assert.equal(reply.failed,true)
    assert.match(reply.text,/в изолированной папке карточки/)
    assert.ok(reply.text.includes(f.folder))
    assert.equal(f.calls.length,0)
    assert.equal(f.work('rev-parse','HEAD'),f.base)
  }
  const reply=await f.discuss()
  assert.match(reply.text,/разрешено конфликтов — 1/)
  const backup=reply.text.match(/work\/[^ ]+\/minion-merge-\w+/)[0]
  const folder=path.join(f.store.localRoot,backup)
  const manifest=JSON.parse(fs.readFileSync(path.join(folder,'manifest.json')))
  assert.equal(manifest.head,f.base)
  assert.equal(manifest.tip,tip)
  assert.equal(fs.readFileSync(path.join(folder,'original-'+manifest.files.indexOf('effect.txt')),'utf8'),'top\nunchanged\nlocal\n')
  assert.equal(f.calls.length,1)
  assert.equal(f.read('effect.txt'),'top\nunchanged\nlocal and branch\n')
  assert.equal(f.work('rev-parse','HEAD'),tip)
  assert.equal(f.main('rev-parse','HEAD'),tip)
  assert.equal(f.main('status','--porcelain'),'')
  assert.equal(f.task.status,'Created')
  assert.equal(f.work('show',':staged.txt'),'staged')
})

test('office Admin resolves conflicts without starting held cards or updating the shared ref',async t=>{
  const f=await mergeFixture(t,()=>({text:JSON.stringify({resolutions:[{id:1,text:'both\n'}],reason:''})}))
  const tip=f.advance()
  f.scheduler.hold(f.task,'Пауза')
  const question=adminChat(f,f.task,'Есть конфликт с веткой?')
  await question.read()
  await assert.rejects(question.manage('merge_branch'),/поручение/)
  const chat=adminChat(f,f.task,'Разреши конфликты в '+f.task.cardId)
  await chat.read()
  const reply=await chat.manage('merge_branch')
  assert.equal(reply.held,true)
  assert.equal(f.task.status,'Created')
  assert.equal(f.read('effect.txt'),'top\nunchanged\nboth\n')
  assert.equal(f.main('rev-parse','HEAD'),tip)
  assert.equal(f.calls.length,1)
})

test('three-way checkout rejects stale or incomplete resolutions, preserves local data and rolls back failed receipts',async t=>{
  const f=await mergeFixture(t)
  f.advance()
  const local=f.read('effect.txt')
  const answers=[{id:1,text:'both\n'}]
  await assert.rejects(f.sync({resolve:()=>[]}),/Не все конфликты/)
  await assert.rejects(f.sync({resolve:()=>[{id:1,text:'<<<<<<< CARD\n'}]}),/Недопустимый ответ/)
  await assert.rejects(f.sync({resolve:()=>{f.write('effect.txt','user edit\n');return answers}}),/Изменился файл/)
  assert.equal(f.read('effect.txt'),'user edit\n')
  f.write('effect.txt',local)
  await assert.rejects(f.sync({resolve:()=>answers,record:()=>{throw Error('save failed')}}),/save failed/)
  assert.equal(f.work('rev-parse','HEAD'),f.base)
  assert.equal(f.read('effect.txt'),local)
  assert.equal(f.read('same.txt'),'identical\n')
  assert.equal(f.work('show',':staged.txt'),'staged')
  await assert.rejects(f.sync({resolve:()=>{f.advance('new tip\n');return answers}}),/Состояние Git изменилось/)
  assert.equal(f.read('effect.txt'),local)
  assert.equal(f.work('rev-parse','HEAD'),f.base)
})

test('three-way checkout never overwrites binary or overlapping staged files',async t=>{
  const f=await mergeFixture(t)
  f.advance()
  const raw=Buffer.from([1,0,2,0,3])
  f.write('effect.txt',raw)
  await assert.rejects(f.sync(),/Двоичный/)
  f.work('add','effect.txt')
  await assert.rejects(f.sync(),/индексе/)
  assert.deepEqual(fs.readFileSync(path.join(f.folder,'effect.txt')),raw)
  assert.equal(f.work('rev-parse','HEAD'),f.base)
})

test('card merge honors denial and cancellation before applying Admin answers',async t=>{
  const ready=Promise.withResolvers(),reply=Promise.withResolvers()
  const f=await mergeFixture(t,()=>{ready.resolve();return reply.promise})
  const admin=f.office.agents.find(a=>a.role==='admin')
  f.advance()
  admin.approvalMode='ask'
  const first=f.discuss()
  for(let n=0;!f.scheduler.pending.size && n<200;n++) await new Promise(resolve=>setTimeout(resolve,10))
  assert.equal(f.scheduler.pending.size,1)
  f.scheduler.decideApproval(f.scheduler.pending.keys().next().value,false)
  assert.match((await first).text,/не подтверждено/)
  assert.equal(f.calls.length,0)
  admin.approvalMode='auto'
  const controller=new AbortController()
  const chat=adminChat(f,f.task,'Разреши конфликты с веткой в '+f.task.cardId,{signal:controller.signal})
  await chat.read()
  const pending=chat.manage('merge_branch')
  await ready.promise
  controller.abort()
  reply.resolve({text:JSON.stringify({resolutions:[{id:1,text:'both\n'}],reason:''})})
  await assert.rejects(pending,{name:'AbortError'})
  assert.equal(f.work('rev-parse','HEAD'),f.base)
  assert.equal(f.read('effect.txt'),'top\nunchanged\nlocal\n')
  assert.equal(f.scheduler.moving.size,0)
})

test('three-way checkout preserves CRLF and uses one complete set of Admin answers',async t=>{
  const f=await mergeFixture(t)
  f.work('config','core.autocrlf','true')
  f.write('effect.txt','top\r\nunchanged\r\nlocal\r\n')
  f.write('same.txt','local second\r\n')
  const tip=f.advance()
  await f.sync({resolve:conflicts=>{
    assert.equal(conflicts.length,2)
    return conflicts.slice().reverse().map(c=>({id:c.id,text:c.file+' resolved\n'}))
  }})
  assert.equal(f.work('rev-parse','HEAD'),tip)
  assert.equal(f.read('effect.txt'),'top\r\nunchanged\r\neffect.txt resolved\r\n')
  assert.equal(f.read('same.txt'),'same.txt resolved\r\n')
})

test('card discussion Admin can create 100 linked drafts and rejects a 101st in one batch',async t=>{
  const f=fixture(t,opts=>{
    assert.equal(opts.outputSchema.properties.drafts.maxItems,100)
    assert.match(opts.prompt,/до 100 за сообщение/)
    return {text:JSON.stringify({reply:'Готово',createDrafts:true,attachmentUrls:[],drafts})}
  })
  const task=f.card()
  task.status='Created'
  const drafts=Array.from({length:100},(_,i)=>({title:'Часть '+i,description:'Задание '+i,kind:'image',
    criteria:['Виден результат'],assignedAgentId:'',gitBranch:'',audience:'',textFormat:'',referenceUrls:[]}))
  f.store.sendComment(task,{text:'@Админ создай 100 задач',discuss:true})
  const admin=f.office.agents.find(a=>a.role==='admin')
  assert.throws(()=>f.store.finishDiscussion(f.office,task,task.comments.at(-1),admin,'Ответ',[...drafts,drafts[0]]),/до 100/)
  assert.equal(f.office.tasks.length,1)
  await f.scheduler.tick()
  assert.equal(f.office.tasks.length,101,task.comments.at(-1).text)
  assert.ok(f.office.tasks.slice(1).every(t=>t.status==='Created' && t.relatedIds.includes(task.id)))
})

function referenceFixture(f) {
  const source=f.card({kind:'image',tags:['Изображения']})
  const target=f.card({relatedIds:[source.id]})
  for (let i=1;i<=3;i++) source.comments.push({id:'v'+i,author:'Worker',text:'old',result:{batchId:'previous'+i}})
  const file=path.join(f.project,'art.png')
  fs.writeFileSync(file,Buffer.from(png,'base64'))
  for (const name of ['02.png','notes.md','03.png','04.png','05.png','06.png','01.png','03.1.png','03.2.png','03.3.png']) {
    const record=f.store.addOutput(f.office.id,source.id,file,name,false)
    record.batchId='final'
  }
  source.comments.push({id:'v4',author:'Worker',text:'old choices',result:{batchId:'final',body:'old choices'}})
  source.status='Done'
  source.humanDecision={versionId:'v4'}
  target.afterReview=[{id:source.id,cardId:source.cardId,requireAcceptance:true}]
  target.held=true
  const queue=require('../src/review-queue.cjs')
  const sync=()=>f.store.attachReviewInputs(f.office,target,queue.readiness(f.office,target).inputs)
  sync()
  return {source,target,sync,queue,file}
}

test('selected gallery variants migrate and restrict pinned inputs, follow-ups and agent file tools',async t=>{
  const f=fixture(t,undefined,{readResultFile:async (file,name)=>name})
  const {source,target}=referenceFixture(f)
  assert.equal(target.attachments.length,10)
  const original=f.store.file(f.office.id,source.id,source.outputs[6].id,'output')
  const stale=f.store.file(f.office.id,target.id,target.attachments[6].id,'input')
  f.store.addComment(source,'Вы','@Админ принимаю версию 4 варианты 01-05, для дальнейших задач используй только их')
  f.store.save()
  const reopened=new Store(f.store.dataRoot,f.store.localRoot)
  const office=reopened.office(f.office.id)
  const a=reopened.task(office.id,source.id), b=reopened.task(office.id,target.id)
  const names=['02.png','03.png','04.png','05.png','06.png']
  assert.deepEqual(b.attachments.map(f=>f.name),names)
  assert.equal(b.held,true)
  assert.equal(b.afterReview[0].requireAcceptance,true)
  assert.ok(b.referenceEpoch)
  assert.ok(fs.existsSync(original))
  assert.ok(!fs.existsSync(stale))
  assert.equal(resultVersions(a).at(-1).files.length,10)
  assert.equal(reopened.followUpPlan(office.id,a,'v4').files,5)
  assert.deepEqual(reopened.discussionDraftMaterials(office,a).map(row=>row.file.name),names)
  reopened.attachReviewInputs(office,b,b.reviewInputs)
  assert.deepEqual(b.attachments.map(f=>f.name),names)
  const agent=office.agents[0]
  const access=f.scheduler.resultAccess(office,b,agent,new AbortController().signal)
  const version=JSON.parse(await access.call('office_read_result_version',{cardId:a.cardId,version:4}))
  assert.deepEqual(version.files.map(f=>f.name),names)
  await assert.rejects(access.call('office_read_card_file',{cardId:a.cardId,kind:'output',id:a.outputs[6].id}),/исключён/)
  await assert.rejects(access.call('office_read_result_version',{cardId:a.cardId,version:4,variant:6}),/отсутствует/)
  assert.equal(new Store(f.store.dataRoot,f.store.localRoot).task(office.id,b.id).referenceEpoch,b.referenceEpoch)
})

test('card selection is user-only, survives reset, and limits actual dispatched material paths',async t=>{
  let seen=false
  const f=fixture(t,opts=>{
    const data=JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.deepEqual(data.reviewedInputs[0].files.map(file=>path.basename(file)),['03.png','05.png'])
    assert.equal(opts.prompt.includes('old choices'),false)
    assert.equal(data.materials.some(file=>file.endsWith('01.png')),false)
    seen=true
    return accepted()
  },{readResultFile:async (file,name)=>name})
  const {source,target,sync}=referenceFixture(f)
  f.store.addComment(source,'Админ','Принимаю версию 4 варианты 1-2')
  f.store.sendComment(source,{text:'Принимаю версию 4 варианты 2, 4?'})
  assert.equal(target.attachments.length,10)
  f.store.sendComment(source,{text:'Принимаю версию 4 варианты 02 и 04'})
  assert.deepEqual(target.attachments.map(f=>f.name),['03.png','05.png'])
  const chat=adminChat(f,target,'Сбрось контекст')
  await chat.read()
  await chat.manage('reset_card_context')
  sync()
  assert.equal(target.attachments.length,2)
  target.held=false
  await f.scheduler.tick()
  assert.ok(seen,target.blocked)
})

test('admin detaches inputs persistently for one version and rolls back disk failures',async t=>{
  const f=fixture(t)
  const {source,target,sync,file}=referenceFixture(f)
  target.status='Created'
  const manual=f.store.addFile(f.office.id,target.id,file,'manual.png',false)
  target.status='In Progress'
  const removed=target.attachments[3]
  const before=f.store.file(f.office.id,target.id,removed.id,'input')
  const chat=adminChat(f,target,'Открепи два вложения')
  const detach=ids=>chat.manage('detach_inputs',{fileIds:ids})
  await assert.rejects(detach([removed.id]),/прочитайте/)
  await chat.read()
  await assert.rejects(detach([removed.id,'unknown']),/актуальные/)
  const save=f.store.save
  f.store.save=()=>{throw Error('disk full')}
  try { await assert.rejects(detach([removed.id]),/disk full/) } finally { f.store.save=save }
  assert.ok(fs.existsSync(before))
  assert.equal(target.attachments.length,11)
  const receipt=await detach([removed.id,manual.id])
  assert.equal(receipt.cards[0].detached,2)
  assert.equal(target.held,true)
  assert.equal(target.afterReview.length,1)
  assert.ok(fs.existsSync(file))
  assert.ok(!fs.existsSync(before))
  sync()
  assert.equal(target.attachments.length,9)
  assert.equal(source.outputs.length,10)
  const admin=adminChat(f,source,'Оставь только первые два референса')
  await admin.read()
  await admin.manage('set_references',{versionId:'v4',fileIds:[source.outputs[0].id,source.outputs[2].id]})
  assert.deepEqual(target.attachments.map(f=>f.name),['02.png','03.png'])
  assert.equal(source.status,'Done')
  assert.equal(source.humanDecision.versionId,'v4')
})

test('invalid gallery positions never fall back to all outputs',async t=>{
  const f=fixture(t)
  const {source,target,sync}=referenceFixture(f)
  f.store.sendComment(source,{text:'Используй только варианты 3–77'})
  assert.equal(target.attachments.length,0)
  assert.throws(sync,/выбор файлов/)
  f.store.selectReferences(f.office,source,'v4',[source.outputs[2].id])
  sync()
  assert.deepEqual(target.attachments.map(f=>f.name),['03.png'])
})

test('explicit filenames apply only to their version and later selections replace them',async t=>{
  const f=fixture(t)
  const {source,target,sync}=referenceFixture(f)
  f.store.sendComment(source,{text:'@Админ, используй только 02.png и 06.png'})
  assert.deepEqual(target.attachments.map(f=>f.name),['02.png','06.png'])
  f.store.sendComment(source,{text:'Используй только варианты 2, 4 и 6'})
  sync()
  assert.deepEqual(target.attachments.map(f=>f.name),['03.png','05.png','01.png'])
  assert.equal(resultVersions(source)[2].referenceFileIds,undefined)
  const latest=resultVersions(source).at(-1)
  assert.equal(latest.referenceFileIds.length,3)
  assert.throws(()=>f.store.selectReferences(f.office,source,latest.id,['not-an-output']),/файлы результата/)
  assert.equal(target.attachments.length,3)
})

test('Admin can repeat attachment on pause using just the six approved gallery positions and keep them on dispatch',async t=>{
  const f=fixture(t,async opts=>{
    assert.equal(opts.writable,false)
    assert.equal(opts.fullAccess,false)
    assert.ok(opts.dynamicTools.some(tool=>tool.name==='office_attach_references'))
    assert.doesNotMatch(opts.prompt,/Ответьте на вопрос без изменений/)
    const invoke=args=>opts.onTool('office_attach_references',{sourceCardId:source.cardId,...args})
    const listing=JSON.parse(await invoke({operation:'list'}))
    assert.deepEqual(listing.files.map(file=>file.galleryNumber),[2,4,5,6,8,9])
    const attach={operation:'attach',versionId:listing.versionId,fileIds:listing.files.map(file=>file.id)}
    await assert.rejects(async()=>invoke({...attach,fileIds:[source.outputs[0].id]}),/точные ID/)
    await assert.rejects(async()=>invoke({...attach,versionId:'outdated'}),/точные ID/)
    assert.equal(JSON.parse(await invoke(attach)).staged,6)
    return {text:JSON.stringify({reply:'Вложения подготовлены.',drafts:[],createDrafts:false,attachmentUrls:[]})}
  })
  const source=f.card({title:'Полный рост',kind:'image',tags:['Изображения']})
  const target=f.card({title:'Голова',kind:'3d',tags:['3D'],relatedIds:[source.id]})
  const img=path.join(f.project,'a.png')
  fs.writeFileSync(img,Buffer.from(png,'base64'))
  for(let i=1;i<=10;i++) f.store.addOutput(f.office.id,source.id,img,i+'.png')
  markReviewed(source)
  source.status='Done'
  source.humanDecision={versionId:'delivery'}
  source.comments.push({id:'selected',author:'Вы',text:'@Админ сохрани последние ревизии вариант 02, вариант 04, вариант 05, вариант 06, вариант 08, вариант 09 для последующих задач в качестве референса'})
  assert.equal(require('../src/reference-selection.cjs').migrate(source),true)
  target.status='Created'
  for(let i=1;i<=5;i++) f.store.addFile(f.office.id,target.id,img,'face-'+i+'.png',false)
  target.status='In Progress'
  f.scheduler.hold(target,'Ручная пауза.')
  const previous=target.attachments.slice()
  for (const text of ['@Админ повтори прикрепление к самой карточке','@Админ передай сюда еще референсы полного размера Клео']) {
    f.store.sendComment(target,{text,discuss:true})
    await f.scheduler.tick()
    assert.equal(target.attachments.length,11,target.comments.at(-1).text)
    assert.equal(target.status,'In Progress')
    assert.ok(target.held)
    assert.equal(target.activeAgentId,undefined)
    assert.deepEqual(target.attachments.slice(0,5),previous)
    assert.deepEqual(target.attachments.slice(5).map(file=>file.name),[2,4,5,6,8,9].map(n=>n+'.png'))
    assert.ok(target.attachments.slice(5).every(file=>file.reviewSource.manual))
  }
  assert.equal(f.calls.length,2)
  f.store.attachReviewInputs(f.office,target,[])
  assert.equal(target.attachments.length,11)
  const reopened=new Store(f.store.dataRoot,f.store.localRoot)
  const saved=reopened.task(f.office.id,target.id)
  assert.equal(saved.attachments.length,11)
  assert.ok(saved.held)
  for(const file of saved.attachments) assert.equal(fs.readFileSync(reopened.file(f.office.id,target.id,file.id,'input')).toString('base64'),png)
})

test('Admin keeps the attachment request when the user supplies the source after a pause',async t=>{
  const request='@Админ прикрепи в эту карточку согласованные референсы тела из предыдущей карточки, принятой мной'
  const f=fixture(t,async (opts,turn)=>{
    assert.ok(opts.dynamicTools.some(tool=>tool.name==='office_attach_references'))
    assert.equal(opts.writable,false)
    if(turn===2) {
      const input=JSON.parse(opts.prompt.split('\n\n').at(-1))
      assert.equal(input.instruction,request)
      assert.equal(input.question,'@Админ Ludus-336 последняя версия')
      const invoke=args=>opts.onTool('office_attach_references',{sourceCardId:source.cardId,...args})
      await assert.rejects(async()=>invoke({operation:'list',sourceCardId:other.cardId}),/источник/iu)
      const list=JSON.parse(await invoke({operation:'list'}))
      assert.equal(list.files.length,23)
      await invoke({operation:'attach',versionId:list.versionId,fileIds:list.files.map(file=>file.id)})
    }
    return {text:JSON.stringify({reply:turn===1?'Уточните исходную карточку.':'Готово.',drafts:[],createDrafts:false,attachmentUrls:[]})}
  })
  const source=f.card(),other=f.card(),target=f.card({relatedIds:[source.id,other.id]})
  source.cardId='Ludus-336'
  const img=path.join(f.project,'a.png')
  fs.writeFileSync(img,Buffer.from(png,'base64'))
  for(let i=1;i<=23;i++) f.store.addOutput(f.office.id,source.id,img,i+'.png')
  markReviewed(source)
  source.status=other.status='Done'
  source.humanDecision={versionId:'delivery'}
  target.status='Review / Testing'
  f.scheduler.hold(target,'Пауза')
  f.store.sendComment(target,{text:request,discuss:true})
  const original=target.comments.at(-1)
  await f.scheduler.tick()
  assert.match(target.comments.at(-1).text,/Уточните/)
  assert.equal(target.attachments.length,0)
  f.store.addComment(target,'Офис','Повторное ревью остановлено.').source='pause'
  f.store.sendComment(target,{text:'@Админ Ludus-336 последняя версия',discuss:true})
  await f.scheduler.tick()
  assert.equal(target.attachments.length,23,target.comments.at(-1).text)
  assert.equal(target.comments.at(-1).adminAction.requestId,original.id)
  assert.equal(target.status,'Review / Testing')
  assert.ok(target.held)
})

test('a source ID alone never authorizes attachment outside a pending Admin clarification',t=>{
  const f=fixture(t)
  const source=f.card(),task=f.card({relatedIds:[source.id]})
  const agent=f.office.agents.find(a=>a.role==='admin')
  const job={office:f.office,task,agent,controller:new AbortController()}
  const {discussion,clarification}=require('../src/admin-attachments.cjs')
  const request={id:'request',author:'Вы',text:'@Админ прикрепи референсы сюда'}
  const reply={id:'reply',agentId:agent.id,source:'discussion',replyToId:request.id,text:'Какая карточка?',attachmentClarification:true}
  const message={id:'message',author:'Вы',text:source.cardId,discussionPending:[agent.id]}
  function attempt(history,change={}) {
    const current={...message,...change}
    task.comments=[...history,current]
    return discussion(f.scheduler,job,current)
  }
  assert.equal(attempt([]),null)
  assert.equal(attempt([request]),null)
  assert.equal(attempt([request,{...reply,attachmentClarification:false}]),null)
  assert.equal(attempt([request,{...reply,agentId:'other'}]),null)
  assert.equal(attempt([request,{...reply,adminAction:{requestId:request.id}}]),null)
  assert.equal(attempt([request,reply,{author:'Вы',text:'Отмена'}]),null)
  for(const change of [{text:source.cardId+' последняя версия?'},{text:'не прикрепляй '+source.cardId},
    {source:'review'},{replyToId:'other'},{text:task.cardId}]) {
    assert.equal(attempt([request,reply],change),null)
  }
  assert.ok(attempt([request,{...reply,attachmentClarification:undefined,text:clarification}]))
  const transfer=attempt([request,reply],{replyToId:reply.id})
  assert.equal(transfer.requestId,request.id)
  task.cardReset={comment:reply.id}
  assert.throws(()=>transfer.call({operation:'list',sourceCardId:source.cardId}),/Поручение/)
  assert.equal(attempt([request,reply]),null)
})

test('paused Admin attachment staging rejects stale selection, live target and partial disk copies',async t=>{
  const f=fixture(t)
  const source=f.card(),target=f.card({relatedIds:[source.id]})
  const img=path.join(f.project,'a.png')
  fs.writeFileSync(img,Buffer.from(png,'base64'))
  const files=['one.png','two.png'].map(name=>f.store.addOutput(f.office.id,source.id,img,name))
  markReviewed(source)
  source.status='Done'
  f.scheduler.hold(target,'Пауза')
  const admin=f.office.agents.find(a=>a.role==='admin')
  f.store.sendComment(target,{text:'@Админ прикрепи референсы из '+source.cardId,discuss:true})
  const transfer=require('../src/admin-attachments.cjs').discussion(f.scheduler,{
    task:target,office:f.office,controller:new AbortController(),agent:admin
  },target.comments.at(-1))
  const args={sourceCardId:source.cardId,operation:'list'}
  transfer.call(args)
  transfer.call({...args,operation:'attach',versionId:'delivery',fileIds:files.map(f=>f.id)})
  target.activeAgentId='busy'
  assert.throws(()=>transfer.attachment(),/занята/)
  delete target.activeAgentId
  source.comments[0].result.referenceFileIds=[files[0].id]
  assert.throws(()=>transfer.attachment(),/выбор референсов/)
  delete source.comments[0].result.referenceFileIds
  const materials=transfer.attachment().materials
  files[1].sha256='invalid'
  assert.throws(()=>f.store.attachAdminInputs(f.office,target,materials),/Изменился исходный файл/)
  assert.equal(target.attachments.length,0)
  assert.deepEqual(fs.readdirSync(path.join(f.store.taskDir(f.office.id,target.id),'inputs')),[])
})

for (const outcome of ['blocked','changes']) test('mixed review '+outcome+' sends defects to the worker before external checks are available',async t=>{
  const checks=[
    {number:1,status:'failed',evidence:'Вернуть всплеск перед стеной'},
    {number:2,status:'blocked',evidence:'Не собирается macOS Player'},
    {number:3,status:'passed',evidence:'Траектория проверена'}
  ]
  const f=fixture(t,(opts,n)=>{
    if (n===1 || n===3) return accepted('Версия '+n)
    if (n===2) return {text:JSON.stringify({outcome,checks,files:[],summary:'Есть дефект и недоступная проверка',
      externalBlockers:['Нет базового замера']})}
    return passedReview(opts)
  })
  const task=f.card({criteria:'Всплеск\nПроизводительность\nТраектория'})
  enableDuty(f,'assist','retry')
  await f.scheduler.tick()
  await f.scheduler.tick()
  assert.equal(f.calls.length,2)
  assert.equal(task.status,'In Progress',task.blocked)
  assert.ok(task.reworkPending && !task.held && !task.blocked)
  const review=task.comments.find(c=>c.id===task.revisionRequest)
  assert.equal(review.outcome,'changes')
  assert.deepEqual(review.checks,checks)
  assert.deepEqual(review.externalBlockers,['Не собирается macOS Player','Нет базового замера'])
  assert.equal(f.office.dutyLog,undefined)
  await f.scheduler.tick()
  assert.equal(task.status,'Review / Testing',task.blocked)
  await f.scheduler.tick()
  assert.equal(task.status,'Awaiting Approval',task.blocked)
  for(const opts of f.calls.slice(2)) {
    const context=JSON.parse(opts.prompt.split('\n\n').at(-1))
    assert.match(context.revisionRequest,/всплеск/)
    assert.doesNotMatch(context.revisionRequest,/macOS|замера/)
    assert.deepEqual(context.externalBlockers,review.externalBlockers)
  }
  assert.equal(task.attempts,2)
  assert.equal(resultVersions(task).length,2)
  assert.equal(task.comments.findLast(c=>c.source==='review').externalBlockers,undefined)
})

test('fixed defect with an outstanding external check pauses without a second rework or acceptance',async t=>{
  const f=fixture(t,(_,n)=>n%2?accepted('Исправление '+n):{text:JSON.stringify({
    outcome:n===2?'changes':'complete',summary:'Повторная проверка',files:[],
    externalBlockers:['Не выполнен замер GPU'],
    checks:[{number:1,status:n===2?'failed':'passed',evidence:n===2?'Нет всплеска':'Всплеск появился'}]
  })})
  const task=f.card({criteria:'Всплеск без регрессии производительности'})
  for(let n=0;n<6;n++) await f.scheduler.tick()
  assert.equal(f.calls.length,4)
  assert.ok(task.held && !task.reworkPending)
  assert.equal(task.status,'Review / Testing')
  assert.match(task.blocked,/замер GPU/)
  assert.equal(task.comments.findLast(c=>c.source==='review').outcome,'blocked')
})

test('a mixed review respects disabled automatic rework and never unlocks dependent work',async t=>{
  const f=fixture(t,(_,n)=>n===1?accepted():{text:JSON.stringify({outcome:'blocked',summary:'Отсутствует всплеск',
    checks:[{number:1,status:'failed',evidence:'Нет всплеска'},{number:2,status:'blocked',evidence:'Нет GPU'}]})})
  const reviewer=f.office.agents.find(a=>a.role==='reviewer')
  f.store.saveAgent(f.office.id,{...reviewer,autoRework:false})
  const task=f.card({criteria:'Всплеск\nПроизводительность'})
  await f.scheduler.tick()
  await f.scheduler.tick()
  assert.equal(task.status,'Awaiting Approval',task.blocked)
  assert.equal(task.comments.findLast(c=>c.source==='review').manualDecision,true)
  assert.equal(require('../src/review-queue.cjs').reviewedVersion(task),undefined)
  assert.ok(!task.reworkPending)
})

test('linked offices share a branch reservation through rework and release it on hold',async t=>{
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  const f=fixture(t,(opts,n)=>{
    assert.equal(opts.cwd,fs.realpathSync.native(f.project))
    assert.equal(git('branch','--show-current'),'team')
    if (n===2) return rejected()
    if (n===3) return {text:JSON.stringify({outcome:'blocked',summary:'Пауза',files:[]})}
    return accepted()
  })
  git('init','-qb','team')
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial')
  const other=f.store.office(f.store.createOffice('Linked').id)
  const linked=path.join(path.dirname(f.project),'linked')
  git('worktree','add','-qb','side',linked)
  f.store.bind(other.id,linked)
  const fields={kind:'code',tags:['Код'],gitBranch:'team'}
  const first=f.card(fields)
  const waiting=f.card(fields,other)
  for (let n=1;n<=3;n++) {
    await f.scheduler.tick()
    assert.equal(f.calls.length,n,first.blocked)
    assert.equal(waiting.status,'To Do')
    assert.ok(waiting.blocked.includes(first.cardId))
    assert.equal(waiting.attempts,0)
  }
  assert.ok(first.held)
  await f.scheduler.tick()
  assert.equal(waiting.status,'Review / Testing',waiting.blocked)
  assert.equal(f.scheduler.workspaceRuns.size,0)
})

test('inferred branch waits for its current card and is not replanned or started detached',async t=>{
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:f.project,encoding:'utf8'}).trim()
  const f=fixture(t,opts=>{
    if (opts.branchPlanning) return {text:JSON.stringify({action:'switch',branch:'same'})}
    assert.equal(opts.cwd,fs.realpathSync.native(f.project))
    assert.equal(git('branch','--show-current'),'same')
    return accepted()
  })
  git('init','-qb','same')
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial')
  const dev=f.office.agents.find(a=>a.role==='worker' && a.tags.includes('Код'))
  f.store.setAgentTaskLimit(f.office.id,dev.id,2)
  const fields={kind:'code',tags:['Код'],assignedAgentId:dev.id}
  const first=f.card({...fields,gitBranch:'same'})
  const next=f.card({...fields,description:'Работай в ветке same'})
  await f.scheduler.tick()
  assert.equal(next.status,'To Do')
  assert.ok(next.blocked.includes(first.cardId))
  assert.equal(next.attempts,0)
  assert.equal(next.gitBranch,'same')
  assert.equal(next.activeAgentId,undefined)
  await f.scheduler.tick()
  assert.equal(first.status,'Awaiting Approval',first.blocked)
  await f.scheduler.tick()
  assert.equal(next.status,'Review / Testing',next.blocked)
  assert.equal(f.calls.filter(c=>c.branchPlanning).length,1)
  assert.equal(git('worktree','list','--porcelain').match(/worktree /g).length,1)
})

test('an aborted branch run releases both locks without dispatching a simultaneous worker',async t=>{
  const ready=Promise.withResolvers()
  const f=fixture(t,async (opts,n)=>{
    if (n===1) {
      ready.resolve()
      await new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason)))
    }
    return accepted()
  })
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:f.project})
  git('init','-qb','main')
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','Initial')
  git('branch','feature')
  const fields={kind:'code',tags:['Код'],gitBranch:'feature'}
  const first=f.card(fields),second=f.card(fields)
  const tick=f.scheduler.tick()
  await waitForParallel(ready.promise)
  await f.scheduler.tick()
  assert.equal(f.calls.length,1)
  assert.equal(second.status,'To Do')
  await f.scheduler.cancelTask(f.office.id,first.id)
  await tick
  assert.equal(f.scheduler.workspaceRuns.size,0)
  await f.scheduler.tick()
  assert.equal(second.status,'Review / Testing',second.blocked)
  assert.equal(f.calls[1].cwd,f.calls[0].cwd)
})
