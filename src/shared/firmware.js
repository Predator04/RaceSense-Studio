/*
 * RaceSense gauge firmware packages and the App.bin image the gauge's bootloader expects.
 * Worked out from the bootloader carried inside rebooter v1.44 (see docs/FIRMWARE_UPDATE.md).
 *
 * Flash (STM32, 2 KB pages):
 *   0x08000000  bootloader (23 pages)
 *   0x0800B800  App.bin starts here. First 12 bytes are a header the bootloader checks:
 *                 +0 number of 32-bit words to check, +4 expected CRC, +8 CRC start value
 *   0x0800BA00  firmware vector table and code (App.bin offset 0x200)
 *   ...         App.bin is 65,536 bytes and ends at 0x0801B800
 *
 * Before starting the firmware the bootloader runs a CRC (poly 0x04C11DB7, MSB first, bytes in
 * memory order, final XOR 0xFFFFFFFF) over the words from 0x0800BA00 and compares it with the
 * header. If they differ it stays in its USB mode, so the gauge can always be reflashed.
 *
 * A package from Fastmate (firmware_144.bin, rebooter144.bin) is: the gauge ReadMe text,
 * padded to 0x1000 bytes, then the program, linked to run at 0x0800BA00. The header bytes are
 * not in the package; they have to be computed when it is installed.
 */
'use strict';

const PKG_README = 0x1000;     // program starts here in a package
const APP_SIZE = 0x10000;      // App.bin on the gauge drive
const APP_CODE = 0x200;        // program starts here in App.bin
const APP_BASE = 0x0800B800;   // App.bin offset 0 in flash
const VTOR = APP_BASE + APP_CODE;
const APP_END = APP_BASE + APP_SIZE;
const MAX_CODE = APP_SIZE - APP_CODE;
const CRC_INIT = 0xFFFFFFFF;

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 24;
    for (let k = 0; k < 8; k++) c = (c & 0x80000000) ? ((c << 1) ^ 0x04C11DB7) : (c << 1);
    t[i] = c >>> 0;
  }
  return t;
})();

/** The bootloader's CRC: bytes in memory order, MSB-first table, start value `init`, result inverted. */
function crc(bytes, init = CRC_INIT) {
  let c = init >>> 0;
  for (let i = 0; i < bytes.length; i++) c = (TABLE[(bytes[i] ^ (c >>> 24)) & 0xFF] ^ (c << 8)) >>> 0;
  return (~c) >>> 0;
}

const has = (buf, s) => buf.includes(Buffer.from(s, 'latin1'));

/**
 * Check a package file. Returns {ok, kind: 'firmware'|'rebooter', codeBytes, problem}.
 * `kind` is a best guess from the program's own screen text.
 */
function inspectPackage(buf) {
  buf = Buffer.from(buf);
  const fail = (problem) => ({ ok: false, problem });
  if (buf.length <= PKG_README + 0x200) return fail(`It is only ${buf.length.toLocaleString()} bytes; a gauge package is around 60–70 KB.`);
  const code = buf.length - PKG_README;
  if (code > MAX_CODE) return fail(`The program part is ${code.toLocaleString()} bytes, more than the ${MAX_CODE.toLocaleString()} bytes the gauge has room for.`);
  if (!has(buf.subarray(0, PKG_README), 'RaceSense') && !has(buf.subarray(0, PKG_README), 'Time and Date')) {
    return fail('It does not start with the RaceSense ReadMe text.');
  }
  const sp = buf.readUInt32LE(PKG_README);
  const reset = buf.readUInt32LE(PKG_README + 4);
  if (sp < 0x20000000 || sp > 0x20040000 || sp % 4) return fail('Its program does not start with a valid stack address.');
  if (!(reset & 1) || reset < VTOR || reset >= VTOR + code) return fail('Its program is not built for the gauge (start address outside the app area).');
  const kind = has(buf, 'Rebooter') && has(buf, 'Done %d') ? 'rebooter' : 'firmware';
  return { ok: true, kind, codeBytes: code, stack: sp, reset };
}

/** Build the exact 65,536 bytes to write over App.bin. Throws if the package isn't usable. */
function buildAppImage(pkg) {
  pkg = Buffer.from(pkg);
  const info = inspectPackage(pkg);
  if (!info.ok) throw new Error(info.problem);
  const img = Buffer.alloc(APP_SIZE, 0xFF);
  img.fill(0, 0, APP_CODE);
  pkg.copy(img, APP_CODE, PKG_README);
  const words = Math.ceil(info.codeBytes / 4);
  const body = img.subarray(APP_CODE, APP_CODE + words * 4);
  img.writeUInt32LE(words, 0);
  img.writeUInt32LE(crc(body, CRC_INIT), 4);
  img.writeUInt32LE(CRC_INIT, 8);
  return img;
}

/**
 * What the bootloader will decide about an App.bin image (as it will sit in flash).
 * Returns {boots, reason}.
 */
function bootCheck(img) {
  img = Buffer.from(img);
  if (img.length < APP_CODE + 8) return { boots: false, reason: 'image too short' };
  const n = img.readUInt32LE(0);
  if (n >= 0x10000) return { boots: false, reason: 'word count too large' };
  if (APP_CODE + n * 4 > img.length) return { boots: false, reason: 'word count past end of App.bin' };
  const want = img.readUInt32LE(4);
  const got = crc(img.subarray(APP_CODE, APP_CODE + n * 4), img.readUInt32LE(8));
  if (got !== want) return { boots: false, reason: `CRC ${got.toString(16)} does not match header ${want.toString(16)}` };
  const sp = img.readUInt32LE(APP_CODE);
  const reset = img.readUInt32LE(APP_CODE + 4);
  if (sp < 0x20000000 || sp > 0x20040000) return { boots: false, reason: 'no valid stack address at 0x0800BA00' };
  if (!(reset & 1) || reset < VTOR || reset >= APP_END) return { boots: false, reason: 'reset address outside the app area' };
  return { boots: true, words: n };
}

/**
 * Turn a saved 64 KB App.bin (a backup read off the gauge, or an image this app installed) back
 * into something safe to write. Returns {ok, image, kind, verified, codeBytes} or {ok:false, problem}.
 *
 * Reading App.bin from the gauge returns an info block in place of the header (sector 5), so a
 * backup's header can't be trusted. The code from 0x200 on is a straight copy of flash, so the
 * header is recomputed over it. `verified` is true only when the saved header already matched
 * (an image the app wrote itself), i.e. the code is known to be complete.
 */
function imageFromBackup(buf) {
  buf = Buffer.from(buf);
  const fail = (problem) => ({ ok: false, problem });
  if (buf.length !== APP_SIZE) return fail(`It is ${buf.length.toLocaleString()} bytes; an App.bin backup is exactly ${APP_SIZE.toLocaleString()}.`);
  const code = buf.subarray(APP_CODE);
  let end = code.length;
  while (end > 0 && code[end - 1] === 0xFF) end--;
  if (end < 0x200) return fail('It is blank: there was no firmware on the gauge when it was saved.');
  const sp = code.readUInt32LE(0);
  const reset = code.readUInt32LE(4);
  if (sp < 0x20000000 || sp > 0x20040000 || sp % 4) return fail('It does not start with a valid stack address, so it is not gauge firmware.');
  if (!(reset & 1) || reset < VTOR || reset >= VTOR + end) return fail('Its start address is outside the program, so it is not gauge firmware.');
  const kind = has(buf, 'Rebooter') && has(buf, 'Done %d') ? 'rebooter' : 'firmware';
  const verified = bootCheck(buf).boots;
  const words = Math.ceil(end / 4);
  const img = Buffer.from(buf);
  img.fill(0, 0, APP_CODE);
  img.writeUInt32LE(words, 0);
  img.writeUInt32LE(crc(img.subarray(APP_CODE, APP_CODE + words * 4), CRC_INIT), 4);
  img.writeUInt32LE(CRC_INIT, 8);
  return { ok: true, image: img, kind, verified, codeBytes: end };
}

module.exports = {
  inspectPackage, buildAppImage, imageFromBackup, bootCheck, crc,
  APP_SIZE, APP_CODE, APP_BASE, VTOR, PKG_README, PAGE: 0x800,
};
