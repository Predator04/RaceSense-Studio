'use strict';
// RaceSense.CSV (made by the gauge bootloader when it shows its USB drive) -> readings, and
// readings -> the shared JSON export format (docs/READINGS_JSON.md). The phone app writes the
// same JSON from its NFC records.
//
// Bootloader (v1.44) facts, from the code that builds the file:
//   header  "Time,Date,RFMaxP,RFEndP,RRMaxP,RREndP,LRMaxP,LREndP,LFMaxP,LFEndP,RFOut,RFMid,RFIn,
//            RROut,RRMid,RRIn,LROut,LRMid,LRIn,LFOut,LFMid,LFIn,AmbT,AmbP,Car,Offset,TrackT,Hot,
//            Set,Liners,Session"
//   row     "%02d:%02d:%02d,%02d/%02d/%4d," (hh:mm:ss, dd/mm/yyyy) then 8 pressures (psi),
//           12 temperatures (deg C), "AmbT,AmbP,%03d car,%d flags,TrackT,%d hot,%03d set,
//           %d liner,session" and CRLF. Records stop at the first blank slot.
//   Single-gauge mode uses a different header (Tyre1..Tyre16, Ntyres): kept as plain readings.

const FORMAT = 'racesense-readings';
const VERSION = 1;
const WHEELS = ['RF', 'RR', 'LR', 'LF'];
const HOT = { 0: 'none', 1: 'cold', 2: 'hot' };
const TYRE = { 0: 'tyre', 1: 'liner' };
const MAX_BYTES = 1024 * 1024;

function num(s) {
  if (s === undefined) return null;
  const t = String(s).trim();
  if (t === '' || !/^[-+]?\d*\.?\d+$/.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}
function int(s) { const v = num(s); return v === null ? null : Math.round(v); }

function splitLines(text) {
  // a byte-order mark (from Excel's "CSV UTF-8") arrives as U+FEFF, or as three latin1 characters
  return String(text).replace(/^(\uFEFF|\xEF\xBB\xBF)/, '').split(/\r\n|\r|\n/).map((l) => l.replace(/\0+$/g, '')).filter((l) => l.trim() !== '');
}

/** "14:03:22", "07/12/2026" -> "2026-12-07T14:03:22" (gauge local time, no zone) or null. */
function isoTime(time, date) {
  const t = /^\s*(\d{1,2}):(\d{2}):(\d{2})\s*$/.exec(time || '');
  const d = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(date || '');
  if (!t || !d) return null;
  const [hh, mi, ss] = [+t[1], +t[2], +t[3]];
  const [dd, mo, yy] = [+d[1], +d[2], +d[3]];
  if (mo < 1 || mo > 12 || dd < 1 || dd > 31 || hh > 23 || mi > 59 || ss > 59) return null;
  if (dd > new Date(Date.UTC(yy, mo, 0)).getUTCDate()) return null; // e.g. 31/02
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(yy, 4)}-${p(mo)}-${p(dd)}T${p(hh)}:${p(mi)}:${p(ss)}`;
}

function code(map, v) { return v === null ? null : (map[v] || 'unknown'); }

/**
 * Parse RaceSense.CSV text. Returns { layout: 'tyres'|'single'|'unknown', readings, skipped }.
 * Throws on text that isn't a RaceSense log.
 */
/** A logged ambient or track temperature; the gauge writes 00.0 when it didn't measure one. */
const logTemp = (v) => { const n = num(v); return n === 0 ? null : n; };

function parseGaugeCsv(text) {
  if (typeof text !== 'string') text = Buffer.from(text).toString('latin1');
  if (text.length > MAX_BYTES) throw new Error('This file is too big to be a RaceSense log.');
  const lines = splitLines(text);
  if (!lines.length) return { layout: 'tyres', readings: [], skipped: 0 };
  const header = lines[0].split(',').map((h) => h.trim());
  if (header[0] !== 'Time' || header[1] !== 'Date') throw new Error('This isn\'t a RaceSense log: the first line should start with "Time,Date".');
  const col = (name) => header.indexOf(name);
  const layout = col('RFMaxP') === 2 ? 'tyres' : col('Tyre1') === 2 ? 'single' : 'unknown';

  const readings = [];
  let skipped = 0;
  for (const line of lines.slice(1)) {
    const f = line.split(',');
    const time = isoTime(f[0], f[1]);
    if (!time) { skipped++; continue; }
    const get = (name) => { const i = col(name); return i < 0 ? undefined : f[i]; };
    if (layout === 'tyres') {
      const tyres = {};
      for (const w of WHEELS) {
        tyres[w] = {
          maxPressure: num(get(`${w}MaxP`)),
          endPressure: num(get(`${w}EndP`)),
          tempOut: num(get(`${w}Out`)),
          tempMid: num(get(`${w}Mid`)),
          tempIn: num(get(`${w}In`)),
        };
      }
      // the gauge logs 000.0 for a tread position it didn't measure (all twelve without the probe,
      // or some when the probe reading was skipped on a tire): not measured, not 0 degrees
      for (const t of Object.values(tyres)) for (const k of ['tempOut', 'tempMid', 'tempIn']) if (t[k] === 0) t[k] = null;
      // average of the tread temperatures that were measured, to 0.1 degree
      for (const t of Object.values(tyres)) {
        const got = [t.tempIn, t.tempMid, t.tempOut].filter((v) => v !== null);
        t.tempAvg = got.length ? Math.round((got.reduce((a, b) => a + b, 0) / got.length) * 10) / 10 : null;
      }
      const hot = int(get('Hot'));
      const liner = int(get('Liners'));
      readings.push({
        time,
        car: int(get('Car')),
        session: (get('Session') || '').trim(),
        tyreSet: int(get('Set')),
        hotCold: code(HOT, hot),
        tyreType: code(TYRE, liner),
        ambientTemp: logTemp(get('AmbT')),
        ambientPressure: num(get('AmbP')),
        trackTemp: logTemp(get('TrackT')),
        flags: int(get('Offset')),
        tyres,
      });
    } else {
      // single-gauge mode (or a layout we don't know): keep each numbered value in order
      const values = [];
      header.forEach((h, i) => { if (/^Tyre\d+$/.test(h)) { const v = num(f[i]); if (v !== null) values.push(v); } });
      const n = int(get('Ntyres'));
      readings.push({
        time,
        ambientTemp: logTemp(get('AmbT')),
        ambientPressure: num(get('AmbP')),
        pressures: n !== null && n >= 0 ? values.slice(0, n) : values,
      });
    }
  }
  return { layout, readings, skipped };
}

/** Build the shared JSON document (an object; call JSON.stringify yourself). */
function toExport(readings, { exportedBy, source, gauge } = {}) {
  const doc = {
    format: FORMAT,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    exportedBy: exportedBy || 'RaceSense Studio',
    source: source || 'gauge-csv',
    units: { pressure: 'psi', temperature: 'C', ambientPressure: 'mbar' },
  };
  if (gauge) doc.gauge = gauge;
  doc.readings = readings;
  return doc;
}

module.exports = { parseGaugeCsv, toExport, isoTime, FORMAT, VERSION, WHEELS };
