const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const { spawn } = require('node:child_process');

const mimeTypes = new Map(Object.entries({
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml',
  '.tif': 'image/tiff', '.tiff': 'image/tiff'
}));

// Chromium does not decode TIFF. Windows Imaging Component reads the original
// frame at its native resolution and streams a PNG to the same image viewer.
const decodeTiff = `
  $ErrorActionPreference = 'Stop'
  Add-Type -AssemblyName PresentationCore
  $inputFile = [IO.File]::OpenRead($env:MINION_PREVIEW_FILE)
  try {
    $decoder = [Windows.Media.Imaging.TiffBitmapDecoder]::new($inputFile, [Windows.Media.Imaging.BitmapCreateOptions]::PreservePixelFormat, [Windows.Media.Imaging.BitmapCacheOption]::OnDemand)
    $png = [Windows.Media.Imaging.PngBitmapEncoder]::new()
    $png.Frames.Add($decoder.Frames[0])
    $buffer = [IO.MemoryStream]::new()
    try {
      $png.Save($buffer)
      $buffer.Position = 0
      $buffer.CopyTo([Console]::OpenStandardOutput())
    } finally { $buffer.Dispose() }
  } finally { $inputFile.Dispose() }
`;

function tiffStream(file, signal) {
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-STA', '-Command', decodeTiff],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, MINION_PREVIEW_FILE: file } });
  const stop = () => child.kill();
  signal?.addEventListener('abort', stop, { once: true });
  child.once('error', err => child.stdout.destroy(err));
  child.once('close', () => signal?.removeEventListener('abort', stop));
  if (signal?.aborted) stop();
  return Readable.toWeb(child.stdout);
}

async function imageResponse(store, request) {
  const url = new URL(request.url);
  const parts = url.pathname.split('/').slice(1);
  if (request.method !== 'GET') return new Response(null, { status: 404 });
  try {
    let actual, displayName;
    if (url.hostname === 'material' && parts.length === 3) {
      const [officeId, category, name] = parts.map(decodeURIComponent);
      actual = store.projectMaterialFile(officeId, category, name);
      displayName = name;
    } else if (url.hostname === 'card' && parts.length === 4) {
      const [officeId, taskId, kind, id] = parts.map(decodeURIComponent);
      if (!['input', 'output'].includes(kind)) return new Response(null, { status: 404 });
      const task = store.task(officeId, taskId);
      const record = (kind === 'output' ? task.outputs : task.attachments)?.find(f => f.id === id);
      if (!record) return new Response(null, { status: 404 });
      displayName = record.relativePath || record.name;
      const file = store.file(officeId, taskId, id, kind);
      const [resolved, root] = await Promise.all([fs.realpath(file), fs.realpath(store.dataRoot)]);
      const expected = path.join(root, 'files', officeId, taskId, kind === 'output' ? 'outputs' : 'inputs', id);
      if (path.relative(expected, resolved) || !(await fs.stat(resolved)).isFile()) return new Response(null, { status: 404 });
      actual = resolved;
    } else return new Response(null, { status: 404 });
    const type = mimeTypes.get(path.extname(displayName).toLowerCase());
    if (!type) return new Response(null, { status: 415 });
    const headers = {
      'Content-Type': type === 'image/tiff' ? 'image/png' : type,
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"
    };
    if (type === 'image/tiff') return new Response(tiffStream(actual, request.signal), { headers });
    const handle = await fs.open(actual, 'r');
    return new Response(Readable.toWeb(handle.createReadStream()), { headers });
  } catch { return new Response(null, { status: 404 }); }
}

async function markupSource(store, officeId, taskId, id, kind = 'output') {
  const controller = new AbortController();
  const url = 'minion-media://card/' + [officeId,taskId,kind,id].map(encodeURIComponent).join('/');
  const response = await imageResponse(store,{url,method:'GET',signal:controller.signal});
  if (!response.ok) throw new Error('Исходное изображение недоступно.');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const {value,done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 64 * 1024 * 1024) throw new Error('Исходное изображение слишком большое для разметки.');
      chunks.push(value);
    }
    return { type:response.headers.get('Content-Type'),bytes:Buffer.concat(chunks,size) };
  } catch (error) {
    controller.abort();
    await reader.cancel().catch(()=>{});
    throw error;
  } finally { reader.releaseLock(); }
}

module.exports = { imageResponse, markupSource };
