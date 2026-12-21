'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {promisify}=require('node:util');
const execute=promisify(require('node:child_process').execFile);
const {blenderExecutable}=require('./blend-inspection.cjs');

// No worker-supplied scripts, filenames or project files enter this conversion.
const convert=`
import bpy, sys
source, target = sys.argv[sys.argv.index("--")+1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
if 'FINISHED' not in bpy.ops.import_scene.gltf(filepath=source):
    raise RuntimeError("GLB import failed")
if not any(o.type == 'MESH' and len(o.data.polygons) for o in bpy.context.scene.objects):
    raise RuntimeError("No mesh")
if 'FINISHED' not in bpy.ops.export_scene.fbx(filepath=target, object_types={'MESH','ARMATURE','EMPTY'},
        axis_forward='-Z', axis_up='Y', use_mesh_modifiers=False, add_leaf_bones=False,
        path_mode='COPY', embed_textures=True, bake_anim=bool(bpy.data.actions)):
    raise RuntimeError("FBX export failed")
`;

async function exportFbx(source,target,signal) {
  signal.throwIfAborted();
  const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'minion-tripo-'));
  try {
    const input=path.join(scratch,'model.glb'),output=path.join(scratch,'model.fbx');
    const bytes=await fs.readFile(source);
    // Standalone GLBs only. Never let a downloaded asset resolve references on the host.
    const end=20+bytes.readUInt32LE(12);
    if (end>bytes.length || end>32*1024*1024) throw Error('Некорректный размер описания модели Tripo.');
    JSON.parse(bytes.toString('utf8',20,end),(key,value)=>{
      if (key==='uri' && (typeof value!=='string' || !value.startsWith('data:')))
        throw Error('GLB Tripo содержит внешний ресурс. Нужен автономный GLB.');
      return value;
    });
    await fs.writeFile(input,bytes,{flag:'wx'});
    try {
      await execute(await blenderExecutable(),[
        '--background','--factory-startup','--disable-autoexec','--offline-mode',
        '--python-exit-code','1','--python-expr',convert,'--',input,output
      ],{cwd:scratch,signal,timeout:300000,maxBuffer:4*1024*1024,windowsHide:true});
    } catch (error) {
      signal.throwIfAborted();
      throw Error(error.code==='ENOENT'?'Для экспорта FBX требуется установленный Blender.':
        'Blender не смог экспортировать FBX. Проверьте версию Blender и геометрию GLB. Повторно используйте сохранённую задачу Tripo.');
    }
    signal.throwIfAborted();
    await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.copyFile(output,target,fs.constants.COPYFILE_EXCL);
  } finally { await fs.rm(scratch,{recursive:true,force:true}); }
}
module.exports={exportFbx};
