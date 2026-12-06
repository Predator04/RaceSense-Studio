/*
 * What the RaceSense gauge screen messages mean, decoded from firmware v1.44
 * (re/fw/firmware_144.asm). See re/FIRMWARE_MESSAGES.md for addresses and evidence.
 * `sure: false` marks meanings inferred from surrounding code rather than seen directly.
 */
(function (root) {
  'use strict';

  /** Text messages the gauge can show. */
  const MESSAGES = [
    { text: 'P-SENSOR ERR', level: 'fault', sure: true,
      meaning: 'The pressure sensor chip did not answer. At power-up the gauge asks the sensor up to 400 times; if it never replies it records a fault, and this message shows on the next start-up.',
      fix: 'Hardware fault: a failed pressure sensor or a loose connection or cable inside the gauge. Settings cannot cause it. If it keeps appearing, contact the maker for a repair.' },
    { text: 'WDOG RST', level: 'fault', sure: true,
      meaning: 'The gauge froze and its watchdog timer restarted it. It is shown at start-up with the LAST code below.',
      fix: 'Note the LAST number that appears with it. Once is harmless; if it repeats, reinstall the firmware.' },
    { text: 'LAST xx Fxx', level: 'info', sure: true,
      meaning: 'Shown at start-up when the previous run did not end cleanly. LAST is the last start-up step reached (see step codes); F is a set of fault flags (see fault flags).',
      fix: 'Use the decoder below to translate both numbers.' },
    { text: 'Battery low! Please charge', level: 'warn', sure: true,
      meaning: 'The battery check failed more than twice in a row.',
      fix: 'Charge the gauge over USB.' },
    { text: 'NFC CRC Error!', level: 'fault', sure: false,
      meaning: 'A 4 KB block read from the gauge\'s internal memory chip failed its CRC-32 checksum check, even after several retries. Stored data is corrupt or the chip could not be read.',
      fix: 'Copy RaceSense.CSV off the gauge first: a Factory reset (gauge Setup menu) clears its settings and stored readings. Then try the Factory reset and reinstall the firmware. If it persists, the memory chip may be faulty.' },
    { text: 'Please set clock', level: 'warn', sure: true,
      meaning: 'The gauge clock has not been set (or lost its time).',
      fix: 'Use "Set gauge clock" on the Device page, or open ReadMe.txt on the gauge drive in Notepad and click Save.' },
    { text: 'Use USB to set the Time and Date', level: 'warn', sure: true,
      meaning: 'Same as "Please set clock": the clock is not set.',
      fix: 'Use "Set gauge clock" on the Device page.' },
    { text: 'Plug in T probe', level: 'warn', sure: true,
      meaning: 'The gauge is set to measure temperatures but the temperature probe is not connected.',
      fix: 'Plug in the probe, or change Measurement order to "P only".' },
    { text: 'Empty log', level: 'info', sure: true,
      meaning: 'No readings are stored yet.', fix: 'Nothing to fix.' },
    { text: 'LOW / HIGH', level: 'info', sure: true,
      meaning: 'The reading is below or above what the gauge can measure or display.',
      fix: 'Check the probe or hose is connected properly.' },
    { text: 'N/A', level: 'info', sure: true,
      meaning: 'No value for this field (e.g. it was not measured in this mode).', fix: 'Nothing to fix.' },
    { text: 'Release buttons or wait to redo', level: 'info', sure: true,
      meaning: 'A button was held during a measurement.', fix: 'Let go of the buttons or wait, then repeat the reading.' },
    { text: 'Clear memory / Factory reset — Hold top button to confirm', level: 'info', sure: true,
      meaning: 'Confirmation screen in the gauge Setup menu.', fix: 'Hold the top button to go ahead, or wait to cancel.' },
  ];

  /**
   * Start-up step codes. The gauge writes one at each start-up step and shows it in hex at
   * the bottom right while starting. If the gauge stops, the number on screen is the step it was on.
   */
  const STEPS = {
    0x40: { name: 'Power on', meaning: 'Very first step after power-up.', sure: true },
    0x41: { name: 'Clocks started', meaning: 'Main and real-time clocks set up.', sure: true },
    0x42: { name: 'Screen on, loading settings', meaning: 'Display started; reading saved settings and starting the sensor bus.', sure: false },
    0x44: { name: 'Reading sensor calibration', meaning: 'Reading calibration data from the sensors.', sure: false },
    0x45: { name: 'Starting timers and clock', meaning: 'Setting up the real-time clock, timers and serial ports.', sure: false },
    0x46: { name: 'Checking pressure sensor', meaning: 'About to check for a pressure-sensor fault from the last start. If "P-SENSOR ERR" shows with 46, the sensor failed.', sure: true },
    0x4B: { name: 'Opening log memory', meaning: 'Saved readings found; opening the log.', sure: false },
    0x4C: { name: 'Preparing empty log memory', meaning: 'No saved log found; setting up empty memory.', sure: false },
    0x4D: { name: 'Log memory ready', meaning: 'Log memory step finished.', sure: false },
    0x43: { name: 'Waiting for pressure sensor', meaning: 'Polling the pressure sensor (up to 400 tries). Stuck here = sensor not answering.', sure: true },
    0x47: { name: 'Starting USB drive', meaning: 'Setting up the USB connection and files.', sure: false },
    0x48: { name: 'Checking stored data', meaning: 'Reading memory and checking its CRC (an "NFC CRC Error!" comes from this step).', sure: true },
    0x54: { name: 'Running', meaning: 'Normal running (main loop). Not shown on screen.', sure: false },
    0x51: { name: 'Running', meaning: 'Normal running (main loop). Not shown on screen.', sure: false },
    0x55: { name: 'Running (sleep/wake)', meaning: 'Normal running, around sleep and wake. Not shown on screen.', sure: false },
    0x56: { name: 'Running (sleep/wake)', meaning: 'Normal running, around sleep and wake. Not shown on screen.', sure: false },
    0x50: { name: 'Start-up complete', meaning: 'Finished starting normally. LAST 50 with F00 is a clean run.', sure: true },
  };

  /** Fault flag bits shown as Fxx (hex) in the "LAST xx Fxx" start-up message. */
  const FAULT_FLAGS = [
    { bit: 0x01, name: 'Clock crystal did not start', meaning: 'The 32 kHz clock crystal failed to start within 2 s, so the gauge fell back to its less accurate internal clock. Time and date may drift.', sure: true },
    { bit: 0x02, name: 'Pressure sensor did not answer', meaning: 'Same fault as P-SENSOR ERR.', sure: true },
    { bit: 0x10, name: 'Stored data check', meaning: 'Set by the stored-data CRC check (same step as NFC CRC Error!).', sure: false },
  ];

  /** Strict 1–2 digit hex, after removing an optional prefix such as "LAST" or "F". */
  function parseHex(s, prefix) {
    let t = String(s).trim().replace(/^0x/i, '');
    if (prefix) t = t.replace(prefix, '').trim();
    return /^[0-9a-f]{1,2}$/i.test(t) ? parseInt(t, 16) : null;
  }

  function step(code) {
    const c = typeof code === 'number' ? code : parseHex(code, /^last\s*/i);
    if (c == null) return null;
    return STEPS[c] ? { code: c, ...STEPS[c] } : { code: c, name: 'Unknown step', meaning: 'Not one of the step codes found in firmware v1.44. Check the number on the screen.', sure: false };
  }

  function faults(flags) {
    const f = typeof flags === 'number' ? flags : parseHex(flags, /^f\s*(?=[0-9a-f]{2}$)/i); // "F03" → 03, but "FF" stays FF
    if (f == null) return null;
    const known = FAULT_FLAGS.filter((x) => f & x.bit);
    const unknown = f & ~FAULT_FLAGS.reduce((a, x) => a | x.bit, 0);
    return { value: f, known, unknown };
  }

  const api = { MESSAGES, STEPS, FAULT_FLAGS, step, faults, parseHex };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GaugeMessages = api;
})(typeof self !== 'undefined' ? self : this);
