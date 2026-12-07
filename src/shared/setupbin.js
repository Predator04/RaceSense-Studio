/*
 * RaceSense Tyre Gauge Setup.bin codec.
 * Format: see re/SETUP_BIN_FORMAT.md (2048 bytes, LE, 7 preset blocks of 0x90 at 0x400).
 * Works in Node (require) and in the renderer (window.SetupBin).
 */
(function (root) {
  'use strict';

  const SIZE = 2048;
  const BASE = 0x400;
  const STRIDE = 0x90;
  const MAX_PRESETS = 7;

  const UNITS = ['psi', 'bar', 'kPa', 'kgf'];
  const MODES = { gauge: 0, fourTyres: 2, twoTyres: 4 };
  const START_TYRE = ['RF', 'RR', 'LR', 'LF'];
  const ORDERING = ['pressuresWithTemps', 'tempsFirst', 'pressuresFirst', 'tempsOnly', 'pressuresOnly'];
  const TRACK_TEMP = ['user', 'end', 'start'];
  const TYRE_LABELS = ['none', 'hotCold', 'setNo', 'liners'];
  const BRIGHTNESS = ['low', 'medium', 'bright'];
  const DATE_FMT = ['dmy', 'mdy', 'ymd'];
  const TYRE_SLOT = ['RR', 'RF', 'LF', 'LR'];

  // Vehicle type is this app's idea, not a Setup.bin field. The firmware's 2-tyre mode labels the
  // tyres "F." and "R." and uses the RF and RR targets for them (4-tyre mode: RF, RR, LR, LF).
  //   car        - 4 tyres (or gauge-only mode)
  //   motorcycle - 2-tyre mode: front = RF (LF mirrors it), rear = RR (LR mirrors it)
  //   drag       - 2-tyre mode, rear tyres only: left rear is measured at "F." (RF; LF and LR
  //                mirror it), right rear at "R." (RR)
  const VEHICLES = ['car', 'motorcycle', 'drag'];
  /** The unused slots follow the used ones, so a file read back shows which vehicle wrote it. */
  function mirrorTargets(vehicle, t) {
    if (vehicle === 'motorcycle') { t.LF = t.RF; t.LR = t.RR; }
    if (vehicle === 'drag') { t.LF = t.RF; t.LR = t.RF; }
    return t;
  }
  /** Best guess from a file: 2-tyre with the drag mirror pattern (and different rears) is drag. */
  function guessVehicle(mode, t) {
    if (mode !== 'twoTyres') return 'car';
    const same = (a, b) => Math.abs(a - b) < 1e-4;
    return same(t.LR, t.RF) && same(t.LF, t.RF) && !same(t.RF, t.RR) ? 'drag' : 'motorcycle';
  }

  // psi per one unit
  const PSI_PER = { psi: 1, bar: 14.5037738, kPa: 0.145037738, kgf: 14.2233433 };
  // old-app validation ranges, expressed per unit
  const RANGE = {
    psi: { min: 4.0, max: 99.9, step: 0.1 },
    bar: { min: 0.27, max: 7.0, step: 0.01 },
    kPa: { min: 27, max: 690, step: 1 },
    kgf: { min: 0.28, max: 7.0, step: 0.01 },
  };

  const toPsi = (v, unit) => v * PSI_PER[unit];
  const fromPsi = (psi, unit) => psi / PSI_PER[unit];

  function defaultPreset() {
    return {
      units: 'psi',
      carNumber: 0,
      gaugeMode: 'gauge',
      startTyre: 0,
      direction: 'CW',
      tempStart: 'in',
      displayResolution: 'normal',
      display: 'actual',
      targetsPsi: { RF: 30, RR: 30, LR: 30, LF: 30 },
      ordering: 'pressuresFirst',
      trackTemp: 'user',
      tyreLabels: 'none',
    };
  }

  function defaultConfig() {
    return {
      global: {
        brightness: 'medium',
        tempUnits: 'C',
        dateFormat: 'dmy',
        limitPresets: 1,
        sessionLabels: ['FP1', 'FP2', 'Q', 'R1', 'R2', '', '', ''],
        setupLocked: false,
      },
      presets: Array.from({ length: MAX_PRESETS }, defaultPreset),
    };
  }

  const blk = (p) => BASE + p * STRIDE;
  const pick = (arr, i) => arr[Math.min(Math.max(i | 0, 0), arr.length - 1)];
  const keyOf = (obj, val, dflt) => {
    for (const k of Object.keys(obj)) if (obj[k] === val) return k;
    return dflt;
  };

  function decode(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (u8.length !== SIZE) throw new Error(`Setup file must be ${SIZE} bytes (got ${u8.length})`);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const u32 = (o) => dv.getUint32(o, true);
    const b0 = blk(0);
    const tu = u32(b0 + 0x20);
    const labels = [];
    for (let i = 0; i < 8; i++) {
      const o = blk(i >> 1) + 0x78 + 4 * (i & 1);
      let s = '';
      for (let k = 0; k < 4 && u8[o + k]; k++) s += String.fromCharCode(u8[o + k]);
      labels.push(s);
    }
    const cfg = {
      global: {
        brightness: pick(BRIGHTNESS, u32(b0 + 0x1c) % 3),
        tempUnits: tu & 1 ? 'F' : 'C',
        dateFormat: pick(DATE_FMT, (tu >> 1) % 3),
        limitPresets: Math.min(Math.max(u32(b0 + 0x84), 1), MAX_PRESETS),
        sessionLabels: labels,
        // Fastmate's NoSetup.bin is a default setup with only this byte set: it turns off the
        // gauge's own Setup menu (and advanced recall), per the gauge manual
        setupLocked: u8[b0 + 0x8e] !== 0,
      },
      presets: [],
    };
    for (let p = 0; p < MAX_PRESETS; p++) {
      const o = blk(p);
      const units = UNITS[u8[o] & 3];
      const g = o + 0x38 + UNITS.indexOf(units) * 16;
      const targetsPsi = {};
      TYRE_SLOT.forEach((t, i) => {
        targetsPsi[t] = toPsi(dv.getFloat32(g + 4 * i, true), units);
      });
      const flags = u32(o + 0x0c);
      const gaugeMode = keyOf(MODES, u32(o + 0x04), 'gauge');
      cfg.presets.push({
        vehicle: guessVehicle(gaugeMode, targetsPsi),
        units,
        carNumber: u8[o + 1],
        gaugeMode,
        startTyre: u32(o + 0x08) & 3,
        direction: flags & 1 ? 'CCW' : 'CW',
        tempStart: flags & 2 ? 'out' : 'in',
        displayResolution: u32(o + 0x10) ? 'high' : 'normal',
        display: u32(o + 0x24) ? 'offset' : 'actual',
        targetsPsi,
        ordering: pick(ORDERING, u32(o + 0x88)),
        trackTemp: pick(TRACK_TEMP, u8[o + 0x8c]),
        tyreLabels: pick(TYRE_LABELS, u8[o + 0x8d]),
      });
    }
    return normalize(cfg);
  }

  const oneOf = (arr, v, dflt) => (arr.includes(v) ? v : dflt);
  const num = (v, dflt) => (typeof v === 'number' && Number.isFinite(v) ? v : dflt);

  /** Return a complete, in-range config from anything (bad JSON, old saves, partial objects). */
  function normalize(input) {
    const d = defaultConfig();
    const src = input && typeof input === 'object' ? input : {};
    const g = src.global && typeof src.global === 'object' ? src.global : {};
    const labels = Array.isArray(g.sessionLabels) ? g.sessionLabels : d.global.sessionLabels;
    const out = {
      global: {
        brightness: oneOf(BRIGHTNESS, g.brightness, d.global.brightness),
        tempUnits: g.tempUnits === 'F' ? 'F' : 'C',
        dateFormat: oneOf(DATE_FMT, g.dateFormat, d.global.dateFormat),
        limitPresets: Math.min(Math.max(Math.round(num(g.limitPresets, 1)), 1), MAX_PRESETS),
        sessionLabels: Array.from({ length: 8 }, (_, i) =>
          String(labels[i] ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 4)),
        setupLocked: g.setupLocked === true,
      },
      presets: [],
    };
    const presets = Array.isArray(src.presets) ? src.presets : [];
    for (let i = 0; i < MAX_PRESETS; i++) {
      const p = presets[i] && typeof presets[i] === 'object' ? presets[i] : {};
      const dp = defaultPreset();
      const t = p.targetsPsi && typeof p.targetsPsi === 'object' ? p.targetsPsi : {};
      let mode = Object.prototype.hasOwnProperty.call(MODES, p.gaugeMode) ? p.gaugeMode : dp.gaugeMode;
      // vehicle and gauge mode must agree: motorcycle and drag use 2-tyre mode, a car never does
      let vehicle = oneOf(VEHICLES, p.vehicle, mode === 'twoTyres' ? 'motorcycle' : 'car');
      if (vehicle === 'car' && mode === 'twoTyres') vehicle = 'motorcycle';
      if (vehicle !== 'car') mode = 'twoTyres';
      const units = oneOf(UNITS, p.units, dp.units);
      // clamp in the preset's own unit, so e.g. 7.00 bar (101.5 psi) is kept rather than cut to 99.9 psi
      const R = RANGE[units];
      const clampTarget = (v, dflt) => {
        const u = fromPsi(num(v, dflt), units);
        return toPsi(Math.min(Math.max(u, R.min), R.max), units);
      };
      out.presets.push({
        vehicle,
        units,
        carNumber: Math.min(Math.max(Math.round(num(p.carNumber, 0)), 0), 255),
        gaugeMode: mode,
        startTyre: Math.min(Math.max(Math.round(num(p.startTyre, 0)), 0), 3),
        direction: p.direction === 'CCW' ? 'CCW' : 'CW',
        tempStart: p.tempStart === 'out' ? 'out' : 'in',
        displayResolution: p.displayResolution === 'high' ? 'high' : 'normal',
        display: p.display === 'offset' ? 'offset' : 'actual',
        targetsPsi: mirrorTargets(vehicle, Object.fromEntries(TYRE_SLOT.map((k) => [k, clampTarget(t[k], dp.targetsPsi[k])]))),
        // the app doesn't offer "pressures with temps" (P + T); a preset set to it becomes P first
        ordering: p.ordering === 'pressuresWithTemps' ? 'pressuresFirst' : oneOf(ORDERING, p.ordering, dp.ordering),
        trackTemp: oneOf(TRACK_TEMP, p.trackTemp, dp.trackTemp),
        tyreLabels: oneOf(TYRE_LABELS, p.tyreLabels, dp.tyreLabels),
      });
    }
    return out;
  }

  /** Non-fatal problems with a raw Setup.bin (it still decodes, but may not be from a RaceSense gauge). */
  function inspect(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const warnings = [];
    if (u8.length !== SIZE) return { ok: false, warnings: [`File is ${u8.length} bytes; a RaceSense setup is always ${SIZE} bytes.`] };
    // Fastmate's tool saves zeros here; a file read off the gauge has blank flash (0xFF) in its first
    // 512 bytes, because the bootloader never programs that sector. Anything else is unexpected.
    if (u8.subarray(0, BASE).some((b) => b !== 0 && b !== 0xff)) warnings.push('The first 1 KB should be empty in a RaceSense setup file.');
    if (u8.subarray(BASE).every((b) => b === 0)) warnings.push('The file is empty (all zeros).');
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    for (let p = 0; p < MAX_PRESETS; p++) {
      const o = blk(p);
      if ((u8[o] & 3) !== u8[o]) warnings.push(`Preset ${p + 1}: unknown pressure unit code ${u8[o]}.`);
      const mode = dv.getUint32(o + 4, true);
      if (![0, 2, 4].includes(mode)) warnings.push(`Preset ${p + 1}: unknown gauge mode ${mode}.`);
      // check the group the gauge actually uses for this preset's unit (all 4 groups are written)
      const g = o + 0x38 + (u8[o] & 3) * 16;
      for (let k = 0; k < 4; k++) {
        const f = dv.getFloat32(g + 4 * k, true);
        if (!Number.isFinite(f)) warnings.push(`Preset ${p + 1}: a target pressure is not a number, so 30 psi was used.`);
      }
    }
    return { ok: true, warnings: [...new Set(warnings)] };
  }

  /**
   * Build a Setup.bin. With `base` (the gauge's current 2048-byte file), every field this app
   * knows is written over a copy of it, so bytes we don't model yet are kept as they were.
   */
  function encode(input, base) {
    const cfg = normalize(input);
    const u8 = base && base.length === SIZE ? Uint8Array.from(base) : new Uint8Array(SIZE);
    for (let i = 0; i < 8; i++) u8.fill(0, blk(i >> 1) + 0x78 + 4 * (i & 1), blk(i >> 1) + 0x7c + 4 * (i & 1));
    const dv = new DataView(u8.buffer);
    const w32 = (o, v) => dv.setUint32(o, v >>> 0, true);
    const g = cfg.global;
    const tu = (g.tempUnits === 'F' ? 1 : 0) | (Math.max(DATE_FMT.indexOf(g.dateFormat), 0) << 1);
    const bright = Math.max(BRIGHTNESS.indexOf(g.brightness), 0);
    for (let p = 0; p < MAX_PRESETS; p++) {
      const pr = cfg.presets[p] || defaultPreset();
      const o = blk(p);
      u8[o] = Math.max(UNITS.indexOf(pr.units), 0);
      u8[o + 1] = Math.min(Math.max(Math.round(pr.carNumber) || 0, 0), 255);
      w32(o + 0x04, MODES[pr.gaugeMode] ?? 0);
      w32(o + 0x08, pr.startTyre & 3);
      w32(o + 0x0c, (pr.direction === 'CCW' ? 1 : 0) | (pr.tempStart === 'out' ? 2 : 0));
      w32(o + 0x10, pr.displayResolution === 'high' ? 1 : 0);
      // the gauge reads brightness from preset 1; the original tool writes it to every block except
      // that block 6 sometimes holds another value there, which a base file keeps
      if (!base || p !== 5) w32(o + 0x1c, bright);
      w32(o + 0x20, tu);
      w32(o + 0x24, pr.display === 'offset' ? 1 : 0);
      UNITS.forEach((unit, ui) => {
        TYRE_SLOT.forEach((t, i) => {
          dv.setFloat32(o + 0x38 + ui * 16 + 4 * i, fromPsi(pr.targetsPsi[t], unit), true);
        });
      });
      w32(o + 0x88, Math.max(ORDERING.indexOf(pr.ordering), 0));
      u8[o + 0x8c] = Math.max(TRACK_TEMP.indexOf(pr.trackTemp), 0);
      u8[o + 0x8d] = Math.max(TYRE_LABELS.indexOf(pr.tyreLabels), 0);
    }
    w32(blk(0) + 0x84, Math.min(Math.max(g.limitPresets | 0, 1), MAX_PRESETS));
    u8[blk(0) + 0x8e] = g.setupLocked ? 1 : 0;
    (g.sessionLabels || []).slice(0, 8).forEach((lab, i) => {
      const o = blk(i >> 1) + 0x78 + 4 * (i & 1);
      const s = String(lab || '').replace(/[^\x20-\x7e]/g, '').slice(0, 4);
      for (let k = 0; k < s.length; k++) u8[o + k] = s.charCodeAt(k);
    });
    return u8;
  }

  const api = {
    SIZE, MAX_PRESETS, UNITS, MODES, START_TYRE, ORDERING, TRACK_TEMP, TYRE_LABELS,
    BRIGHTNESS, DATE_FMT, TYRE_SLOT, PSI_PER, RANGE, VEHICLES, mirrorTargets,
    toPsi, fromPsi, defaultPreset, defaultConfig, normalize, inspect, decode, encode,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SetupBin = api;
})(typeof self !== 'undefined' ? self : this);
