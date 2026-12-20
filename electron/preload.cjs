const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('annotator', {
  chooseVideo: () => ipcRenderer.invoke('dialog:video'),
  chooseJson: () => ipcRenderer.invoke('dialog:json'),
  loadVideo: filePath => ipcRenderer.invoke('video:load', filePath),
  extractFrame: (filePath, timestamp) =>
    ipcRenderer.invoke('video:frame', filePath, timestamp),
  detectCourt: (filePath, requestId) =>
    ipcRenderer.invoke('court:detect', filePath, requestId),
  onCourtFrames: callback => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('court:frames', listener);
    return () => ipcRenderer.removeListener('court:frames', listener);
  },
  readJson: filePath => ipcRenderer.invoke('json:read', filePath),
  saveJson: (videoPath, text, manual = false) =>
    ipcRenderer.invoke('json:save', videoPath, text, manual),
});
