const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Store } = require('../src/store.cjs');
const { imageResponse, markupSource } = require('../src/media.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'minion-image-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new Store(path.join(root, 'data'), path.join(root, 'local'));
  const office = store.state.offices[0];
  const task = store.saveTask(office.id, { title: 'Image', kind: 'image' });
  function put(name, bytes, output = true) {
    const source = path.join(root, name);
    fs.writeFileSync(source, bytes);
    return store.addFile(office.id, task.id, source, name, output);
  }
  function read(id, kind = 'output', taskId = task.id) {
    const url = 'minion-media://card/' + [office.id, taskId, kind, id].map(encodeURIComponent).join('/');
    return imageResponse(store, new Request(url));
  }
  return { store, root, office, task, put, read };
}

test('image requests resolve recorded files by task and kind, including results with no batch or relative path', async t => {
  const { put, read, store, office, task } = fixture(t);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"></svg>';
  const result = put('poster.svg', svg);
  const input = put('source.svg', svg, false);
  const response = await read(result.id);
  assert.equal(response.headers.get('Content-Type'), 'image/svg+xml');
  assert.match(response.headers.get('Content-Security-Policy'), /sandbox/);
  assert.equal(await response.text(), svg);
  assert.equal((await read(input.id)).status, 404);
  assert.equal(await (await read(input.id, 'input')).text(), svg);
  const source = await markupSource(store,office.id,task.id,input.id,'input');
  assert.equal(source.type,'image/svg+xml');
  assert.equal(source.bytes.toString(),svg);
  const other = store.saveTask(office.id, { title: 'Other', kind: 'text' });
  assert.equal((await read(result.id, 'output', other.id)).status, 404);
  assert.equal((await read('../office.json')).status, 404);
  assert.equal((await read(put('notes.txt', 'notes').id)).status, 415);
});

test('a junction substituted for the output folder cannot supply preview bytes', async t => {
  const { put, read, store, office, task, root } = fixture(t);
  const file = put('picture.png', 'fixture');
  const folder = path.dirname(store.file(office.id, task.id, file.id, 'output'));
  const other = path.join(root,'outside');
  fs.renameSync(folder, other);
  fs.symlinkSync(other, folder, 'junction');
  assert.equal((await read(file.id)).status, 404);
});

test('office reference previews read images only from the selected materials folder', async t => {
  const { store, root, office } = fixture(t);
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  store.bind(office.id, project);
  const name = 'Портрет №1.png';
  const folder = path.join(project, 'Референсы');
  fs.writeFileSync(path.join(folder, name), 'preview bytes');
  fs.writeFileSync(path.join(project, 'outside.png'), 'unlisted');
  const fetchMaterial = filename => imageResponse(store, new Request(
    'minion-media://material/' + [office.id, 'references', filename].map(encodeURIComponent).join('/')));
  const response = await fetchMaterial(name);
  assert.equal(response.headers.get('Content-Type'), 'image/png');
  assert.equal(await response.text(), 'preview bytes');
  assert.equal((await fetchMaterial('outside.png')).status, 404);
  assert.equal((await fetchMaterial('../outside.png')).status, 404);
});

test('the Windows viewer renders a TIFF frame as a full resolution PNG', { skip: process.platform !== 'win32' }, async t => {
  const { put, read } = fixture(t);
  const tiff = Buffer.from('SUkqABwAAACAPxHjcAQWDQeCwKCQiGQqGQyAgBAAAAEDAAEAAAAFAAAAAQEDAAEAAAADAAAAAgEDAAMAAADyAAAAAwEDAAEAAAAFAAAABgEDAAEAAAACAAAAEQEEAAEAAAAIAAAAEgEDAAEAAAABAAAAFQEDAAEAAAADAAAAFgEDAAEAAAAAAQAAFwEEAAEAAAAUAAAAGgEFAAEAAADiAAAAGwEFAAEAAADqAAAAHAEDAAEAAAABAAAAKAEDAAEAAAACAAAAPQEDAAEAAAACAAAAUwEDAAMAAAD4AAAAAAAAADMzywAAAAgAMzPLAAAACAAIAAgACAABAAEAAQA=', 'base64');
  const response = await read(put('legacy.tif', tiff).id);
  const png = Buffer.from(await response.arrayBuffer());
  assert.equal(png.subarray(0,8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 5);
  assert.equal(png.readUInt32BE(20), 3);
});
