'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const cp = require('node:child_process');

// Apply to every Editor and standalone Player before the audio device opens.
// Keep AudioManager.asset and the user's mixer untouched.
function spawnUnity(binary, argv, options) {
  return cp.spawn(binary, ['-disableAudio', ...argv], options);
}

function inside(root, file) {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

// Copy-on-write on APFS. Never hard-link writable files to a checkout.
// Direct code and branch FX already live in project. Scoped code replaces
// entire selected paths (including deletions). Art deliveries merge by path.
async function snapshot({ project, scoped, deliverables, excluded = [], signal }, dest) {
  const skip = new Set(['.git', '.hg', '.svn', 'library', 'temp', 'logs', 'obj', 'usersettings', '.vs', '.idea']);
  const sources = ['Assets', 'Packages', 'ProjectSettings'];
  const selected = scoped?.paths.map(p => path.join(scoped.root, p.rel));
  const replaced = scoped?.paths.map(p => path.join(project, p.rel));
  async function copy(root, from, overlay) {
    signal?.throwIfAborted();
    const rel = path.relative(root, from);
    if (!inside(root, from) || (!overlay && excluded.some(dir => inside(dir, from))) || inside(dest, from)) return;
    if (path.basename(from).toLowerCase() === '.git' || (!rel.includes(path.sep) && skip.has(rel.toLowerCase()))) return;
    if (overlay === 'scoped' && !selected.some(p => inside(p, from) || inside(from, p))) return;
    if (!overlay && replaced?.some(p => inside(p, from))) return;
    const stat = await fsp.lstat(from);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) || await fsp.realpath(from) !== from)
      throw new Error('Для проверки Unity нужны обычные файлы без ссылок: ' + rel);
    const to = path.join(dest, rel);
    if (stat.isDirectory()) {
      await fsp.mkdir(to, { recursive: true });
      for (const name of await fsp.readdir(from)) await copy(root, path.join(from, name), overlay);
    } else {
      await fsp.copyFile(from, to, fs.constants.COPYFILE_FICLONE);
      if (!(stat.mode & 0o200)) await fsp.chmod(to, (stat.mode & 0o777) | 0o600);
    }
  }
  await fsp.mkdir(dest);
  for (const name of await fsp.readdir(project)) await copy(project, path.join(project, name));
  const extra = scoped?.root || deliverables;
  if (extra) {
    if (await fsp.realpath(extra) !== extra) throw new Error('Изменилась рабочая папка карточки Unity.');
    for (const name of await fsp.readdir(extra)) {
      if (scoped || sources.includes(name)) await copy(extra, path.join(extra, name), scoped ? 'scoped' : 'art');
    }
  }
  const manifest = path.join(dest, 'Packages/manifest.json');
  if (fs.existsSync(manifest)) {
    const { dependencies } = JSON.parse((await fsp.readFile(manifest, 'utf8')).replace(/^\uFEFF/, ''));
    for (const value of Object.values(dependencies || {})) {
      if (/^file:/i.test(value) && !inside(dest, path.resolve(dest, 'Packages', decodeURIComponent(value.slice(5)))))
        throw new Error('Локальный пакет за пределами копии Unity. Перенесите его внутрь проекта.');
    }
  }
}

module.exports = { inside, snapshot, spawnUnity };
