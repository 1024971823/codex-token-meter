// Only the sandboxed, packaged task page can read and update local decisions.
const { contextBridge, ipcRenderer } = require('electron');
ipcRenderer.on('hub:theme', (_, value) => { document.documentElement.dataset.theme = value; });

async function invoke(action, ...args) {
  const { value, error } = await ipcRenderer.invoke(`tasks:${action}`, ...args);
  if (error) throw new Error(error);
  return value;
}

contextBridge.exposeInMainWorld('tasks', {
  read: (version) => invoke('read', version),
  change: ({ key, revision, lastActive, sourceRevision, action, note }) =>
    invoke('change', { key, revision, lastActive, sourceRevision, action, note }),
  dashboard: () => invoke('dashboard'),
});
