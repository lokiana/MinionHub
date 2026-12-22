const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('office', {
  invoke: (action, payload = {}) => ipcRenderer.invoke('office:action', action, payload),
  visibleView: view => ipcRenderer.send('office:visible-view',view),
  onNotificationOpen: listener => ipcRenderer.on('office:notification-open',(_event,target)=>listener(target)),
  fileFromDrop: file => {
    const path = webUtils.getPathForFile(file);
    return path ? {path,name:file.name} : null;
  },
  onChange: (listener) => {
    const callback = () => listener();
    ipcRenderer.on('office:changed', callback);
    return () => ipcRenderer.removeListener('office:changed', callback);
  },
  onReferenceAttach: listener => ipcRenderer.on('office:reference-attach', (_event, id, mode) => listener(id, mode)),
  onReferenceChat: listener => ipcRenderer.on('office:reference-chat', () => listener()),
  onChatWindowClosed: listener => ipcRenderer.on('office:chat-window-closed', () => listener()),
  onChatWindowReturn: listener => ipcRenderer.on('office:chat-window-return', (_event, mode) => listener(mode)),
  onRefdiDetached: listener => ipcRenderer.on('office:refdi-detached', (_event, officeId) => listener(officeId))
});
