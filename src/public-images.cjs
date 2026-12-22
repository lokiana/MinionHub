'use strict';

const https = require('node:https');
const dns = require('node:dns').promises;
const path = require('node:path');

const imageLimit = 5 * 1024 * 1024;
const htmlLimit = 384 * 1024;

function publicIPv4(address) {
  const [a,b,c] = address.split('.').map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b < 128) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b < 32) && !(a === 192 && [0,88,168].includes(b)) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113);
}

async function readPublic(address, signal, redirects = 0, markdown = false, model = false) {
  const url = URL.parse(address);
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || redirects > 3) return null;
  const addresses = await dns.lookup(url.hostname, { family: 4, all: true });
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(item=>!publicIPv4(item.address))) return null;
  const ip = addresses[0].address;
  const response = await new Promise((resolve,reject)=>{
    const request = https.get(url, {
      family:4, agent:false, signal, headers:{Accept:model?'*/*':markdown?'text/markdown, text/plain':'image/*, text/html;q=0.8'},
      lookup(_host,options,callback) {
        if (options.all) callback(null,[{address:ip,family:4}]);
        else callback(null,ip,4);
      }
    },resolve);
    request.once('error',reject);
  });
  if ([301,302,303,307,308].includes(response.statusCode) && response.headers.location) {
    response.destroy();
    return readPublic(new URL(response.headers.location,url).href,signal,redirects+1,markdown,model);
  }
  const type = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const html = type==='text/html' || type==='application/xhtml+xml';
  const supported = model ? !html : markdown ? ['text/plain','text/markdown','text/x-markdown'].includes(type) :
    html || /^image\/(?:png|jpeg|gif|webp)$/.test(type);
  if (response.statusCode!==200 || !supported) {
    response.destroy();
    return null;
  }
  const limit=model==='thumbnail'?imageLimit:model?256*1024*1024:markdown?128*1024:html?htmlLimit:imageLimit;
  if (!html && Number(response.headers['content-length'])>limit) {
    response.destroy();
    return null;
  }
  const chunks=[];
  let size=0;
  for await (const chunk of response) {
    const rest=limit-size;
    if (!html && chunk.length>rest) return null;
    chunks.push(chunk.subarray(0,rest));
    size+=Math.min(chunk.length,rest);
    if (html && size===limit) break;
  }
  return { url, html, bytes:Buffer.concat(chunks,size) };
}

function pagePreview(html) {
  const tags=new Map();
  for (const token of html.matchAll(/<meta\s+[^>]*>/gi)) {
    const fields=Object.fromEntries([...token[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
      .map(match=>[match[1].toLowerCase(),match[2]??match[3]]));
    const key=(fields.property||fields.name||'').toLowerCase();
    if (fields.content && !tags.has(key)) tags.set(key,fields.content.replace(/&amp;/g,'&').replace(/&quot;/g,'"'));
  }
  return { image:tags.get('og:image:secure_url')||tags.get('og:image')||tags.get('twitter:image'), title:tags.get('og:title') };
}

function imageExtension(bytes) {
  if (bytes.length<16) return null;
  if (bytes.subarray(0,3).equals(Buffer.from([255,216,255]))) return '.jpg';
  if (bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return '.png';
  if (/^GIF8[79]a$/.test(bytes.toString('ascii',0,6))) return '.gif';
  if (bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP') return '.webp';
  return null;
}

async function fetchReferencePreview(url, signal) {
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(7000)]);
  let file=await readPublic(url,deadline);
  if (!file) return null;
  let title=path.posix.parse(file.url.pathname).name;
  if (file.html) {
    const preview=pagePreview(file.bytes.toString('utf8'));
    if (!preview.image) return null;
    title=preview.title || title;
    file=await readPublic(new URL(preview.image,file.url).href,deadline);
    if (!file || file.html) return null;
  }
  const extension=imageExtension(file.bytes);
  if (!extension) return null;
  const caption=title.replace(/[<>:"/\\|?*\x00-\x1f]/g,' ').replace(/\s+/g,' ').trim().slice(0,75);
  return { name:'Референс — '+(caption||file.url.hostname)+extension, bytes:file.bytes };
}

async function fetchMarkdown(url,signal) {
  const deadline=AbortSignal.timeout(15000);
  const result=await readPublic(url,signal?AbortSignal.any([signal,deadline]):deadline,0,true);
  if (!result) throw new Error('Нужна публичная HTTPS-ссылка на Markdown до 128 КБ.');
  return new TextDecoder('utf-8',{fatal:true}).decode(result.bytes);
}

// Tripo can serve a signed WebP preview as application/octet-stream.
// Keep the public-address checks and image byte limit, verify the signature.
async function downloadThumbnail(url,signal) {
  const file=await readPublic(url,signal,0,false,'thumbnail');
  return file && imageExtension(file.bytes)?file:null;
}

async function downloadModel(url,signal) {
  const file=await readPublic(url,signal,0,false,true);
  return file?.bytes;
}

module.exports={downloadThumbnail,fetchReferencePreview,fetchMarkdown,downloadModel,imageExtension};
