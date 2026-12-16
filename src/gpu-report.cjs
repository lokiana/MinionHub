'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {promisify} = require('node:util');
const execFile = promisify(require('node:child_process').execFile);

const header = 'frame,stamp,gpuMs,mainMs,renderMs,cpuMs,batches,setPass,drawCalls,triangles,vertices,usedBytes,textureBytes,instancedBatches,instancedDraws';
const fields = header.split(',');
const labels = {
  gpuMs:'GPU, мс', mainMs:'Основной поток, мс', renderMs:'Поток рендера, мс', cpuMs:'Кадр CPU, мс',
  batches:'Batches', setPass:'SetPass', drawCalls:'Draw Calls', triangles:'Треугольники', vertices:'Вершины',
  usedBytes:'Занято Unity, МиБ', textureBytes:'Текстуры, МиБ', instancedBatches:'Instanced Batches', instancedDraws:'Instanced Draw Calls'
};
const required = ['gpuMs','mainMs','renderMs','cpuMs','batches','setPass','drawCalls','usedBytes'];
const timing = new Set(['gpuMs','mainMs','renderMs','cpuMs','usedBytes','textureBytes']);

// Keep Unity's 64-bit timestamps as text in CSV. The recorder and the delayed
// timing samples are independent series, not necessarily the same rendered frame.
function summarize(csv, device, options) {
  const [version,api,gpu,width,height,scene,quality,threading] = device.trim().split(/\r?\n/);
  if (version!==options.version || api!=='Metal' || !gpu || !threading || !quality ||
      !/^\d+$/.test(width) || !/^\d+$/.test(height) || !Number(width) || !Number(height) ||
      !scene?.endsWith('.unity') || (options.scene && scene!==options.scene))
    throw new Error('Не подтверждены версия, устройство Metal или сцена профилирования. Активная сцена: '+(scene||'—'));
  const [columns,...lines] = csv.trimEnd().split(/\r?\n/);
  if (columns!==header || lines.length!==options.samples) throw new Error('Неполный файл замеров Unity.');
  let frame=0, stamp=0n;
  const series=Object.fromEntries(Object.keys(labels).map(k=>[k,[]]));
  for (const line of lines) {
    const row=line.split(',');
    if (row.length!==fields.length || !/^\d{1,10}$/.test(row[0]) || Number(row[0])<=frame || !/^\d{1,20}$/.test(row[1]))
      throw new Error('Неверный номер кадра или метка времени Unity.');
    frame=Number(row[0]);
    const current=BigInt(row[1]);
    if (current && current<=stamp) throw new Error('Повторная метка времени Unity.');
    if (current) stamp=current;
    for (let i=2;i<fields.length;i++) {
      const key=fields[i], raw=row[i];
      if (raw==='' || raw==='-1') continue;
      if (!/^\d{1,16}(?:\.\d{1,9})?$/.test(raw) || (!current && key.endsWith('Ms')))
        throw new Error('Недопустимый замер Unity для '+key);
      const value=Number(raw);
      if (value>0 || key.startsWith('instanced')) series[key].push(key.endsWith('Bytes') ? value/1048576 : value);
    }
  }
  const metrics={};
  for (const [key,values] of Object.entries(series)) {
    values.sort((a,b)=>a-b);
    const n=values.length;
    const percentile=p=>n ? values[Math.ceil(p*n)-1] : null;
    metrics[key]={label:labels[key],valid:n,p50:percentile(.5),p95:percentile(.95),max:percentile(1)};
  }
  return {version,api,gpu,width:Number(width),height:Number(height),scene,quality,threading,metrics};
}

function combine(normal, direct, options) {
  const {version,gpu,width,height,scene,quality,threading} = normal;
  if (['version','gpu','width','height','scene','quality'].some(k=>normal[k]!==direct[k]) || direct.threading!=='Direct')
    throw new Error('Режим Direct недоступен или условия проходов различаются. Сравнение остановлено.');
  const metrics=Object.fromEntries(Object.keys(labels).map(k=>[k,(timing.has(k)?normal:direct).metrics[k]]));
  const missing=required.filter(k=>metrics[k].valid<options.samples);
  const warnings=[];
  if (options.resolution && options.resolution!==width+'x'+height) warnings.push('Разрешение окна отличается от заданного '+options.resolution+'.');
  if (missing.length) warnings.push('Недостающие замеры: '+missing.join(', ')+'.');
  if (normal.errors || direct.errors) warnings.push('Ошибки игры при запуске или во время измерений: '+normal.errors+' / '+direct.errors+'. Проверьте запуск сцены.');
  if (normal.transitions || direct.transitions) warnings.push('Во время замера сменилась сцена или разрешение.');
  if (options.capture && !direct.captured) warnings.push('Нет подтверждённой трассы Metal. Проверьте поддержку захвата на Mac.');
  const format=value=>value===null?'—':String(Number(value.toFixed(3)));
  const text=[
    'Unity '+version+' · GPUProfile · Metal · '+gpu+' · '+width+'×'+height+' · '+quality,
    scene+' · Development Player · прогрев '+options.warmup+' · выборка '+options.samples+' на проход',
    warnings.length?'Неполный профиль. '+warnings.join(' '):'Основные показатели собраны.',
    'Время и память — '+threading+'. Счётчики рендера — отдельный запуск Direct.',
    'Показатель · p50 / p95 / максимум · измерений',
    ...Object.values(metrics).map(m=>m.label+' · '+[m.p50,m.p95,m.max].map(format).join(' / ')+' · '+m.valid+'/'+options.samples),
    ...(direct.captured?['Кадр Metal сохранён в Frame.gputrace для Xcode.']:[])
  ].join('\n');
  return {version,api:'Metal',gpu,width,height,scene,quality,threading,warmup:options.warmup,samples:options.samples,
    complete:!warnings.length,missing,warnings,metrics,captured:!!direct.captured,text};
}

function reportRoot(localRoot,officeId,project) {
  const key=createHash('sha256').update(JSON.stringify([officeId,project])).digest('hex');
  return path.join(localRoot,'gpu-profiles',key);
}

// Metal uses relative links to deduplicate buffers. Allow only siblings that
// are actual files. Never follow a link outside the temporary trace package.
async function saveTrace(source,dest,signal) {
  const fsp=fs.promises;
  if (await fsp.realpath(source)!==source) throw new Error('Некорректная папка трассы Metal.');
  const entries=await fsp.readdir(source,{withFileTypes:true});
  const files=new Set(entries.filter(e=>e.isFile()).map(e=>e.name));
  if (entries.length>50000 || !['capture','index','metadata'].every(n=>files.has(n)))
    throw new Error('Не удалось проверить содержимое трассы Metal.');
  let size=0;
  await fsp.mkdir(dest);
  for (const entry of entries) {
    signal?.throwIfAborted();
    const from=path.join(source,entry.name),to=path.join(dest,entry.name);
    if (entry.isSymbolicLink()) {
      const target=await fsp.readlink(from);
      if (!files.has(target)) throw new Error('Внешняя ссылка в трассе Metal.');
      await fsp.symlink(target,to);
    } else {
      const stat=await fsp.lstat(from);
      if (!stat.isFile() || stat.nlink!==1 || (size+=stat.size)>2*1024**3)
        throw new Error('Некорректная трасса Metal или превышен лимит 2 ГиБ.');
      await fsp.copyFile(from,to,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
    }
  }
  const {stdout}=await execFile('/usr/bin/plutil',['-convert','json','-o','-',path.join(dest,'metadata')],
    {signal,timeout:5000,maxBuffer:128*1024});
  if (JSON.parse(stdout)['DYCaptureEngine.captured_frames_count']!==1)
    throw new Error('Metal не подтвердил захват одного кадра.');
}

async function saveProfile(root,normal,direct,options,signal) {
  const fsp=fs.promises;
  await fsp.mkdir(root,{recursive:true,mode:0o700});
  if (await fsp.realpath(root)!==root) throw new Error('Недопустимый путь отчёта Unity.');
  const dir=await fsp.mkdtemp(path.join(root,new Date().toISOString().replace(/[:.]/g,'-')+'-'));
  try {
    const trace=path.join(dir,'Frame.gputrace');
    if (options.capture && direct.trace) {
      try {
        await saveTrace(direct.trace,trace,signal);
        direct.captured=true;
      } catch (error) {
        signal?.throwIfAborted();
        await fsp.rm(trace,{recursive:true,force:true});
        direct.captured=false;
      }
    }
    signal?.throwIfAborted();
    const report=combine(normal,direct,options);
    report.created=new Date().toISOString();
    report.cardId=options.cardId;
    await fsp.writeFile(path.join(dir,'timing.csv'),normal.csv);
    await fsp.writeFile(path.join(dir,'render.csv'),direct.csv);
    await fsp.writeFile(path.join(dir,'summary.txt'),report.text+'\n');
    await fsp.writeFile(path.join(dir,'profile.json'),JSON.stringify(report,null,2));
    return {...report,id:path.basename(dir)};
  } catch (error) {
    await fsp.rm(dir,{recursive:true,force:true});
    throw error;
  }
}

module.exports={header,summarize,combine,saveProfile,reportRoot};
