const { app, BrowserWindow, ipcMain, dialog, shell, session } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const SetupBin = require('./shared/setupbin.js');
const updater = require('./updater.js');

const APP_NAME = 'RaceSense Studio';
let win;

// ---------- logging ----------
let logFile = null;
function log(level, ...args) {
  try {
    const str = (a) => {
      if (a instanceof Error) return a.stack || a.message;
      if (typeof a === 'string') return a;
      try { return JSON.stringify(a); } catch { return String(a); }
    };
    const line = `${new Date().toISOString()} [${level}] ${args.map(str).join(' ')}\n`;
    if (level !== 'info') process.stderr.write(line);
    if (!logFile) logFile = path.join(app.getPath('userData'), 'racesense-studio.log');
    // keep the log small: start over past 1 MB
    try { if (fsSync.statSync(logFile).size > 1024 * 1024) fsSync.writeFileSync(logFile, ''); } catch { /* new file */ }
    fsSync.appendFileSync(logFile, line);
  } catch { /* logging must never crash the app */ }
}

process.on('uncaughtException', (err) => {
  log('fatal', 'uncaughtException', err);
  try { dialog.showErrorBox(`${APP_NAME} – unexpected error`, `${err.message}\n\nDetails were saved to the log file.`); } catch { /* ignore */ }
});
process.on('unhandledRejection', (err) => log('error', 'unhandledRejection', err));

// ---------- window ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(() => {
    createWindow();
    updater.init({
      log,
      onStatus: (s) => { if (win && !win.isDestroyed()) win.webContents.send('update:status', s); },
    });
  }).catch((e) => log('fatal', 'startup', e));
}
app.on('window-all-closed', () => app.quit());

function createWindow() {
  // the page needs no camera, mic, notifications, etc.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 980,
    minHeight: 660,
    backgroundColor: '#0e1116',
    title: `${APP_NAME} v${app.getVersion()}`,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // never let the page navigate away or open windows
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.webContents.on('render-process-gone', async (_e, details) => {
    log('error', 'renderer gone', details);
    if (details.reason === 'clean-exit') return;
    const r = await dialog.showMessageBox(win, {
      type: 'error', title: APP_NAME, buttons: ['Reload', 'Quit'], defaultId: 0,
      message: 'The window stopped working.',
      detail: `Reason: ${details.reason}. Your settings are saved automatically, so reloading is safe.`,
    });
    if (r.response === 0) win.reload(); else app.quit();
  });
  win.on('unresponsive', () => log('warn', 'window unresponsive'));

  // don't let the window close half way through writing to the gauge
  win.on('close', (e) => {
    if (writesInFlight > 0) {
      e.preventDefault();
      dialog.showMessageBox(win, {
        type: 'warning', title: APP_NAME, buttons: ['OK'],
        message: 'Still writing to the gauge.',
        detail: 'Please wait a few seconds for it to finish, then close the app.',
      });
    }
  });
}

const RENDERER_URL = `${pathToFileURL(path.join(__dirname, 'renderer')).href}/`.toLowerCase();
/** Only our own page may call the main process. */
const trustedSender = (e) => {
  const url = e && e.senderFrame && e.senderFrame.url;
  return typeof url === 'string' && url.toLowerCase().startsWith(RENDERER_URL);
};

// ---------- error helpers ----------
class UserError extends Error {}

function friendly(err, what) {
  if (err instanceof UserError) return err.message;
  switch (err && err.code) {
    case 'ENOENT': return `${what}: ${err.path ? `${path.basename(err.path)} was not found` : 'file not found'}. If it is on the gauge, check the gauge is still plugged in.`;
    case 'EACCES':
    case 'EPERM': return `${what}: Windows refused access. The drive may be read-only, or another program has the file open.`;
    case 'EROFS': return `${what}: the drive is read-only.`;
    case 'ENOSPC': return `${what}: the drive is full.`;
    case 'EBUSY': return `${what}: the file is in use by another program. Close it and try again.`;
    case 'EIO':
    case 'ENODEV':
    case 'ENXIO': return `${what}: the gauge stopped responding or was unplugged. Reconnect it and try again.`;
    case 'ETIMEDOUT': return `${what}: the drive took too long to respond.`;
    default: return `${what}: ${err && err.message ? err.message : String(err)}`;
  }
}

/** Register an IPC handler that always resolves to {ok, data} or {ok:false, error}. */
function handle(channel, what, fn) {
  ipcMain.handle(channel, async (...args) => {
    if (!trustedSender(args[0])) {
      log('warn', 'blocked IPC from', args[0] && args[0].senderFrame && args[0].senderFrame.url);
      return { ok: false, error: 'Not allowed.' };
    }
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      log('error', channel, err);
      return { ok: false, error: friendly(err, what) };
    }
  });
}

const withTimeout = (p, ms) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), ms)),
]);

async function writeVerified(target, bytes) {
  const fh = await fs.open(target, 'w');
  try {
    await fh.writeFile(bytes); // writes every byte (loops on short writes)
    await fh.sync();
  } finally {
    await fh.close();
  }
  // Note: Windows may serve this read from its cache, so it proves the file contents, not the flash.
  const back = await fs.readFile(target);
  if (back.length !== bytes.length || !Buffer.from(bytes).equals(back)) {
    throw new UserError('The file was written but did not read back the same. Unplug and reconnect the gauge, then try again.');
  }
}

// ---------- gauge drive detection ----------
// The gauge enumerates as a USB mass-storage drive holding Setup.bin / App.bin /
// RaceSense.CSV / ReadMe.txt (see firmware ReadMe). Only *removable* drives are looked at:
// internal disks, network shares and CD drives are never touched (a sleeping network drive
// could otherwise hang every scan, and a backup folder on a hard disk could be mistaken for
// the gauge).
const MARKERS = ['Setup.bin', 'App.bin', 'RaceSense.CSV'];
const README_MAX = 64 * 1024;

const run = (cmd, args, ms) => new Promise((resolve, reject) => {
  execFile(cmd, args, { windowsHide: true, timeout: ms }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
});

let driveCache = { letters: '', removable: [] };
/** Removable drive roots, e.g. ['E:\\']. Drive types are looked up only when the set of letters changes. */
async function removableDrives() {
  if (process.platform !== 'win32') return [];
  const out = await run('fsutil', ['fsinfo', 'drives'], 3000);
  const letters = (out.match(/[A-Z]:\\/gi) || []).map((s) => s.toUpperCase()).sort().join(',');
  if (letters !== driveCache.letters) {
    // DriveType 2 = removable (language-independent, unlike fsutil's text)
    const json = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=2" | Select-Object -ExpandProperty DeviceID | ConvertTo-Json -Compress'], 15000);
    let ids = [];
    try { ids = [].concat(JSON.parse(json.trim() || '[]')); } catch { ids = []; }
    driveCache = { letters, removable: ids.filter((d) => /^[A-Z]:$/i.test(d)).map((d) => `${d.toUpperCase()}\\`) };
  }
  return driveCache.removable;
}

async function exists(p, ms = 1500) {
  try { await withTimeout(fs.access(p), ms); return true; } catch { return false; }
}

async function readHead(p, max) {
  const fh = await fs.open(p, 'r');
  try {
    const buf = Buffer.alloc(max);
    const { bytesRead } = await fh.read(buf, 0, max, 0);
    return buf.subarray(0, bytesRead).toString('latin1');
  } finally { await fh.close(); }
}

async function probeDrive(root) {
  if (!(await exists(root, 800))) return null;
  const found = [];
  for (const m of MARKERS) if (await exists(path.join(root, m))) found.push(m);
  try {
    const txt = await withTimeout(readHead(path.join(root, 'ReadMe.txt'), 4096), 1500);
    if (txt.includes('RaceSense') || txt.includes('Setting Time and Date')) found.push('ReadMe.txt');
  } catch { /* no readme */ }
  return found.length >= 2 ? { root, files: found } : null;
}

let scanning = null;
/** {root, files, others: [roots of any other gauge-like drives]} or null. */
function findGauge() {
  // coalesce overlapping polls so a slow drive can't pile up scans
  if (!scanning) {
    scanning = (async () => {
      const roots = await removableDrives();
      const hits = (await Promise.all(roots.map((r) => probeDrive(r).catch(() => null)))).filter(Boolean);
      if (!hits.length) return null;
      return { ...hits[0], others: hits.slice(1).map((h) => h.root) };
    })().finally(() => { scanning = null; });
  }
  return scanning;
}

/** Find the gauge and make sure it is the drive the user saw (`expectedRoot`) and the only one. */
async function requireGauge(expectedRoot) {
  const g = await findGauge();
  if (!g) throw new UserError('Tyre gauge not connected. Plug it in with the USB lead and wait for its drive to appear.');
  if (g.others.length) throw new UserError(`More than one gauge drive is connected (${[g.root, ...g.others].join(', ')}). Unplug the others and try again.`);
  if (expectedRoot !== undefined && g.root !== expectedRoot) {
    throw new UserError(`The gauge is now on ${g.root} instead of ${expectedRoot}. Check it is the right device and try again.`);
  }
  return g;
}

/** Keep a copy of a gauge file on this PC before it is overwritten. */
async function backupFromGauge(file, label) {
  try {
    const buf = await fs.readFile(file);
    const dir = path.join(app.getPath('userData'), 'backups');
    await fs.mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = path.join(dir, `${label}-${stamp}${path.extname(file)}`);
    await fs.writeFile(dest, buf);
    // keep the 30 most recent backups of this kind
    const old = (await fs.readdir(dir)).filter((f) => f.startsWith(`${label}-`)).sort().reverse().slice(30);
    await Promise.all(old.map((f) => fs.unlink(path.join(dir, f)).catch(() => {})));
    return dest;
  } catch (e) {
    if (e.code === 'ENOENT') return null; // nothing to back up
    throw e;
  }
}

/** Track writes in progress so the window can't be closed half way through one. */
let writesInFlight = 0;
async function tracked(fn) {
  writesInFlight++;
  try { return await fn(); } finally { writesInFlight--; }
}

const isRoot = (r) => r === undefined || (typeof r === 'string' && /^[A-Z]:\\$/.test(r));
function checkRoot(r) { if (!isRoot(r)) throw new UserError('Invalid drive.'); return r; }

handle('gauge:find', 'Looking for the gauge', () => findGauge());

handle('gauge:readSetup', 'Reading the gauge', async (_e, root) => {
  const g = await requireGauge(checkRoot(root));
  const buf = await fs.readFile(path.join(g.root, 'Setup.bin'));
  const check = SetupBin.inspect(buf);
  if (!check.ok) throw new UserError(`The gauge's Setup.bin looks damaged. ${check.warnings.join(' ')}`);
  return { config: SetupBin.decode(buf), warnings: check.warnings };
});

handle('gauge:writeSetup', 'Writing to the gauge', (_e, cfg, root) => tracked(async () => {
  const g = await requireGauge(checkRoot(root));
  const bytes = SetupBin.encode(cfg);
  const target = path.join(g.root, 'Setup.bin');
  const backup = await backupFromGauge(target, 'Setup');
  await writeVerified(target, bytes);
  log('info', 'setup written to', g.root, 'backup', backup || '(none)');
  return { root: g.root, bytes: bytes.length, backup };
}));

// The gauge ReadMe: "Setting Time and Date: On a PC save this file". The gauge takes its
// clock from ReadMe.txt's saved time, so we rewrite the file unchanged and stamp it now.
handle('gauge:setClock', 'Setting the gauge clock', (_e, root) => tracked(async () => {
  const g = await requireGauge(checkRoot(root));
  const p = path.join(g.root, 'ReadMe.txt');
  let content;
  try {
    const st = await fs.stat(p);
    if (st.size > README_MAX) throw new UserError('ReadMe.txt on the gauge is unexpectedly large, so it was left alone.');
    content = await fs.readFile(p);
  } catch (e) {
    if (e.code === 'ENOENT') throw new UserError('ReadMe.txt is missing from the gauge drive, so the clock cannot be set this way.');
    throw e;
  }
  await writeVerified(p, content);
  const now = new Date();
  await fs.utimes(p, now, now);
  log('info', 'clock set via ReadMe.txt at', now.toISOString());
  return { time: now.toISOString() };
}));

// ---------- setup files on the PC ----------
handle('file:loadSetup', 'Opening the setup file', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Load setup',
    filters: [{ name: 'RaceSense setup', extensions: ['bin'] }, { name: 'All files', extensions: ['*'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const st = await fs.stat(r.filePaths[0]);
  if (st.size !== SetupBin.SIZE) {
    throw new UserError(`${path.basename(r.filePaths[0])} is ${st.size.toLocaleString()} bytes. A RaceSense setup file is always ${SetupBin.SIZE} bytes, so this isn't one.`);
  }
  const buf = await fs.readFile(r.filePaths[0]);
  const check = SetupBin.inspect(buf);
  return { path: r.filePaths[0], config: SetupBin.decode(buf), warnings: check.warnings };
});

handle('file:saveSetup', 'Saving the setup file', async (_e, cfg) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Save setup',
    defaultPath: 'Setup.bin',
    filters: [{ name: 'RaceSense setup', extensions: ['bin'] }],
  });
  if (r.canceled || !r.filePath) return null;
  // write next to the target and rename, so an existing file is never left half written
  const tmp = `${r.filePath}.${process.pid}.tmp`;
  try {
    await writeVerified(tmp, SetupBin.encode(cfg));
    await fs.rename(tmp, r.filePath);
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
  return { path: r.filePath };
});

// ---------- firmware ----------
// The vendor tool copies the selected package to the gauge as App.bin.
// Packages carry the gauge ReadMe text and the string "RaceSense"; we check that
// before writing anything.
const FW_MIN = 16 * 1024;
const FW_MAX = 512 * 1024;

function checkFirmware(buf) {
  if (buf.length < FW_MIN || buf.length > FW_MAX) return `Size ${buf.length.toLocaleString()} bytes is outside the expected 16–512 KB.`;
  if (!buf.includes('RaceSense')) return 'It does not contain the RaceSense identifier.';
  return null;
}

// The package path is chosen here in the main process and never taken from the page, so a
// misbehaving page can't make the app copy some other file onto the gauge.
let pickedFirmware = null;

handle('firmware:pick', 'Opening the firmware package', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Select firmware package',
    filters: [{ name: 'Firmware package', extensions: ['bin'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  const st = await fs.stat(file);
  let problem;
  if (st.size < FW_MIN || st.size > FW_MAX) problem = `Size ${st.size.toLocaleString()} bytes is outside the expected 16–512 KB.`;
  else problem = checkFirmware(await fs.readFile(file));
  const m = path.basename(file).match(/(?:^|[^\d])(\d)(\d\d)(?:[^\d]*)\.bin$/i);
  pickedFirmware = problem ? null : file;
  return { path: file, size: st.size, looksValid: !problem, problem, version: m ? `${m[1]}.${m[2]}` : null };
});

handle('firmware:install', 'Installing firmware', (_e, root) => tracked(async () => {
  if (!pickedFirmware) throw new UserError('No firmware package selected.');
  const g = await requireGauge(checkRoot(root));
  const buf = await fs.readFile(pickedFirmware);
  const problem = checkFirmware(buf);
  if (problem) throw new UserError(`This doesn't look like a RaceSense firmware package. ${problem}`);
  const target = path.join(g.root, 'App.bin');
  await backupFromGauge(target, 'App');
  await writeVerified(target, buf);
  log('info', 'firmware copied', path.basename(pickedFirmware), buf.length);
  return { root: g.root, bytes: buf.length };
}));

// ---------- app info / support ----------
handle('app:info', 'Reading app info', () => ({
  name: APP_NAME,
  version: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  platform: `${process.platform} ${process.arch}`,
  logFile: logFile || path.join(app.getPath('userData'), 'racesense-studio.log'),
}));

handle('app:openLog', 'Opening the log', async () => {
  const p = logFile || path.join(app.getPath('userData'), 'racesense-studio.log');
  if (!fsSync.existsSync(p)) fsSync.writeFileSync(p, '');
  shell.showItemInFolder(p);
  return true;
});

// ---------- app updates ----------
handle('update:status', 'Checking for updates', () => updater.status());
handle('update:check', 'Checking for updates', () => updater.check());
handle('update:install', 'Installing the update', () => {
  if (writesInFlight > 0) throw new UserError('Wait for the gauge write to finish first.');
  if (!updater.install()) throw new UserError('No update is ready to install.');
  return true;
});

ipcMain.on('app:log', (e, level, msg) => trustedSender(e) && log(level === 'error' ? 'error' : 'warn', 'renderer', String(msg).slice(0, 2000)));
