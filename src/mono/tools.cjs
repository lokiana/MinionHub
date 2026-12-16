'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const exec = require('node:util').promisify(require('node:child_process').execFile);

const modes = ['assembly','assemblyref','typedef','method','fields','property','il'];
const assemblyTool = {
  type: 'function', name: 'office_inspect_assembly',
  description: 'Read a .NET DLL or EXE via Mono.Cecil on ARM64 Mono without executing it. Use typedef for types, method for signatures, fields or property for members, assemblyref for dependencies, il for instructions. Filter by case-insensitive substring of the full signature. Offset counts matching lines.',
  inputSchema: { type:'object', additionalProperties:false, required:['file','mode'], properties:{
    file:{type:'string'}, mode:{type:'string',enum:modes}, filter:{type:'string'}, offset:{type:'integer',minimum:0}
  }}
};

function inspectCommand(tools,cwd,{file,mode,filter='',offset=0}={}) {
  if (!modes.includes(mode) || typeof file!=='string' || !file.trim() || typeof filter!=='string' || filter.length>512 ||
      !Number.isSafeInteger(offset) || offset<0 || offset>2147483000) throw new Error('Проверьте путь к сборке, режим и фильтр.');
  return [tools.inspect,'--'+mode,'--filter='+filter,'--offset='+offset,'--limit=80',path.resolve(cwd,file)];
}

const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";

function nativeCommand(tools,command) {
  const name=path.basename(command[0]);
  if (name==='mono' || name==='monodis') return [name==='mono'?tools.mono:tools.inspect,...command.slice(1)];
  if (!['zsh','bash','sh'].includes(name)) return command;
  const index=command.findIndex((arg,i)=>i>0 && /^-[a-zA-Z]*c$/.test(arg));
  const script=command[index+1];
  if (index<0 || !script || !/\bmono(?:dis)?\b/.test(script)) return command;
  if (/\/(?:monodis|mono)(?=$|[\s"'])/.test(script) && !script.includes(tools.dir+'/')) {
    throw new Error('Для анализа сборок используйте office_inspect_assembly. Для запуска Mono укажите команду mono без абсолютного пути.');
  }
  // A manually requested login shell also runs path_helper. Keep its profile and
  // show the complete adjusted script in the existing approval dialog.
  const adjusted=command.slice();
  adjusted[index+1]='export PATH='+quote(tools.dir)+':"$PATH"\n'+script;
  return adjusted;
}

function runtimes(root) {
  if (!fs.existsSync(root)) return [];
  const versions=fs.readdirSync(root,{withFileTypes:true}).filter(entry=>entry.isDirectory() && /^\d+\.\d+\./.test(entry.name))
    .map(entry=>entry.name).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}));
  return versions.flatMap(version=>['Resources/Scripting',''].map(folder=>
    path.join(root,version,'Unity.app/Contents',folder,'MonoBleedingEdge')));
}

// Put private launchers in the agent PATH only. No changes to Unity, shell profiles or system Mono.
async function prepareMono(root='/Applications/Unity/Hub/Editor') {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'minion-mono-'));
  const cleanup=()=>fs.rmSync(dir,{recursive:true,force:true});
  const tools={dir,mono:path.join(dir,'mono'),inspect:path.join(dir,'monodis'),cleanup};
  const launch=(file,body)=>fs.writeFileSync(file,'#!/bin/sh\n'+body+'\n',{mode:0o700});
  const exe=path.join(dir,'Inspect.exe');
  // Compile the bundled source once, outside card directories. The agent only runs
  // the resulting reader through its normal sandbox and approval path.
  const options={cwd:dir,env:{PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir},timeout:15000};
  try {
    for (const runtime of runtimes(root)) {
      const mono=path.join(runtime,'bin/mono');
      const compiler=path.join(runtime,'lib/mono/4.5/mcs.exe');
      const gac=path.join(runtime,'lib/mono/gac/Mono.Cecil');
      if (![mono,compiler,gac].every(file=>fs.existsSync(file))) continue;
      try {
        const version=fs.readdirSync(gac).find(v=>v.startsWith('0.11.'));
        if (!version) continue;
        const cecil=path.join(gac,version,'Mono.Cecil.dll');
        await exec('/usr/bin/arch',['-arm64',mono,compiler,'-noconfig','-r:'+cecil,'-out:'+exe,path.join(__dirname,'Inspect.cs')],options);
        fs.copyFileSync(cecil,path.join(dir,'Mono.Cecil.dll'));
        const runner='exec /usr/bin/arch -arm64 '+quote(mono);
        launch(tools.mono,runner+' "$@"');
        launch(tools.inspect,runner+' '+quote(exe)+' "$@"');
        return {dir,mono:tools.mono,inspect:tools.inspect,cleanup,runtime};
      } catch (error) { tools.error=error.message; }
    }
    const failure="echo 'MinionHub: ARM64 Mono and Mono.Cecil 0.11 are unavailable. Check the Unity Hub installation.' >&2; exit 1";
    launch(tools.mono,failure);
    launch(tools.inspect,failure);
    return tools;
  } catch (error) { cleanup(); throw error; }
}

let ready;
function agentMono() {
  if (process.platform!=='darwin' || process.arch!=='arm64') return null;
  if (!ready) ready=prepareMono().then(tools=>{
    process.once('exit',tools.cleanup);
    return tools;
  });
  return ready;
}

module.exports={agentMono,prepareMono,assemblyTool,inspectCommand,nativeCommand};
