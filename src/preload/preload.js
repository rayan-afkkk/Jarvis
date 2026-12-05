'use strict';
// Safe bridge between the renderer pages and the main process.
const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED = /^(listener|notch|center|overlay|app):/;

contextBridge.exposeInMainWorld('jarvis', {
  platform: process.platform,
  send(channel, data) {
    if (ALLOWED.test(channel)) ipcRenderer.send(channel, data);
  },
  invoke(channel, data) {
    if (!ALLOWED.test(channel)) return Promise.reject(new Error('blocked channel'));
    return ipcRenderer.invoke(channel, data);
  },
  on(channel, cb) {
    if (!ALLOWED.test(channel)) return () => {};
    const handler = (_e, data) => cb(data);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  }
});
