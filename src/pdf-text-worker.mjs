import { readFile } from 'node:fs/promises';
import { parentPort, workerData } from 'node:worker_threads';

// PDF.js initializes a rendering matrix on import. This worker only extracts text.
globalThis.DOMMatrix ??= class {};
globalThis.ImageData ??= class {};
globalThis.Path2D ??= class {};
const { getDocument, GlobalWorkerOptions } = await import('./vendor/pdfjs/build/pdf.min.mjs');
GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs';

const { filename, page, offset } = workerData;
const data = await readFile(filename);
const task = getDocument({ data: Uint8Array.from(data), isEvalSupported: false, useWasm: false, verbosity: 0 });
try {
  const document = await task.promise;
  if (page > document.numPages) throw new Error('Такой страницы в PDF нет.');
  const content = await (await document.getPage(page)).getTextContent();
  const fullText = content.items.map(item => item.str + (item.hasEOL ? '\n' : '')).join('').trim();
  const text = fullText.slice(offset, offset + 16000);
  parentPort.postMessage({
    page, totalPages: document.numPages, text,
    nextOffset: offset + text.length < fullText.length ? offset + text.length : null,
    nextPage: page < document.numPages ? page + 1 : null,
    ...(!fullText && { note: 'На странице нет извлекаемого текста. Для скана нужно распознавание.' })
  });
} catch (error) {
  parentPort.postMessage({ error: error.message });
} finally {
  await task.destroy();
}
