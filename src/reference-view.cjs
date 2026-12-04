const { WebContentsView, ipcMain, dialog, nativeImage, clipboard } = require('electron')
const fsp = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { pathToFileURL } = require('node:url')
const { downloadDroppedImage } = require('./dropped-image.cjs')

const editorPage = path.join(__dirname, 'reference-editor', 'index.html')
const editorUrl = pathToFileURL(editorPage).href
const clipboardFormat = 'RefDi.Layers.v1'
const extensions = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif']
const filter = { name: 'Изображения', extensions }
const agentOperations = {
  'create-board': 'refdi_create_project', 'add-image': 'refdi_add_image', 'add-note': 'refdi_add_text',
  'create-group': 'refdi_create_group', 'update-layer': 'refdi_update_layer',
  'move-layers': 'refdi_move_layers', 'group-layers': 'refdi_group_layers'
}

function imageData(file, bytes) {
  const extension = path.extname(file).slice(1).toLowerCase()
  const mime = extension === 'jpg' ? 'jpeg' : extension
  if (!extensions.includes(extension)) throw new Error('Выберите изображение.')
  return 'data:image/' + mime + ';base64,' + bytes.toString('base64')
}

function boardImage(data, limit) {
  if (typeof data !== 'string' || !data.startsWith('data:image/')) throw new Error('У слоя нет изображения.')
  const image = nativeImage.createFromDataURL(data)
  if (image.isEmpty()) throw new Error('Не удалось прочитать изображение.')
  const { width, height } = image.getSize()
  return limit && Math.max(width, height) > limit
    ? image.resize(width >= height ? { width: limit } : { height: limit }) : image
}

function createReferenceView(window, library, officeFor, onError, getAvatar = () => "", openExternal = url => require('electron').shell.openExternal(url)) {
  const records = new Map()
  let current
  let requested
  let work = Promise.resolve()
  let closing = false

  function enqueue(fn) {
    const operation = work.catch(() => {}).then(fn)
    work = operation
    return operation
  }

  function recordFor(event) {
    const record = records.get(event.sender.id)
    if (!record || event.senderFrame?.url !== editorUrl) throw new Error('Неизвестное окно референсов.')
    return record
  }

  const run = (record, source) => record.view.webContents.executeJavaScript(source)

  ipcMain.on('references:bootstrap', event => {
    try {
      const { office } = recordFor(event)
      const { data, generation } = library.open(office)
      event.returnValue = { enabled: true, data, generation, officeId: office.id, authorName: os.userInfo().username, authorAvatar: getAvatar() }
    } catch (error) {
      event.returnValue = { enabled: true, error: error.message }
    }
  })

  const actions = {
    pickScreenColor: (_office, _args, sender) => require('./screen-color.cjs').pickScreenColor(window, sender),
    requestAttach: (office, _args, sender) => {
      if (current?.view.webContents === sender && requested?.visible && requested.canAttach) window.webContents.send('office:reference-attach', office.id)
    },
    requestChat: (_office, _args, sender) => {
      if (current?.view.webContents === sender && requested?.visible) window.webContents.send('office:reference-chat')
    },
    openLink: (_office, value) => {
      const url = new URL(value)
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Нужна веб-ссылка.')
      return openExternal(url.href)
    },
    save: (office, args, sender) => library.update(office,
      records.get(sender.id).temporary ? { ...args, active: null } : args, sender),
    flush: office => library.flush(office),
    listLegacy: () => library.legacyBoards(),
    importLegacy: async (office, id) => {
      const board = library.importLegacy(office, id)
      await library.flush(office)
      return board
    },
    downloadDroppedImage: (_office, url) => downloadDroppedImage(url),
    pickImages: async () => {
      const result = await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'], filters: [filter] })
      return Promise.all(result.filePaths.map(async file => ({
        name: path.basename(file), data: imageData(file, await fsp.readFile(file))
      })))
    },
    saveBoard: async (_office, data) => {
      const { filePath } = await dialog.showSaveDialog(window, { defaultPath: 'Моя доска.refdi',
        filters: [{ name: 'Доска RefDi', extensions: ['refdi'] }] })
      if (!filePath) return false
      await fsp.writeFile(filePath, JSON.stringify(data))
      return true
    },
    openBoard: async () => {
      const { filePaths } = await dialog.showOpenDialog(window, { properties: ['openFile'],
        filters: [{ name: 'Доска RefDi', extensions: ['refdi'] }] })
      return filePaths[0] ? JSON.parse(await fsp.readFile(filePaths[0], 'utf8')) : null
    },
    saveImage: async (_office, data) => {
      const { filePath } = await dialog.showSaveDialog(window, { defaultPath: path.basename(data.name || 'Референс.png'),
        filters: [{ name: 'Изображение PNG', extensions: ['png'] }] })
      if (!filePath) return false
      await fsp.writeFile(filePath, boardImage(data.url).toPNG())
      return true
    },
    sampleColor: async (_office, { x, y }, sender) => {
      const record = records.get(sender.id)
      const { width, height } = record.view.getBounds()
      const scale = sender.getZoomFactor()
      const point = { x: Math.floor(x * scale), y: Math.floor(y * scale) }
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || point.x >= width || point.y >= height) throw new Error('Выберите точку на холсте.')
      for (let attempt = 0; attempt < 3; attempt++) {
        const image = await sender.capturePage(undefined, { stayAwake: true, stayHidden: true })
        const size = image.getSize()
        if (size.width && size.height) {
          const col = Math.min(size.width - 1, Math.floor(point.x * size.width / width))
          const row = Math.min(size.height - 1, Math.floor(point.y * size.height / height))
          const pixel = image.crop({ x: col, y: row, width: 1, height: 1 }).toBitmap()
          if (pixel.length >= 4 && pixel[3] === 255) return '#' + [pixel[2], pixel[1], pixel[0]].map(value => value.toString(16).padStart(2, '0')).join('')
        }
        await new Promise(resolve => setTimeout(resolve, 30))
      }
      throw new Error('Не удалось взять цвет с холста.')
    },
    copyLayers: (_office, payload) => {
      if (payload?.kind !== 'refdi-layers' || payload.version !== 1 || !Array.isArray(payload.items)) return false
      clipboard.clear()
      clipboard.writeBuffer(clipboardFormat, Buffer.from(JSON.stringify(payload)))
      return true
    },
    pasteLayers: () => {
      if (clipboard.availableFormats().includes(clipboardFormat)) {
        try { return { layers: JSON.parse(clipboard.readBuffer(clipboardFormat).toString('utf8')) } } catch { return {} }
      }
      const image = clipboard.readImage()
      return image.isEmpty() ? { text: clipboard.readText() } : { image: { name: 'Из буфера обмена', data: image.toDataURL() } }
    }
  }
  ipcMain.handle('references:action', (event, action, args) => {
    const { office } = recordFor(event)
    if (!Object.hasOwn(actions, action)) throw new Error('Неизвестное действие редактора.')
    return actions[action](office, args, event.sender)
  })

  function remove(record) {
    records.delete(record.view.webContents.id)
    if (!window.isDestroyed()) window.contentView.removeChildView(record.view)
    if (!record.view.webContents.isDestroyed()) record.view.webContents.close()
    if (current === record) current = undefined
  }

  async function retire(record) {
    if (!record) return
    try {
      record.view.setVisible(false)
      if (!record.view.webContents.isDestroyed() && !record.view.webContents.isCrashed()) {
        await run(record, 'window.refdiPrepareClose?.()')
      }
    } finally {
      try { await library.flush(record.office) }
      finally { remove(record) }
    }
  }

  async function create(office, temporary = false) {
    library.open(office)
    const view = new WebContentsView({ webPreferences: {
      preload: path.join(__dirname, 'reference-editor', 'preload.js'),
      partition: 'persist:minion-reference-editor', sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: false
    } })
    view.setVisible(false)
    const contents = view.webContents
    const record = { view, office, temporary }
    records.set(contents.id, record)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    contents.on('will-attach-webview', event => event.preventDefault())
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    contents.on('render-process-gone', (_event, details) => {
      if (closing || details.reason === 'clean-exit' || current !== record) return
      remove(record)
      onError(office.id)
    })
    window.contentView.addChildView(view)
    try {
      await contents.loadFile(editorPage)
      return record
    } catch (error) {
      remove(record)
      throw error
    }
  }

  function set(target) {
    if (closing) return Promise.resolve()
    requested = target
    return enqueue(async () => {
      if (target !== requested || window.isDestroyed()) return
      if (!target) {
        current?.view.setVisible(false)
        return
      }
      if (current?.office.id !== target.officeId) {
        await retire(current)
        current = await create(officeFor(target.officeId))
      }
      if (target !== requested || window.isDestroyed()) return
      if (current.theme !== target.theme) {
        await run(current, 'document.body.classList.add("minion-embedded");document.body.classList.toggle("minion-light",' + (target.theme === 'light') + ')')
        current.theme = target.theme
      }
      if (current.canAttach !== Boolean(target.canAttach)) {
        current.canAttach = Boolean(target.canAttach)
        await run(current, 'document.body.classList.toggle("canAttachReference",' + current.canAttach + ')')
      }
      const zoom = window.webContents.getZoomFactor()
      const bounds = Object.fromEntries(['x', 'y', 'width', 'height'].map(key => {
        const value = target.bounds?.[key]
        if (!Number.isFinite(value) || value < 0 || value > 30000) throw new Error('Неверный размер редактора.')
        return [key, Math.round(value * zoom)]
      }))
      current.view.setBounds(bounds)
      current.view.setVisible(target.visible)
      const becameVisible = target.visible && !current.shown
      current.shown = Boolean(target.visible)
      if (becameVisible) {
        await run(current, 'if(!home)focusLayersOnBoard(null)')
        if (window.isFocused()) current.view.webContents.focus()
      }
    })
  }

  function act(office, action, id) {
    return enqueue(async () => {
      if (current?.office.id !== office.id) throw new Error('Откройте вкладку «Референсы».')
      if (action === 'home') return run(current, 'showHome()')
      if (action === 'paste') {
        if (!current.shown) return
        return run(current, 'home ? toast("Откройте доску для вставки") : pasteCopiedLayers()')
      }
      if (action === 'create') {
        void run(current, 'createProject()').catch(error => console.error(error))
        current.view.webContents.focus()
        return
      }
      if (action === 'open') {
        library.board(office, id)
        const result = await run(current, 'window.refdiRefreshLibrary?.();openProject(' + JSON.stringify(id) + ');focusLayersOnBoard(null)')
        if (window.isFocused()) current.view.webContents.focus()
        return result
      }
      if (action === 'addImages') {
        const opened = await run(current, '(()=>{if(home)return false; $("#addImage").click();return true;})()')
        if (!opened) throw new Error('Откройте доску, чтобы добавить референс.')
        return
      }
      if (action === 'selection') return run(current, "window.referenceSelection()")
      throw new Error('Неизвестное действие редактора.')
    })
  }

  function publish(officeId, update, sender) {
    for (const record of records.values()) {
      const contents = record.view.webContents
      if (record.office.id !== officeId || contents.isDestroyed()) continue
      contents.send('references:update', contents === sender ? update : { ...update, sequence: undefined })
    }
  }

  async function exportImage(office, boardId, filename, displayName) {
    const data = imageData(displayName, await fsp.readFile(filename))
    const { width, height } = boardImage(data).getSize()
    const { saved } = library.addImage(office, boardId, { data, width, height, name: displayName })
    await saved
  }

  async function attachImage(office, boardId, layerId, attach) {
    const layer = library.reference(office, boardId, layerId)
    const png = boardImage(layer.data).toPNG()
    const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'minion-reference-'))
    const file = path.join(directory, 'reference.png')
    try {
      await fsp.writeFile(file, png)
      return await attach(file, (layer.name || 'Референс').replace(/\.[a-z0-9]+$/i, '') + '.png')
    } finally {
      await fsp.unlink(file).catch(() => {})
      await fsp.rmdir(directory).catch(() => {})
    }
  }

  function isolatedOperation(office, method, args, signal) {
    if (closing) throw new Error('Редактор закрывается.')
    return enqueue(async () => {
      signal?.throwIfAborted()
      const record = await create(office, true)
      try {
        signal?.throwIfAborted()
        return await run(record, 'window.referenceOperation(' + JSON.stringify(method) + ',' + JSON.stringify(args) + ')')
      }
      finally {
        try { await library.flush(office) } finally { remove(record) }
      }
    })
  }

  async function agentTool(office, name, args = {}, cwd, signal, authorName) {
    signal?.throwIfAborted()
    if (name === 'office_find_references') return JSON.stringify(library.search(office, args))
    if (name === 'office_inspect_reference_board') {
      const project = library.board(office, args.boardId)
      if (args.preview) {
        const { image } = await isolatedOperation(office, 'refdi_get_board_image', { projectId: project.id, width: 1000 }, signal)
        return { image: 'data:image/png;base64,' + image.data, text: project.name }
      }
      const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0
      const layers = project.items.slice(offset, offset + 60).map(({ id, type, name, parent, x, y, w, h, hidden, locked }) =>
        ({ id, type, name, parent, x, y, w, h, hidden, locked }))
      return JSON.stringify({ board: project.name, layers, nextOffset: offset + 60 < project.items.length ? offset + 60 : null })
    }
    if (name === 'office_manage_reference_board') {
      if (!Object.hasOwn(agentOperations, args.operation)) throw new Error('Неизвестная операция с доской.')
      if (args.operation !== 'create-board') library.board(office, args.boardId)
      const parameters = { ...args, projectId: args.boardId, stickyAuthor: args.operation === 'add-note' ? authorName || 'Агент' : undefined }
      if (args.operation === 'add-image') {
        if (typeof args.file !== 'string' || path.isAbsolute(args.file) || args.file.includes(':')) throw new Error('Укажите путь к изображению внутри рабочей папки карточки.')
        const root = await fsp.realpath(cwd)
        const source = await fsp.realpath(path.resolve(root, args.file))
        const relative = path.relative(root, source)
        if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
          throw new Error('Изображение находится вне рабочей папки карточки.')
        }
        const stat = await fsp.stat(source)
        if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw new Error('Нужен файл изображения до 64 МБ.')
        const data = imageData(source, await fsp.readFile(source))
        parameters.image = { name: path.basename(source), data, ...boardImage(data).getSize() }
      }
      return JSON.stringify(await isolatedOperation(office, agentOperations[args.operation], parameters, signal))
    }
    if (name !== 'office_read_reference') throw new Error('Неизвестное действие с референсами.')
    const reference = library.reference(office, args?.boardId, args?.layerId)
    if (reference.type === 'text') return String(reference.text || '').slice(0, 12000)
    const data = boardImage(reference.data, 1200).toDataURL()
    return { image: data, text: reference.name || 'Референс' }
  }

  let closePromise
  function close() {
    if (closePromise) return closePromise
    closing = true
    closePromise = enqueue(async () => {
      try { await retire(current) }
      finally {
        ipcMain.removeAllListeners('references:bootstrap')
        ipcMain.removeHandler('references:action')
      }
    })
    return closePromise
  }

  return { set, act, close, publish, exportImage, attachImage, agentTool, busy: () => Boolean(current || requested) }
}

module.exports = { createReferenceView }
