const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const { promisify } = require('node:util');

const { createHash } = require('node:crypto');
const execute = promisify(execFile);
const worktreeQueues = new Map();
const mutations = new Set();

function gitEnv() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT:'0', GIT_OPTIONAL_LOCKS:'0', LC_ALL:'C' };
  // Resolve the repository from the bound folder, including when Hub was launched from a Git hook.
  for (const key of Object.keys(env)) {
    if (/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG.*|NAMESPACE)$/i.test(key)) delete env[key];
  }
  return env;
}
async function git(root, args, signal, timeout, indexFile, encoding='utf8') {
  try {
    const { stdout } = await execute('git', ['--no-pager','-c','color.ui=false','-c','core.quotepath=false',
      '-c','core.fsmonitor=false','-c','core.hooksPath='+ (process.platform==='win32'?'NUL':'/dev/null'), ...args],
    { cwd:root, encoding, env:indexFile ? {...gitEnv(),GIT_INDEX_FILE:indexFile} : gitEnv(), signal, timeout:timeout ?? (args[0]==='worktree' && args[1]==='add' ? 600000 : 30000), maxBuffer:4*1024*1024, windowsHide:true });
    return stdout;
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code==='ENOENT') throw new Error('Для работы с ветками установите Git.');
    throw new Error((String(error.stderr || '').trim() || error.message).trim().slice(0,2000),{cause:error});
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
// A separate branch label was the only way older chat drafts could express
// their target. Do not infer a checkout from arbitrary prose or examples.
function draftFields(description,explicit='',instruction='') {
  const labels=[...description.matchAll(/^[ \t]*(?:рабочая[ \t]+)?(?:git[- ]ветка|ветка(?: git)?|(?:git )?branch)[ \t]*[:=—–-][ \t]*[\x60"«]?([\p{L}\p{N}_][\p{L}\p{N}_./-]*?)[\x60"»]?\.?[ \t]*\r?$/gimu)];
  const common=[...instruction.matchAll(/(?:в рамках (?:одной|общей|единой) ветки|в (?:одной|общей|единой) ветке|(?:общая|единая) (?:git[- ])?ветка)\s*(?:[:—–-]\s*)?[\x60"«]?([\p{L}\p{N}_][\p{L}\p{N}_./-]*)(?=[\x60"»,;:!?]|\s*$)/gimu)];
  const label=labels.length===1 ? labels[0] : null;
  const shared=common.length===1 && !/(?:^|\s)не\s/iu.test(instruction) ? common[0][1].replace(/\.$/,'') : '';
  const gitBranch=explicit.trim() || shared || label?.[1];
  if (shared && shared!==gitBranch) throw new Error('В поле «Ветка Git» укажите общую ветку '+shared+'.');
  if (label && gitBranch!==label[1]) throw new Error('Ветка в описании отличается от поля «Ветка Git».');
  if (!gitBranch) return {description,gitBranch:''};
  checkName(gitBranch);
  if (label?.[1]===gitBranch) {
    const start=label.index, end=start+label[0].length;
    const text=description.slice(0,start)+description.slice(end).replace(/^\n/,'');
    if (text.trim()) description=text.trim();
  }
  return {description,gitBranch};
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
async function checkout(root, name, create, signal, base='', {allowUntracked=false}={}) {
  checkName(name);
  return mutate(root,async()=>{
    const active=await current(root,signal);
    if (active===name && !create) return;
    if ((!create || (base && base!==active)) && (await changes(root,[],signal)).some(row=>!allowUntracked || row.code!=='??')) throw new Error('Сначала сохраните изменения коммитом или отложите их в Git, затем переключите ветку.');
    if (!create && !(await branches(root,signal)).includes(name)) throw new Error('Локальная ветка не найдена: '+name);
    if (base) {
      checkName(base);
      if (!create || !(await branches(root,signal)).includes(base)) throw new Error('Исходная локальная ветка не найдена: '+base);
    }
    await git(root,['switch','--no-guess','--no-overwrite-ignore',...(create?['--no-track','-c']:[]),name,...(base?['refs/heads/'+base]:[])],signal);
  });
}
function cardDirectory(root, localRoot, officeId, taskId, branch) {
  root=fs.realpathSync.native(root);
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
async function commonDirectory(root,signal) {
  return fs.realpathSync.native((await git(root,['rev-parse','--path-format=absolute','--git-common-dir'],signal)).trim());
}
async function headCommit(root,signal) {
  return (await git(root,['rev-parse','HEAD'],signal)).trim();
}
async function attachBranch(root,localRoot,folder,branch,signal,{allowDetached=false,snapshot=false,reviewed,rework,merge}={}) {
  if (snapshot && await current(folder,signal)===branch) await releaseBranch(root,localRoot,folder,branch);
  const active=await current(folder,signal);
  if (active===branch) return active;
  const trees=await registeredTrees(root,signal);
  await checkTree(root,folder,branch,trees,signal,localRoot);
  const holder=trees.find(tree=>tree.branch===branch);
  if (holder && !allowDetached) {
    throw new Error('Ветка '+branch+' открыта в '+holder.folder+'. Переключите эту папку на другую ветку, чтобы записать коммит результата в выбранную ветку.');
  }
  const tip=await branchTip(root,branch,signal);
  if (!tip) throw new Error('Локальная ветка больше не существует: '+branch);
  const head=await headCommit(folder,signal);
  const common=head===tip ? head : (await git(folder,['merge-base',head,tip],signal).catch(error=>{
    signal?.throwIfAborted();
    return '';
  })).trim();
  const diverged=common!==head && common!==tip;
  if (rework && head!==tip && common!==head && head.startsWith(rework.delivery.gitCommit) &&
      (diverged || await acceptedCommit(folder,rework.versionId,head)===head)) {
    await prepareRevision(folder,branch,tip,rework,signal);
    return '';
  }
  if (diverged && (!reviewed || holder || allowDetached)) {
    throw new Error('История рабочей папки разошлась с веткой '+branch+'. Сверьте коммиты в '+folder+'.');
  }
  const ahead=head!==tip && (common===tip || diverged);
  const detached=snapshot || !!holder;
  if ((detached && head===tip) || (allowDetached && ahead)) return '';
  if (ahead && (await changes(folder,[],signal)).length) {
    throw new Error('В рабочей папке карточки есть отдельные коммиты и незакоммиченные правки. Сохраните правки перед переносом коммитов в '+branch+': '+folder+'.');
  }
  const target=diverged ? await reviewedTarget(folder,tip,reviewed) : head;
  if (diverged) reviewed.validate();
  try {
    await git(folder,['switch','--no-overwrite-ignore',...(detached ? ['--detach',tip] : ['--no-guess',branch])],signal);
  } catch (error) {
    if (head!==tip && /would be overwritten by checkout/i.test(error.message)) {
      const prefix='Ветка '+branch+' обновилась с '+head.slice(0,9)+' до '+tip.slice(0,9)+
        '. Незакоммиченные правки в изолированной папке карточки пересекаются с обновлением ветки. ';
      if (!ahead && common===head && !reviewed && managedFolder(localRoot,folder)) {
        try {
          await require('./worktree-merge.cjs').mergeWorktree({folder,branch,head,tip,signal,
            resolve:merge?.resolve,record:merge?.record,backupRoot:merge?.backupRoot,validate:async()=>{
              await checkTree(root,folder,branch,await registeredTrees(root,signal),signal,localRoot);
              merge?.validate?.();
            }});
          if (!detached) await git(folder,['switch','--no-overwrite-ignore','--no-guess',branch],signal);
        } catch (failure) {
          signal?.throwIfAborted();
          throw Object.assign(Error(prefix+failure.message,{cause:failure}),{cardSync:true});
        }
      } else throw Object.assign(Error(prefix+'Сверьте правки перед повторным запуском.'),{cardSync:true});
    } else throw error;
  }
  if (detached) return '';
  if (ahead) {
    // Keep detached commits reachable even if publishing the fast-forward fails.
    try {
      if (diverged) reviewed.validate();
      await git(folder,['merge','--ff-only','--no-autostash','--no-overwrite-ignore',target],signal);
    }
    catch (error) {
      await git(folder,['switch','--detach','--no-overwrite-ignore',head]);
      throw error;
    }
  }
  fs.rmSync(folder+'.branch',{force:true});
  return branch;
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
// Never accept a checkout path from the model or use a remembered folder belonging to another card.
async function discardCardWorktree({root,localRoot,officeId,taskId,branch,managedId,signal,validate}) {
  const folder=cardDirectory(root,localRoot,officeId,taskId,checkName(branch));
  if (path.basename(folder)!==managedId || !managedFolder(localRoot,folder) || !path.relative(root,folder)) {
    throw new Error('Рабочая папка не принадлежит этой карточке.');
  }
  const trees=await registeredTrees(root,signal);
  await checkTree(root,folder,branch,trees,signal,localRoot);
  const admin=(await git(folder,['rev-parse','--absolute-git-dir'],signal)).trim();
  if (['locked','index.lock','HEAD.lock','MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','BISECT_START','rebase-apply','rebase-merge','sequencer'].some(name=>fs.existsSync(path.join(admin,name)))) {
    throw new Error('Рабочая папка занята операцией Git.');
  }
  const head=await headCommit(folder,signal);
  if (!(await git(root,['branch','--contains',head,'--format=%(refname)'],signal)).trim()) {
    throw new Error('В рабочей папке есть коммиты вне локальных веток. Очистка отменена.');
  }
  validate();
  // Once removal begins, finish housekeeping even if the chat is closed.
  await git(root,['worktree','remove','--force','--',folder],undefined,600000);
  fs.rmSync(folder+'.branch',{force:true});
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
// Scheduling must claim a branch synchronously, before the next card is considered.
// Linked checkouts have different .git files but share one common directory.
function repositoryKey(root) {
  let dir=path.join(root,'.git');
  if (fs.statSync(dir).isFile()) {
    const link=fs.readFileSync(dir,'utf8').trim().match(/^gitdir: (.+)$/);
    if (!link) throw Error('Некорректная привязка рабочей папки Git.');
    dir=path.resolve(root,link[1]);
  }
  const pointer=path.join(dir,'commondir');
  if (fs.existsSync(pointer)) dir=path.resolve(dir,fs.readFileSync(pointer,'utf8').trim());
  const common=fs.realpathSync.native(dir);
  return process.platform==='win32'?common.toLowerCase():common;
}

async function provisionOnce(common,provision) {
  const pending=(worktreeQueues.get(common) || Promise.resolve()).catch(()=>{}).then(provision);
  worktreeQueues.set(common,pending);
  try { return await pending; } finally { if (worktreeQueues.get(common)===pending) worktreeQueues.delete(common); }
}

function worktreeParent(root,localRoot) {
  const parent=path.join(fs.realpathSync.native(localRoot),'worktrees');
  const relative=path.relative(root,parent);
  if (!relative || (!path.isAbsolute(relative) && relative!=='..' && !relative.startsWith('..'+path.sep)))
    throw Error('Выберите папку репозитория вне родительской папки данных Minion Hub.');
  fs.mkdirSync(parent,{recursive:true});
  if (path.relative(parent,fs.realpathSync.native(parent))) throw Error('Недопустимая папка рабочих деревьев.');
  return parent;
}

// A named branch has exactly one attached checkout, shared by every office and card.
async function selectedBranch({root,localRoot,name,base,create,createIfMissing,canSwitch=()=>false,existing,signal}) {
  checkName(name);
  if (base) checkName(base);
  const common=await commonDirectory(root,signal);
  return provisionOnce(common,async()=>{
    signal?.throwIfAborted();
    const trees=await registeredTrees(root,signal);
    const holders=trees.filter(t=>t.branch===name);
    if (holders.length>1) throw Error('Ветка '+name+' открыта в нескольких папках. Оставьте одну рабочую папку этой ветки.');
    const exists=holders.length || await branchTip(root,name,signal);
    if (exists && create && !createIfMissing) throw Error('Ветка '+name+' уже существует. Выберите её без создания новой.');
    if (holders.length) {
      const folder=await branchFolder(root,name,signal,trees);
      if (managedFolder(localRoot,folder)) throw Error('Ветка '+name+' занята старым рабочим деревом карточки: '+folder);
      return {folder};
    }
    if (!exists && !create && !createIfMissing)
      throw Error((existing?'Локальная ветка больше не существует: ':'Локальная ветка не найдена: ')+name);
    const unborn=!exists && !(await branches(root,signal)).length;
    if (!exists && createIfMissing && !unborn && canSwitch()) {
      await checkout(root,name,true,signal,base);
      return {folder:await branchFolder(root,name,signal),created:true,switched:true};
    }
    const parent=worktreeParent(root,localRoot);
    const folder=path.join(parent,'branch-'+createHash('sha256').update(JSON.stringify([common,name])).digest('hex').slice(0,32));
    if (fs.existsSync(folder)) throw Error('Проверьте папку ветки '+name+' перед повторным открытием: '+folder);
    const args=['worktree','add','--no-guess-remote'];
    if (exists) args.push(folder,name);
    else if (unborn && !base) args.push('--orphan','-b',name,folder);
    else args.push('--no-track','-b',name,folder,base?'refs/heads/'+base:'HEAD');
    await git(root,args,signal);
    return {folder:await branchFolder(root,name,signal),created:!exists};
  });
}
async function cardWorktree({root,localRoot,officeId,taskId,name,create,createIfMissing=false,base,existing,managedId,parkNew=false,signal}) {
  repository(root);
  if (name && !existing) {
    const tree=await selectedBranch({root,localRoot,name,base,create,createIfMissing,signal});
    return {...tree,branch:name,base};
  }
  const branch=checkName(name || 'task/'+taskId);
  if (base) checkName(base);
  const common=await commonDirectory(root,signal);
  // Only worktree registration is serialized. Agents run concurrently once Git has reserved their branches.
  const provision=async()=>{
    signal?.throwIfAborted();
    const parent=worktreeParent(root,localRoot);
    const trees=await registeredTrees(root,signal);
    const ownedFolder=cardDirectory(root,localRoot,officeId,taskId,branch);
    const remembered=existing && managedId && /^[a-f0-9]{32}$/.test(managedId) ? path.join(parent,managedId) : ownedFolder;
    if (existing || trees.some(t=>!path.relative(t.folder,remembered)) || fs.existsSync(remembered)) {
      return {folder:await checkTree(root,remembered,branch,trees,signal,localRoot),branch,base};
    }
    const start=base?'refs/heads/'+base:'HEAD';
    const folder=ownedFolder;
    const add=['worktree','add','--no-guess-remote'];
    const head=trees.find(t=>!path.relative(t.folder,root));
    const unborn=head?.branch && !(await branches(root,signal)).includes(head.branch);
    if (unborn && (!base || base===head.branch)) add.push('--orphan','-b',branch,folder);
    else add.push('--no-track','-b',branch,folder,start);
    await git(root,add,signal);
    await checkTree(root,folder,branch,await registeredTrees(root),signal,localRoot);
    if (parkNew) await releaseBranch(root,localRoot,folder,branch);
    return {folder,branch,base};
  };
  return provisionOnce(common,provision);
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
  if (branch && !(await branches(root,signal)).includes(branch)) return rows;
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
  return [...carried.values()].filter(entry=>after.get(entry.file)===entry.stamp);
}
async function branchTip(root,branch,signal) {
  return (await git(root,['branch','--list',checkName(branch),'--format=%(objectname)'],signal)).trim();
}
async function reachableCommit(root,hash,tip) {
  if (!tip || !/^[a-f0-9]{4,64}$/i.test(hash || '')) return '';
  const found=(await git(root,['rev-parse','--verify',hash+'^{commit}']).catch(()=>'')).trim();
  if (!found || found===tip) return found;
  const base=(await git(root,['merge-base',found,tip]).catch(()=>'')).trim();
  return base===found ? found : '';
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
async function acceptedCommit(root,versionId,tip) {
  if (!tip) return '';
  const out=await git(root,['log','-1','--format=%H','--fixed-strings','--grep=MinionHub-Result: '+versionId,tip,'--']);
  return out.trim();
}
async function diffFiles(folder,a,b) {
  return (await git(folder,['diff-tree','--no-commit-id','--no-renames','--name-only','-r','-z',a,b])).split('\0').filter(Boolean);
}

// Validate the whole detached commit, including files that the branch already contains.
// Only the accepted input version pinned by this card can authorize a subsequent edit.
async function reviewedChanges(folder,tip,{versionId,delivery,snapshot,inputs=[]}) {
  const head=await headCommit(folder);
  const parent=(await git(folder,['show','-s','--format=%P',head])).trim();
  if (!tip || !/^[a-f0-9]{40,64}$/.test(parent) || !head.startsWith(delivery.gitCommit) ||
      await acceptedCommit(folder,versionId,head)!==head || !(await reachableCommit(folder,parent,tip))) {
    throw new Error('Коммит карточки не продолжает историю выбранной ветки. Сверьте историю.');
  }
  const files=await diffFiles(folder,parent,head);
  const manifest=new Map(delivery.gitFiles.map(entry=>[entry.file,entry]));
  for (const file of files) {
    const entry=manifest.get(file);
    if (!entry) throw new Error('Файл отсутствует в проверенной версии: '+file);
    let source=snapshot?.(entry);
    // Some generated files have no archive. Only use working bytes if the reviewed stamp still matches.
    if (!source && /^(file|executable):/.test(entry.stamp) && await fileStamp(folder,file)===entry.stamp) {
      source=path.join(folder,file);
    }
    if (!await matchesCommittedFile(folder,head,entry,source)) {
      throw new Error('Состав коммита отличается от проверенной версии: '+file);
    }
  }
  if (parent===tip) return {head,parent,files,conflicts:[]};
  const changed=new Set(await diffFiles(folder,parent,tip));
  const different=new Set(await diffFiles(folder,tip,head));
  const pending=files.filter(file=>different.has(file));
  const conflicts=new Set(pending.filter(file=>changed.has(file)));
  for (const input of inputs) {
    if (!conflicts.size) break;
    const receipt=await reachableCommit(folder,input.commit,tip);
    if (!receipt || await acceptedCommit(folder,input.versionId,receipt)!==receipt) continue;
    const later=new Set(await diffFiles(folder,receipt,tip));
    for (const {file} of input.files) if (!later.has(file)) conflicts.delete(file);
  }
  return {head,parent,files:pending.filter(file=>!conflicts.has(file)),conflicts:[...conflicts]};
}

// Overlay only approved paths on the current tip. Git copies the exact modes and blobs
// (including deletions and LFS pointers) without running merge drivers or touching a checkout.
async function combinedTree(folder,tip,{head,files}) {
  const tmp=await fs.promises.mkdtemp(path.join(os.tmpdir(),'minion-review-'));
  const index=args=>git(folder,args,undefined,undefined,path.join(tmp,'index'));
  try {
    await index(['read-tree',tip]);
    if (files.length) await index(['--literal-pathspecs','restore','--staged','--source='+head,'--',...files]);
    const tree=(await index(['write-tree'])).trim();
    const combined=await diffFiles(folder,tip,tree);
    const different=new Set(await diffFiles(folder,tree,head));
    if (combined.length!==files.length || combined.some((file,i)=>file!==files[i] || different.has(file))) {
      throw new Error('Объединение затрагивает файлы вне проверенного результата.');
    }
    return tree;
  } finally { await fs.promises.rm(tmp,{recursive:true,force:true}); }
}

async function reviewedTarget(folder,tip,reviewed) {
  const plan=await reviewedChanges(folder,tip,reviewed);
  if (plan.parent===tip) return plan.head;
  if (plan.conflicts.length) throw new Error('В общей ветке изменён тот же файл: '+plan.conflicts[0]+'. Отправьте карточку на доработку для сверки версий.');
  const tree=await combinedTree(folder,tip,plan);
  return (await git(folder,['commit-tree',tree,'-p',tip,'-p',plan.head,'-m','MinionHub-Result: '+reviewed.versionId])).trim();
}

// Reopen a reviewed delivery as local edits on top of the new base, never on the shared ref.
async function prepareRevision(folder,branch,tip,rework,signal) {
  const plan=await reviewedChanges(folder,tip,rework);
  const tree=await combinedTree(folder,tip,plan);
  const target=(await git(folder,['commit-tree',tree,'-p',tip,'-p',plan.head,'-m','MinionHub revision workspace'],signal)).trim();
  if (await current(folder,signal) || await headCommit(folder,signal)!==plan.head ||
      await branchTip(folder,branch,signal)!==tip || (await changes(folder,[],signal)).length) {
    throw new Error('Рабочая папка или ветка изменилась. Сохраните местные правки до доработки.');
  }
  // Keep the previous committed version reachable even after the checkout reflog expires.
  await git(folder,['update-ref','refs/minionhub/revisions/'+plan.head,plan.head],signal);
  await git(folder,['switch','--detach','--no-overwrite-ignore',target],signal);
  await git(folder,['reset','--mixed','--no-refresh',tip]);
  rework.prepared={previousCommit:plan.head,base:tip,conflicts:plan.conflicts,files:plan.files};
}

// Build a tree from the accepted archive without staging anything in the user's index.
async function commitArtifacts(root,branch,versionId,title,base,artifacts,validate) {
  return mutate(root,async()=>{
    const tip=await branchTip(root,branch);
    if (!tip) throw new Error('Локальная ветка не найдена: '+branch);
    const tmp=await fs.promises.mkdtemp(path.join(os.tmpdir(),'minion-result-'));
    const index=args=>git(root,args,undefined,undefined,path.join(tmp,'index'));
    try {
      await index(['read-tree',tip]);
      const entries=new Map();
      for (const {file,source,mode} of artifacts) {
        const oid=(await git(root,['hash-object','-w','--path='+file,'--',source])).trim();
        entries.set(file,mode+' '+oid);
        await index(['update-index','--add','--cacheinfo',mode,oid,file]);
      }
      const tree=(await index(['write-tree'])).trim();
      const changed=await diffFiles(root,tip,tree);
      if (changed.some(file=>!entries.has(file))) throw new Error('Путь результата пересекается с другим файлом проекта.');
      const rows=(await git(root,['--literal-pathspecs','ls-tree','-r','-z',tree,'--',...entries.keys()])).split('\0').filter(Boolean);
      if (rows.length!==entries.size || rows.some(row=>{
        const [info,file]=row.split('\t');
        return entries.get(file)!==info.replace(' blob ',' ');
      })) throw new Error('Состав коммита отличается от принятой версии.');
      if (!changed.length) {
        const prior=await acceptedCommit(root,versionId,tip);
        validate();
        if (await branchTip(root,branch)!==tip) throw new Error('Ветка изменилась. Повторите приёмку.');
        return prior || tip;
      }
      // An old archive without a base may only add files. Never replace a sibling's work.
      if (base!==tip) {
        if (base && !await reachableCommit(root,base,tip)) throw new Error('История ветки изменилась после начала работы над карточкой.');
        const touched=base ? new Set(await diffFiles(root,base,tip)) : new Set((await git(root,
          ['--literal-pathspecs','ls-tree','--name-only','-r','-z',tip,'--',...changed])).split('\0'));
        const conflict=changed.find(file=>touched.has(file));
        if (conflict) throw new Error('В общей ветке изменён тот же файл: '+conflict+'. Сверьте версии перед приёмкой.');
      }
      const target=(await git(root,['commit-tree',tree,'-p',tip,'-m',message(title),'-m','MinionHub-Result: '+versionId])).trim();
      const holder=(await registeredTrees(root)).find(t=>t.branch===branch);
      if (holder) {
        if (path.relative(root,holder.folder)) throw new Error('Ветка открыта в другой рабочей папке: '+holder.folder);
        await advanceCheckout(root,branch,tip,target,validate);
      } else {
        validate();
        await git(root,['update-ref','refs/heads/'+branch,target,tip]);
      }
      if (await branchTip(root,branch)!==target) throw new Error('Git не подтвердил перенос результата в ветку.');
      return target;
    } finally { await fs.promises.rm(tmp,{recursive:true,force:true}); }
  });
}

async function advanceCheckout(root,branch,tip,target,validate) {
  if (await current(root)!==branch || await headCommit(root)!==tip) throw new Error('Открытая ветка изменилась.');
  validate();
  try {
    await git(root,['merge','--ff-only','--no-autostash','--no-overwrite-ignore',target]);
  } catch (error) {
    if (/would be overwritten|would be removed/i.test(error.message)) {
      throw new Error('Переносу мешают локальные изменения. Сохраните их и повторите приёмку. '+error.message);
    }
    throw error;
  }
}

async function publishReviewed(root,folder,branch,reviewed) {
  return mutate(root,async()=>{
    const tip=await branchTip(root,branch);
    const target=await reviewedTarget(folder,tip,reviewed);
    if ((await changes(folder)).length) throw new Error('В рабочем дереве карточки остались незакоммиченные изменения.');
    await advanceCheckout(root,branch,tip,target,reviewed.validate);
    if (await branchTip(root,branch)!==target) throw new Error('Git не подтвердил перенос коммита в ветку.');
    return target;
  });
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
module.exports={repositoryKey,selectedBranch,git,mutate,registeredTrees,draftFields,commonDirectory,headCommit,releaseIdleWorktrees,managedFolder,parkedBranch,attachBranch,releaseBranch,branchFolder,workChanges,fileStamp,dirtySnapshot,deliveryFiles,acceptedCommit,commitArtifacts,publishReviewed,reviewedChanges,branchTip,reachableCommit,matchesCommittedFile,cardDirectory,cardWorktree,discardCardWorktree,repository,checkName,current,branches,changes,inspect,checkout,stage,commit,read,busy:root=>mutations.has(root)};
