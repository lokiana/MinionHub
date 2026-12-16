const fs = require('node:fs');
const path = require('node:path');

function unquote(value = '') {
  const text = value.trim();
  if (text.startsWith('"')) {
    try { return JSON.parse(text); } catch { /* A plain YAML scalar is also valid. */ }
  }
  return text.replace(/^'(.*)'$/, (_, content) => content.replace(/''/g, "'"));
}
function readDefinition(file) {
  if (path.basename(file).toLowerCase() !== 'skill.md') throw new Error('Выберите файл SKILL.md.');
  return parseDefinition(fs.readFileSync(file, 'utf8'), path.basename(path.dirname(file)));
}
function parseDefinition(markdown, defaultName) {
  const content = markdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const header = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(content);
  const getField = key => {
    const match = new RegExp('^' + key + ':[ \\t]*(.*)((?:\\n[ \\t]+[^\\n]*)*)', 'm').exec(header?.[1] || '');
    if (!match) return '';
    const continuation = match[2].split('\n').map(s => s.trim()).filter(Boolean);
    return [unquote(match[1]).replace(/^[>|][-+]?$/, ''), ...continuation].filter(Boolean).join(' ');
  };
  const body = content.slice(header?.[0].length || 0).trim();
  if (!body) throw new Error('SKILL.md не содержит инструкций для агента.');
  return { name: getField('name') || defaultName, description: getField('description'), body };
}
function copyTree(source, destination) {
  const sourcePath = fs.realpathSync.native(source);
  const destPath = path.resolve(destination);
  const rel = path.relative(sourcePath, destPath);
  if (!rel || (!path.isAbsolute(rel) && !rel.startsWith('..' + path.sep) && rel !== '..')) {
    throw new Error('Папка навыка должна находиться вне места назначения.');
  }
  function visit(from, to) {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const file = path.join(from, entry.name);
      const target = path.join(to, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Замените ссылку в пакете навыка обычным файлом: ' + entry.name);
      if (entry.isDirectory()) visit(file, target);
      else if (entry.isFile()) fs.copyFileSync(file, target);
    }
  }
  visit(sourcePath, destPath);
}
function writeDefinition(target, skill) {
  fs.mkdirSync(target, { recursive: true });
  const info = ['---', 'name: ' + JSON.stringify(skill.name), 'description: ' + JSON.stringify(skill.description),
    '---', '', skill.body, ''].join('\n');
  fs.writeFileSync(path.join(target, 'SKILL.md'), info, 'utf8');
}
module.exports = { readDefinition, parseDefinition, copyTree, writeDefinition };
