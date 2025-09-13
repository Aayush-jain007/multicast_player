const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  startStream: (config) => ipcRenderer.invoke('start-stream', config),
  stopStream: () => ipcRenderer.invoke('stop-stream'),
  detectAudioDevices: () => ipcRenderer.invoke('detect-audio-devices'),
  startEncoding: (config) => ipcRenderer.invoke('start-encoding', config),
  stopEncoding: (processId) => ipcRenderer.invoke('stop-encoding', processId),
  onAudioChunk: (cb) => ipcRenderer.on('audio-chunk', (_, data) => cb(data)),
  onLog: (cb) => ipcRenderer.on('log', (_, data) => cb(data)),
  onEncodingLog: (cb) => ipcRenderer.on('encoding-log', (_, data) => cb(data))
});
