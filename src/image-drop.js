'use strict';

const ImageDrop = (() => {
  const mime = /^image\/(png|jpeg|webp|gif|bmp|avif)$/i;
  const extension = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
  function clipboardImages(transfer) {
    if (!transfer) return [];
    const files = [...transfer.files].filter(file => mime.test(file.type));
    return files.length ? files : [...transfer.items]
      .filter(item => item.kind === 'file' && mime.test(item.type))
      .map(item => item.getAsFile()).filter(Boolean);
  }
  function accepts(transfer, anyLocalImage=false) {
    return [...transfer.items].some(item => item.kind === 'file' && (!item.type || mime.test(item.type) ||
      (anyLocalImage && item.type.startsWith('image/')))) ||
      transfer.types.some(type => ['text/html', 'text/uri-list', 'text/x-moz-url'].includes(type));
  }
  async function files(transfer, download, anyLocalImage=false) {
    const local = [...transfer.files].filter(file => mime.test(file.type) ||
      (!file.type && extension.test(file.name)) || (anyLocalImage && file.type.startsWith('image/')));
    if (local.length) return local;
    const html = document.createElement('template');
    html.innerHTML = transfer.getData('text/html');
    const uri = transfer.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#'));
    const sources = [...new Set([
      html.content.querySelector('img')?.getAttribute('src'), uri,
      transfer.getData('text/x-moz-url').split(/\r?\n/)[0]
    ].filter(source => /^(https?:\/\/|data:image\/)/i.test(source || '')))];
    for (const [index, source] of sources.entries()) {
      try {
        let file;
        if (source.startsWith('data:')) {
          if (!/^data:image\/(png|jpeg|webp|gif|bmp|avif);base64,/i.test(source) || source.length > 24_000_050) continue;
          const blob = await (await fetch(source)).blob();
          file = new File([blob], 'Изображение.' + blob.type.split('/')[1], { type: blob.type });
        } else {
          const { bytes, type, name } = await download(source);
          file = new File([bytes], name, { type });
        }
        const bitmap = await createImageBitmap(file);
        bitmap.close();
        return [file];
      } catch (error) {
        if (index === sources.length - 1) throw error;
      }
    }
    throw new Error('Перетащите изображение или прямую ссылку на него.');
  }
  function bind(root, target, receive, report, anyLocalImage=false, acceptsFiles=()=>false) {
    let highlighted;
    const clear = () => {
      highlighted?.classList.remove('image-drop-active');
      highlighted = null;
    };
    root.addEventListener('dragover', event => {
      const zone = target(event);
      if (zone !== highlighted) clear();
      if (!zone || !(acceptsFiles(zone, event.dataTransfer) || accepts(event.dataTransfer, anyLocalImage))) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      highlighted = zone;
      zone.classList.add('image-drop-active');
    });
    root.addEventListener('dragleave', event => {
      if (!highlighted?.contains(event.relatedTarget)) clear();
    });
    root.addEventListener('drop', event => {
      clear();
      const zone = target(event);
      if (!zone || !(acceptsFiles(zone, event.dataTransfer) || accepts(event.dataTransfer, anyLocalImage))) return;
      event.preventDefault();
      event.stopPropagation();
      receive(zone, event.dataTransfer).catch(report);
    }, true);
    window.addEventListener('blur', clear);
    window.addEventListener('dragend', clear);
  }
  return { files, bind, clipboardImages };
})();
