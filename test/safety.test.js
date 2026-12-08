const test = require('node:test');
const assert = require('node:assert');
const S = require('../src/shared/setupbin.js');
const M = require('../src/shared/gaugemessages.js');

test('normalize turns junk into a valid default config', () => {
  for (const junk of [null, undefined, 42, 'x', [], { global: 5, presets: 'no' }]) {
    const c = S.normalize(junk);
    assert.equal(c.presets.length, S.MAX_PRESETS);
    assert.equal(c.global.sessionLabels.length, 8);
    assert.equal(S.encode(c).length, S.SIZE);
  }
});

test('normalize clamps out-of-range and wrong-type values', () => {
  const c = S.normalize({
    global: { brightness: 'nuclear', limitPresets: 99, sessionLabels: ['TOOLONG', 7, null] },
    presets: [{ units: 'furlongs', carNumber: 900, startTyre: -3, targetsPsi: { RF: 500, RR: -1, LR: NaN, LF: 'x' } }],
  });
  assert.equal(c.global.brightness, 'medium');
  assert.equal(c.global.limitPresets, 7);
  assert.deepEqual(c.global.sessionLabels.slice(0, 3), ['TOOL', '7', '']);
  const p = c.presets[0];
  assert.equal(p.units, 'psi');
  assert.equal(p.carNumber, 255);
  assert.equal(p.startTyre, 0);
  assert.equal(p.targetsPsi.RF, 99.9);
  assert.equal(p.targetsPsi.RR, 4);
  assert.equal(p.targetsPsi.LR, 30);
  assert.equal(p.targetsPsi.LF, 30);
});

test('targets at the edge of every unit range survive encode/decode unchanged', () => {
  for (const unit of S.UNITS) {
    for (const v of [S.RANGE[unit].min, S.RANGE[unit].max]) {
      const c = S.defaultConfig();
      c.presets[0].units = unit;
      c.presets[0].targetsPsi = { RF: S.toPsi(v, unit), RR: S.toPsi(v, unit), LR: S.toPsi(v, unit), LF: S.toPsi(v, unit) };
      const back = S.decode(S.encode(c)).presets[0];
      const got = S.fromPsi(back.targetsPsi.RF, unit);
      assert.ok(Math.abs(got - v) < 1e-3, `${unit} ${v} came back as ${got}`);
    }
  }
});

test('inspect flags files that are not RaceSense setups', () => {
  assert.equal(S.inspect(new Uint8Array(100)).ok, false);
  assert.ok(S.inspect(new Uint8Array(S.SIZE)).warnings.some((w) => /empty/.test(w)));
  const good = S.encode(S.defaultConfig());
  assert.deepEqual(S.inspect(good), { ok: true, warnings: [] });
  const bad = good.slice(); bad[5] = 1;
  assert.ok(S.inspect(bad).warnings.length > 0);
});

test('gauge step and fault decoding', () => {
  assert.equal(M.step('46').name, 'Checking pressure sensor');
  assert.equal(M.step('LAST 4C').code, 0x4c);
  assert.equal(M.step('zz'), null);
  assert.equal(M.step('4G'), null); // partial hex is rejected, not read as 4
  assert.equal(M.faults('FF').value, 0xff); // a bare FF is the value FF, not "F" + "F"
  assert.equal(M.faults('F03').value, 3);
  assert.equal(M.step('99').name, 'Unknown step');
  const f = M.faults('F03');
  assert.deepEqual(f.known.map((x) => x.bit), [1, 2]);
  assert.equal(f.unknown, 0);
  assert.equal(M.faults('80').unknown, 0);
});

test('writing over the gauge file keeps bytes the app does not model', () => {
  const fs = require('node:fs'), path = require('node:path');
  const dir = path.join(__dirname, 'fixtures');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.bin'))) {
    const orig = fs.readFileSync(path.join(dir, f));
    const cfg = S.decode(orig);
    const out = S.encode(cfg, orig);
    assert.deepEqual(S.decode(out), cfg, f);
    // block 6 +0x1c (0x6EC) is not modelled; the original tool's value must survive
    assert.equal(out[0x6ec], orig[0x6ec], f);
    // an unknown byte set on the gauge survives an edit
    const odd = Buffer.from(orig); odd[0x48f] = 0x5a;
    const edited = S.encode({ ...cfg, global: { ...cfg.global, sessionLabels: ['A', 'B', '', '', '', '', '', ''] } }, odd);
    assert.equal(edited[0x48f], 0x5a, f);
    assert.deepEqual(S.decode(edited).global.sessionLabels, ['A', 'B', '', '', '', '', '', ''], `${f}: old label characters leaked`);
  }
});

test("Fastmate's NoSetup.bin decodes as locked and the lock round-trips byte for byte", () => {
  const fs = require('node:fs'), path = require('node:path');
  const base = S.encode(S.defaultConfig());
  assert.equal(S.decode(base).global.setupLocked, false);
  const locked = S.encode({ ...S.defaultConfig(), global: { ...S.defaultConfig().global, setupLocked: true } });
  const diff = [...locked].map((b, i) => (b !== base[i] ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(diff, [0x48e]); // exactly the one byte NoSetup.bin sets
  assert.equal(S.decode(locked).global.setupLocked, true);
  const ns = path.join(__dirname, '..', '..', 're', 'vendor', 'nosetup', 'NoSetup.bin');
  if (fs.existsSync(ns)) assert.equal(S.decode(fs.readFileSync(ns)).global.setupLocked, true);
  assert.equal(M.faults('FF').known.length, 8);
  assert.equal(M.step('LAST 12').name, 'Checking firmware');
});

test('Setup.bin read off a gauge (blank first sector) gives no warning', () => {
  const S = require('../src/shared/setupbin.js');
  const b = Buffer.from(S.encode(S.normalize({})));
  b.fill(0xff, 0, 512); // the bootloader never programs Setup.bin's first sector
  assert.deepEqual(S.inspect(b).warnings, []);
  b[600] = 7;
  assert.equal(S.inspect(b).warnings.length, 1);
});

test('gauge codes match firmware v1.44 (checked against the disassembly)', () => {
  const M = require('../src/shared/gaugemessages.js');
  assert.match(M.step('55').name, /switched off/i);
  assert.match(M.step('47').name, /stored data/i);
  assert.match(M.faults('F10').known[0].name, /memory chip/i);
  assert.match(M.faults('F80').known[0].name, /timed out/i);
  // every step listed on the Gauge messages page has an entry
  for (const c of [0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x4B, 0x4C, 0x4D, 0x50, 0x51, 0x52, 0x53, 0x54, 0x55, 0x56]) assert.ok(M.STEPS[c], c.toString(16));
});
