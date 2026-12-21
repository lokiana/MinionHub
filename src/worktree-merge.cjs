'use strict';

const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {randomUUID,createHash}=require('node:crypto');
const {isUtf8}=require('node:buffer');

const marker=/^(?:<{7,}|>{7,}|\|{7,}|={7,}(?: |\r?$))/m;
const digest=data=>createHash('sha256').update(data).digest('hex');
const plain=bytes=>!bytes.includes(0) && isUtf8(bytes) && !marker.test(bytes.toString());
const list=raw=>raw.split('\0').filter(Boolean);

function fragments(text,file,conflicts) {
  const pattern=/^<<<<<<< CARD\r?\n([\s\S]*?)^\|{7} BASE\r?\n([\s\S]*?)^=======\r?\n([\s\S]*?)^>>>>>>> BRANCH(?:\r?\n|$)/gm;
  const parts=[];
  let start=0;
  for (const match of text.matchAll(pattern)) {
    const [,local,base,branch]=match;
    const end=match.index+match[0].length;
    const id=conflicts.length+1;
    conflicts.push({id,file,local,base,branch,before:text.slice(0,match.index).split('\n').slice(-9).join('\n').slice(-1400),
      after:text.slice(end).split('\n').slice(0,8).join('\n').slice(0,1400)});
    parts.push(text.slice(start,match.index),id);
    start=end;
  }
  if (!parts.length) throw Error('Не удалось выделить конфликт в '+file+'.');
  parts.push(text.slice(start));
  return parts;
}

function applyAnswers(rows,conflicts,answers) {
  const byId=new Map();
  if (!Array.isArray(answers) || answers.length!==conflicts.length) throw Error('Не все конфликты разрешены. Файлы сохранены без изменений.');
  for (const {id,text} of answers) {
    if (!Number.isInteger(id) || id<1 || id>conflicts.length || byId.has(id) ||
        typeof text!=='string' || !text.isWellFormed() || text.includes('\0') || marker.test(text))
      throw Error('Недопустимый ответ для конфликтного фрагмента. Файлы сохранены без изменений.');
    byId.set(id,text);
  }
  for (const row of rows) if (row.parts) {
    row.merged=Buffer.from(row.parts.map((part,i)=>{
      if (typeof part==='string') return part;
      const raw=byId.get(part);
      const text=row.crlf ? raw.replace(/\r?\n/g,'\r\n') : raw;
      return text && !text.endsWith('\n') && i<row.parts.length-1 && row.parts[i+1] ? text+(row.crlf?'\r\n':'\n') : text;
    }).join(''));
    if (!plain(row.merged) || !row.merged.length) throw Error('Проверьте результат слияния '+row.file+'.');
  }
}

// Replace only a file whose content still matches the preflight. Never write
// through a symlink or an existing hard link into another checkout.
function replace(folder,row,expected,bytes) {
  const file=path.join(folder,row.file);
  const check=()=>{
    if (!fs.lstatSync(file).isFile() || path.relative(file,fs.realpathSync.native(file)) ||
        !fs.readFileSync(file).equals(expected)) throw Error('Файл изменился во время слияния: '+row.file);
  };
  if (expected===null) {
    if (path.relative(path.dirname(file),fs.realpathSync.native(path.dirname(file)))) throw Error('Изменилась папка файла '+row.file);
    fs.writeFileSync(file,bytes,{flag:'wx',mode:row.mode});
    return;
  }
  check();
  if (bytes===null) return fs.unlinkSync(file);
  const tmp=path.join(path.dirname(file),'.minion-merge-'+randomUUID());
  try {
    fs.writeFileSync(tmp,bytes,{flag:'wx',mode:row.mode});
    fs.chmodSync(tmp,row.mode);
    check();
    fs.renameSync(tmp,file);
  } finally { fs.rmSync(tmp,{force:true}); }
}

async function mergeWorktree({folder,branch,head,tip,signal,validate,resolve,record,backupRoot}) {
  const Git=require('./project-git.cjs');
  const read=args=>Git.git(folder,args,signal);
  const admin=(await read(['rev-parse','--absolute-git-dir'])).trim();
  const changed=async(...refs)=>list(await read(['diff','--no-ext-diff','--no-renames','--name-only','-z',...refs,'--']));
  const incoming=new Set(await changed(head,tip));
  const staged=await changed('--cached',head);
  const blocked=staged.find(f=>incoming.has(f));
  if (blocked) throw Error('В индексе есть пересекающиеся изменения. Сверьте подготовленные правки в '+blocked+'.');
  const files=(await changed(head)).filter(file=>incoming.has(file));
  if (!files.length) throw Error('Проверьте неотслеживаемые файлы и пути, которые занимает новая версия ветки.');
  const tmp=fs.mkdtempSync(path.join(backupRoot || os.tmpdir(),'minion-merge-'));
  const rows=[],conflicts=[];
  let keep=false;
  try {
    const blob=async(ref,file)=>{
      const entry=await read(['--literal-pathspecs','ls-tree','-z',ref,'--',file]);
      const match=/^(100644|100755) blob ([a-f0-9]+)\t/.exec(entry);
      if (!match || entry.slice(match[0].length)!==file+'\0') throw Error('Нужно вручную сверить тип, удаление или переименование файла '+file+'.');
      return {mode:match[1],data:await Git.git(folder,['cat-file','--filters','--path='+file,match[2]],signal,undefined,undefined,'buffer')};
    };
    let size=0;
    for (const file of files) {
      const stamp=await Git.fileStamp(folder,file);
      if (!/^(file|executable):/.test(stamp)) throw Error('Нужно вручную сверить удаление или тип файла '+file+'.');
      const target=path.join(folder,file);
      const stat=fs.lstatSync(target);
      if (stat.size>4*1024*1024) throw Error('Слишком большой файл для автоматического слияния: '+file);
      const local=fs.readFileSync(target);
      // Request checkout bytes (including core.autocrlf), never an external merge driver.
      const attrs=await read(['check-attr','-z','merge','filter','working-tree-encoding','ident','--',file]);
      const attr=list(attrs).filter((_,i)=>i%3===2);
      if (!['unspecified','text','set'].includes(attr[0]) || attr.slice(1).some(a=>!['unspecified','unset'].includes(a)))
        throw Error('Нужно вручную сверить фильтры Git для '+file+'.');
      const [old,next]=await Promise.all([blob(head,file),blob(tip,file)]);
      if (old.mode!==next.mode || (process.platform!=='win32' && (old.mode==='100755')!==!!(stat.mode&0o111)))
        throw Error('Нужно вручную сверить режим файла '+file+'.');
      size+=old.data.length+local.length+next.data.length;
      if (size>96*1024*1024) throw Error('Слишком много данных для автоматического слияния. Сверьте изменения вручную.');
      const row={file,local,stamp,mode:stat.mode&0o777,base:old.data,incoming:next.data};
      rows.push(row);
      if (local.equals(next.data) || local.equals(old.data)) { row.merged=next.data; continue; }
      if (![local,old.data,next.data].every(plain)) throw Error('Двоичный файл или маркеры конфликта в '+file+'. Нужна ручная сверка.');
      const paths=[local,old.data,next.data].map((data,i)=>{
        const name=path.join(tmp,'side-'+i);
        fs.writeFileSync(name,data);
        return name;
      });
      try {
        await read(['merge-file','--diff3','-L','CARD','-L','BASE','-L','BRANCH',...paths]);
        row.merged=fs.readFileSync(paths[0]);
      } catch (error) {
        const code=error.cause?.code;
        if (!(code>0 && code<=127)) throw error;
        row.crlf=local.includes('\r\n') && !/(?<!\r)\n/.test(local.toString());
        const count=conflicts.length;
        row.parts=fragments(fs.readFileSync(paths[0],'utf8'),file,conflicts);
        if (Math.min(127,conflicts.length-count)!==code) throw Error('Не удалось сопоставить все конфликты в '+file+'.');
      }
    }
    if (conflicts.length) {
      if (!resolve) throw Error('Конфликт в '+[...new Set(conflicts.map(c=>c.file))].slice(0,4).join(', ')+
        '. Напишите в обсуждении «@Админ, разреши конфликты с веткой».');
      if (JSON.stringify(conflicts).length>120000) throw Error('Слишком много конфликтных строк для одного запроса. Нужна ручная сверка.');
      applyAnswers(rows,conflicts,await resolve(conflicts));
    }
    // No edits while awaiting the model. Recheck all inputs and ownership.
    await validate();
    const index=await changed('--cached',head);
    const overlap=(await changed(head)).filter(file=>incoming.has(file));
    if (index.some(f=>incoming.has(f)) || JSON.stringify(files)!==JSON.stringify(overlap) ||
        await Git.current(folder,signal) || await Git.headCommit(folder,signal)!==head ||
        await Git.branchTip(folder,branch,signal)!==tip ||
        ['locked','index.lock','HEAD.lock','MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-apply','rebase-merge','sequencer','BISECT_START']
          .some(name=>fs.existsSync(path.join(admin,name)))) throw Error('Состояние Git изменилось. Повторите слияние.');
    for (const [i,row] of rows.entries()) {
      if (await Git.fileStamp(folder,row.file)!==row.stamp) throw Error('Изменился файл '+row.file+'. Повторите слияние.');
      fs.writeFileSync(path.join(tmp,'original-'+i),row.local);
    }
    for (let i=0;i<3;i++) fs.rmSync(path.join(tmp,'side-'+i),{force:true});
    fs.writeFileSync(path.join(tmp,'manifest.json'),JSON.stringify({head,tip,files,modes:rows.map(r=>r.mode)}));
    await validate();
    signal?.throwIfAborted();
    // Do not interrupt a switch halfway through. Let Git protect unrelated
    // staged, unstaged, ignored and untracked paths, even on rollback.
    const prepared=[],written=[];
    let switched=false;
    try {
      for (const row of rows) {
        replace(folder,row,row.local,null);
        prepared.push(row);
      }
      // A changed line-ending policy can leave an obsolete size in the index.
      // Refresh checkout stats for these verified, unstaged paths only.
      await Git.git(folder,['checkout-index','-u','--',...files]);
      await Git.git(folder,['switch','--no-overwrite-ignore','--detach',tip]);
      switched=true;
      for (const row of rows) {
        if (row.incoming.equals(row.merged)) continue;
        replace(folder,row,row.incoming,row.merged);
        written.push(row);
      }
      if (await Git.branchTip(folder,branch)!==tip || await Git.headCommit(folder)!==tip)
        throw Error('Ветка изменилась во время синхронизации.');
      for (const row of rows) {
        if (!fs.readFileSync(path.join(folder,row.file)).equals(row.merged))
          throw Error('Проверьте содержимое после переключения: '+row.file);
      }
      const result={head,tip,conflicts:conflicts.length,files:rows.map(r=>({
        file:r.file,before:r.stamp,after:r.stamp.split(':')[0]+':'+digest(r.merged),clean:r.incoming.equals(r.merged)
      }))};
      if (conflicts.length && backupRoot) result.backup=path.basename(tmp);
      record?.(result);
      keep=!!result.backup;
      return result;
    } catch (error) {
      try {
        if (switched) {
          for (const row of written) replace(folder,row,row.merged,row.incoming);
          await Git.git(folder,['switch','--no-overwrite-ignore','--detach',head]);
        }
        for (const row of prepared) {
          const present=fs.lstatSync(path.join(folder,row.file),{throwIfNoEntry:false});
          replace(folder,row,present ? row.base : null,row.local);
        }
      } catch (rollback) {
        keep=true;
        throw Error('Сверьте рабочую папку. Исходные версии сохранены в '+tmp+'. '+rollback.message,{cause:error});
      }
      throw error;
    }
  } finally {
    if (!keep) fs.rmSync(tmp,{recursive:true,force:true});
  }
}

module.exports={mergeWorktree};
