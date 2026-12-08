'use strict';
const test = require('node:test');
const assert = require('node:assert');
const R = require('../src/shared/readings.js');

// header exactly as stored in the v1.44 bootloader
const HEADER = 'Time,Date,RFMaxP,RFEndP,RRMaxP,RREndP,LRMaxP,LREndP,LFMaxP,LFEndP,RFOut,RFMid,RFIn,RROut,RRMid,RRIn,LROut,LRMid,LRIn,LFOut,LFMid,LFIn,AmbT,AmbP,Car,Offset,TrackT,Hot,Set,Liners,Session';
// row built like the bootloader's sprintf calls: time/date, 8 pressures, 12 temps, then the tail
const ROW1 = '14:03:22,07/12/2026,28.4,28.1,27.9,27.6,30.2,30.0,29.8,29.5,'
  + '71.2,74.0,77.9,65.0,66.1,67.3,60.1,61.0,62.4,70.0,72.5,74.1,'
  + '18.5,1013,005,0,31.2,2,003,1,Q1  ';
const ROW2 = '09:15:00,08/12/2026, 105,99.9,  0.,1.0,0,0,0,0,'
  + ',,,,,,,,,,,,'
  + '-2.5,998,123,1,,1,000,0,';

test('parses the gauge log layout', () => {
  const text = `${HEADER}\r\n${ROW1}\r\n${ROW2}\r\n\0\0\0`;
  const { layout, readings, skipped } = R.parseGaugeCsv(text);
  assert.equal(layout, 'tyres');
  assert.equal(skipped, 0);
  assert.equal(readings.length, 2);
  const a = readings[0];
  assert.equal(a.time, '2026-12-07T14:03:22');
  assert.equal(a.car, 5);
  assert.equal(a.session, 'Q1');
  assert.equal(a.tyreSet, 3);
  assert.equal(a.hotCold, 'hot');
  assert.equal(a.tyreType, 'liner');
  assert.equal(a.ambientTemp, 18.5);
  assert.equal(a.ambientPressure, 1013);
  assert.equal(a.trackTemp, 31.2);
  assert.equal(a.flags, 0);
  assert.deepEqual(a.tyres.RF, { maxPressure: 28.4, endPressure: 28.1, tempOut: 71.2, tempMid: 74.0, tempIn: 77.9, tempAvg: 74.4 });
  assert.deepEqual(a.tyres.LF, { maxPressure: 29.8, endPressure: 29.5, tempOut: 70.0, tempMid: 72.5, tempIn: 74.1, tempAvg: 72.2 });
  const b = readings[1];
  assert.equal(b.tyres.RF.maxPressure, 105);
  assert.equal(b.tyres.RF.tempOut, null);
  assert.equal(b.trackTemp, null);
  assert.equal(b.hotCold, 'cold');
  assert.equal(b.tyreType, 'tyre');
  assert.equal(b.session, '');
  assert.equal(b.ambientTemp, -2.5);
});

test('bad lines are counted, not guessed', () => {
  const { readings, skipped } = R.parseGaugeCsv(`${HEADER}\n${ROW1}\n99:99:99,40/13/2026,1\ngarbage`);
  assert.equal(readings.length, 1);
  assert.equal(skipped, 2);
});

test('rejects files that are not a RaceSense log', () => {
  assert.throws(() => R.parseGaugeCsv('Name,Value\na,1'), /Time,Date/);
});

test('single-gauge layout keeps the pressures in order', () => {
  const head = 'Time,Date,Tyre1 ,Tyre2 ,Tyre3 ,Tyre4 ,Tyre5 ,Tyre6 ,Tyre7, Tyre8 ,Tyre9,Tyre10,Tyre11,Tyre12,Tyre13,Tyre14,Tyre15,Tyre16,   ,   ,   ,   ,AmbT,AmbP,Ntyres ,    ,    ,   ,   ,           ';
  const row = `10:00:00,01/06/2026,30.1,30.2,30.3,0,0,0,0,0,0,0,0,0,0,0,0,0,,,,,20.0,1000,3,0,,0,000,0,`;
  const { layout, readings } = R.parseGaugeCsv(`${head}\r\n${row}\r\n`);
  assert.equal(layout, 'single');
  assert.deepEqual(readings[0].pressures, [30.1, 30.2, 30.3]);
  assert.equal(readings[0].ambientTemp, 20);
});

test('JSON export has the shared shape', () => {
  const { readings } = R.parseGaugeCsv(`${HEADER}\n${ROW1}`);
  const doc = JSON.parse(JSON.stringify(R.toExport(readings, { exportedBy: 'RaceSense Studio test', source: 'gauge-csv' })));
  assert.equal(doc.format, 'racesense-readings');
  assert.equal(doc.version, 1);
  assert.match(doc.exportedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.deepEqual(doc.units, { pressure: 'psi', temperature: 'C', ambientPressure: 'mbar' });
  assert.equal(doc.source, 'gauge-csv');
  assert.deepEqual(Object.keys(doc.readings[0].tyres), ['RF', 'RR', 'LR', 'LF']);
});

test('isoTime refuses impossible dates', () => {
  assert.equal(R.isoTime('23:59:59', '31/12/2099'), '2099-12-31T23:59:59');
  assert.equal(R.isoTime('24:00:00', '01/01/2026'), null);
  assert.equal(R.isoTime('12:00:00', '2026/01/01'), null);
  // day must exist in that month
  assert.equal(R.isoTime('12:00:00', '31/02/2026'), null);
  assert.equal(R.isoTime('12:00:00', '31/04/2026'), null);
  assert.equal(R.isoTime('12:00:00', '29/02/2027'), null);
  assert.equal(R.isoTime('12:00:00', '29/02/2028'), '2028-02-29T12:00:00');
});

test('a byte-order mark (Excel "CSV UTF-8") and any line ending are accepted', () => {
  const body = `${HEADER}\r\n${ROW1}\r\n${ROW2}\r\n`;
  // main reads the file as latin1, so the BOM bytes arrive as three characters
  const latin1Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'latin1')]).toString('latin1');
  for (const text of [latin1Bom, `﻿${body}`, body.replace(/\r\n/g, '\n'), body.replace(/\r\n/g, '\r'), `${HEADER}\n${ROW1}\r\n${ROW2}\r`]) {
    const { layout, readings, skipped } = R.parseGaugeCsv(text);
    assert.equal(layout, 'tyres');
    assert.equal(readings.length, 2);
    assert.equal(skipped, 0);
  }
});

test('real gauge number format; no probe means no temperatures', () => {
  // as a real gauge writes it: zero-padded fields, 000.0 temps when no probe was used, padded session
  const row = '15:40:16,07/12/2026,01.2,01.1,01.0,01.0,01.2,01.2,01.3,01.2,'
    + '000.0,000.0,000.0,000.0,000.0,000.0,000.0,000.0,000.0,000.0,000.0,000.0,20.9,0991,000,0,00.0,0,000,0,FP1 ';
  const [r] = R.parseGaugeCsv(`${HEADER}\r\n${row}\r\n`).readings;
  assert.equal(r.time, '2026-12-07T15:40:16');
  assert.deepEqual(r.tyres.RF, { maxPressure: 1.2, endPressure: 1.1, tempOut: null, tempMid: null, tempIn: null, tempAvg: null });
  assert.equal(r.ambientPressure, 991);
  assert.equal(r.car, 0);
  assert.equal(r.session, 'FP1');
});

test('a tread position logged as 000.0 is not measured and left out of the average', () => {
  // LF out and mid skipped (000.0), LF in measured
  const row = '10:00:00,01/02/2026,30.0,29.0,30.0,29.0,30.0,29.0,30.0,29.0,'
    + '050.0,051.0,052.0,053.0,054.0,055.0,056.0,057.0,058.0,000.0,000.0,061.5,20.9,0991,000,0,00.0,0,000,0,FP1 ';
  const [r] = R.parseGaugeCsv(`${HEADER}\r\n${row}\r\n`).readings;
  assert.deepEqual(r.tyres.LF, { maxPressure: 30.0, endPressure: 29.0, tempOut: null, tempMid: null, tempIn: 61.5, tempAvg: 61.5 });
  assert.equal(r.tyres.RF.tempAvg, 51.0);
  assert.equal(r.ambientTemp, 20.9);
});

test('ambient and track logged as 00.0 are not measured', () => {
  const row = '10:00:00,01/02/2026,30.0,29.0,30.0,29.0,30.0,29.0,30.0,29.0,'
    + '050.0,051.0,052.0,053.0,054.0,055.0,056.0,057.0,058.0,059.0,060.0,061.5,00.0,0991,000,0,00.0,0,000,0,FP1 ';
  const [r] = R.parseGaugeCsv(`${HEADER}\r\n${row}\r\n`).readings;
  assert.equal(r.ambientTemp, null);
  assert.equal(r.trackTemp, null);
});
