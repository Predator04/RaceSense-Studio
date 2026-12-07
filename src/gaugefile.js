/*
 * Writing files on the gauge's USB drive.
 *
 * The drive is not a real disk. The gauge's bootloader makes up a small FAT12 disk in RAM and
 * maps fixed sectors straight onto flash: App.bin's sectors onto the firmware area and
 * Setup.bin's onto the settings page. Writes anywhere else are thrown away. So:
 *
 *  - A file must be overwritten in place. Writing a new file and renaming it (or truncating
 *    and rewriting) can put the data in sectors the gauge ignores.
 *  - The bootloader erases a 2 KB flash page when a write starts at the first sector of that
 *    page, then programs one 512-byte sector at a time. Each page therefore has to be written
 *    from its start, in order, in one go. We write page by page and flush after each one.
 *  - Any change to the drive's directory makes the bootloader set the gauge clock from
 *    ReadMe.txt's saved time. After writing we stamp ReadMe.txt with the current time so the
 *    clock isn't put back to whenever ReadMe.txt was last saved.
 */
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const PAGE = 0x800;

class GaugeWriteError extends Error {
  /** `nothingWritten`: the file was left untouched (e.g. wrong size), so there is nothing to undo. */
  constructor(message, { nothingWritten = false } = {}) { super(message); this.nothingWritten = nothingWritten; }
}

/**
 * Overwrite `target` in place with `bytes`, page by page. The file must already exist with
 * exactly this size (the gauge's files have fixed sizes). `onProgress(done, total)` is optional.
 */
async function writeInPlace(target, bytes, { onProgress, compareFrom = 0 } = {}) {
  bytes = Buffer.from(bytes);
  let st;
  try {
    st = await fs.stat(target);
  } catch (e) {
    if (e.code === 'ENOENT') throw new GaugeWriteError(`${path.basename(target)} is missing from the gauge drive.`, { nothingWritten: true });
    throw e;
  }
  if (st.size !== bytes.length) {
    throw new GaugeWriteError(`${path.basename(target)} on the gauge is ${st.size.toLocaleString()} bytes, not the expected ${bytes.length.toLocaleString()}. Nothing was written.`, { nothingWritten: true });
  }
  const fh = await fs.open(target, 'r+'); // r+ never truncates, so the file keeps its sectors
  try {
    for (let off = 0; off < bytes.length; off += PAGE) {
      const chunk = bytes.subarray(off, Math.min(off + PAGE, bytes.length));
      let done = 0;
      while (done < chunk.length) {
        const { bytesWritten } = await fh.write(chunk, done, chunk.length - done, off + done);
        if (!bytesWritten) throw new GaugeWriteError('The gauge drive stopped accepting data.');
        done += bytesWritten;
      }
      await fh.sync(); // push this page to the gauge before starting the next one
      if (onProgress) onProgress(Math.min(off + PAGE, bytes.length), bytes.length);
    }
  } finally {
    await fh.close();
  }
  // Windows may answer this from its cache, so it proves what was sent, not what is in flash.
  const back = await fs.readFile(target);
  if (back.length !== bytes.length || !back.subarray(compareFrom).equals(bytes.subarray(compareFrom))) {
    throw new GaugeWriteError(`${path.basename(target)} did not read back the same after writing.`);
  }
}

/** Stamp ReadMe.txt with the current time (this is also how the gauge clock is set). */
async function stampReadme(root, when = new Date()) {
  const p = path.join(root, 'ReadMe.txt');
  await fs.utimes(p, when, when);
  return p;
}

module.exports = { writeInPlace, stampReadme, GaugeWriteError, PAGE };
