const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {Store}=require('../src/store.cjs');
const {chatProjectTools}=require('../src/chat-project-tools.cjs');

test('Admin transfers actual files between current project cards, instructions and boards',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'minion-admin-file-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const project=path.join(root,'project');fs.mkdirSync(project);
  const store=new Store(path.join(root,'data'),path.join(root,'local'));
  const office=store.state.offices[0];store.bind(office.id,project);
  const source=store.saveTask(office.id,{title:'Source',description:'Result',kind:'text',tags:['Текст']});
  const target=store.saveTask(office.id,{title:'Target',description:'Inputs',kind:'text',tags:['Текст']});
  const filename=path.join(project,'Live2D.md');fs.writeFileSync(filename,'Точные инструкции');
  const file=store.addOutput(office.id,source.id,filename,'Live2D.md');
  const picture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmWQAAAAASUVORK5CYII=','base64');
  fs.writeFileSync(path.join(project,'reference.png'),picture);
  const common={store,officeId:office.id,referenceLibrary:{board:(o,id)=>assert.equal(id,'board')},
    referenceEditor:{exportImage:async(o,id,src,name)=>{
      assert.equal(o.id,office.id);assert.equal(id,'board');
      assert.deepEqual(fs.readFileSync(src),picture);assert.equal(name,'reference.png');
    }}};
  const tools=chatProjectTools({...common,admin:true});
  const input={sourceCardId:source.cardId,fileId:file.id,kind:'output'};
  const item=store.task(office.id,source.id);
  file.batchId='version';
  item.comments.push({id:'worker',result:{batchId:'version'}});
  item.status='Review / Testing';
  await assert.rejects(tools.call('office_attach_file',{...input,cardId:target.cardId}),/после успешного ревью/);
  item.status='Awaiting Approval';
  item.comments.push({source:'review',outcome:'changes'});
  await assert.rejects(tools.call('office_attach_file',{...input,cardId:target.cardId}),/после успешного ревью/);
  item.comments.push({source:'review',outcome:'complete'});
  const copied=JSON.parse(await tools.call('office_copy_file_to_project',{...input,destination:'Инструкции/Live2D.md'}));
  assert.equal(copied.copied,true);
  assert.equal(fs.readFileSync(path.join(project,'Инструкции/Live2D.md'),'utf8'),'Точные инструкции');
  await tools.call('office_attach_file',{...input,cardId:target.cardId});
  const attached=store.task(office.id,target.id).attachments;
  assert.equal(attached.length,1);
  assert.equal(fs.readFileSync(store.file(office.id,target.id,attached[0].id,'input'),'utf8'),'Точные инструкции');
  await tools.call('office_add_reference_image',{path:'reference.png',boardId:'board'});
  await assert.rejects(tools.call('office_copy_file_to_project',{...input,destination:'../escape.md'}));
  await assert.rejects(tools.call('office_copy_file_to_project',{...input,destination:'.git/config'}));
  await assert.rejects(tools.call('office_attach_file',{...input,sourceCardId:'Другой проект-1',cardId:target.cardId}),/текущем проекте/);
  const consultation=chatProjectTools({...common,admin:true,consultation:{project,task:store.task(office.id,target.id)}});
  for(const name of ['office_attach_file','office_copy_file_to_project','office_add_reference_image','office_move_reference_layers']) {
    assert.ok(!consultation.tools.some(item=>item.name===name));
    await assert.rejects(consultation.call(name),/недоступен/);
  }
  assert.equal(JSON.parse(await consultation.call('office_read_card',{cardId:target.cardId})).cardId,target.cardId);
  await assert.rejects(consultation.call('office_read_card',{cardId:source.cardId}),/текущей карточки/);
  const reader=chatProjectTools(common);
  assert.ok(!reader.tools.some(tool=>tool.name==='office_attach_file'));
  await assert.rejects(reader.call('office_attach_file',{...input,cardId:target.cardId}),/недоступен/);
});

test('Admin chat attaches an approved file to a paused worker without changing status or duplicating it',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'paused-input-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new Store(path.join(root,'data'),path.join(root,'local'));
  const office=store.state.offices[0];
  const card=title=>store.task(office.id,store.saveTask(office.id,{title,description:'A',kind:'text',tags:['Текст']}).id);
  const source=card('Source'),target=card('Target');
  const input=path.join(root,'one.md');
  fs.writeFileSync(input,'hello');
  const file=store.addOutput(office.id,source.id,input,'one.md');
  file.batchId='b';
  source.comments.push({id:'selected',result:{batchId:'b'}});
  Object.assign(source,{status:'Done',humanDecision:{versionId:'selected'}});
  Object.assign(target,{status:'In Progress',held:true});
  const tools=chatProjectTools({store,officeId:office.id,admin:true});
  const args={cardId:target.cardId,sourceCardId:source.cardId,kind:'output',fileId:file.id};
  target.activeAgentId='active';
  await assert.rejects(tools.call('office_attach_file',args),/занята/);
  delete target.activeAgentId;
  await tools.call('office_attach_file',args);
  assert.ok(JSON.parse(await tools.call('office_attach_file',args)).alreadyAttached);
  assert.equal(target.attachments.length,1);
  assert.ok(target.held);
  assert.equal(target.status,'In Progress');
});
