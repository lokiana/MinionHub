'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {editorVersion}=require('./unity.cjs');
const {runMacUnity}=require('./unity-mac.cjs');
const {reportRoot}=require('./gpu-report.cjs');
const reportId=/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[a-zA-Z0-9]{6}$/;

async function profileInfo(project,root) {
  const version=editorVersion(project);
  if (!version) throw new Error('Для измерений выберите корневую папку Unity-проекта.');
  const scenes=[];
  async function scan(dir) {
    for (const item of await fs.promises.readdir(path.join(project,dir),{withFileTypes:true})) {
      if (item.name.startsWith('.') || item.name.endsWith('~')) continue;
      const name=path.join(dir,item.name);
      if (item.isDirectory()) await scan(name);
      else if (item.isFile() && name.endsWith('.unity')) scenes.push(name);
    }
  }
  await scan('Assets');
  const editors=process.env.MINION_HUB_UNITY_EDITORS || '/Applications/Unity/Hub/Editor';
  const versions=(await fs.promises.readdir(editors).catch(()=>[]))
    .filter(v=>/^\d+\.\d+\.\d+[abfp]\d+(c\d+)?$/.test(v) && fs.existsSync(path.join(editors,v,'Unity.app/Contents/MacOS/Unity')))
    .sort((a,b)=>b.localeCompare(a,'en',{numeric:true}));
  const reports=[];
  for (const id of (await fs.promises.readdir(root).catch(()=>[])).filter(n=>reportId.test(n)).sort().reverse()) {
    if (reports.length===15) break;
    try {
      const file=path.join(root,id,'profile.json');
      if (await fs.promises.realpath(file)!==file || (await fs.promises.stat(file)).size>32768) continue;
      const report=JSON.parse(await fs.promises.readFile(file,'utf8'));
      if (typeof report.text==='string' && report.metrics?.gpuMs) reports.push({...report,id});
    } catch { /* A report may have been moved or may still be saving. */ }
  }
  return {scenes:scenes.sort(),version,versions,reports};
}

function reportFolder(root,id) {
  if (typeof id!=='string' || !reportId.test(id)) throw new Error('Неверный идентификатор профиля.');
  const folder=path.join(root,id);
  if (fs.realpathSync.native(folder)!==folder || !fs.statSync(folder).isDirectory()) throw new Error('Профиль перемещён.');
  return folder;
}

// Manual runs use the same serialized queue and approval boundary as card runs.
class GpuProjects {
  constructor(changed) {
    this.changed=changed;
    this.jobs=new Map();
  }
  start(store,office,args,onApproval) {
    if (this.jobs.has(office.id)) throw new Error('Профилирование уже запущено.');
    const project=store.materialProject(office.id);
    const controller=new AbortController();
    const job={controller,progress:'Ожидает Unity'};
    this.jobs.set(office.id,job);
    this.changed();
    job.promise=runMacUnity({
      project,args:{...args,operation:'GPUProfile'},signal:controller.signal,onApproval,
      excluded:[store.localRoot,store.dataRoot],profileRoot:reportRoot(store.localRoot,office.id,project),
      onStart:progress=>{job.progress=progress;this.changed();}
    }).catch(error=>{
      if (controller.signal.aborted || error.code==='UNITY_DENIED') return;
      throw error;
    }).finally(()=>{this.jobs.delete(office.id);this.changed();});
    return job.promise;
  }
  stop(id) {
    const job=this.jobs.get(id);
    if (job) { job.controller.abort(); return job.promise; }
  }
  stopAll() { return Promise.allSettled([...this.jobs.keys()].map(id=>this.stop(id))); }
}
module.exports={GpuProjects,profileInfo,reportFolder};
