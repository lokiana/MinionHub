'use strict';

const {resultVersions}=require('./results.cjs');

const image=file=>/\.(png|jpe?g|webp|gif|bmp|avif|svg|tiff?)$/i.test(file.relativePath || file.name);

// Only the user's own direct selection in this card. Gallery positions are
// one-based and skip documents, exactly like the version viewer.
function fromMessage(task,message,prior) {
  if (message.author!=='Вы' || message.agentId || message.source || !message.text) return;
  let text=message.text.trim().replace(/^@\S+[\s,:]+/u,'').replace(/\s+/gu,' ');
  // Some users number each item separately, e.g. «вариант 02, вариант 04».
  // Only an explicit downstream selection is a pin, not a request to save a file locally.
  const forward=text.match(/^сохрани(?:те)? (?:последние ревизии )?((?:вариант(?:ы)? )?\d+(?:(?:,\s*| и )(?:вариант )?\d+)*) для (?:последующих|следующих|дальнейших) (?:задач|карточек) в качестве референс(?:а|ов)[.!]?$/iu);
  if (forward) text='передай только варианты '+forward[1].replace(/варианты? /giu,'');
  if (!/^(?:я )?(?:принимаю|утверждаю|одобряю|выбираю|используй только|передай только|для (?:дальнейших|следующих) (?:задач|карточек) (?:используй|передай) только)\s/iu.test(text) ||
      /[?]|(?:^|\s)(?:не|кроме|исключая)\s/iu.test(text)) return;
  const list=text.match(/(?:^|\s)(?:вариант(?:ы|а|ов)?|изображени[ея]|референс(?:ы)?)\s*[:№#]?\s*(\d+(?:\s*[-–—]\s*\d+)?(?:(?:\s*[,;]\s*|\s+и\s+)\d+(?:\s*[-–—]\s*\d+)?)*)(?=$|[\s,;.!])/iu);
  const versions=prior || resultVersions(task);
  const number=text.match(/(?:^|\s)верси[юия]\s*[-№#]?\s*(\d+)/iu);
  const version=number ? versions[Number(number[1])-1] : versions.at(-1);
  if (!version?.commentId || !version.files.some(image)) return;
  if (!list) {
    // Exact filenames only. A partial match or duplicate basename cannot choose a file.
    const names=text.match(/[^\s,;«»"'`]+\.(?:png|jpe?g|webp|gif|bmp|avif|svg|tiff?)\b/giu);
    if (!names) return;
    const ids=new Set();
    for (const name of names) {
      const matches=version.files.filter(f=>f.name===name || f.relativePath===name);
      if (matches.length!==1) return {versionId:version.id,fileIds:[]};
      ids.add(matches[0].id);
    }
    return {versionId:version.id,fileIds:[...ids]};
  }
  const pictures=version.files.filter(image);
  const ids=new Set();
  for (const [,start,end] of list[1].matchAll(/(\d+)(?:\s*[-–—]\s*(\d+))?/gu)) {
    const last=Number(end || start);
    if (+start<1 || last<+start || last>pictures.length) return {versionId:version.id,fileIds:[]};
    for (let i=+start;i<=last;i++) ids.add(pictures[i-1].id);
  }
  return {versionId:version.id,fileIds:[...ids]};
}

function apply(task,versionId,fileIds) {
  const version=resultVersions(task).find(v=>v.commentId===versionId);
  if (!version || (fileIds!==null && (!Array.isArray(fileIds) || new Set(fileIds).size!==fileIds.length ||
      fileIds.some(id=>!version.files.some(f=>f.id===id))))) throw Error('Проверьте версию и выбранные файлы результата.');
  // Replace rather than mutate the existing comment so Store can roll back a failed save.
  task.comments=task.comments.map(c=>c.id===versionId?{...c,result:{...c.result,referenceFileIds:fileIds}}:c);
}

function migrate(task) {
  if (!task.comments?.some(c=>c.result && !Object.hasOwn(c.result,'referenceFileIds')) ||
      !task.comments.some(c=>c.author==='Вы' && /вариант|изображени|референс|\.png|\.jpg/iu.test(c.text))) return false;
  const pending=new Map(),versions=resultVersions(task);
  for (let i=0;i<task.comments.length;i++) {
    const c=task.comments[i];
    if (c.author!=='Вы') continue;
    const selection=fromMessage(task,c,versions.filter(v=>task.comments.findIndex(row=>row.id===v.commentId)<i));
    if (selection) pending.set(selection.versionId,selection.fileIds);
  }
  let changed=false;
  for (const [id,ids] of pending) {
    const entry=task.comments.find(c=>c.id===id);
    if (!entry?.result || Object.hasOwn(entry.result,'referenceFileIds')) continue;
    apply(task,id,ids);
    changed=true;
  }
  return changed;
}

function allowed(task,versionId) {
  return task.comments.find(c=>c.id===versionId)?.result?.referenceFileIds;
}

function forTransfer(version,target) {
  const ids=version.referenceFileIds;
  if (ids!=null && (!Array.isArray(ids) || !ids.length || ids.some(id=>!version.files.some(f=>f.id===id))))
    throw Error('Проверьте выбор файлов в разделе «Референсы» исходной карточки.');
  const excluded=target?.excludedReviewFiles?.filter(d=>d.versionId===version.id) || [];
  if (ids==null && !excluded.length) return version;
  const files=version.files.filter(f=>(ids==null || ids.includes(f.id)) && !excluded.some(d=>d.fileId===f.id));
  return {...version,files,body:undefined,summaryOnly:true,limited:true};
}

function permitted(source,target,versionId,fileId) {
  const ids=allowed(source,versionId);
  return (ids==null || (Array.isArray(ids) && ids.includes(fileId))) &&
    !target?.excludedReviewFiles?.some(d=>d.id===source.id && d.versionId===versionId && d.fileId===fileId);
}

module.exports={fromMessage,apply,migrate,allowed,forTransfer,permitted};
