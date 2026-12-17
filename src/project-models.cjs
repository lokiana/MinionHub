'use strict'

const fs = require('node:fs')
const path = require('node:path')

const extensions = new Set('glb gltf fbx obj blend stl usd usdz usda usdc ply dae abc 3mf'.split(' '))
const ignored = new Set(['library','logs','temp','obj','node_modules','build','builds','usersettings'])
const family = name => name.toLowerCase().replace(/[_-](?:game|source|original|lod\d+)$/i,'')

function filenames(text) {
  return [...new Set((text.toLowerCase().match(/[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+/gu)||[])
    .filter(name=>extensions.has(path.extname(name).slice(1))))]
}

// Look up model families in the verified checkout only. Keep scanning bounded even
// in large Unity projects. An incomplete list is never proof a file is missing.
async function findModels(task, extra, resolve, signal) {
  const text=[extra,task.blocked,task.description,task.criteria,task.title].join('\n')
  const names=filenames(text)
  const stems=new Set(names.map(name=>family(path.parse(name).name)))
  const words=new Set((text.match(/[\p{L}\p{N}_-]{4,}/gu)||[]).map(family))
  const dirs=['.'], matches=[]
  let entries=0
  for (let i=0; i<dirs.length && i<3000 && entries<60000; i++) {
    signal?.throwIfAborted()
    let items
    try { items=await fs.promises.readdir(resolve(dirs[i]),{withFileTypes:true}) }
    catch { continue }
    for (const item of items) {
      if (++entries>60000 || matches.length>=128) break
      if (item.name.startsWith('.') || item.isSymbolicLink()) continue
      const rel=path.join(dirs[i],item.name)
      if (item.isDirectory()) {
        if (!ignored.has(item.name.toLowerCase())) dirs.push(rel)
        continue
      }
      const {name,ext}=path.parse(item.name)
      if (!item.isFile() || !extensions.has(ext.slice(1).toLowerCase())) continue
      const stem=family(name)
      if (!stems.has(stem) && !words.has(stem)) continue
      try {
        const stat=fs.statSync(resolve(rel))
        if (stat.size && stat.isFile()) matches.push({path:rel.split(path.sep).join('/'),size:stat.size})
      } catch { /* An excluded or disappearing file is not a candidate. */ }
    }
    if (matches.length>=128) break
  }
  const rank=m=>names.includes(path.posix.basename(m.path).toLowerCase()) ? 0 :
    stems.has(family(path.posix.parse(m.path).name)) ? 1 : 2
  return matches.sort((a,b)=>rank(a)-rank(b)||a.path.localeCompare(b.path)).slice(0,32)
}

function pathAdvice(question, models) {
  if (!/(?:где|пут[ьи]|найти|отсутств|недоступ|не вижу|нужн|нет |missing|not found|where|locate|cannot find)/iu.test(question)) return
  const names=filenames(question)
  if (!names.length) return
  const found=models.filter(m=>names.includes(path.posix.basename(m.path).toLowerCase()))
  if (!names.every(name=>found.some(m=>path.posix.basename(m.path).toLowerCase()===name))) return
  const families=new Set(names.map(name=>family(path.parse(name).name)))
  const related=models.filter(m=>!found.includes(m) && families.has(family(path.posix.parse(m.path).name)))
  const paths=[...found,...related].map(m=>m.file ? m.path+' → '+m.file : m.path).join('\n')
  return 'Проверьте найденные модели в рабочей копии карточки. Сверьте варианты с заданием. Для пути без локальной копии используйте office_read_project с copyToWorkspace=true.\n'+paths
}

module.exports={extensions,findModels,pathAdvice,filenames}
