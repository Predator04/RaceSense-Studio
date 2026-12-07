const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../src/shared/setupbin.js');

// Setup.bin files written by the original RaceSense tool, one setting changed per file
const SAMPLES = path.join(__dirname, 'fixtures');
const read = (n) => fs.readFileSync(path.join(SAMPLES, n));

test('baseline sample decodes to old-app defaults', () => {
  const c = S.decode(read('00_base.bin'));
  assert.equal(c.global.limitPresets, 7);
  assert.deepEqual(c.global.sessionLabels, ['FP1', 'FP2', 'Q', 'R1', 'R2', '', '', '']);
  assert.equal(c.presets[0].units, 'psi');
  assert.ok(Math.abs(c.presets[0].targetsPsi.RF - 30.02) < 0.01);
});

test('single-field samples decode to the field that was changed', () => {
  assert.equal(S.decode(read('01_car5.bin')).presets[0].carNumber, 5);
  assert.equal(S.decode(read('02_bar.bin')).presets[0].units, 'bar');
  assert.equal(S.decode(read('03_onlyP.bin')).presets[0].ordering, 'pressuresOnly');
  assert.equal(S.decode(read('04_high.bin')).presets[0].displayResolution, 'high');
  assert.equal(S.decode(read('06_liners.bin')).presets[0].tyreLabels, 'liners');
  assert.equal(S.decode(read('07_2tyres.bin')).presets[0].gaugeMode, 'twoTyres');
  assert.equal(S.decode(read('22_4tyres.bin')).presets[0].gaugeMode, 'fourTyres');
  assert.equal(S.decode(read('19_startLF.bin')).presets[0].startTyre, 3);
  assert.equal(S.decode(read('20_ccw.bin')).presets[0].direction, 'CCW');
  assert.equal(S.decode(read('10_tempOut.bin')).presets[0].tempStart, 'out');
  assert.equal(S.decode(read('11_dispOffset.bin')).presets[0].display, 'offset');
  assert.equal(S.decode(read('13_fahr.bin')).global.tempUnits, 'F');
  assert.equal(S.decode(read('36_ymd.bin')).global.dateFormat, 'ymd');
  assert.equal(S.decode(read('15_bright.bin')).global.brightness, 'bright');
  assert.equal(S.decode(read('24_limit3.bin')).global.limitPresets, 3);
  assert.equal(S.decode(read('25_sessABCD.bin')).global.sessionLabels[0], 'ABCD');
  assert.equal(S.decode(read('32_trackStart.bin')).presets[0].trackTemp, 'start');
  assert.equal(S.decode(read('38_p2car9.bin')).presets[1].carNumber, 9);
});

test('tyre slot order is RR, RF, LF, LR (kgf sample: RR=4 RF=3.57 LF=6 LR=5)', () => {
  const t = S.decode(read('37_rr4lr5lf6.bin')).presets[0].targetsPsi;
  const kgf = (k) => S.fromPsi(t[k], 'kgf');
  assert.ok(Math.abs(kgf('RR') - 4) < 0.01);
  assert.ok(Math.abs(kgf('LR') - 5) < 0.01);
  assert.ok(Math.abs(kgf('LF') - 6) < 0.01);
});

test('decode -> encode -> decode is stable for every sample', () => {
  for (const f of fs.readdirSync(SAMPLES).filter((n) => n.endsWith('.bin'))) {
    const c = S.decode(read(f));
    const again = S.decode(S.encode(c));
    assert.deepEqual(stripFloats(again), stripFloats(c), f);
  }
});

test('encode writes all four unit groups consistently and is 2048 bytes', () => {
  const c = S.defaultConfig();
  c.presets[0].targetsPsi = { RF: 29, RR: 31, LR: 32, LF: 28 };
  const b = S.encode(c);
  assert.equal(b.length, 2048);
  const dv = new DataView(b.buffer);
  const bar = dv.getFloat32(0x400 + 0x48 + 4, true); // bar group, slot 1 = RF
  assert.ok(Math.abs(bar - 29 / 14.5037738) < 1e-4);
  for (const u of S.UNITS) {
    c.presets[0].units = u;
    const d = S.decode(S.encode(c)).presets[0].targetsPsi;
    assert.ok(Math.abs(d.RF - 29) < 1e-3, u);
  }
});

function stripFloats(c) {
  return JSON.parse(JSON.stringify(c, (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 100) / 100 : v)));
}

test('vehicle types map to gauge modes and round-trip through Setup.bin', () => {
  const S = require('../src/shared/setupbin.js');
  const mk = (vehicle, t) => S.normalize({ presets: [{ vehicle, gaugeMode: 'fourTyres', targetsPsi: t }] });
  // motorcycle: 2-tyre mode, front in RF, rear in RR, unused slots mirror them
  const moto = mk('motorcycle', { RF: 32, RR: 36, LF: 10, LR: 10 });
  assert.equal(moto.presets[0].gaugeMode, 'twoTyres');
  assert.deepEqual(moto.presets[0].targetsPsi, { RR: 36, RF: 32, LF: 32, LR: 36 });
  assert.equal(S.decode(S.encode(moto)).presets[0].vehicle, 'motorcycle');
  // drag: left rear measured at F. (RF), right rear at R. (RR)
  const drag = mk('drag', { RF: 12, RR: 13, LF: 30, LR: 30 });
  assert.equal(drag.presets[0].gaugeMode, 'twoTyres');
  assert.deepEqual(drag.presets[0].targetsPsi, { RR: 13, RF: 12, LF: 12, LR: 12 });
  assert.equal(S.decode(S.encode(drag)).presets[0].vehicle, 'drag');
  // car stays 4-tyre; a car can't be in 2-tyre mode
  assert.equal(mk('car', {}).presets[0].gaugeMode, 'fourTyres');
  assert.equal(S.normalize({ presets: [{ vehicle: 'car', gaugeMode: 'twoTyres' }] }).presets[0].vehicle, 'motorcycle');
  // old saves without a vehicle get one from the mode
  assert.equal(S.normalize({ presets: [{ gaugeMode: 'gauge' }] }).presets[0].vehicle, 'car');
});

test('P + T (pressures with temps) is shown and saved as P first', () => {
  const c = S.defaultConfig();
  assert.equal(c.presets[0].ordering, 'pressuresFirst');
  c.presets[0].ordering = 'pressuresWithTemps';
  assert.equal(S.normalize(c).presets[0].ordering, 'pressuresFirst');
  assert.equal(S.decode(S.encode(c)).presets[0].ordering, 'pressuresFirst');
});
