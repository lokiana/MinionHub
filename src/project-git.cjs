const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const { promisify } = require('node:util');

const { createHash } = require('node:crypto');
const execute = promisify(execFile);
const worktreeQueues = new Map();
const mutations = new Set();

function gitEnv() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT:'0', GIT_OPTIONAL_LOCKS:'0' };
  // Resolve the repository from the bound folder, including when Hub was launched from a Git hook.
  for (const key of Object.keys(env)) {
    if (/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG.*|NAMESPACE)$/i.test(key)) delete env[key];
  }
  return env;
}
async function git(root, args, signal) {
  try {
    const { stdout } = await execute('git', ['--no-pager','-c','color.ui=false','-c','core.quotepath=false',
      '-c','core.fsmonitor=false','-c','core.hooksPath='+ (process.platform==='win32'?'NUL':'/dev/null'), ...args],
    { cwd:root, env:gitEnv(), signal, timeout:args[0]==='worktree' && args[1]==='add' ? 600000 : 30000, maxBuffer:4*1024*1024, windowsHide:true });
    return stdout;
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code==='ENOENT') throw new Error('Для работы с ветками установите Git.');
    throw new Error((error.stderr || error.message).trim().slice(0,2000));
  }
}

function repository(root) {
  if (!root || !fs.existsSync(path.join(root,'.git'))) throw new Error('Выберите корневую папку локального Git-репозитория в настройках проекта.');
}
function checkName(branch) {
  if (typeof branch!=='string' || !branch || branch.length>240 || branch.startsWith('-') || branch==='HEAD' ||
      branch==='@' || /[\s\x00-\x1f\x7f~^:?*\[\\]/u.test(branch) || /\.\.|@\{|\/\/|(?:^|\/)\.|\.lock(?:\/|$)|[./]$/i.test(branch)) {
    throw new Error('Укажите допустимое имя локальной ветки Git.');
  }
  return branch;
}
async function current(root, signal) {
  repository(root);
  return (await git(root,['branch','--show-current'],signal)).trim();
}
async function branches(root, signal) {
  repository(root);
  return (await git(root,['for-each-ref','--format=%(refname:lstrip=2)','refs/heads/'],signal)).trim().split('\n').filter(Boolean);
}
async function changes(root, paths=[], signal) {
  // Disabling rename detection gives each row one literal path (a rename becomes a delete and an add).
  const raw=await git(root,['status','--porcelain=v1','-z','--no-renames','--untracked-files=all','--',...paths],signal);
  return raw.split('\0').filter(Boolean).map(row=>({code:row.slice(0,2),file:row.slice(3)}));
}
async function inspect(root, signal) {
  repository(root);
  const [branch, names, files]=await Promise.all([current(root,signal),branches(root,signal),changes(root,[],signal)]);
  return {branch,branches:names,changes:files};
}
async function mutate(root, callback) {
  repository(root);
  if (mutations.has(root)) throw new Error('В этом проекте уже выполняется операция Git.');
  mutations.add(root);
  try { return await callback(); } finally { mutations.delete(root); }
}
async function checkout(root, name, create, signal, base='') {
  checkName(name);
  return mutate(root,async()=>{
    const active=await current(root,signal);
    if (active===name && !create) return;
    if ((!create || (base && base!==active)) && (await changes(root,[],signal)).length) throw new Error('Сначала сохраните изменения коммитом или отложите их в Git, затем переключите ветку.');
    if (!create && !(await branches(root,signal)).includes(name)) throw new Error('Локальная ветка не найдена: '+name);
    if (base) {
      checkName(base);
      if (!create || !(await branches(root,signal)).includes(base)) throw new Error('Исходная локальная ветка не найдена: '+base);
    }
    await git(root,['switch','--no-guess',...(create?['-c']:[]),name,...(base?['refs/heads/'+base]:[])],signal);
  });
}
function cardDirectory(root, localRoot, officeId, taskId, branch) {
  const identity=JSON.stringify([process.platform==='win32'?root.toLowerCase():root, officeId, taskId, branch]);
  const key=createHash('sha256').update(identity).digest('hex').slice(0,32);
  return path.join(fs.realpathSync.native(localRoot),'worktrees',key);
}
// Keep the binding outside the checkout: the working files and index stay intact while HEAD is detached.
function managedFolder(localRoot,folder) {
  return !path.relative(path.join(fs.realpathSync.native(localRoot),'worktrees'),path.dirname(folder)) && /^[0-9a-f]{32}$/.test(path.basename(folder));
}
function parkedBranch(localRoot,folder) {
  if (!managedFolder(localRoot,folder)) return '';
  try { return fs.readFileSync(folder+'.branch','utf8'); }
  catch (error) { if (error.code==='ENOENT') return ''; throw error; }
}
async function releaseBranch(root,localRoot,folder,branch) {
  if (!managedFolder(localRoot,folder) || !branch) return;
  const trees=await registeredTrees(root);
  if (!trees.some(tree=>!path.relative(tree.folder,folder) && tree.branch===branch)) return;
  await checkTree(root,folder,branch,trees);
  const admin=(await git(folder,['rev-parse','--absolute-git-dir'])).trim();
  if (['locked','index.lock','MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','BISECT_START','rebase-apply','rebase-merge','sequencer'].some(name=>fs.existsSync(path.join(admin,name)))) return;
  // An unborn branch has no commit that HEAD could point at yet.
  if (!(await branches(root)).includes(branch)) return;
  const head=(await git(folder,['rev-parse','HEAD'])).trim();
  fs.writeFileSync(folder+'.branch',branch);
  // Change HEAD only. Even partially staged files, ignored Unity caches and local edits stay untouched.
  await git(folder,['update-ref','--no-deref','HEAD',head,head]);
}
async function releaseIdleWorktrees(root,localRoot) {
  if (!root || !fs.existsSync(path.join(root,'.git'))) return;
  for (const tree of await registeredTrees(root)) {
    if (tree.branch && managedFolder(localRoot,tree.folder)) {
      try { await releaseBranch(root,localRoot,tree.folder,tree.branch); }
      catch (error) { console.warn('Не удалось освободить ветку '+tree.branch+':',error.message); }
    }
  }
}
async function attachBranch(root,localRoot,folder,branch,signal) {
  if (!managedFolder(localRoot,folder) || !branch) return;
  const active=await current(folder,signal);
  if (active===branch) return;
  const trees=await registeredTrees(root,signal);
  await checkTree(root,folder,branch,trees,signal,localRoot);
  const holder=trees.find(tree=>tree.branch===branch);
  if (holder) throw new Error('Ветка '+branch+' открыта в '+holder.folder+'. Переключите эту папку на другую ветку, чтобы продолжить работу с файлами карточки.');
  if (!(await branches(root,signal)).includes(branch)) throw new Error('Локальная ветка больше не существует: '+branch);
  const head=(await git(folder,['rev-parse','HEAD'],signal)).trim();
  const tip=(await git(root,['rev-parse','refs/heads/'+branch],signal)).trim();
  if (head!==tip && (await changes(folder,[],signal)).length) {
    throw new Error('Ветка '+branch+' изменилась, пока в папке карточки оставались незакоммиченные правки. Сверьте изменения в '+folder+'.');
  }
  if (head!==tip && (await git(folder,['merge-base',head,tip],signal)).trim()!==head) {
    throw new Error('История рабочей папки разошлась с веткой '+branch+'. Сверьте коммиты в '+folder+'.');
  }
  await git(folder,['switch','--no-overwrite-ignore','--no-guess',branch],signal);
  fs.rmSync(folder+'.branch',{force:true});
}
async function registeredTrees(root,signal) {
  const list=await git(root,['worktree','list','--porcelain','-z'],signal);
  return list.split('\0\0').filter(Boolean).map(block=>{
    const lines=block.split('\0');
    return {folder:lines[0].slice('worktree '.length),branch:lines.find(s=>s.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length)};
  });
}
async function checkTree(root,folder,branch,trees,signal,localRoot) {
  const record=trees.find(t=>!path.relative(folder,t.folder));
  const matches=record && (record.branch===branch || (!record.branch && localRoot && parkedBranch(localRoot,folder)===branch));
  if (!matches || !fs.existsSync(folder) || path.relative(folder,fs.realpathSync.native(folder)) ||
      !fs.lstatSync(path.join(folder,'.git'),{throwIfNoEntry:false})?.isFile()) {
    throw new Error('Рабочее дерево карточки перемещено, удалено или использует другую ветку. Проверьте git worktree list.');
  }
  const admin=(await git(folder,['rev-parse','--absolute-git-dir'],signal)).trim();
  const common=(await git(root,['rev-parse','--path-format=absolute','--git-common-dir'],signal)).trim();
  if (path.relative(path.join(fs.realpathSync.native(common),'worktrees'),path.dirname(fs.realpathSync.native(admin))) ||
      path.relative(path.join(folder,'.git'),path.resolve(admin,fs.readFileSync(path.join(admin,'gitdir'),'utf8').trim()))) {
    throw new Error('Рабочее дерево принадлежит другому репозиторию.');
  }
  return folder;
}
async function branchFolder(root,branch,signal,trees) {
  checkName(branch);
  const registered=(trees || await registeredTrees(root,signal)).find(tree=>tree.branch===branch);
  if (!registered) throw new Error('Ветка '+branch+' больше не открыта в рабочей папке.');
  const folder=fs.realpathSync.native(registered.folder);
  const common=async dir=>fs.realpathSync.native((await git(dir,['rev-parse','--path-format=absolute','--git-common-dir'],signal)).trim());
  if (path.relative(folder,(await git(folder,['rev-parse','--show-toplevel'],signal)).trim()) ||
      path.relative(await common(root),await common(folder)) || await current(folder,signal)!==branch) {
    throw new Error('Рабочая папка выбранной ветки изменилась.');
  }
  return folder;
}
async function cardWorktree({root,localRoot,officeId,taskId,name,create,base,existing,useBranch=!!name && !existing,managedId,parkNew=false,transferDelivery,signal}) {
  repository(root);
  const automatic='task/'+taskId;
  checkName(name || automatic);
  if (base) checkName(base);
  const common=fs.realpathSync.native((await git(root,['rev-parse','--path-format=absolute','--git-common-dir'],signal)).trim());
  // Only worktree registration is serialized. Agents run concurrently once Git has reserved their branches.
  const provision=async()=>{
    signal?.throwIfAborted();
    const branch=name || automatic;
    const directory=b=>cardDirectory(root,localRoot,officeId,taskId,b);
    const parent=path.dirname(directory(branch));
    const relative=path.relative(root,parent);
    if (!relative || (!path.isAbsolute(relative) && relative!=='..' && !relative.startsWith('..'+path.sep))) {
      throw new Error('Выберите папку репозитория вне родительской папки данных Minion Hub.');
    }
    fs.mkdirSync(parent,{recursive:true});
    if (path.relative(parent,fs.realpathSync.native(parent))) throw new Error('Недопустимая папка рабочих деревьев.');
    const trees=await registeredTrees(root,signal);
    // null records an external checkout; older cards have no recorded folder.
    if (existing && useBranch && managedId===null) {
      return {folder:await branchFolder(root,branch,signal,trees),branch};
    }
    const ownedFolder=directory(branch);
    const remembered=existing && managedId && /^[a-f0-9]{32}$/.test(managedId) ? path.join(parent,managedId) : ownedFolder;
    if (existing && (managedId || trees.some(t=>!path.relative(t.folder,remembered)))) {
      const folder=await checkTree(root,remembered,branch,trees,signal,localRoot);
      const holder=trees.find(tree=>tree.branch===branch);
      if (holder && branch!==automatic && !managedFolder(localRoot,holder.folder)) {
        const contains=(await git(folder,['branch','--list',branch,'--contains','HEAD','--format=%(refname)'],signal)).trim();
        if (contains==='refs/heads/'+branch) {
          const destination=await branchFolder(root,branch,signal,trees);
          if (!(await changes(folder,[],signal)).length) return {folder:destination,branch};
          if (transferDelivery) {
            await transferDelivery(folder,destination);
            return {folder:destination,branch};
          }
        }
      }
      return {folder,branch};
    }
    if (useBranch && !create) {
      if (trees.some(t=>t.branch===branch)) return {folder:await branchFolder(root,branch,signal,trees),branch};
      const parked=trees.find(t=>!t.branch && parkedBranch(localRoot,t.folder)===branch);
      if (parked) return {folder:await checkTree(root,parked.folder,branch,trees,signal,localRoot),branch};
      if (existing) throw new Error('Ветка '+branch+' больше не открыта в рабочей папке.');
    }
    const owned=b=>trees.some(t=>!path.relative(directory(b),t.folder)) || fs.existsSync(directory(b));
    const start=base?'refs/heads/'+base:'HEAD';
    const newBranch=create || !name;
    const folder=directory(branch);
    if (!existing && !owned(branch)) {
      if (!newBranch && !(await branches(root,signal)).includes(branch)) throw new Error('Локальная ветка не найдена: '+branch);
      const add=['worktree','add','--no-guess-remote'];
      if (newBranch) {
        const head=trees.find(t=>!path.relative(t.folder,root));
        const unborn=head?.branch && !(await branches(root,signal)).includes(head.branch);
        if (unborn && (!base || base===head.branch)) add.push('--orphan','-b',branch,folder);
        else add.push('--no-track','-b',branch,folder,start);
      } else add.push(folder,branch);
      await git(root,add,signal);
      await checkTree(root,folder,branch,await registeredTrees(root));
      if (parkNew) await releaseBranch(root,localRoot,folder,branch);
      return {folder,branch,base};
    }
    return {folder:await checkTree(root,folder,branch,trees,signal,localRoot),branch,base};
  };
  const pending=(worktreeQueues.get(common) || Promise.resolve()).catch(()=>{}).then(provision);
  worktreeQueues.set(common,pending);
  try { return await pending; } finally { if (worktreeQueues.get(common)===pending) worktreeQueues.delete(common); }
}

async function fileStamp(root,file) {
  const parts=file.split('/');
  if (path.isAbsolute(file) || parts.some(p=>!p || p==='.' || p==='..' || p.toLowerCase()==='.git' || (process.platform==='win32' && /[:\\]/.test(p)))) {
    throw new Error('Недопустимый путь результата Git.');
  }
  let dir=root;
  for (const part of parts.slice(0,-1)) {
    dir=path.join(dir,part);
    if (!fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()) return 'absent';
  }
  const target=path.join(root,...parts);
  const st=fs.lstatSync(target,{throwIfNoEntry:false});
  if (!st) return 'absent';
  if (st.isSymbolicLink()) return 'link:'+createHash('sha256').update(fs.readlinkSync(target,{encoding:'buffer'})).digest('hex');
  if (st.isDirectory() && fs.existsSync(path.join(target,'.git'))) return 'gitlink:'+(await git(target,['rev-parse','HEAD'])).trim();
  if (!st.isFile()) return 'directory';
  const hash=createHash('sha256');
  for await (const chunk of fs.createReadStream(target)) hash.update(chunk);
  return (st.mode & 0o111?'executable:':'file:')+hash.digest('hex');
}
async function workChanges(root,paths=[],signal) {
  const rows=await changes(root,paths,signal);
  if (!rows.length) return rows;
  const branch=await current(root,signal);
  if (!branch || !(await branches(root,signal)).includes(branch)) return rows;
  const raw=await git(root,['diff','--no-ext-diff','--no-renames','--name-only','-z','--ignore-submodules=dirty','HEAD','--',...paths],signal);
  const changed=new Set(raw.split('\0').filter(Boolean));
  return rows.filter(row=>row.code==='??' || changed.has(row.file));
}
async function dirtySnapshot(root,paths,signal) {
  const result=new Map();
  for (const {file} of await workChanges(root,paths,signal)) {
    signal?.throwIfAborted();
    result.set(file,await fileStamp(root,file));
  }
  return result;
}
function deliveryFiles(before,after,previous=[]) {
  const carried=new Map(previous.map(entry=>[entry.file,entry]));
  for (const [file,stamp] of after) {
    if (before.get(file)===stamp) continue;
    const prior=carried.get(file);
    const mixed=before.has(file) && (prior?.mixed || prior?.stamp!==before.get(file));
    carried.set(file,{file,stamp,...(mixed && {mixed:true})});
  }
  return [...carried.values()].filter(entry=>after.has(entry.file));
}
async function matchesCommittedFile(root,tip,{file,stamp},snapshot) {
  if (!tip) return false;
  const row=await git(root,['--literal-pathspecs','ls-tree','-z',tip,'--',file]);
  if (!row) return stamp==='absent';
  const [mode,,oid]=row.slice(0,row.indexOf('\t')).split(' ');
  const [kind,expected]=stamp.split(':');
  if (kind==='gitlink') return mode==='160000' && oid===expected;
  if (mode!==({file:'100644',executable:'100755',link:'120000'})[kind]) return false;
  if (snapshot && kind!=='link') {
    // Hash the archived delivery using the repository's filters and line-ending rules.
    return oid===(await git(root,['hash-object','--path='+file,'--',snapshot])).trim();
  }
  // Generated files and symlinks need not have an archived copy. Hash binary blobs without buffering them.
  const hash=createHash('sha256');
  const child=spawn('git',['cat-file','blob',oid],{cwd:root,env:gitEnv(),windowsHide:true,timeout:30000,stdio:['ignore','pipe','ignore']});
  child.stdout.on('data',chunk=>hash.update(chunk));
  const [code]=await once(child,'close');
  if (code!==0) throw new Error('Не удалось прочитать файл из коммита: '+file);
  return hash.digest('hex')===expected;
}
async function acceptedCommit(root,versionId) {
  // On an unborn branch there is no log yet.
  const refs=await branches(root);
  if (!refs.includes(await current(root))) return '';
  const out=await git(root,['log','-1','--format=%H','--fixed-strings','--grep=MinionHub-Result: '+versionId,'HEAD','--']);
  return out.trim();
}
function message(text) {
  if (typeof text!=='string' || !text.trim() || text.length>4000 || text.includes('\0')) throw new Error('Укажите сообщение коммита до 4000 символов.');
  return text.trim();
}
async function stage(root,file,expected) {
  return mutate(root,async()=>{
    if (await current(root)!==expected) throw new Error('Ветка изменилась. Обновите список изменений.');
    if (!(await changes(root)).some(row=>row.file===file)) throw new Error('Файл больше не входит в список изменений.');
    await git(root,['--literal-pathspecs','add','--',file]);
  });
}
async function commit(root,text,expected,files,signal,validate) {
  const title=message(text);
  return mutate(root,async()=>{
    if (await current(root,signal)!==expected) throw new Error('Ветка изменилась до создания коммита.');
    if (validate) await validate();
    let added=[];
    if (files) {
      if (!files.length) throw new Error('Нет изменений карточки для коммита.');
      const selected=new Set(files);
      added=(await changes(root,[],signal)).filter(row=>row.code==='??' && selected.has(row.file)).map(row=>row.file);
      if (added.length) await git(root,['--literal-pathspecs','add','--intent-to-add','--',...added],signal);
    }
    try {
      await git(root,['--literal-pathspecs','commit','-m',title,...(files?['--only','--',...files]:[])],signal);
    } catch (error) {
      // Only remove intent-to-add entries we created and that are still unstaged additions.
      if (added.length) {
        const pending=(await changes(root)).filter(row=>row.code===' A' && added.includes(row.file)).map(row=>row.file);
        if (pending.length) await git(root,['--literal-pathspecs','rm','--quiet','--cached','--',...pending]);
      }
      throw error;
    }
    return (await git(root,['rev-parse','--short','HEAD'],signal)).trim();
  });
}
async function read(root,op,paths=[],signal) {
  repository(root);
  if (op==='status') {
    const rows=await changes(root,paths,signal);
    return JSON.stringify({branch:await current(root,signal),changes:rows.slice(0,200),total:rows.length});
  }
  if (op==='branches') return (await branches(root,signal)).join('\n').slice(0,32000);
  if (op==='history') return (await git(root,['log','-20','--oneline','--',...paths],signal)).slice(0,32000);
  if (op==='diff' || op==='staged') return (await git(root,['diff','--no-ext-diff','--no-textconv',...(op==='staged'?['--cached']:[]),'--',...paths],signal)).slice(0,32000);
  throw new Error('Неизвестная операция Git.');
}
module.exports={releaseIdleWorktrees,managedFolder,parkedBranch,attachBranch,releaseBranch,matchesCommittedFile,branchFolder,workChanges,fileStamp,dirtySnapshot,deliveryFiles,acceptedCommit,cardDirectory,cardWorktree,repository,checkName,current,branches,changes,inspect,checkout,stage,commit,read,busy:root=>mutations.has(root)};
