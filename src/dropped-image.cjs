const imageExtensions = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/bmp': 'bmp', 'image/avif': 'avif'
};
const maxBytes = 18_000_000;

async function downloadDroppedImage(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Нужна ссылка на изображение HTTP или HTTPS.');
  }
  const response = await fetch(url, {
    signal: AbortSignal.timeout(15_000),
    headers: { Accept: 'image/*' }
  });
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const ext = Object.hasOwn(imageExtensions, type) && imageExtensions[type];
  if (!response.ok || !ext || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new Error('Браузер не передал доступное изображение размером до 18 МБ.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error('Картинка слишком большая.');
    chunks.push(chunk);
  }
  const stem = new URL(response.url).pathname.split('/').pop().replace(/\.[^.]+$/, '')
    .replace(/[^\w-]/g, '_').slice(0, 80) || 'Изображение';
  return { name: stem + '.' + ext, type, bytes: Buffer.concat(chunks, size) };
}

module.exports = { downloadDroppedImage, imageExtensions, maxBytes };
