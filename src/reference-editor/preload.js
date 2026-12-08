const { contextBridge, ipcRenderer } = require('electron')

const bootstrap = ipcRenderer.sendSync('references:bootstrap')
const pending = []
let onUpdate
ipcRenderer.on('references:update', (_event, update) => {
  if (onUpdate) onUpdate(update)
  else pending.push(update)
})
const invoke = (action, value) => ipcRenderer.invoke('references:action', action, value)
contextBridge.exposeInMainWorld('refdi', {
  bootstrap,
  saveLibrary: data => invoke('save', data),
  flushLibrary: () => invoke('flush'),
  onLibraryUpdate: listener => {
    onUpdate = listener
    for (const update of pending.splice(0)) listener(update)
  },
  listLegacy: () => invoke('listLegacy'),
  importLegacy: id => invoke('importLegacy', id),
  saveBoard: data => invoke('saveBoard', data),
  openBoard: () => invoke('openBoard'),
  saveImage: data => invoke('saveImage', data),
  requestAttach: mode => invoke('requestAttach',mode),
  requestChat: () => invoke('requestChat'),
  pickImages: () => invoke('pickImages'),
  downloadDroppedImage: url => invoke('downloadDroppedImage', url),
  openLink: url => invoke('openLink',url),
  sampleColor: (x, y) => invoke('sampleColor', { x: Math.round(x), y: Math.round(y) }),
  pickScreenColor: () => invoke('pickScreenColor'),
  copyLayers: data => invoke('copyLayers', data),
  pasteLayers: () => invoke('pasteLayers'),
  setTitle: () => {},
  windowAction: () => {}
})
