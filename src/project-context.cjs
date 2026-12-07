const fs = require('node:fs');
const path = require('node:path');
const { editorVersion } = require('./unity.cjs');

const guidePath = 'PROJECT_CONTEXT.md';
const skipDirectories = new Set(['node_modules','library','temp','logs','obj','bin','build','dist','target',
  'vendor','plugins','thirdparty','third-party','packagescache','__pycache__','venv','usersettings','coverage']);
const docDirectory = /^(инструкции|docs?|documentation|документация)$/i;
const guideName = /^(?:readme|agents|claude|contributing|architecture|design|overview|guide|getting[-_ ]started|project|описание проекта|архитектура)(?:[._ -]|$)/i;
const kinds = [
  ['Godot', ['project.godot']], ['Unreal Engine', ['.uproject']], ['Node.js', ['package.json']],
  ['Python', ['pyproject.toml','setup.py','requirements.txt']], ['Rust', ['Cargo.toml']],
  ['Go', ['go.mod']], ['.NET', ['.sln','.csproj']], ['Gradle', ['build.gradle','build.gradle.kts']],
  ['Maven', ['pom.xml']], ['Swift', ['Package.swift']], ['CMake', ['CMakeLists.txt']]
];

function entries(dir) {
  try { return fs.readdirSync(dir,{withFileTypes:true}); }
  catch (error) {
    if (['EACCES','EPERM','ENOENT','ENOTDIR'].includes(error.code)) return [];
    throw error;
  }
}

// Read only ordinary files below the bound root, including on a second run after a user edit.
function excerpt(root, relative, limit) {
  const file=path.join(root,relative);
  let fd;
  try {
    if (path.relative(file,fs.realpathSync.native(file))) return '';
    if (!fs.lstatSync(file).isFile()) return '';
    fd=fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    if (!fs.fstatSync(fd).isFile()) return '';
    const buffer=Buffer.alloc(limit*4);
    const count=fs.readSync(fd,buffer,0,buffer.length,0);
    const value=buffer.toString('utf8',0,count);
    return value.includes('\0') ? '' : value.replace(/^\uFEFF/,'').trim().slice(0,limit);
  } catch (error) {
    if (['EACCES','EPERM','ENOENT','ENOTDIR','ELOOP'].includes(error.code)) return '';
    throw error;
  } finally { if (fd!==undefined) fs.closeSync(fd); }
}

function documentation(root, top, excluded) {
  const docs=[];
  const queue=[''];
  for (let i=0; i<queue.length && i<100; i++) {
    const parent=queue[i];
    const children=parent ? entries(path.join(root,parent)) : top;
    const folders=[];
    for (const entry of children) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const rel=parent ? parent+'/'+entry.name : entry.name;
      if (excluded.has(path.join(root,rel)) || rel===guidePath) continue;
      if (entry.isFile() && /\.(md|markdown)$/i.test(entry.name) && !/^SKILL\.md$/i.test(entry.name)) {
        const priority=parent==='Инструкции' ? 0 : !parent && guideName.test(entry.name) ? 1 :
          parent.split('/').some(part=>docDirectory.test(part)) ? 2 : !parent ? 3 : guideName.test(entry.name) ? 4 : 5;
        if (priority<=2 || guideName.test(entry.name)) docs.push({path:rel,priority});
        else if (!parent) {
          const heading=excerpt(root,rel,240).split(/\r?\n/,1)[0];
          if (/^#\s.*(?:проект|архитектур|руководств|project|architecture|overview|guide)/i.test(heading)) docs.push({path:rel,priority});
        }
      } else if (entry.isDirectory() && !skipDirectories.has(entry.name.toLowerCase()) &&
          parent.split('/').length<4 && !fs.existsSync(path.join(root,rel,'.git'))) folders.push(rel);
    }
    folders.sort((a,b)=>Number(docDirectory.test(path.posix.basename(b)))-Number(docDirectory.test(path.posix.basename(a))) || a.localeCompare(b,'ru'));
    queue.push(...folders.slice(0,100));
  }
  docs.sort((a,b)=>a.priority-b.priority || a.path.split('/').length-b.path.split('/').length || a.path.localeCompare(b.path,'ru'));
  const selected=[];
  for (const doc of docs) {
    const text=excerpt(root,doc.path,2800);
    if (text) selected.push({path:doc.path,scope:doc.path.includes('/') && !docDirectory.test(doc.path.split('/')[0]) ? 'component' : 'project',text});
    if (selected.length===6) break;
  }
  return selected;
}

function projectContext(root, excluded, materialNames, saveGuide) {
  const top=entries(root).filter(e=>!excluded.has(path.join(root,e.name)));
  const docs=documentation(root,top,excluded);
  const existing=excerpt(root,guidePath,6000);
  if (existing) return {context:{documents:docs,overview:{path:guidePath,text:existing}}};
  const visible=top.filter(e=>!e.name.startsWith('.') && !materialNames.includes(e.name) && !e.isSymbolicLink());
  const git=top.some(e=>e.name==='.git' && (e.isDirectory() || e.isFile()));
  const nonempty=top.some(e=>!['.DS_Store','desktop.ini','Thumbs.db'].includes(e.name) &&
    (!materialNames.includes(e.name) || (e.isDirectory() && entries(path.join(root,e.name)).length>0)));
  if (!nonempty) return {context:{}};

  const files=visible.filter(e=>e.isFile()).map(e=>e.name);
  const dirs=new Set(visible.filter(e=>e.isDirectory()).map(e=>e.name));
  const version=dirs.has('Assets') && dirs.has('ProjectSettings') ? editorVersion(root) : '';
  const unity=Boolean(version || (dirs.has('Assets') && dirs.has('ProjectSettings')));
  const types=unity ? ['Unity'] : [];
  const markers=[];
  for (const [type,names] of kinds) {
    const found=files.filter(file=>names.some(name=>name.startsWith('.') ? file.endsWith(name) : file===name));
    if (!found.length || (unity && type==='.NET')) continue;
    types.push(type);
    markers.push(...found.slice(0,3));
  }
  const lines=['# Описание проекта','',types.length ? 'Тип проекта — '+types.join(', ')+'.' : 'Тип проекта по файлам в корне не определён.'];
  if (version) lines.push('Версия редактора Unity — '+version+'.');
  if (git) lines.push('В корне есть Git-репозиторий (`.git`).');
  const projectDocs=docs.filter(doc=>doc.scope==='project');
  function addReadingList(heading,documents) {
    if (!documents.length) return;
    lines.push('',heading,'');
    for (const doc of documents) {
      const title=doc.text.split(/\r?\n/).find(s=>/^#\s+/.test(s))?.replace(/^#\s+/,'').slice(0,140);
      lines.push('- `'+doc.path+'`'+(title?' — '+title:''));
    }
  }
  if (projectDocs.length) {
    const intro=projectDocs[0].text.split(/\r?\n\s*\r?\n/).map(s=>s.trim()).find(s=>/^[\p{L}]/u.test(s));
    if (intro) lines.push('','Из `'+projectDocs[0].path+'`','',...intro.slice(0,420).split(/\r?\n/).map(line=>'> '+line));
    addReadingList('## Документация проекта',projectDocs);
  }
  const layout=[];
  if (unity) {
    layout.push('- `Assets/` — игровые ресурсы, сцены и скрипты.','- `ProjectSettings/` — настройки проекта.');
    const assets=path.join(root,'Assets');
    const areas=new Map([['Scripts','скрипты'],['Scenes','сцены'],['Content','игровой контент']]);
    const assetDirs=entries(assets).filter(e=>e.isDirectory() && !excluded.has(path.join(assets,e.name)));
    for (const {name} of assetDirs.sort((a,b)=>a.name.localeCompare(b.name))) {
      if (areas.has(name)) layout.push('- `Assets/'+name+'/` — '+areas.get(name)+'.');
      else if (!skipDirectories.has(name.toLowerCase())) {
        const children=entries(path.join(assets,name)).filter(e=>e.isDirectory() && areas.has(e.name) && !excluded.has(path.join(assets,name,e.name)));
        if (children.length>=2) for (const e of children) layout.push('- `Assets/'+name+'/'+e.name+'/` — '+areas.get(e.name)+'.');
      }
      if (layout.length>=16) break;
    }
    if (version) layout.push('- `ProjectSettings/ProjectVersion.txt` — версия Unity.');
    if (dirs.has('Packages')) {
      layout.push('- `Packages/` — пакеты проекта.');
      if (fs.lstatSync(path.join(root,'Packages','manifest.json'),{throwIfNoEntry:false})?.isFile()) layout.push('- `Packages/manifest.json` — зависимости Unity.');
    }
  } else {
    for (const dir of [...dirs].filter(name=>!skipDirectories.has(name.toLowerCase())).sort().slice(0,12)) layout.push('- `'+dir+'/`');
  }
  if (!layout.length && !markers.length) markers.push(...files.sort().slice(0,10));
  for (const file of markers) layout.push('- `'+file+'`');
  if (layout.length) lines.push('','## Структура','',...layout);
  addReadingList('## Документация отдельных компонентов',docs.filter(doc=>doc.scope==='component'));
  const text=lines.join('\n')+'\n';
  if (!saveGuide) return {context:{documents:docs,overview:{text}}};
  const file=path.join(root,guidePath);
  try { fs.writeFileSync(file,text,{flag:'wx'}); }
  catch (error) {
    if (error.code!=='EEXIST') throw error;
    const current=excerpt(root,guidePath,6000);
    return {context:{documents:docs,...(current && {overview:{path:guidePath,text:current}})}};
  }
  return {created:{file,text},context:{documents:docs,overview:{path:guidePath,text}}};
}

module.exports={projectContext};
