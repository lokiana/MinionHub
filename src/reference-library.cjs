const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { LibraryStore, LibraryManager, validData, MANIFEST } = require('./reference-editor/library-store.cjs')
const sync = require('./reference-editor/library-sync.js')

const emptyLibrary = () => ({ formatVersion: 2, active: null, folders: [], projects: [] })

function visibleReferences(project) {
  const layers = new Map(project.items.map(item => [item.id, item]))
  function visible(item) {
    return !item.hidden && (!layers.has(item.parent) || visible(layers.get(item.parent)))
  }
  return project.items.filter(item => ['image', 'text'].includes(item.type) && visible(item))
}

function createReferenceLibrary({ root, legacySettings, legacyDefault, onChange = () => {} }) {
  const offices = new Map()

  function legacyIndex() {
    let folder = legacyDefault
    if (fs.existsSync(legacySettings)) folder = JSON.parse(fs.readFileSync(legacySettings, 'utf8')).storageDir || folder
    const file = path.join(folder, MANIFEST)
    if (!fs.existsSync(file)) return { folder, projects: [] }
    const { storageVersion, data } = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (storageVersion !== 1) throw new Error('Неизвестный формат библиотеки RefDi.')
    return { folder, projects: validData(data).projects }
  }

  function readLegacy(id, index = legacyIndex()) {
    const board = index.projects.find(project => project.id === id)
    if (!board) return null
    for (const item of board.items) {
      if (item.type !== 'image' || !item.asset) continue
      if (!/^[a-f0-9]{64}\.(png|jpg|webp|gif|bmp|avif|svg|ico)$/.test(item.asset) ||
          !/^image\/[a-z0-9+.-]+$/i.test(item.mime)) throw new Error('Некорректный файл изображения RefDi.')
      item.data = 'data:' + item.mime + ';base64,' + fs.readFileSync(path.join(index.folder, 'images', item.asset)).toString('base64')
      delete item.asset
      delete item.mime
    }
    delete board.folder
    return board
  }

  function open(office) {
    if (offices.has(office.id)) return offices.get(office.id)
    const key = createHash('sha256').update(office.id).digest('hex')
    const directory = path.join(root, key)
    const manager = new LibraryManager(directory, directory)
    // These libraries belong to MinionHub. Legacy RefDi locations are import sources only.
    manager.store = new LibraryStore(directory)
    manager.settings.storageDir = directory
    manager.needsMigration = !fs.existsSync(manager.store.manifest)
    const loaded = manager.bootstrap()
    if (loaded.error) throw new Error(loaded.error)
    const data = sync.normalize(loaded.data || emptyLibrary())
    if (!loaded.data && office.refdiProjectId) {
      const legacy = readLegacy(office.refdiProjectId)
      if (legacy) {
        data.projects.push(legacy)
        data.active = legacy.id
        sync.normalize(data)
        manager.store.save(data)
        manager.needsMigration = false
      }
    }
    const library = { data, manager, generation: 0, dirty: false, write: null }
    offices.set(office.id, library)
    return library
  }

  function save(library) {
    if (!library.dirty) return Promise.resolve({ saved: true })
    if (library.write) return library.write
    const write = library.manager.saveQueued(library.data)
    library.write = write
    write.then(() => {
      if (library.write === write) { library.dirty = false; library.write = null }
    }, () => {
      if (library.write === write) library.write = null
    })
    return write
  }

  function update(office, draft, sender) {
    const library = open(office)
    if (draft.generation !== library.generation) throw new Error('Доска открыта в другой версии.')
    const before = sync.snapshot(library.data)
    const next = draft.change ? sync.normalize(validData(sync.apply(sync.copy(before), draft.change))) : before
    const change = sync.diff(before, next)
    const active = next.projects.some(board => board.id === draft.active) ? draft.active :
      next.projects.some(board => board.id === library.data.active) ? library.data.active : next.projects[0]?.id || null
    if (change || active !== library.data.active) {
      library.data = { ...next, active }
      library.dirty = true
      library.write = null
    }
    if (draft.change) onChange(office.id, { generation: library.generation, sequence: draft.sequence, change }, sender)
    return save(library)
  }

  async function flush(office) {
    const library = open(office)
    const write = save(library)
    await library.manager.flush()
    await write
  }

  function board(office, id) {
    const result = open(office).data.projects.find(project => project.id === id)
    if (!result) throw new Error('Доска недоступна в этом проекте.')
    return result
  }

  function info(office) {
    const { data } = open(office)
    return { active: data.active, boards: data.projects.map(({ id, name }) => ({ id, name })) }
  }

  function importLegacy(office, id) {
    const { data, generation } = open(office)
    if (data.projects.some(project => project.id === id)) return id
    const imported = readLegacy(id)
    if (!imported) throw new Error('Доска отсутствует в старой библиотеке RefDi.')
    const before = sync.snapshot(data)
    const after = { ...before, projects: [...before.projects, imported] }
    update(office, { generation, change: sync.diff(before, after), active: imported.id }).catch(console.error)
    return imported.id
  }

  function addImage(office, boardId, image) {
    const project = board(office, boardId)
    const { data, generation } = open(office)
    const before = sync.snapshot(data)
    const next = sync.copy(before)
    const target = next.projects.find(entry => entry.id === project.id)
    const width = Math.min(480, image.width)
    const x = Math.max(46, ...target.items.filter(layer => Number.isFinite(layer.x)).map(layer => layer.x + (layer.w || 0))) + 24
    const layer = { id: randomUUID(), type: 'image', name: image.name, data: image.data,
      x, y: 75, w: width, h: width * image.height / image.width, opacity: 1 }
    target.items.push(layer)
    target.updatedAt = Date.now()
    return { layer, saved: update(office, { generation, change: sync.diff(before, next), active: boardId }) }
  }

  function search(office, { query = '', boardId, offset = 0 } = {}) {
    const { data } = open(office)
    const projects = boardId ? [board(office, boardId)] : data.projects
    const terms = String(query).toLocaleLowerCase('ru').trim().slice(0, 200).split(/\s+/).filter(Boolean)
    const start = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0
    const result = []
    let matches = 0
    for (const project of projects) {
      const add = value => {
        if (matches >= start && result.length < 40) result.push(value)
        matches++
      }
      if (terms.every(term => project.name.toLocaleLowerCase('ru').includes(term))) {
        add({ boardId: project.id, board: project.name, layers: project.items.length })
      }
      for (const item of visibleReferences(project)) {
        if (!terms.length && !boardId) continue
        if (!terms.every(term => [project.name, item.name, item.text].join(' ').toLocaleLowerCase('ru').includes(term))) continue
        add({ boardId: project.id, board: project.name, layerId: item.id, layer: item.name,
          type: item.type, ...(item.type === 'text' && { text: String(item.text || '').slice(0, 300) }) })
      }
    }
    return { results: result, nextOffset: matches > start + 40 ? start + 40 : null }
  }

  function reference(office, boardId, layerId) {
    const item = visibleReferences(board(office, boardId)).find(layer => layer.id === layerId)
    if (!item) throw new Error('Референс недоступен на этой доске.')
    return item
  }

  return { open, flush, update, info, board, importLegacy, addImage, search, reference,
    legacyBoards: () => legacyIndex().projects.map(({ id, name }) => ({ id, name })) }
}

module.exports = { createReferenceLibrary }
