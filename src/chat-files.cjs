const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const identifier = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const textExtension = /\.(txt|md|markdown|csv|tsv|json|xml|yaml|yml|log|rtf)$/i;
const fileLimit = 100 * 1024 * 1024;

function chatDirectory(root, officeId, chatId) {
  if (![officeId,chatId].every(id=>typeof id==='string' && identifier.test(id))) throw new Error('Чат не найден.');
  return path.join(root, 'chat-files', officeId, chatId);
}

async function attachChatFile(root, officeId, chatId, source) {
  if (typeof source!=='string' || !path.isAbsolute(source)) throw new Error('Выберите локальный файл.');
  const stat = await fs.lstat(source);
  if (!stat.isFile() || stat.size > fileLimit) throw new Error('Выберите файл размером до 100 МБ.');
  const id = randomUUID();
  const name = path.basename(source);
  const folder = path.join(chatDirectory(root, officeId, chatId), id);
  await fs.mkdir(folder,{recursive:true});
  await fs.copyFile(source,path.join(folder,name));
  return {id,name,size:stat.size};
}

async function getChatFile(root, officeId, chatId, id) {
  if (typeof id!=='string' || !identifier.test(id)) throw new Error('Вложение не найдено.');
  const folder = path.join(chatDirectory(root, officeId, chatId), id);
  const entries = await fs.readdir(folder,{withFileTypes:true});
  const entry = entries.find(item=>item.isFile());
  if (!entry) throw new Error('Вложение не найдено.');
  return {name:entry.name, filename:path.join(folder,entry.name)};
}

async function chatFileContext(root, officeId, chatId, ids) {
  if (!Array.isArray(ids) || ids.length>10) throw new Error('Можно использовать до 10 вложений.');
  const result = [];
  let remaining = 18000;
  for (const id of new Set(ids)) {
    const { name, filename } = await getChatFile(root, officeId, chatId, id);
    const { size } = await fs.stat(filename);
    if (remaining && size <= 256*1024 && textExtension.test(name)) {
      const text = (await fs.readFile(filename,'utf8')).slice(0,remaining);
      result.push({id,name,text});
      remaining -= text.length;
    } else result.push({id,name,size});
  }
  return result;
}

module.exports = { attachChatFile, getChatFile, chatFileContext };
