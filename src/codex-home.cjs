'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

function desktopHome() {
  return path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'));
}

function defaultRoot() {
  const data = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
    : process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return process.env.MINION_HUB_LOCAL || path.join(data, 'MinionHub');
}

function sameDirectory(a, b) {
  if (!path.relative(a,b)) return true;
  const left = fs.statSync(a,{throwIfNoEntry:false});
  const right = fs.statSync(b,{throwIfNoEntry:false});
  return !!left && !!right && left.dev===right.dev && left.ino===right.ino;
}

// Also protect stand-alone bridge users, including scripts that inherit Desktop's environment.
function privateHome(requested, localRoot = defaultRoot()) {
  const own = path.resolve(localRoot, 'codex');
  const shared = [desktopHome(), path.join(os.homedir(), '.codex'), process.env.CODEX_SQLITE_HOME].filter(Boolean);
  const conflicts = dir => shared.some(other => sameDirectory(dir, other));
  const home = path.resolve(requested || process.env.MINION_HUB_CODEX_HOME || own);
  if (!conflicts(home)) return home;
  if (!conflicts(own)) return own;
  throw new Error('Выберите для MinionHub отдельную папку данных Codex.');
}

// Only look up an id from a matching local card index. Never import the Desktop
// database (which includes personal conversations) or its sign-in credentials.
function lookupThread(home, id) {
  const {DatabaseSync} = require('node:sqlite');
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'), {readOnly:true});
  try {
    const row = db.prepare("SELECT rollout_path,first_user_message FROM threads WHERE id=? AND thread_source='minion_hub'").get(id);
    if (!row) throw new Error('Диалог MinionHub отсутствует в прежнем хранилище.');
    return row;
  } finally { db.close(); }
}

async function copyThread(source, destination, id, file) {
  const root = await fs.promises.realpath(source);
  const input = await fs.promises.realpath(file);
  const name = path.basename(input);
  const match = /^rollout-(\d{4})-(\d{2})-(\d{2})T\d{2}-\d{2}-\d{2}-([a-f0-9-]+)\.jsonl$/i.exec(name);
  if (!match || match[4] !== id ||
      !['sessions','archived_sessions'].includes(path.relative(root,input).split(path.sep)[0])) {
    throw new Error('Некорректный путь к диалогу MinionHub.');
  }
  const dir = path.join(destination,'sessions',...match.slice(1,4));
  const target = path.join(dir,name);
  await fs.promises.mkdir(dir,{recursive:true,mode:0o700});
  // Publish only complete files and never overwrite a resumed conversation on retry.
  const temporary = target + '.' + randomUUID() + '.tmp';
  try {
    await fs.promises.copyFile(input,temporary,fs.constants.COPYFILE_EXCL);
    await fs.promises.chmod(temporary,0o600);
    await fs.promises.link(temporary,target).catch(err=>{ if (err.code!=='EEXIST') throw err; });
  } finally { await fs.promises.rm(temporary,{force:true}); }
}

module.exports = {desktopHome,privateHome,lookupThread,copyThread};
