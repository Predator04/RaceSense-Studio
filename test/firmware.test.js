const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const F = require('../src/shared/firmware.js');
const { writeInPlace, GaugeWriteError } = require('../src/gaugefile.js');

// Real Fastmate packages, if this checkout has the reverse-engineering folder next to it.
// They are not in the app repo, so these tests fall back to a synthetic package.
const VENDOR = path.join(__dirname, '..', '..', 're', 'vendor');
const REAL = {
  firmware: path.join(VENDOR, 'firmware', 'x', 'firmware_144.bin'),
  rebooter: path.join(VENDOR, 'rebooter', 'x', 'rebooter144.bin'),
};

function syntheticPackage(codeLen = 60000, marker = '') {
  const readme = Buffer.alloc(F.PKG_README, 0);
  readme.write('RaceSense Tyre Gauge\r\nTime and Date\r\n', 'latin1');
  const code = Buffer.alloc(codeLen);
  for (let i = 0; i < codeLen; i++) code[i] = (i * 31 + 7) & 0xFF;
  code.writeUInt32LE(0x20010000, 0);       // stack
  code.writeUInt32LE(F.VTOR + 0x1C1, 4);   // reset handler (thumb)
  if (marker) code.write(marker, 0x400, 'latin1');
  return Buffer.concat([readme, code]);
}

function packages() {
  const out = [['synthetic firmware', syntheticPackage()], ['synthetic rebooter', syntheticPackage(50001, 'Rebooter\0Done %d\0')]];
  for (const [k, p] of Object.entries(REAL)) if (fs.existsSync(p)) out.push([`real ${k}`, fs.readFileSync(p)]);
  return out;
}

// Bit-by-bit CRC written from the bootloader's loop, independent of the table in firmware.js.
function crcBitwise(bytes, init) {
  let c = init >>> 0;
  for (const b of bytes) {
    c = (c ^ (b << 24)) >>> 0;
    for (let k = 0; k < 8; k++) c = (c & 0x80000000) ? (((c << 1) ^ 0x04C11DB7) >>> 0) : ((c << 1) >>> 0);
  }
  return (~c) >>> 0;
}

/**
 * The gauge's flash behind App.bin, driven the way the bootloader's STORAGE_Write does it:
 * one 512-byte sector at a time; a sector starting on a 2 KB page boundary erases that page
 * first; programming can only clear bits (flash AND data).
 */
class GaugeFlash {
  constructor(initial) { this.mem = Buffer.from(initial || Buffer.alloc(F.APP_SIZE, 0xFF)); }
  writeSector(fileOffset, data) {
    if (fileOffset >= F.APP_SIZE) return; // sectors past App.bin's 128 are ignored
    if (fileOffset % F.PAGE === 0) this.mem.fill(0xFF, fileOffset, fileOffset + F.PAGE);
    for (let i = 0; i < 512 && fileOffset + i < F.APP_SIZE; i++) this.mem[fileOffset + i] &= data[i];
  }
  /** Write a whole file the way Windows sends it: sector by sector, in order. */
  writeFile(bytes, { stopAfter = Infinity } = {}) {
    for (let off = 0, n = 0; off < bytes.length && n < stopAfter; off += 512, n++) {
      const s = Buffer.alloc(512, 0); bytes.copy(s, 0, off, Math.min(off + 512, bytes.length));
      this.writeSector(off, s);
    }
  }
}

test('CRC matches CRC-32/BZIP2 check value and a bit-by-bit version', () => {
  assert.strictEqual(F.crc(Buffer.from('123456789')), 0xFC891918);
  const r = Buffer.from(Array.from({ length: 777 }, (_, i) => (i * 97) & 0xFF));
  for (const init of [0xFFFFFFFF, 0, 0x12345678]) assert.strictEqual(F.crc(r, init), crcBitwise(r, init));
});

test('inspectPackage accepts packages and tells firmware from rebooter', () => {
  for (const [name, pkg] of packages()) {
    const info = F.inspectPackage(pkg);
    assert.ok(info.ok, `${name}: ${info.problem}`);
    assert.strictEqual(info.kind, name.includes('rebooter') ? 'rebooter' : 'firmware', name);
  }
});

test('inspectPackage rejects junk', () => {
  assert.strictEqual(F.inspectPackage(Buffer.alloc(100)).ok, false);
  assert.strictEqual(F.inspectPackage(Buffer.alloc(70000)).ok, false); // no ReadMe
  const big = syntheticPackage(F.APP_SIZE); // program bigger than the app area
  assert.strictEqual(F.inspectPackage(big).ok, false);
  const badReset = syntheticPackage(); badReset.writeUInt32LE(0x08000101, F.PKG_README + 4);
  assert.strictEqual(F.inspectPackage(badReset).ok, false);
  const badSp = syntheticPackage(); badSp.writeUInt32LE(0x12345678, F.PKG_README);
  assert.strictEqual(F.inspectPackage(badSp).ok, false);
});

test('built App.bin image passes the bootloader check (bit-by-bit CRC too)', () => {
  for (const [name, pkg] of packages()) {
    const img = F.buildAppImage(pkg);
    assert.strictEqual(img.length, F.APP_SIZE, name);
    const r = F.bootCheck(img);
    assert.ok(r.boots, `${name}: ${r.reason}`);
    const n = img.readUInt32LE(0);
    assert.strictEqual(crcBitwise(img.subarray(F.APP_CODE, F.APP_CODE + n * 4), img.readUInt32LE(8)), img.readUInt32LE(4), name);
    // program bytes land exactly at 0x0800BA00
    assert.ok(img.subarray(F.APP_CODE, F.APP_CODE + 64).equals(pkg.subarray(F.PKG_README, F.PKG_README + 64)), name);
  }
});

test('writing the image over old firmware, sector by sector, leaves a bootable gauge', () => {
  const [, oldPkg] = packages()[0];
  for (const [name, pkg] of packages()) {
    const flash = new GaugeFlash(F.buildAppImage(oldPkg));
    flash.writeFile(F.buildAppImage(pkg));
    assert.ok(flash.mem.equals(F.buildAppImage(pkg)), `${name}: flash differs from the image`);
    assert.ok(F.bootCheck(flash.mem).boots, name);
  }
});

test('an interrupted write never boots half-old firmware (gauge stays in USB mode)', () => {
  const pkgs = packages();
  const oldImg = F.buildAppImage(pkgs[0][1]);
  const newImg = F.buildAppImage(pkgs[1][1]);
  const checked = F.APP_CODE + newImg.readUInt32LE(0) * 4;
  for (let stop = 1; stop < F.APP_SIZE / 512; stop++) {
    const flash = new GaugeFlash(oldImg);
    flash.writeFile(newImg, { stopAfter: stop });
    const r = F.bootCheck(flash.mem);
    if (stop * 512 < checked) assert.strictEqual(r.boots, false, `stopped after ${stop} sectors`);
    // once every checked byte is in, booting is fine: it runs exactly the new program
    else assert.ok(r.boots && flash.mem.subarray(0, checked).equals(newImg.subarray(0, checked)), `stop ${stop}`);
  }
});

test('the old method (copy the whole package as App.bin) would not boot', () => {
  for (const [name, pkg] of packages()) {
    const flash = new GaugeFlash();
    flash.writeFile(pkg); // ReadMe lands on the header, program 0x1000 too far up
    assert.strictEqual(F.bootCheck(flash.mem).boots, false, name);
  }
});

/** What reading App.bin off the gauge gives: flash, except sector 5 (header) is an info block. */
function readOffGauge(img) {
  const b = Buffer.from(img);
  b.fill(0, 0, 512);
  b.write('RS\x01\x2c\x09\x00\x00\x00\x40\x00\x00\x00', 0, 'latin1');
  return b;
}

test('restore: a backup read off the gauge is rebuilt into a bootable image of the same program', () => {
  for (const [name, pkg] of packages()) {
    if (name.includes('rebooter')) continue;
    const orig = F.buildAppImage(pkg);
    const backup = readOffGauge(orig);
    assert.strictEqual(F.bootCheck(backup).boots, false, `${name}: raw backup header should not pass`);
    const r = F.imageFromBackup(backup);
    assert.ok(r.ok, `${name}: ${r.problem}`);
    assert.strictEqual(r.kind, 'firmware');
    assert.strictEqual(r.verified, false);
    assert.ok(F.bootCheck(r.image).boots, name);
    assert.ok(r.image.subarray(F.APP_CODE).equals(orig.subarray(F.APP_CODE)), `${name}: program changed`);
    // and through the emulated gauge, over a different firmware
    const flash = new GaugeFlash(F.buildAppImage(packages()[1][1]));
    flash.writeFile(r.image);
    assert.ok(F.bootCheck(flash.mem).boots, name);
  }
});

test('restore: an image this app installed is marked verified', () => {
  const r = F.imageFromBackup(F.buildAppImage(syntheticPackage()));
  assert.ok(r.ok && r.verified && F.bootCheck(r.image).boots);
});

test('restore: blank, wrong-size, junk and Rebooter backups are handled', () => {
  assert.strictEqual(F.imageFromBackup(Buffer.alloc(F.APP_SIZE, 0xFF)).ok, false);
  assert.strictEqual(F.imageFromBackup(Buffer.alloc(F.APP_SIZE, 0)).ok, false);
  assert.strictEqual(F.imageFromBackup(Buffer.alloc(1000)).ok, false);
  assert.strictEqual(F.imageFromBackup(syntheticPackage()).ok, false); // a package, not an App.bin
  const reb = F.imageFromBackup(readOffGauge(F.buildAppImage(syntheticPackage(50001, 'Rebooter\0Done %d\0'))));
  assert.ok(reb.ok);
  assert.strictEqual(reb.kind, 'rebooter'); // main.js refuses to restore this
});

test('writeInPlace overwrites without truncating and refuses a size mismatch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-fw-'));
  try {
    const target = path.join(dir, 'App.bin');
    fs.writeFileSync(target, Buffer.alloc(F.APP_SIZE, 0xAA));
    const ino = fs.statSync(target).ino;
    const img = F.buildAppImage(syntheticPackage());
    const progress = [];
    await writeInPlace(target, img, { onProgress: (d) => progress.push(d), compareFrom: F.APP_CODE });
    assert.ok(fs.readFileSync(target).equals(img));
    assert.strictEqual(fs.statSync(target).ino, ino, 'same file, not a replacement');
    assert.strictEqual(progress.length, F.APP_SIZE / F.PAGE);
    assert.strictEqual(progress.at(-1), F.APP_SIZE);

    fs.writeFileSync(target, Buffer.alloc(1000, 0xAA));
    await assert.rejects(writeInPlace(target, img), GaugeWriteError);
    assert.strictEqual(fs.statSync(target).size, 1000, 'nothing written on mismatch');
    await assert.rejects(writeInPlace(path.join(dir, 'missing.bin'), img), GaugeWriteError);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
