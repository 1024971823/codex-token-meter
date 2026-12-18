// Expose only the controls for the current surface. Main also checks the exact sender and URL.
const { contextBridge, ipcRenderer } = require('electron');

ipcRenderer.on('hub:theme', (_, value) => { document.documentElement.dataset.theme = value; });
if (location.protocol === 'file:' && location.pathname.endsWith('/shell.html')) {
  contextBridge.exposeInMainWorld('hub', {
    navigate: page => ipcRenderer.invoke('hub:navigate', page),
    onPage: callback => { ipcRenderer.on('hub:page', (_, page, failed) => callback(page, failed)); },
    theme: mode => ipcRenderer.invoke('hub:theme', mode),
    openMini: () => ipcRenderer.invoke('atm:open-mini'),
  });
} else if (location.protocol === 'file:' && location.pathname.endsWith('/settings.html')) {
  ipcRenderer.on('hub:leave', () => {
    const input = document.getElementById('key');
    if (input) input.value = '';
  });
  contextBridge.exposeInMainWorld('atm', {
    getSettings: () => ipcRenderer.invoke('atm:get-settings'),
    saveSettings: s => ipcRenderer.invoke('atm:save-settings', s),
    providerStatus: () => ipcRenderer.invoke('atm:provider-status'),
  });
} else if (location.pathname === '/mini') {
  contextBridge.exposeInMainWorld('atm', {
    setAlwaysOnTop: on => ipcRenderer.invoke('atm:always-on-top', !!on),
    isAlwaysOnTop: () => ipcRenderer.invoke('atm:is-always-on-top'),
  });
} else if (location.pathname === '/') {
  contextBridge.exposeInMainWorld('atm', {
    openWorkbench: (provider, sessionId) => ipcRenderer.invoke('atm:open-workbench', provider, sessionId),
  });
}
