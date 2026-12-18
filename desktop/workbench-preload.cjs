// This bridge belongs to the local workbench page, not the HTTP dashboard.
const { contextBridge, ipcRenderer } = require('electron');
ipcRenderer.on('hub:theme', (_, value) => { document.documentElement.dataset.theme = value; });

async function invoke(action, ...args) {
  const { value, error } = await ipcRenderer.invoke(`workbench:${action}`, ...args);
  if (error) throw new Error(error);
  return value;
}

contextBridge.exposeInMainWorld('workbench', {
  init: () => invoke('init'),
  catalog: (id) => invoke('catalog', id),
  select: (id, model) => invoke('select', id, model),
  start: (id, model) => invoke('start', id, model),
});
