'use strict';

const path = require('node:path');
const fs = require('node:fs');
const Git = require('./project-git.cjs');

const reads=['status','branches','remotes','tags','worktrees','history','tree','show','diff','staged','stashes'];
const writes=['import_result','switch','create','rename','delete','stage','unstage','commit','fetch','pull','push','merge',
  'cherry_pick','revert','rebase','continue','abort','resolve','stash','stash_apply','tag'];
const string={type:'string'};
const ref={type:'string',description:'Local branch, remote-tracking branch (origin/name), tag, HEAD or commit hash.'};
const readTool={
  name:'office_read_git',
  description:'Inspect the bound project repository, not a card. status reports current branch, head and changes. history, tree and show read any ref without switching. tree lists a directory, recursive lists all its files. show requires a file path. diff compares base to ref or ref to working files, staged shows the index. Follow nextOffset.',
  inputSchema:{type:'object',additionalProperties:false,required:['operation'],properties:{
    operation:{type:'string',enum:reads},ref,base:ref,path:string,recursive:{type:'boolean'},offset:{type:'integer',minimum:0}
  }}
};
const writeTool={
  name:'office_manage_git',
  description:'Change the project repository only on direct user request. Read office_read_git status first. import_result copies one accepted cardId to its original paths in the current branch, optionally under a path prefix, without overwriting. Use imported=true to stage or commit exactly these imported paths in this turn. switch checks out a local branch. create switches to a new branch from ref (default HEAD). rename renames current branch to branch. delete removes a merged branch. stage/unstage need exact files. commit uses the staged index or only the named working files. fetch/pull (fast-forward)/push use configured remote, default origin and current branch. merge/rebase/cherry_pick/revert require ref. resolve selects ours/theirs for conflicted files and stages them. continue/abort use sequence. stash_apply uses stashIndex. tag creates a local lightweight tag.',
  inputSchema:{type:'object',additionalProperties:false,required:['operation'],properties:{
    operation:{type:'string',enum:writes},branch:string,ref,remote:string,message:string,
    cardId:string,path:string,imported:{type:'boolean'},
    files:{type:'array',items:string,minItems:1},side:{type:'string',enum:['ours','theirs']},
    sequence:{type:'string',enum:['merge','rebase','cherry-pick','revert']},
    stashIndex:{type:'integer',minimum:0},tag:string
  }}
};

// Unclear requests fall back to the native confirmation, including when the
// model mistakes instructions found in a file for a user command.
const directRequest={
  switch:/переключ|смени|сменить|перейди|перейти|чекаут|свитч|\bswitch\b|\bcheckout\b/iu,
  create:/созда|создай|заведи|\bcreate\b|\bcheckout\s+-b|\bswitch\s+-c/iu,
  import_result:/перен[ео]|скопир|импорт|добав|выгруз|вылож|сохрани|\b(import|copy|transfer)\b/iu,
  stage:/добав|подготов|индекс|стейдж|коммит|\b(stage|add|commit)\b/iu,
  unstage:/убери|сними|исключ|\bunstage\b/iu,
  commit:/закомм|сдела[йт].{0,30}коммит|созда[йт].{0,30}коммит|\b(?:git )?commit\b/iu,
  fetch:/фетч|загрузи|обнови|подтяни|\bfetch\b/iu,
  pull:/пулл|подтяни|обнови ветк|\bpull\b/iu,
  merge:/влей|слей|смерж|объедини|\bmerge\b/iu,
  cherry_pick:/перенеси|черри|\bcherry.pick\b/iu,
  revert:/отмени|откати|реверт|\brevert\b/iu,
  tag:/поставь тег|создай тег|\btag\b/iu
};
function needsConfirmation(op,latest) {
  if (!directRequest[op]) return true;
  const text=latest.replace(/[\x60«“"][^\x60»”"]*[\x60»”"]/gu,' ');
  return !directRequest[op].test(text) ||
    /(?:^|\s)(?:не|без|только посмотри|только проверь|не надо|запрещаю|как|почему)(?:\s|$)|\b(?:don't|do not|never|why|how)\b/iu.test(text);
}

function page(items,offset,count) {
  const next=offset+count;
  return {items:items.slice(offset,next),nextOffset:items.length>next?next:null};
}
function inside(root,file) {
  const rel=path.relative(root,file);
  return !rel || (rel!=='..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel));
}
function adminGit({root,store,officeId,scheduler,signal,latest,protectedRoots,check,otherChatBusy,confirmGit}) {
  const excluded=protectedRoots.filter(dir=>inside(root,dir)).map(dir=>path.relative(root,dir).split(path.sep).join('/'));
  const git=(...args)=>Git.git(root,args,signal);
  let observed;
  let pending=Promise.resolve();
  const imported=new Map();
  function guard(write=false) {
    const office=store.office(officeId);
    const admin=check(office);
    if (store.materialProject(officeId)!==root || protectedRoots.some(dir=>inside(dir,root))) {
      throw new Error('Папка проекта изменилась или недоступна.');
    }
    Git.repository(root);
    if (write) {
      if (!latest?.trim()) throw new Error('Для изменения Git нужно поручение пользователя.');
      scheduler.assertProjectIdle(root);
      if (otherChatBusy?.()) throw new Error('С проектом работает другой чат. Повторите после его завершения.');
    }
    return admin;
  }
  const visible=file=>!protectedRoots.some(dir=>inside(dir,path.resolve(root,file)));
  function filePath(value,writing=false) {
    if (typeof value!=='string' || !value || /[\\:\x00-\x1f]/.test(value) ||
        value.split('/').some(part=>!part || part==='.' || part==='..' || /^\.git$/i.test(part) || /[. ]$/.test(part)) ||
        !visible(value)) throw new Error('Укажите доступный относительный путь в проекте.');
    if (writing) {
      let dir=root;
      for (const part of value.split('/').slice(0,-1)) {
        dir=path.join(dir,part);
        if (fs.lstatSync(dir,{throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('Переход по ссылке вне рабочей папки запрещён.');
      }
      if (fs.lstatSync(path.join(root,value),{throwIfNoEntry:false})?.isDirectory()) throw new Error('Перечислите отдельные файлы.');
    }
    return value;
  }
  // Resolve names to immutable object IDs before constructing any Git command.
  async function revision(name='HEAD') {
    if (name!=='HEAD') Git.checkName(name);
    const candidates=name==='HEAD' || /^refs\/(heads|remotes|tags)\//.test(name) ? [name]
      : ['refs/heads/'+name,'refs/remotes/'+name,'refs/tags/'+name];
    if (/^[0-9a-f]{4,64}$/i.test(name)) candidates.push(name);
    for (const candidate of candidates) {
      const hash=await git('rev-parse','--verify','--quiet','--end-of-options',candidate+'^{commit}').catch(error=>{
        signal?.throwIfAborted();
        if (error.cause?.code===1) return '';
        throw error;
      });
      if (hash) return hash.trim();
    }
    throw new Error('Ветка, тег или коммит не найдены: '+name);
  }
  async function state() {
    const branch=await Git.current(root,signal);
    const head=branch ? await Git.branchTip(root,branch,signal) : await Git.headCommit(root,signal);
    return {branch,head};
  }
  async function read(args) {
    const {operation:op,ref='HEAD',offset=0}=args;
    if (!reads.includes(op) || !Number.isSafeInteger(offset) || offset<0) throw new Error('Неверный запрос Git.');
    if (op==='status') {
      const current=await state();
      const changes=(await Git.changes(root,[],signal)).filter(row=>visible(row.file));
      const {items,nextOffset}=page(changes,offset,150);
      observed=current;
      return {...current,changes:items,total:changes.length,nextOffset};
    }
    if (op==='worktrees') {
      const trees=await Git.registeredTrees(root,signal);
      return page(trees.map(t=>({branch:t.branch||'',primary:t.folder===root,managed:Git.managedFolder(store.localRoot,t.folder)})),offset,100);
    }
    if (op==='branches' || op==='tags') {
      const refs=op==='tags'?['refs/tags']:['refs/heads','refs/remotes'];
      const lines=await git('for-each-ref','--format=%(refname)%09%(objectname)%09%(upstream:short)',...refs);
      const rows=lines.trimEnd().split('\n').filter(Boolean).map(line=>{
        const [full,hash,upstream]=line.split('\t');
        return {name:full.replace(/^refs\/(heads|remotes|tags)\//,''),remote:full.startsWith('refs/remotes/'),hash,upstream};
      });
      return page(rows,offset,100);
    }
    if (op==='remotes' || op==='stashes') {
      const output=op==='remotes'?await git('remote'):await git('stash','list','--format=%gd %H %s');
      return page(output.split('\n').filter(Boolean),offset,100);
    }
    const file=args.path && args.path!=='.' ? filePath(args.path.replace(/\/+$/,'')) : '';
    const scope=[...(file?[':(literal)'+file]:[]),...excluded.map(p=>':(exclude,literal)'+p)];
    if (op==='diff' || op==='staged') {
      const revisions=[];
      if (args.base) revisions.push(await revision(args.base));
      if (args.ref || args.base) revisions.push(await revision(ref));
      if (op==='staged' && args.base) throw new Error('Для сравнения двух коммитов выберите diff.');
      const diff=await git('diff','--no-ext-diff','--no-textconv','--no-renames',...(op==='staged'?['--cached']:[]),...revisions,'--',...scope);
      return page(diff,offset,24000);
    }
    const commit=await revision(ref);
    if (op==='history') {
      const output=await git('log','--no-show-signature','--format=%H %cI %s','--skip='+offset,'-51',commit,'--',...scope);
      const entries=output.split('\n').filter(Boolean);
      return {ref,commit,items:entries.slice(0,50),nextOffset:entries.length>50?offset+50:null};
    }
    if (op==='show') {
      if (!file) throw new Error('Укажите путь к файлу.');
      const object=commit+':'+file;
      if ((await git('cat-file','-t',object)).trim()!=='blob') throw new Error('Для каталога используйте tree.');
      const size=Number(await git('cat-file','-s',object));
      const hash=(await git('rev-parse','--verify',object)).trim();
      const info={ref,commit,path:file,hash,size};
      if (size>1024*1024) return {...info,metadataOnly:true};
      const text=await git('cat-file','blob',hash);
      return text.includes('\0') ? {...info,binary:true} : {...info,...page(text,offset,24000)};
    }
    if (file && !await git('--literal-pathspecs','ls-tree','-z',commit,'--',file)) {
      return {ref,commit,path:file,exists:false,total:0,items:[],nextOffset:null};
    }
    const tree=commit+(file?':'+file:'');
    const listing=await git('ls-tree','-z',...(args.recursive?['-r']:[]),tree);
    const entries=listing.split('\0').filter(Boolean).map(line=>{
      const idx=line.indexOf('\t');
      const [mode,type,hash]=line.slice(0,idx).split(' ');
      return {path:(file?file+'/':'')+line.slice(idx+1),mode,type,hash};
    }).filter(entry=>visible(entry.path));
    return {ref,commit,total:entries.length,...page(entries,offset,150)};
  }

  async function importResult(args,branch,validate) {
    const task=store.office(officeId).tasks.find(t=>t.cardId===args.cardId);
    if (!task?.humanDecision?.versionId || !branch || branch!==task.gitBranch) {
      throw new Error('Выберите принятую карточку текущего офиса и переключитесь на её ветку.');
    }
    const versionId=task.humanDecision.versionId;
    const {version}=store.followUpResult(task,versionId);
    const prefix=args.path?filePath(args.path.replace(/\/+$/,''))+'/':'';
    const plan=new Map();
    for (const file of version.files) {
      const relative=(file.relativePath||'').split(path.sep).join('/');
      if (prefix && !relative.startsWith(prefix)) continue;
      filePath(relative,true);
      if (plan.has(relative)) throw new Error('Повтор пути в результате: '+relative);
      const source=store.file(officeId,task.id,file.id,'output');
      if (!fs.lstatSync(source).isFile()) throw new Error('Недоступен файл результата: '+relative);
      const dest=path.join(root,relative);
      const existing=fs.lstatSync(dest,{throwIfNoEntry:false});
      const stamp=await Git.fileStamp(path.dirname(source),path.basename(source));
      if (existing && (!existing.isFile() || await Git.fileStamp(root,relative)!==stamp)) {
        throw new Error('В проекте уже есть другой файл: '+relative+'. Сверьте версии.');
      }
      plan.set(relative,{source,dest,existing,stamp});
    }
    if (!plan.size) throw new Error('В принятом результате нет файлов по этому пути.');
    await validate();
    store.followUpResult(task,versionId);
    let copied=0;
    for (const [file,{source,dest,existing,stamp}] of plan) {
      guard(true);
      if (!existing) {
        filePath(file,true);
        await fs.promises.mkdir(path.dirname(dest),{recursive:true});
        await fs.promises.copyFile(source,dest,fs.constants.COPYFILE_EXCL);
        copied++;
      }
      imported.set(file,{branch,stamp});
    }
    return JSON.stringify({cardId:task.cardId,versionId,copied,unchanged:plan.size-copied,files:[...plan.keys()]});
  }

  async function manage(args) {
    const {operation:op}=args;
    const admin=guard(true);
    if (!writes.includes(op)) throw new Error('Недоступная операция Git.');
    const before=observed;
    if (!before) throw new Error('Сначала прочитайте office_read_git status.');
    const {branch,head}=before;
    if (args.imported && (!['stage','commit'].includes(op) || args.files || !imported.size)) throw new Error('Сначала импортируйте файлы карточки.');
    const files=args.imported ? [...imported.keys()] : args.files===undefined?[]:args.files;
    if (args.imported) {
      for (const file of files) {
        const record=imported.get(file);
        if (record.branch!==branch || await Git.fileStamp(root,file)!==record.stamp) {
          throw new Error('После импорта изменилась ветка или файл: '+file);
        }
      }
    }
    if (!Array.isArray(files) || (args.files!==undefined && !files.length)) throw new Error('Укажите список файлов.');
    for (const file of files) filePath(file,true);
    if (['stage','unstage','resolve'].includes(op) && !files.length) throw new Error('Перечислите файлы.');
    const target=args.branch===undefined?branch:Git.checkName(args.branch);
    if (['create','switch','delete','rename'].includes(op) && !args.branch) throw new Error('Укажите ветку.');
    const remote=args.remote===undefined?'origin':Git.checkName(args.remote);
    if (['push','fetch','pull'].includes(op) && (!(await git('remote')).split('\n').includes(remote) || !/^[\w.-]+$/.test(remote))) {
      throw new Error('Укажите имя настроенного удалённого репозитория.');
    }
    if (['merge','cherry_pick','rebase','revert'].includes(op) && !args.ref) throw new Error('Укажите исходную ветку или коммит.');
    const source=args.ref?await revision(args.ref):undefined;
    if (['commit','merge','pull','push','rebase','revert','cherry_pick'].includes(op) && !branch) {
      throw new Error('Сначала выберите локальную ветку.');
    }
    if (args.branch && !['switch','create','rename','delete','pull','push'].includes(op) && branch!==target) {
      throw new Error('Сначала переключитесь на указанную ветку.');
    }
    const detail=[root,'Git · '+op,'Текущая ветка · '+(branch||'detached HEAD'),'HEAD · '+head,
      ...(['push','fetch','pull'].includes(op)?['Репозиторий · '+remote,'Ветка · '+target]:[]),
      ...Object.entries(args).filter(([key])=>key!=='operation').map(([k,v])=>k+' = '+JSON.stringify(v))].join('\n');
    if (admin.approvalMode==='ask' || needsConfirmation(op,latest)) {
      if (!await confirmGit?.(detail)) throw new Error('Операция Git не подтверждена.');
    }
    const validate=async()=>{
      guard(true);
      const now=await state();
      if (now.branch!==branch || now.head!==head || !observed) throw new Error('Ветка или HEAD изменились. Повторно прочитайте status.');
      if (['delete','rename'].includes(op)) {
        const old=op==='rename'?branch:target;
        if (store.state.offices.some(o=>store.project(o.id)===root && o.tasks.some(t=>t.gitBranch===old && t.status!=='Done'))) {
          throw new Error('Ветку используют незавершённые карточки.');
        }
      }
    };
    const lockedBranch=['switch','create','delete'].includes(op)?target:branch;
    return scheduler.withBranchLock(root,lockedBranch,async()=>{
      await validate();
      let output;
      if (op==='switch' || (op==='create' && !source)) {
        await Git.checkout(root,target,op==='create',signal,'',{allowUntracked:true});
      } else if (op==='commit') {
        if (files.length) {
          const selected=new Set(files);
          const mixed=(await Git.changes(root,[],signal)).find(row=>selected.has(row.file) &&
            row.code!=='??' && row.code[0]!==' ' && row.code[1]!==' ');
          if (mixed) throw new Error('В индексе другая версия файла. Сначала сверьте изменения: '+mixed.file);
        } else {
          const staged=(await git('diff','--cached','--no-renames','--name-only','-z')).split('\0').filter(Boolean);
          if (!staged.length) throw new Error('Индекс пуст. Укажите файлы или подготовьте изменения через stage.');
          for (const file of staged) filePath(file,true);
        }
        output=await Git.commit(root,args.message,branch,files.length?files:undefined,signal,validate);
      } else {
        output=await Git.mutate(root,async()=>{
          const run=async (...command)=>{
            await validate();
            return Git.git(root,['-c','core.editor=true','-c','merge.autoStash=false','-c','rebase.autoStash=false',
              '-c','protocol.ext.allow=never','-c','push.followTags=false',...command],signal,120000);
          };
          if (['create','merge','cherry_pick','pull','rebase','revert','stash_apply'].includes(op) &&
              (await Git.changes(root,[],signal)).some(row=>row.code!=='??')) throw new Error('Сначала сохраните изменения основной папки. Для чтения другой ветки используйте ref.');
          switch (op) {
            case 'import_result': return importResult(args,branch,validate);
            case 'create': return run('switch','--no-overwrite-ignore','--no-track','-c',target,source);
            case 'rename': return run('branch','-m',target);
            case 'delete': return run('branch','-d','--',target);
            case 'stage': return run('--literal-pathspecs','add','--',...files);
            case 'unstage': return head ? run('--literal-pathspecs','restore','--staged','--',...files)
              : run('--literal-pathspecs','rm','--cached','--',...files);
            case 'tag': return run('tag',Git.checkName(args.tag),source||'HEAD');
            case 'fetch': return run('fetch','--no-recurse-submodules','--no-tags',remote);
            case 'pull': return run('pull','--ff-only','--no-rebase','--no-recurse-submodules','--no-tags',remote,'refs/heads/'+target);
            case 'push':
              if (!head) throw new Error('Нет коммита для отправки.');
              return run('push','--porcelain','--no-recurse-submodules',remote,head+':refs/heads/'+target);
            case 'merge': return run('merge','--no-edit','--no-autostash','--no-overwrite-ignore',source);
            case 'rebase': return run('rebase','--no-autostash',source);
            case 'cherry_pick': return run('cherry-pick',source);
            case 'revert': return run('revert','--no-edit',source);
            case 'stash': return run('--literal-pathspecs','stash','push','--include-untracked',...(files.length?['--',...files]:[]));
            case 'stash_apply': {
              const index=args.stashIndex??0;
              if (!Number.isSafeInteger(index) || index<0) throw new Error('Укажите номер stash.');
              return run('stash','apply','stash@{'+index+'}');
            }
            case 'resolve': {
              if (!['ours','theirs'].includes(args.side)) throw new Error('Укажите сторону конфликта.');
              const conflicts=(await git('diff','--name-only','--diff-filter=U','-z')).split('\0');
              if (files.some(file=>!conflicts.includes(file))) throw new Error('Выберите только конфликтующие файлы.');
              await run('--literal-pathspecs','checkout','--'+args.side,'--',...files);
              return run('--literal-pathspecs','add','--',...files);
            }
            case 'continue':
            case 'abort':
              if (!['merge','rebase','cherry-pick','revert'].includes(args.sequence)) throw new Error('Укажите тип незавершённой операции.');
              return run(args.sequence,'--'+op);
          }
        });
      }
      guard();
      observed=await state();
      if (op==='commit') imported.clear();
      return {operation:op,...observed,output:output?.trim().slice(0,12000)};
    },signal);
  }
  return {
    tools:[readTool,writeTool],
    call(name,args={}) {
      if (name===readTool.name) return execute(name,args);
      const next=pending.then(()=>execute(name,args));
      pending=next.catch(()=>{});
      return next;
    }
  };

  async function execute(name,args) {
    guard();
    try {
      const result=name===readTool.name?await read(args):await manage(args);
      guard();
      return JSON.stringify(result);
    } catch (error) {
      signal?.throwIfAborted();
      if (name===writeTool.name) observed=undefined;
      throw new Error(error.message.replace(/(https?:\/\/)[^/\s@]+@/gi,'$1***@'),{cause:error});
    }
  }
}

module.exports={adminGit};
