'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {execFileSync,spawnSync}=require('node:child_process');
const {prepareMono,inspectCommand,nativeCommand}=require('../src/mono/tools.cjs');

test('an agent without Unity cannot silently select the Intel system Mono', {skip:process.platform!=='darwin'},async t=>{
  const tools=await prepareMono(path.join(os.tmpdir(),'nonexistent-mono-editor'));
  t.after(tools.cleanup);
  assert.ok(!tools.runtime);
  for (const command of [tools.inspect,tools.mono]) {
    const result=spawnSync(command,['--version'],{encoding:'utf8'});
    assert.equal(result.status,1);
    assert.match(result.stderr,/ARM64 Mono/);
  }
});

test('Unity ARM64 Mono reads real metadata and IL without running the target program', {
  skip:process.platform!=='darwin'||process.arch!=='arm64'||!fs.existsSync('/Applications/Unity/Hub/Editor')
},async t=>{
  const tools=await prepareMono();
  t.after(tools.cleanup);
  assert.ok(tools.runtime,tools.error);
  const run=([file,...args])=>execFileSync(file,args,{cwd:tools.dir,encoding:'utf8'});
  const command=(...argv)=>run(nativeCommand(tools,argv));
  assert.match(command('mono','--version'),/Architecture:\s+arm64/);
  assert.equal(command('/bin/zsh','-lc','command -v monodis').trim(),tools.inspect);
  assert.throws(()=>nativeCommand(tools,['/bin/sh','-c','/intel/bin/monodis --fields a.dll']),/office_inspect_assembly/);
  const source=path.join(tools.dir,'Sample.cs');
  const file=path.join(tools.dir,'Sample with spaces.exe');
  fs.writeFileSync(source,'class Sample { public int Value=1; public static void Main() { System.IO.File.WriteAllText("RAN", "unexpected"); } }');
  command('mono',path.join(tools.runtime,'lib/mono/4.5/mcs.exe'),'-out:'+file,source);
  assert.match(command('monodis','--method',file),/Sample::Main/);
  assert.match(command('monodis','--fields',file),/Sample::Value/);
  const read=(mode,filter)=>run(inspectCommand(tools,tools.dir,{file,mode,filter}));
  assert.match(read('il','Sample::Main'),/File::WriteAllText/);
  assert.match(read('typedef'),/Sample extends System.Object/);
  assert.doesNotMatch(read('method','missing'),/Sample/);
  assert.equal(fs.existsSync(path.join(tools.dir,'RAN')),false);
});
