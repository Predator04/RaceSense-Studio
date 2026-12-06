/*
 * App self-update from GitHub Releases (github.com/Predator04/RaceSense-Studio).
 * Works only in the installed (packaged) app; when run from source it reports state 'dev'.
 * The update is downloaded in the background and installed when the user clicks
 * "Restart and update" (or the next time the app quits).
 */
const { app } = require('electron');

let status = { state: 'idle' };
let notify = () => {};
let autoUpdater = null;

function set(s, log) {
  status = s;
  if (log) log('info', 'update', JSON.stringify(s));
  notify(status);
}

function init({ log, onStatus }) {
  notify = onStatus;
  if (!app.isPackaged) { set({ state: 'dev' }); return; }

  ({ autoUpdater } = require('electron-updater'));
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = {
    info: (m) => log('info', 'updater', m),
    warn: (m) => log('warn', 'updater', m),
    error: (m) => log('error', 'updater', m),
    debug: () => {},
  };

  autoUpdater.on('checking-for-update', () => set({ state: 'checking' }));
  autoUpdater.on('update-not-available', () => set({ state: 'none', version: app.getVersion() }, log));
  autoUpdater.on('update-available', (info) => set({ state: 'available', version: info.version }, log));
  autoUpdater.on('download-progress', (p) => set({ state: 'downloading', version: status.version, percent: p.percent }));
  autoUpdater.on('update-downloaded', (info) => set({ state: 'ready', version: info.version }, log));
  autoUpdater.on('error', (err) => set({ state: 'error', error: friendlyError(err) }, log));

  // first check a few seconds after start, then every 6 hours
  setTimeout(check, 5000);
  setInterval(check, 6 * 60 * 60 * 1000);
}

function friendlyError(err) {
  const m = String((err && err.message) || err);
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|net::ERR/i.test(m)) return 'No internet connection, or GitHub could not be reached.';
  if (/404|No published versions|Unable to find latest version/i.test(m)) return 'No releases have been published yet.';
  if (/sha512|checksum/i.test(m)) return 'The download was damaged. It will be tried again later.';
  return m.split('\n')[0].slice(0, 200);
}

async function check() {
  if (!autoUpdater) return status;
  if (['checking', 'downloading', 'ready'].includes(status.state)) return status;
  try { await autoUpdater.checkForUpdates(); } catch (e) { set({ state: 'error', error: friendlyError(e) }); }
  return status;
}

function install() {
  if (!autoUpdater || status.state !== 'ready') return false;
  // silent install, then start the app again
  setImmediate(() => autoUpdater.quitAndInstall(true, true));
  return true;
}

module.exports = { init, check, install, status: () => status };
