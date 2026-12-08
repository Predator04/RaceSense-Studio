const { app, BrowserWindow, ipcMain, dialog, shell, session, Menu } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const SetupBin = require('./shared/setupbin.js');
const Firmware = require('./shared/firmware.js');
const Readings = require('./shared/readings.js');
const { writeInPlace, stampReadme, GaugeWriteError } = require('./gaugefile.js');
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
    // keep the log small: past 1 MB move it to racesense-studio.old.log (keeping the lines just
    // before, which matter when sending it in) and start a new one. Checked every 50 lines.
    if (++log.lines % 50 === 1) {
      try {
        if (fsSync.statSync(logFile).size > 1024 * 1024) fsSync.renameSync(logFile, logFile.replace(/\.log$/, '.old.log'));
      } catch { /* new file */ }
    }
    fsSync.appendFileSync(logFile, line);
  } catch { /* logging must never crash the app */ }
}
log.lines = 0;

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
    // The installed app has no menu, so Electron's default shortcuts (Ctrl+R reload,
    // Ctrl+Shift+I developer tools) can't interrupt a write. Copy/paste in text boxes still work.
    if (app.isPackaged) Menu.setApplicationMenu(null);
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
  let forceClose = false;
  win.on('close', async (e) => {
    if (writesInFlight > 0 && !forceClose) {
      e.preventDefault();
      // a stuck USB drive could keep a write pending forever, so allow quitting anyway
      const r = await dialog.showMessageBox(win, {
        type: 'warning', title: APP_NAME, buttons: ['Wait', 'Close anyway'], defaultId: 0, cancelId: 0,
        message: 'Still writing to the gauge.',
        detail: 'Please wait a few seconds for it to finish. Closing now may leave a file on the gauge half written.',
      });
      if (r.response === 1) { forceClose = true; log('warn', 'closed during a gauge write'); win.close(); }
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

/**
 * Write a gauge file. The gauge only stores data written in place over the file's own sectors
 * (see gaugefile.js), so there is no temporary copy: if a write fails part way, `restore` (when
 * given) is written back the same way.
 */
async function writeGaugeFile(root, target, bytes, { restore, compareFrom } = {}) {
  let wrote = false;
  try {
    await writeInPlace(target, bytes, { compareFrom });
    wrote = true;
  } catch (e) {
    const msg = e instanceof GaugeWriteError ? e.message : friendly(e, 'Writing to the gauge');
    if (e instanceof GaugeWriteError && e.nothingWritten) { wrote = false; throw new UserError(msg); }
    wrote = true; // part of it may have gone in
    if (restore) {
      try {
        await writeInPlace(target, restore, { compareFrom });
        log('info', 'write failed, previous file put back:', target);
      } catch (e2) {
        log('error', 'could not put the previous file back', e2);
        throw new UserError(`${msg} The previous ${path.basename(target)} could not be put back either.`);
      }
      throw new UserError(`${msg} The previous ${path.basename(target)} was put back, so the gauge is as it was.`);
    }
    throw new UserError(msg);
  } finally {
    // the directory changed, which makes the gauge reload its clock from ReadMe.txt's time
    if (wrote) {
      clockWarning = null;
      await stampReadme(root).catch((e) => {
        log('warn', 'could not restamp ReadMe.txt', e);
        clockWarning = 'The gauge clock could not be kept up to date and may go back to an older time when you unplug. Use Set gauge clock.';
      });
    }
  }
  return { clockWarning };
}
let clockWarning = null;

// ---------- gauge drive detection ----------
// The gauge enumerates as a USB mass-storage drive holding Setup.bin / App.bin /
// RaceSense.CSV / ReadMe.txt (see firmware ReadMe). Only *removable* drives are looked at:
// internal disks, network shares and CD drives are never touched (a sleeping network drive
// could otherwise hang every scan, and a backup folder on a hard disk could be mistaken for
// the gauge).
const MARKERS = ['Setup.bin', 'App.bin', 'RaceSense.CSV'];

const run = (cmd, args, ms) => new Promise((resolve, reject) => {
  execFile(cmd, args, { windowsHide: true, timeout: ms }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
});

let driveCache = { letters: '', removable: [], at: 0 };
/**
 * Removable drive roots, e.g. ['E:\\']. Drive types are looked up when the set of letters
 * changes, and again every 15 s while none were found (Windows can report a new drive's type
 * a moment after its letter appears).
 */
async function removableDrives() {
  if (process.platform !== 'win32') return [];
  // Testing without a gauge, from source only (never in the installed app): treat these drive
  // letters as removable, e.g. a folder of copied gauge files given a letter with `subst`.
  if (!app.isPackaged && process.env.RACESENSE_TEST_DRIVES) {
    return process.env.RACESENSE_TEST_DRIVES.split(/[,;\s]+/).filter((d) => /^[A-Z]:$/i.test(d)).map((d) => `${d.toUpperCase()}\\`);
  }
  const out = await run('fsutil', ['fsinfo', 'drives'], 3000);
  const letters = (out.match(/[A-Z]:\\/gi) || []).map((s) => s.toUpperCase()).sort().join(',');
  const stale = !driveCache.removable.length && Date.now() - driveCache.at > 15000;
  if (letters !== driveCache.letters || stale) {
    // DriveType 2 = removable (language-independent, unlike fsutil's text)
    let ids;
    try {
      const json = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=2" | Select-Object -ExpandProperty DeviceID | ConvertTo-Json -Compress'], 15000);
      ids = [].concat(JSON.parse(json.trim() || '[]'));
    } catch (e) {
      // failed or unreadable: back off 15 s rather than starting PowerShell on every 3 s poll
      log('warn', 'drive type lookup failed', e.message);
      driveCache = { letters, removable: [], at: Date.now() };
      return [];
    }
    driveCache = { letters, removable: ids.filter((d) => typeof d === 'string' && /^[A-Z]:$/i.test(d)).map((d) => `${d.toUpperCase()}\\`), at: Date.now() };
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

// A drive that doesn't answer is left alone for a while: a timed-out check keeps running in
// the background, and polling it every 3 s would tie up Node's file threads.
const stalledUntil = new Map();

async function probeDrive(root) {
  if ((stalledUntil.get(root) || 0) > Date.now()) return null;
  try {
    await withTimeout(fs.access(root), 800);
  } catch (e) {
    if (e.code === 'ETIMEDOUT') stalledUntil.set(root, Date.now() + 30000);
    return null;
  }
  stalledUntil.delete(root);
  const found = [];
  for (const m of MARKERS) if (await exists(path.join(root, m))) found.push(m);
  // a real gauge's Setup.bin is always 2048 bytes; a USB stick with other files named the same isn't the gauge
  if (found.includes('Setup.bin')) {
    const st = await withTimeout(fs.stat(path.join(root, 'Setup.bin')), 1500).catch(() => null);
    if (!st || st.size !== SetupBin.SIZE) found.splice(found.indexOf('Setup.bin'), 1);
  }
  try {
    const txt = await withTimeout(readHead(path.join(root, 'ReadMe.txt'), 4096), 1500);
    if (txt.includes('RaceSense') || txt.includes('Setting Time and Date')) found.push('ReadMe.txt');
  } catch { /* no readme */ }
  return found.length >= 2 ? { root, files: found } : null;
}

let scanning = null;
let lastFound = null;
/** {root, files, others: [roots of any other gauge-like drives]} or null. */
function findGauge() {
  // While a gauge write runs, don't touch the drive: extra reads slow the bootloader down, and
  // one slow answer would mark the drive stalled and report the gauge as gone mid-write.
  if (writesInFlight > 0 && lastFound) return Promise.resolve(lastFound);
  // coalesce overlapping polls so a slow drive can't pile up scans
  if (!scanning) {
    scanning = (async () => {
      const roots = await removableDrives();
      const hits = (await Promise.all(roots.map((r) => probeDrive(r).catch(() => null)))).filter(Boolean);
      lastFound = hits.length ? { ...hits[0], others: hits.slice(1).map((h) => h.root) } : null;
      return lastFound;
    })().finally(() => { scanning = null; });
  }
  return scanning;
}

/** Find the gauge and make sure it is the drive the user saw (`expectedRoot`) and the only one. */
async function requireGauge(expectedRoot) {
  const g = await findGauge();
  if (!g) throw new UserError('Tire gauge not connected. Plug it in with the USB cable and wait for its drive to appear.');
  if (g.others.length) throw new UserError(`More than one gauge drive is connected (${[g.root, ...g.others].join(', ')}). Unplug the others and try again.`);
  if (expectedRoot !== undefined && g.root !== expectedRoot) {
    throw new UserError(`The gauge is now on ${g.root} instead of ${expectedRoot}. Check it is the right device and try again.`);
  }
  return g;
}

/** Keep a copy of a gauge file on this PC before it is overwritten. */
async function backupFromGauge(file, label) {
  let buf;
  try {
    buf = await fs.readFile(file);
  } catch (e) {
    if (e.code === 'ENOENT') return null; // nothing to back up
    throw e;
  }
  return saveBackup(buf, label, path.extname(file));
}

const backupDir = () => path.join(app.getPath('userData'), 'backups');

/** Save `buf` in the backups folder as `<label>-<time><ext>`, keeping the 30 newest per label. */
async function saveBackup(buf, label, ext) {
  const dir = backupDir();
  await fs.mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let dest = path.join(dir, `${label}-${stamp}${ext}`);
  for (let n = 2; await fs.stat(dest).then(() => true, () => false); n++) dest = path.join(dir, `${label}-${stamp}-${n}${ext}`);
  await fs.writeFile(dest, buf);
  // only this label's own files (App- must not count App-incomplete-…); names sort by time
  const mine = new RegExp(`^${label}-[0-9]{4}-`);
  const old = (await fs.readdir(dir)).filter((f) => mine.test(f)).sort().reverse().slice(30);
  await Promise.all(old.map((f) => fs.unlink(path.join(dir, f)).catch(() => {})));
  return dest;
}

/** Track writes in progress so the window can't be closed half way through one. */
let writesInFlight = 0;
async function tracked(fn) {
  // one gauge write at a time, enforced here (not just in the window, which can be reloaded)
  if (writesInFlight > 0) throw new UserError('Another gauge operation is still running. Wait for it to finish and try again.');
  writesInFlight++;
  try { return await fn(); } finally { writesInFlight--; }
}

const isRoot = (r) => r === undefined || (typeof r === 'string' && /^[A-Z]:\\$/.test(r));
function checkRoot(r) { if (!isRoot(r)) throw new UserError('Invalid drive.'); return r; }
/** Writes must name the drive the user saw, so a write can never go to some other gauge. */
function checkWriteRoot(r) { if (r === undefined) throw new UserError('No gauge drive given.'); return checkRoot(r); }

handle('gauge:find', 'Looking for the gauge', () => findGauge());

handle('gauge:readSetup', 'Reading the gauge', async (_e, root) => {
  if (writesInFlight > 0) throw new UserError('Wait for the current gauge operation to finish.');
  const g = await requireGauge(checkRoot(root));
  const buf = await fs.readFile(path.join(g.root, 'Setup.bin'));
  // a new or factory-reset gauge has a blank (all 0xFF) setup: show defaults with one clear note
  // instead of a screenful of "out of range" warnings
  if (buf.length && buf.filter((b) => b === 0xff).length / buf.length > 0.9) {
    log('info', 'gauge Setup.bin is blank; defaults shown');
    return { blank: true, config: SetupBin.defaultConfig(), warnings: ['the gauge has no setup yet, so default settings are shown. Change them and use Write to gauge.'] };
  }
  const check = SetupBin.inspect(buf);
  if (!check.ok) {
    throw new UserError(`The gauge's Setup.bin looks damaged. ${check.warnings.join(' ')} Write a fresh setup from this app, or use Open to load a backup from ${path.join(app.getPath('userData'), 'backups')}.`);
  }
  return { config: SetupBin.decode(buf), warnings: check.warnings };
});

handle('gauge:writeSetup', 'Writing to the gauge', (_e, cfg, root) => tracked(async () => {
  const g = await requireGauge(checkWriteRoot(root));
  const target = path.join(g.root, 'Setup.bin');
  const backup = await backupFromGauge(target, 'Setup');
  const previous = backup ? await fs.readFile(backup) : null;
  // change only the settings this app knows on top of the gauge's current file, so bytes the
  // gauge uses that we don't model yet are kept
  const bytes = SetupBin.encode(cfg, previous && SetupBin.inspect(previous).ok ? previous : null);
  const w = await writeGaugeFile(g.root, target, bytes, { restore: previous && previous.length === bytes.length ? previous : null });
  log('info', 'setup written to', g.root, 'backup', backup || '(none)');
  return { root: g.root, bytes: bytes.length, backup, warning: w.clockWarning };
}));

// The gauge ReadMe: "Setting Time and Date: On a PC save this file". The gauge takes its
// clock from ReadMe.txt's saved time, so we only stamp that time; the contents aren't touched.
handle('gauge:setClock', 'Setting the gauge clock', (_e, root) => tracked(async () => {
  const g = await requireGauge(checkWriteRoot(root));
  const p = path.join(g.root, 'ReadMe.txt');
  try {
    await fs.stat(p);
  } catch (e) {
    if (e.code === 'ENOENT') throw new UserError('ReadMe.txt is missing from the gauge drive, so the clock cannot be set this way.');
    throw e;
  }
  const now = new Date();
  await stampReadme(g.root, now);
  const st = await fs.stat(p);
  if (Math.abs(st.mtimeMs - now.getTime()) > 5000) throw new UserError('The gauge drive did not accept the new time. Unplug and reconnect the gauge, then try again.');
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
  // The gauge drive drops renamed files and resets its clock on directory changes, so it must be
  // written in place: send the user to Write to gauge instead.
  const g = await findGauge().catch(() => null);
  const roots = g ? [g.root, ...g.others] : [];
  if (roots.some((root) => path.resolve(r.filePath).toUpperCase().startsWith(root.toUpperCase()))) {
    throw new UserError('That is the gauge\'s own drive. Use "Write to gauge" to put a setup on the gauge; Save is for copies on this PC.');
  }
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

// ---------- readings (RaceSense.CSV) ----------
// The last log read is kept here, so Export writes exactly what was read (not what the page sends).
let lastLog = null;

function loadLog(buf, source, name) {
  if (buf.length > 1024 * 1024) throw new UserError(`${name} is too big to be a RaceSense log.`);
  let parsed;
  try {
    parsed = Readings.parseGaugeCsv(buf.toString('latin1'));
  } catch (e) {
    throw new UserError(`${name}: ${e.message}`);
  }
  lastLog = { source, name, raw: buf, ...parsed };
  return { source, name, layout: parsed.layout, readings: parsed.readings, skipped: parsed.skipped };
}

async function refuseGaugeDrive(filePath, what) {
  const g = await findGauge().catch(() => null);
  const roots = g ? [g.root, ...g.others] : [];
  if (roots.some((root) => path.resolve(filePath).toUpperCase().startsWith(root.toUpperCase()))) {
    throw new UserError(`That is the gauge's own drive, which only keeps its fixed files. Save the ${what} on this PC instead.`);
  }
}

async function saveFileSafely(filePath, bytes) {
  const tmp = `${filePath}.${process.pid}.tmp`;
  try {
    await writeVerified(tmp, bytes);
    await fs.rename(tmp, filePath);
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
}

handle('readings:readGauge', 'Reading the gauge log', async (_e, root) => {
  if (writesInFlight > 0) throw new UserError('Wait for the current gauge operation to finish.');
  const g = await requireGauge(checkRoot(root));
  let buf;
  try {
    buf = await fs.readFile(path.join(g.root, 'RaceSense.CSV'));
  } catch (e) {
    if (e.code === 'ENOENT') throw new UserError('RaceSense.CSV is missing from the gauge drive. Unplug the gauge, switch it off, and plug it in again.');
    throw e;
  }
  log('info', 'read RaceSense.CSV', buf.length, 'bytes from', g.root);
  return loadLog(buf, 'gauge-csv', 'RaceSense.CSV');
});

handle('readings:openCsv', 'Opening the log file', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open a saved RaceSense.CSV',
    filters: [{ name: 'RaceSense log', extensions: ['csv'] }, { name: 'All files', extensions: ['*'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const st = await fs.stat(r.filePaths[0]);
  if (st.size > 1024 * 1024) throw new UserError(`${path.basename(r.filePaths[0])} is too big to be a RaceSense log.`);
  return loadLog(await fs.readFile(r.filePaths[0]), 'csv-file', path.basename(r.filePaths[0]));
});

function stampName(prefix, ext) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${prefix}-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.${ext}`;
}

handle('readings:saveJson', 'Exporting readings', async () => {
  if (!lastLog) throw new UserError('Read the gauge log or open a CSV file first.');
  const r = await dialog.showSaveDialog(win, {
    title: 'Export readings as JSON',
    defaultPath: path.join(app.getPath('documents'), stampName('RaceSense-readings', 'json')),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (r.canceled || !r.filePath) return null;
  await refuseGaugeDrive(r.filePath, 'export');
  const doc = Readings.toExport(lastLog.readings, { exportedBy: `${APP_NAME} ${app.getVersion()}`, source: lastLog.source });
  await saveFileSafely(r.filePath, Buffer.from(`${JSON.stringify(doc, null, 2)}\n`, 'utf8'));
  log('info', 'exported', lastLog.readings.length, 'readings to', r.filePath);
  return { path: r.filePath, count: lastLog.readings.length };
});

handle('readings:saveCsv', 'Saving the log', async () => {
  if (!lastLog) throw new UserError('Read the gauge log first.');
  const r = await dialog.showSaveDialog(win, {
    title: 'Save a copy of RaceSense.CSV',
    defaultPath: path.join(app.getPath('documents'), stampName('RaceSense', 'csv')),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });
  if (r.canceled || !r.filePath) return null;
  await refuseGaugeDrive(r.filePath, 'copy');
  await saveFileSafely(r.filePath, lastLog.raw);
  return { path: r.filePath };
});

// ---------- firmware ----------
// A package (firmware_144.bin, rebooter144.bin) is ReadMe text + the program. The gauge wants
// a 64 KB App.bin image with a CRC header in front of the program (shared/firmware.js); the
// package itself is never copied as-is.
const FW_MAX = 512 * 1024;

function checkFirmware(buf) {
  const info = Firmware.inspectPackage(buf);
  return info.ok ? null : info.problem;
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
  let info = { ok: false, problem: `Size ${st.size.toLocaleString()} bytes is far too big for a gauge package.` };
  if (st.size <= FW_MAX) info = Firmware.inspectPackage(await fs.readFile(file));
  // firmware_144.bin, rebooter144.bin, firmware_v1.45.bin, firmware_144 (1).bin
  const m = path.basename(file).match(/(?:^|[^\d.])v?(\d)\.?(\d\d)(?![\d.]*\d)/i);
  if (writesInFlight > 0) throw new UserError('Wait for the current gauge operation to finish before choosing another file.');
  pickedFirmware = info.ok ? file : null;
  return {
    path: file, size: st.size, looksValid: info.ok, problem: info.problem || null,
    kind: info.kind || null, version: m ? `${m[1]}.${m[2]}` : null,
  };
});

handle('firmware:install', 'Installing firmware', (_e, root) => tracked(async () => {
  const pkgPath = pickedFirmware; // fixed for this install even if another file is picked meanwhile
  if (!pkgPath) throw new UserError('No firmware package selected.');
  const g = await requireGauge(checkWriteRoot(root));
  const buf = await fs.readFile(pkgPath);
  const info = Firmware.inspectPackage(buf);
  if (!info.ok) throw new UserError(`This doesn't look like a RaceSense firmware package. ${info.problem}`);
  const image = Firmware.buildAppImage(buf);
  const check = Firmware.bootCheck(image);
  if (!check.boots) throw new UserError(`The App.bin image failed its own check (${check.reason}). Nothing was written.`);
  const target = path.join(g.root, 'App.bin');
  // Reading App.bin gives the gauge's info block in place of the header; Restore recomputes it.
  const backup = await backupAppBin(target);
  const w = await writeFirmwareImage(g.root, target, image, 'install the package again');
  log('info', 'firmware written', path.basename(pkgPath), info.kind, `${check.words} words`, 'backup', backup || '(none)');
  // keep the exact image written: unlike a copy read off the gauge, its header proves it is complete
  if (info.kind === 'firmware') await saveBackup(image, 'Installed', '.bin').catch((e) => log('warn', 'could not keep installed image', e));
  return { root: g.root, bytes: image.length, kind: info.kind, warning: w.clockWarning };
}));

// Restore: write back a saved App.bin (a pre-install backup, or an image this app installed).
let pickedRestore = null;

// A firmware write that didn't finish leaves App.bin part new, part old. Restore recomputes the
// header, so a copy of that would pass the gauge's check and run broken code. The marker is set
// before every firmware write and cleared only once it has finished, and any App.bin copied off
// the gauge while it is set is named App-incomplete-… and refused by Restore.
const fwMarker = () => path.join(backupDir(), 'firmware-write-unfinished');
async function setFwMarker(on) {
  if (on) { await fs.mkdir(backupDir(), { recursive: true }); await fs.writeFile(fwMarker(), new Date().toISOString()); }
  else await fs.unlink(fwMarker()).catch(() => {});
}
async function backupAppBin(target) {
  const unfinished = await fs.stat(fwMarker()).then(() => true, () => false);
  return backupFromGauge(target, unfinished ? 'App-incomplete' : 'App');
}
async function writeFirmwareImage(root, target, image, again) {
  // refuse before touching anything (and before setting the marker) if App.bin isn't what we expect
  const st = await fs.stat(target).catch(() => null);
  if (!st) throw new UserError('App.bin is missing from the gauge drive. Nothing was written.');
  if (st.size !== image.length) throw new UserError(`App.bin on the gauge is ${st.size.toLocaleString()} bytes, not ${image.length.toLocaleString()}. Nothing was written.`);
  await setFwMarker(true);
  let r;
  try {
    // no `restore`: if this stops part way the CRC won't match, and the gauge stays in its USB
    // update mode until a complete image is written
    r = await writeGaugeFile(root, target, image, { compareFrom: Firmware.APP_CODE });
  } catch (e) {
    throw new UserError(`${e.message} The gauge will stay in USB update mode; ${again}.`);
  }
  await setFwMarker(false);
  return r;
}

handle('firmware:pickRestore', 'Opening the firmware backup', async () => {
  const dir = backupDir();
  await fs.mkdir(dir, { recursive: true });
  const r = await dialog.showOpenDialog(win, {
    title: 'Restore previous firmware: choose a saved App.bin',
    defaultPath: dir,
    filters: [{ name: 'Firmware backup', extensions: ['bin'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  const st = await fs.stat(file);
  const info = st.size === Firmware.APP_SIZE ? Firmware.imageFromBackup(await fs.readFile(file))
    : { ok: false, problem: `It is ${st.size.toLocaleString()} bytes; a firmware backup is exactly ${Firmware.APP_SIZE.toLocaleString()}. To install a Fastmate package, use "Choose package" instead.` };
  if (info.ok && /^App-incomplete-/i.test(path.basename(file))) {
    info.ok = false;
    info.problem = 'This copy was saved after a firmware write that did not finish, so it is part old, part new firmware. Pick an older backup or install a Fastmate package.';
  }
  if (info.ok && info.kind === 'rebooter') {
    info.ok = false;
    info.problem = 'This backup is the Rebooter, not firmware (it was saved between the two update steps). Pick an older backup.';
  }
  if (writesInFlight > 0) throw new UserError('Wait for the current gauge operation to finish before choosing another file.');
  pickedRestore = info.ok ? file : null;
  return {
    path: file, ok: info.ok, problem: info.problem || null, verified: !!info.verified,
    codeBytes: info.codeBytes || 0, saved: st.mtime.toISOString(),
  };
});

handle('firmware:restore', 'Restoring firmware', (_e, root) => tracked(async () => {
  const src = pickedRestore;
  if (!src) throw new UserError('No firmware backup selected.');
  if (/^App-incomplete-/i.test(path.basename(src))) throw new UserError('This copy was saved after a firmware write that did not finish. Pick an older backup.');
  const g = await requireGauge(checkWriteRoot(root));
  const info = Firmware.imageFromBackup(await fs.readFile(src));
  if (!info.ok || info.kind !== 'firmware') throw new UserError(`This backup can't be restored. ${info.problem || ''}`.trim());
  const check = Firmware.bootCheck(info.image);
  if (!check.boots) throw new UserError(`The rebuilt App.bin failed its own check (${check.reason}). Nothing was written.`);
  const target = path.join(g.root, 'App.bin');
  const backup = await backupAppBin(target);
  const w = await writeFirmwareImage(g.root, target, info.image, 'restore again or install a package');
  log('info', 'firmware restored from', path.basename(src), `${check.words} words`, info.verified ? 'verified' : 'unverified', 'backup', backup || '(none)');
  return { root: g.root, verified: info.verified, warning: w.clockWarning };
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

ipcMain.on('app:log', (e, level, msg) => trustedSender(e) && log(['error', 'warn', 'info'].includes(level) ? level : 'warn', 'renderer', String(msg).slice(0, 2000)));
