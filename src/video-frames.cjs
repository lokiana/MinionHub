const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {workspacePath}=require('./render-local-image.cjs');

const videoFramesTool={
  type:'function',name:'office_extract_video_frames',
  description:'Extract PNG frames and duration from a local video attachment in the task workspace. Use this built-in tool for video inspection instead of compiling or running Windows MediaComposition/WinRT/Grab.exe helpers. Read the returned PNGs to inspect motion and content. Times are seconds, up to 12. Omit times to sample the entire clip.',
  inputSchema:{type:'object',properties:{
    source:{type:'string'},outputDirectory:{type:'string'},
    times:{type:'array',items:{type:'number',minimum:0},minItems:1,maxItems:12},
    width:{type:'integer',minimum:64,maximum:1920}
  },required:['source','outputDirectory'],additionalProperties:false}
};

async function extractVideoFrames(cwd,args,signal) {
  const {BrowserWindow,session}=require('electron');
  const root=await fs.realpath(cwd);
  const source=await workspacePath(root,args.source);
  const directory=await workspacePath(root,args.outputDirectory,true);
  if(!/\.(mp4|m4v|mov|webm|avi|mkv)$/i.test(source)) throw new Error('Укажите локальный видеофайл.');
  const stat=await fs.stat(source);
  if(!stat.isFile() || stat.size>128*1024*1024) throw new Error('Размер видео должен быть до 128 МБ.');
  const width=args.width??960;
  if(!Number.isInteger(width) || width<64 || width>1920) throw new Error('Ширина кадра должна быть от 64 до 1920 пикселей.');
  if(args.times && (!Array.isArray(args.times) || !args.times.length || args.times.length>12 ||
      args.times.some(time=>!Number.isFinite(time)||time<0))) throw new Error('Укажите до 12 временных отметок в секундах.');
  signal=AbortSignal.any([AbortSignal.timeout(30000),...(signal?[signal]:[])]);
  signal.throwIfAborted();
  await fs.mkdir(directory,{recursive:true});
  const destination=await workspacePath(root,directory);
  const isolated=session.fromPartition('video-frames-'+randomUUID());
  isolated.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
  isolated.webRequest.onBeforeRequest((_request,callback)=>callback({cancel:true}));
  const window=new BrowserWindow({show:false,width:640,height:480,
    webPreferences:{session:isolated,sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
  const abort=()=>{if(!window.isDestroyed()) window.destroy();};
  signal.addEventListener('abort',abort,{once:true});
  const written=[];
  try {
    window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    await window.loadURL('about:blank');
    const mime=/\.webm$/i.test(source)?'video/webm':/\.mov$/i.test(source)?'video/quicktime':'video/mp4';
    const data='data:'+mime+';base64,'+(await fs.readFile(source)).toString('base64');
    const result=await window.webContents.executeJavaScript(`(async()=>{
      const video=document.createElement('video');
      video.muted=true;video.preload='auto';
      await new Promise((resolve,reject)=>{
        video.onloadeddata=resolve;
        video.onerror=()=>reject(new Error('Не удалось декодировать видео. Код '+video.error?.code));
        video.src=${JSON.stringify(data)};
      });
      const duration=video.duration;
      if(!Number.isFinite(duration) || duration<=0) throw new Error('Не удалось определить длительность видео.');
      const requested=${JSON.stringify(args.times??null)};
      const times=requested||Array.from({length:Math.min(12,Math.max(1,Math.ceil(duration/3)))},(_,i,a)=>i);
      const count=times.length;
      const selected=requested?times:times.map((_,i)=>duration*(i+0.5)/count);
      if(selected.some(time=>time>=duration)) throw new Error('Временная отметка выходит за длительность видео.');
      const canvas=document.createElement('canvas');
      const scale=Math.min(1,${width}/Math.max(video.videoWidth,video.videoHeight));
      canvas.width=Math.max(1,Math.round(video.videoWidth*scale));
      canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
      const frames=[];
      for(const time of selected) {
        if(Math.abs(video.currentTime-time)>0.0001) await new Promise((resolve,reject)=>{
          video.onseeked=resolve;video.onerror=()=>reject(new Error('Не удалось прочитать кадр.'));
          video.currentTime=time;
        });
        canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
        frames.push({time,png:canvas.toDataURL('image/png').split(',')[1]});
      }
      video.removeAttribute('src');video.load();
      return {duration,width:canvas.width,height:canvas.height,frames};
    })()`);
    signal.throwIfAborted();
    const prefix='frames-'+randomUUID();
    const frames=[];
    for(const [index,frame] of result.frames.entries()) {
      signal.throwIfAborted();
      const file=path.join(destination,prefix+'-'+String(index+1).padStart(2,'0')+'.png');
      await fs.writeFile(file,Buffer.from(frame.png,'base64'),{flag:'wx'});
      written.push(file);frames.push({time:frame.time,file});
    }
    return {duration:result.duration,width:result.width,height:result.height,frames};
  } catch(error) {
    await Promise.all(written.map(file=>fs.unlink(file).catch(()=>{})));
    throw error;
  } finally {
    signal.removeEventListener('abort',abort);
    if(!window.isDestroyed()) window.destroy();
    isolated.webRequest.onBeforeRequest(null);
  }
}

module.exports={videoFramesTool,extractVideoFrames};
