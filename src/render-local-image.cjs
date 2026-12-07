const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { downloadDroppedImage, imageExtensions } = require('./dropped-image.cjs');

const downloadImageTool={
  type:'function',name:'office_download_image',
  description:'Download a direct HTTP(S) image URL into a relative file in the card workspace. Use this for reference pictures instead of curl, PowerShell web requests or browsers in the offline shell. Returns the saved path and image type. Find the actual image URL first.',
  inputSchema:{type:'object',properties:{url:{type:'string'},output:{type:'string'}},required:['url','output'],additionalProperties:false}
};

const renderImageTool = {
  type:'function', name:'office_render_image',
  description:'Render a local SVG file to PNG in the card workspace using the built-in renderer. Use this instead of launching Edge or Chrome. External network resources and page scripts are disabled. Supply image dimensions in pixels.',
  inputSchema:{type:'object',properties:{source:{type:'string'},output:{type:'string'},
    width:{type:'integer',minimum:1,maximum:4096},height:{type:'integer',minimum:1,maximum:4096}},
    required:['source','output','width','height'],additionalProperties:false}
};

async function workspacePath(root, filename, output=false) {
  if(typeof filename!=='string' || !filename) throw new Error('Укажите путь внутри рабочей папки.');
  const absolute=path.resolve(root,filename);
  const resolved=output ? path.join(await fs.realpath(path.dirname(absolute)),path.basename(absolute)) : await fs.realpath(absolute);
  const relative=path.relative(root,resolved);
  if(!relative || relative.startsWith('..'+path.sep) || relative==='..' || path.isAbsolute(relative)) throw new Error('Файл находится вне рабочей папки.');
  return resolved;
}

async function renderLocalImage(cwd,args,signal) {
  const {BrowserWindow,session}=require('electron');
  const root=await fs.realpath(cwd);
  const source=await workspacePath(root,args.source);
  const output=await workspacePath(root,args.output,true);
  if(!/\.svg$/i.test(source) || !/\.png$/i.test(output)) throw new Error('Нужны исходник SVG и выходной файл PNG.');
  if((await fs.stat(source)).size>16*1024*1024) throw new Error('Исходный файл превышает 16 МБ.');
  if(![args.width,args.height].every(n=>Number.isInteger(n)&&n>0&&n<=4096)) throw new Error('Размер изображения должен быть от 1 до 4096 пикселей.');
  signal=AbortSignal.any([AbortSignal.timeout(20000),...(signal?[signal]:[])]);
  signal.throwIfAborted();
  const isolated=session.fromPartition('render-'+randomUUID());
  isolated.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
  isolated.webRequest.onBeforeRequest((_request,callback)=>callback({cancel:true}));
  const window=new BrowserWindow({show:false,width:args.width,height:args.height,useContentSize:true,
    transparent:true,backgroundColor:'#00000000',
    webPreferences:{session:isolated,paintWhenInitiallyHidden:true,sandbox:true,contextIsolation:true,
      nodeIntegration:false,javascript:true,backgroundThrottling:false}});
  const abort=()=>{if(!window.isDestroyed()) window.destroy();};
  signal.addEventListener('abort',abort,{once:true});
  const temporary=output+'.'+randomUUID()+'.tmp';
  try {
    window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    window.webContents.on('will-navigate',event=>event.preventDefault());
    const svg='data:image/svg+xml;base64,'+(await fs.readFile(source)).toString('base64');
    await window.loadURL('about:blank');
    const png=await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
      const image=new Image();
      image.onload=()=>{try {
        const canvas=document.createElement('canvas');
        canvas.width=${args.width};canvas.height=${args.height};
        const scale=Math.min(canvas.width/image.naturalWidth,canvas.height/image.naturalHeight);
        const width=image.naturalWidth*scale,height=image.naturalHeight*scale;
        canvas.getContext('2d').drawImage(image,(canvas.width-width)/2,(canvas.height-height)/2,width,height);
        resolve(canvas.toDataURL('image/png').split(',')[1]);
      } catch(error){reject(error)}};
      image.onerror=()=>reject(new Error('Не удалось прочитать SVG.'));
      image.src=${JSON.stringify(svg)};
    })`);
    signal.throwIfAborted();
    await fs.writeFile(temporary,Buffer.from(png,'base64'),{flag:'wx'});
    await fs.rename(temporary,output);
    return {file:output,width:args.width,height:args.height};
  } finally {
    signal.removeEventListener('abort',abort);
    if(!window.isDestroyed()) window.destroy();
    isolated.webRequest.onBeforeRequest(null);
    await fs.unlink(temporary).catch(()=>{});
  }
}

async function downloadLocalImage(cwd,args,signal) {
  const root=await fs.realpath(cwd);
  const output=await workspacePath(root,args.output,true);
  signal?.throwIfAborted();
  const image=await downloadDroppedImage(args.url);
  signal?.throwIfAborted();
  const extension=path.extname(output).slice(1).toLowerCase();
  const expected=imageExtensions[image.type];
  if(extension!==expected && !(expected==='jpg' && extension==='jpeg')) throw new Error('Расширение файла должно соответствовать изображению: .'+expected);
  await fs.writeFile(output,image.bytes,{flag:'wx'});
  return {file:output,type:image.type,size:image.bytes.length};
}

module.exports={renderImageTool,renderLocalImage,downloadImageTool,downloadLocalImage,workspacePath};
