// 预加载脚本：只暴露白名单 API 给界面（contextIsolation + sandbox）
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = async (ch, ...args) => {
  const r = await ipcRenderer.invoke(ch, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.data;
};
const on = (ch) => (cb) => { const fn = (_e, d) => cb(d); ipcRenderer.on(ch, fn); return () => ipcRenderer.removeListener(ch, fn); };

contextBridge.exposeInMainWorld('qf', {
  app: { info: () => call('app:info'), openExternal: (u) => call('app:openExternal', u), reveal: (p) => call('app:reveal', p), openPath: (p) => call('app:openPath', p), onMenu: on('menu'), titlebar: (o) => call('app:titlebar', o), zoom: (d) => call('app:zoom', d), devtools: () => call('app:devtools'), quit: () => call('app:quit'), boot: (text, pct) => call('app:boot', text, pct), ready: () => call('app:ready'), platform: process.platform, pathForFile: (f) => { try { return webUtils.getPathForFile(f); } catch { return null; } } },
  sites: { import: (kind, file) => call('sites:import', kind, file) },
  dialog: { openFolder: (d) => call('dialog:openFolder', d || null), openFile: (f) => call('dialog:openFile', f), openKey: () => call('dialog:openKey'), saveFile: (p) => call('dialog:saveFile', p) },
  fs: {
    inside: (root, p) => call('fs:inside', root, p), exportCopy: (root, dest) => call('fs:exportCopy', root, dest),
    list: (d) => call('fs:list', d), read: (p, o) => call('fs:read', p, o), write: (p, t) => call('fs:write', p, t), mkdir: (p) => call('fs:mkdir', p),
    rename: (a, b) => call('fs:rename', a, b), trash: (p) => call('fs:trash', p), exists: (p) => call('fs:exists', p), stat: (p) => call('fs:stat', p),
    copy: (s, d) => call('fs:copy', s, d), siblings: (p, n) => call('fs:siblings', p, n), join: (...p) => call('fs:join', ...p), dirname: (p) => call('fs:dirname', p),
    watch: (r) => call('fs:watch', r), onChanged: on('fs:changed'),
  },
  settings: { get: () => call('settings:get'), set: (p) => call('settings:set', p), replace: (k, v) => call('settings:replace', k, v), setSecret: (k, v) => call('settings:setSecret', k, v), hasSecret: (k) => call('settings:hasSecret', k) },
  ssh: {
    connect: (id, once) => call('ssh:connect', id, once), needsPassword: (id) => call('ssh:needsPassword', id), disconnect: (id) => call('ssh:disconnect', id), status: (id) => call('ssh:status', id),
    list: (id, p) => call('ssh:list', id, p), read: (id, p, o) => call('ssh:read', id, p, o), write: (id, p, t) => call('ssh:write', id, p, t),
    mkdir: (id, p) => call('ssh:mkdir', id, p), rename: (id, a, b) => call('ssh:rename', id, a, b), remove: (id, p) => call('ssh:remove', id, p),
    stat: (id, p) => call('ssh:stat', id, p), realpath: (id, p) => call('ssh:realpath', id, p), exec: (id, c, o) => call('ssh:exec', id, c, o),
    upload: (id, l, r, tag) => call('ssh:upload', id, l, r, tag), uploadMany: (id, items, r, tag) => call('ssh:uploadMany', id, items, r, tag), download: (id, r, l, tag, o) => call('ssh:download', id, r, l, tag, o),
    shellOpen: (id, c, r) => call('ssh:shellOpen', id, c, r), shellWrite: (sid, d) => ipcRenderer.send('ssh:shellWrite', sid, d),
    shellResize: (sid, c, r) => ipcRenderer.send('ssh:shellResize', sid, c, r), shellClose: (sid) => call('ssh:shellClose', sid),
    onShellData: on('ssh:shellData'), onShellExit: on('ssh:shellExit'), onStatus: on('ssh:status'), onProgress: on('transfer:progress'),
    onPrompt: on('ssh:prompt'), onHostKey: on('ssh:hostkey'), answer: (reqId, value) => ipcRenderer.send('renderer:answer', { reqId, value }),
  },
  llm: { chat: (req) => call('llm:chat', req), abort: (id) => call('llm:abort', id), models: (o) => call('llm:models', o), test: (o) => call('llm:test', o) },
  chem: { pubchem: (name) => call('chem:pubchem', name), cod: (q) => call('chem:cod', q), bse: (q) => call('chem:bse', q) },
  local: { checkMultiwfn: (exe) => call('local:checkMultiwfn', exe), runMultiwfn: (o) => call('local:runMultiwfn', o), stop: (id) => call('local:stop', id), openMultiwfn: (f) => call('local:openMultiwfn', f), formchk: (o) => call('local:formchk', o), checkXtb: (exe) => call('local:checkXtb', exe), xtb: (o) => call('local:xtb', o), onProgress: on('local:progress') },
  tools: { latest: (t, v) => call('tools:latest', t, v), download: (info) => call('tools:download', info), localPackage: (f) => call('tools:localPackage', f) },
  jobs: { load: (r) => call('jobs:load', r), save: (r, j) => call('jobs:save', r, j) },
  provenance: { append: (r, rec) => call('provenance:append', r, rec) },
});
