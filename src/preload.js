const { contextBridge, ipcRenderer } = require('electron');

// Main-process handlers resolve to {ok, data} or {ok:false, error}; turn that back into a
// normal promise so the page gets a clean, user-readable error message.
async function call(channel, ...args) {
  let r;
  try {
    r = await ipcRenderer.invoke(channel, ...args);
  } catch (e) {
    throw new Error('Lost contact with the app. Please restart RaceSense Studio.');
  }
  if (!r || r.ok !== true) throw new Error((r && r.error) || 'Something went wrong.');
  return r.data;
}

contextBridge.exposeInMainWorld('gaugeAPI', {
  // `root` is the gauge drive the user saw (e.g. "E:\\"); main refuses if it has changed.
  findGauge: () => call('gauge:find'),
  readSetupFromGauge: (root) => call('gauge:readSetup', root),
  writeSetupToGauge: (cfg, root) => call('gauge:writeSetup', cfg, root),
  setGaugeClock: (root) => call('gauge:setClock', root),
  loadSetupFile: () => call('file:loadSetup'),
  saveSetupFile: (cfg) => call('file:saveSetup', cfg),
  readGaugeLog: (root) => call('readings:readGauge', root),
  openLogFile: () => call('readings:openCsv'),
  exportReadingsJson: () => call('readings:saveJson'),
  saveLogCsv: () => call('readings:saveCsv'),
  pickFirmware: () => call('firmware:pick'),
  installFirmware: (root) => call('firmware:install', root),
  pickRestore: () => call('firmware:pickRestore'),
  restoreFirmware: (root) => call('firmware:restore', root),
  appInfo: () => call('app:info'),
  openLog: () => call('app:openLog'),
  updateStatus: () => call('update:status'),
  checkForUpdates: () => call('update:check'),
  installUpdate: () => call('update:install'),
  onUpdate: (cb) => {
    const listener = (_e, s) => cb(s);
    ipcRenderer.on('update:status', listener);
    return () => ipcRenderer.removeListener('update:status', listener);
  },
  log: (level, msg) => ipcRenderer.send('app:log', level, msg),
});
