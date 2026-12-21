const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execute = promisify(execFile);
const prefix = 'MINION_BLEND ';
const inspectScript = `
import bpy, json, os, sys
from mathutils import Vector
from collections import Counter

expected = sys.argv[sys.argv.index("--") + 1]
if not bpy.data.filepath or not os.path.samefile(bpy.data.filepath, expected):
    raise RuntimeError("Blender did not load the requested attachment")

def vec(values):
    return [round(float(x), 5) for x in values]

scenes = list(bpy.data.scenes)
objects = {obj.name: obj for scene in scenes for obj in scene.objects}
meshes = [obj for obj in objects.values() if obj.type == "MESH" and len(obj.data.vertices)]
records = []
for obj in meshes[:120]:
    corners = [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
    records.append({
        "name": obj.name, "mesh": obj.data.name, "vertices": len(obj.data.vertices),
        "dimensions": vec(obj.dimensions),
        "worldBounds": [vec(min(v[i] for v in corners) for i in range(3)),
                        vec(max(v[i] for v in corners) for i in range(3))],
        "materials": [slot.name for slot in obj.material_slots][:12]
    })
print("MINION_BLEND " + json.dumps({
    "scenes": [{"name": scene.name, "units": scene.unit_settings.system,
                "unitScale": scene.unit_settings.scale_length} for scene in scenes[:8]],
    "objectTypes": dict(Counter(obj.type for obj in objects.values())),
    "meshObjectsWithVertices": len(meshes), "meshObjects": records,
    "linkedLibraries": [os.path.basename(lib.filepath) for lib in bpy.data.libraries][:12]
}, ensure_ascii=True))
`;

async function blenderExecutable() {
  if (process.platform === 'darwin') {
    const installed = '/Applications/Blender.app/Contents/MacOS/Blender';
    if ((await fs.stat(installed).catch(()=>null))?.isFile()) return installed;
  }
  if (process.platform !== 'win32') return 'blender';
  const installRoot = path.join(process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files', 'Blender Foundation');
  const installs = await fs.readdir(installRoot,{withFileTypes:true}).catch(()=>[]);
  for (const install of installs.filter(entry=>entry.isDirectory() && /^Blender /i.test(entry.name))
    .sort((a,b)=>b.name.localeCompare(a.name,undefined,{numeric:true}))) {
    const binary = path.join(installRoot,install.name,'blender.exe');
    if ((await fs.stat(binary).catch(()=>null))?.isFile()) return binary;
  }
  return 'blender.exe';
}

async function inspectBlend(filename, signal) {
  signal?.throwIfAborted();
  try {
    const { stdout } = await execute(await blenderExecutable(),[
      '--background','--factory-startup','--disable-autoexec',filename,
      '--python-exit-code','1','--python-expr',inspectScript,'--',filename
    ],{signal,timeout:25000,maxBuffer:1024*1024,windowsHide:true});
    const report = stdout.split(/\r?\n/).find(line=>line.startsWith(prefix));
    if (!report) throw new Error('Missing Blender report');
    return {status:'read',...JSON.parse(report.slice(prefix.length))};
  } catch (error) {
    signal?.throwIfAborted();
    return {status:'unavailable',reason:error.code==='ENOENT'?'Blender не найден.':'Blender не смог прочитать геометрию вложения.'};
  }
}

module.exports = { inspectBlend, blenderExecutable };
