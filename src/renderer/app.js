/* RaceSense Studio renderer. State lives in `cfg` (SetupBin config shape). */
(() => {
  'use strict';
  const S = window.SetupBin;
  const api = window.gaugeAPI;
  const $ = (sel, el = document) => el.querySelector(sel);

  const M = window.GaugeMessages;

  // ---------- global error catching ----------
  const errMsg = (e) => String((e && e.message) || e || 'Unknown error');
  window.addEventListener('error', (e) => {
    api.log('error', `${e.message} @ ${e.filename}:${e.lineno}`);
    toast(`Something went wrong: ${e.message}`, 'err');
  });
  window.addEventListener('unhandledrejection', (e) => {
    api.log('error', `unhandled: ${errMsg(e.reason)}`);
    toast(errMsg(e.reason), 'err');
  });

  const STORE = 'racesense.studio.v1';
  let restoreProblem = false;
  const saved = (() => {
    try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { restoreProblem = true; return {}; }
  })();

  let cfg = S.normalize(saved.cfg);
  let names = Array.isArray(saved.names) ? saved.names.map((n) => (typeof n === 'string' ? n.slice(0, 18) : '')) : [];
  let active = 0;
  let section = 'pressure';
  // per-preset notes, kept on this PC only
  let notes = Array.isArray(saved.notes) ? saved.notes.map((n) => (typeof n === 'string' ? n.slice(0, 2000) : '')) : [];
  // true once the settings here are changed and not yet written to (or read from) the gauge;
  // while it's true a connecting gauge doesn't replace them
  let edited = saved.edited === true;
  let gauge = null;
  let firmware = null;
  let appInfo = null;

  const persist = () => {
    // a dot on Write to gauge while there are changes here the gauge doesn't have yet
    const wb = document.querySelector('#btnWrite');
    if (wb) {
      wb.classList.toggle('unsaved', edited);
      wb.dataset.unsaved = edited ? 'Changes here are not on the gauge yet' : '';
      if (!wb.disabled) wb.title = wb.dataset.unsaved;
    }
    try { localStorage.setItem(STORE, JSON.stringify({ cfg, names, notes, edited })); }
    catch (e) { api.log('error', `persist: ${errMsg(e)}`); toast('Could not save your changes on this PC. Use Save to keep a copy.', 'err'); }
  };

  /**
   * Run an async action with its button disabled and errors shown as a toast.
   * `gaugeOp` actions touch the gauge drive and never run at the same time as each other.
   */
  let gaugeOpRunning = false;
  async function busy(btn, fn, { gaugeOp = false } = {}) {
    if (btn && btn.dataset.busy) return;
    if (gaugeOp && gaugeOpRunning) { toast('Wait for the current gauge operation to finish.', 'warn'); return; }
    const wasDisabled = btn ? btn.disabled : false;
    if (gaugeOp) gaugeOpRunning = true;
    if (btn) { btn.dataset.busy = '1'; btn.disabled = true; btn.classList.add('busy'); btn.setAttribute('aria-busy', 'true'); }
    try { return await fn(); }
    catch (e) { toast(errMsg(e), 'err'); }
    finally {
      if (gaugeOp) gaugeOpRunning = false;
      if (btn) { delete btn.dataset.busy; btn.classList.remove('busy'); btn.removeAttribute('aria-busy'); btn.disabled = wasDisabled; }
      refreshButtons();
      // the Device page isn't redrawn during a gauge operation, so bring it up to date now
      if (gaugeOp && section === 'device') render();
    }
  }
  const preset = () => cfg.presets[active];
  const presetName = (i) => names[i] || (cfg.presets[i].carNumber ? `Car ${cfg.presets[i].carNumber}` : `Preset ${i + 1}`);

  // ---------- small DOM helpers ----------
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v; // CSSOM, allowed by the CSP (style attributes are not)
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
    return el;
  }

  /** Show a message. `action` = [label, fn] adds a button (e.g. Undo) and keeps the toast up longer. */
  function toast(msg, kind = 'ok', action = null) {
    const t = $('#toast');
    // don't let a passing status message (e.g. "Gauge connected") wipe out an Undo:
    // show it once the Undo toast has gone. Errors still show straight away.
    if (!action && toast.hasAction && kind !== 'err') { toast.queued = [msg, kind]; return; }
    const hide = () => {
      t.className = 'toast';
      t.replaceChildren(); // remove the Undo button too, so it can't be reached by Tab once hidden
      toast.hasAction = false;
      const q = toast.queued; toast.queued = null;
      if (q) toast(q[0], q[1]);
    };
    // errors interrupt a screen reader; status messages wait their turn
    t.setAttribute('aria-live', kind === 'err' ? 'assertive' : 'polite');
    t.setAttribute('role', kind === 'err' ? 'alert' : 'status');
    t.replaceChildren(document.createTextNode(msg));
    toast.hasAction = !!action;
    if (action) {
      const b = document.createElement('button');
      b.className = 'toast-action';
      b.textContent = action[0];
      b.addEventListener('click', () => { clearTimeout(toast.t); toast.queued = null; hide(); action[1](); }, { once: true });
      t.append(b);
    }
    t.className = `toast show ${kind}`;
    clearTimeout(toast.t);
    toast.t = setTimeout(hide, action ? 8000 : kind === 'err' ? 7000 : kind === 'warn' ? 6000 : 3200);
  }

  let confirmOpen = null;
  async function confirmBox(title, body, okText = 'Continue') {
    const d = $('#confirm');
    // wait for an open dialog to finish closing, so its 'close' event can't answer this one
    while (confirmOpen) await confirmOpen.catch(() => {});
    $('#confirmTitle').textContent = title;
    $('#confirmBody').textContent = body;
    $('#confirmOk').textContent = okText;
    d.returnValue = '';
    const p = new Promise((res) => d.addEventListener('close', () => res(d.returnValue === 'ok'), { once: true }));
    confirmOpen = p.finally(() => { confirmOpen = null; });
    d.showModal();
    return p;
  }

  /** Counts setting changes, so a slow gauge read/write can tell if the user edited meanwhile. */
  let editGen = 0;
  function changed(rerender = false) {
    edited = true; editGen++;
    persist();
    if (rerender) render();
  }
  /** The settings here now match the gauge (just read from it or written to it), unless they were changed after `sinceGen`. */
  function inSyncWithGauge(sinceGen = editGen) { if (editGen !== sinceGen) return; edited = false; persist(); }

  // ---------- controls ----------
  function seg(options, value, onPick, disabled = false) {
    const el = h('div', { class: 'seg' });
    for (const [val, label] of options) {
      const b = h('button', { class: val === value ? 'on' : '', disabled, 'aria-pressed': String(val === value) }, label);
      b.addEventListener('click', () => {
        el.querySelectorAll('button').forEach((x) => { x.classList.remove('on'); x.setAttribute('aria-pressed', 'false'); });
        b.classList.add('on');
        b.setAttribute('aria-pressed', 'true');
        onPick(val);
      });
      el.append(b);
    }
    return el;
  }

  function decimals(step) { return String(step).includes('.') ? String(step).split('.')[1].length : 0; }

  /** slider with live number box. opts: name, min, max, step, value, unit, cls, onInput, ticks, range */
  function slider(opts) {
    const dp = decimals(opts.step);
    const range = h('input', { type: 'range', min: opts.min, max: opts.max, step: opts.step, class: opts.cls || '', 'aria-label': opts.name || '' });
    const box = h('input', { type: 'text', inputmode: 'decimal', 'aria-label': `${opts.name || 'Value'} (${opts.unit || 'number'})` });
    const snap = (v) => +(Math.round((v - opts.min) / opts.step) * opts.step + opts.min).toFixed(dp);
    const pct = (v) => ((v - opts.min) / (opts.max - opts.min)) * 100;
    const show = (v) => {
      range.value = v;
      range.style.setProperty('--pct', `${pct(v)}%`);
      box.value = opts.format ? opts.format(v) : Number(v).toFixed(dp);
      if (ticks) ticks.querySelectorAll('span').forEach((s, i) => s.classList.toggle('on', i === Math.round(v)));
    };
    const clamp = (v) => Math.min(Math.max(v, opts.min), opts.max);
    range.addEventListener('input', () => { const v = +range.value; show(v); opts.onInput(v); });
    range.addEventListener('change', () => opts.onCommit && opts.onCommit());
    // ↑ / ↓ step the value like − / +; Escape puts back the value before typing
    box.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); nudge(e.key === 'ArrowUp' ? 1 : -1); }
      else if (e.key === 'Escape') { show(+range.value); box.blur(); }
    });
    box.addEventListener('change', () => {
      const raw = parseFloat(String(box.value).replace(',', '.'));
      if (!Number.isFinite(raw)) { toast(`Enter a number between ${opts.min} and ${opts.max}`, 'warn'); return show(+range.value); }
      const v = snap(clamp(raw));
      if (clamp(raw) !== raw) toast(`Limited to ${opts.min}–${opts.max}${opts.unit ? ' ' + opts.unit : ''}`, 'warn');
      show(v); opts.onInput(v); opts.onCommit && opts.onCommit();
    });
    const ticks = opts.ticks ? h('div', { class: 'ticks' }, opts.ticks.map((t) => h('span', {}, t))) : null;
    const head = opts.name ? h('div', { class: 'slider-head' }, h('span', { class: 'name' }, opts.name),
      h('span', { class: 'range' }, opts.rangeText !== undefined ? opts.rangeText : `${opts.min}–${opts.max} ${opts.unit || ''}`)) : null;
    // opts.noRange: just the number box with - / + buttons (no slider bar)
    const nudge = (dir) => {
      const v = snap(clamp(+range.value + dir * opts.step));
      show(v); opts.onInput(v); opts.onCommit && opts.onCommit();
    };
    const stepBtn = (dir) => h('button', { class: 'btn ghost step', type: 'button', 'aria-label': `${dir < 0 ? 'Lower' : 'Raise'} ${opts.name || 'value'}`, onclick: () => nudge(dir) }, dir < 0 ? '−' : '+');
    const numBox = h('div', { class: 'num-box' }, opts.noRange ? stepBtn(-1) : null, box, opts.noRange ? stepBtn(1) : null, h('span', { class: 'unit' }, opts.unit || ''));
    if (opts.noRange) range.hidden = true;
    const wrap = h('div', { class: `slider-wrap${opts.noRange ? ' no-range' : ''}` }, head,
      h('div', { class: 'slider' }, range, opts.ticks ? h('span') : numBox),
      ticks);
    show(opts.value);
    wrap.setValue = show;
    return wrap;
  }

  const row = (label, sub, control) => h('div', { class: 'row' }, h('div', { class: 'label' }, label, sub ? h('small', {}, sub) : null), control);
  const card = (cls, title, desc, ...body) => h('section', { class: `card ${cls}` }, h('h3', {}, h('span', { class: 'tag' }), title), desc ? h('p', { class: 'desc' }, desc) : null, ...body);
  // "Preset 1", or "P1 · Name" once the preset has its own name (not "Preset · Preset 1")
  const scopeText = () => { const n = presetName(active); return n === `Preset ${active + 1}` ? n : `P${active + 1} · ${n}`; };
  // scope: 'preset' | 'global' | null (pages that aren't settings, e.g. Readings, show no badge)
  const title = (t, scope) => h('div', { class: 'section-title' }, h('h2', {}, t),
    scope ? h('span', { class: `scope ${scope === 'preset' ? 'preset' : ''}`, 'data-scope': scope, title: scope === 'preset' ? 'Settings on this page belong to the selected preset' : 'Settings on this page apply to every preset' }, scope === 'preset' ? scopeText() : 'Global') : null);
  const refreshTitle = () => {
    const s = document.querySelector('[data-scope="preset"]');
    if (s) s.textContent = scopeText();
  };

  const UNIT_LABEL = { psi: 'psi', bar: 'bar', kPa: 'kPa', kgf: 'kg/cm²' };

  // ---------- sections ----------
  function sectionPressure() {
    const p = preset();
    const u = p.units;
    const R = S.RANGE[u];
    const sliders = {};
    const wheels = {};

    // Each slider sets one or more Setup.bin slots (see VEHICLES in setupbin.js): a car has four,
    // a motorcycle front/rear, a drag car its two rear tyres (in the gauge's 2-tyre mode).
    const veh = p.vehicle;
    const TYRES = {
      car: [['LF', 'Left front', ['LF']], ['LR', 'Left rear', ['LR']], ['RF', 'Right front', ['RF']], ['RR', 'Right rear', ['RR']]],
      motorcycle: [['F', 'Front', ['RF', 'LF']], ['R', 'Rear', ['RR', 'LR']]],
      drag: [['L', 'Left rear', ['RF', 'LF', 'LR'], 'Gauge shows it as F.'], ['R', 'Right rear', ['RR'], 'Gauge shows it as R.']],
    }[veh];
    const keys = TYRES.map((t) => t[0]);
    const slotsOf = Object.fromEntries(TYRES.map((t) => [t[0], t[2]]));
    const valueOf = (k) => p.targetsPsi[slotsOf[k][0]];
    // each tire is set on its own
    const setTyre = (t, v) => {
      const psi = S.toPsi(v, u);
      const away = carTargets.get(p);
      if (away && veh !== 'car') away.changed = true;
      for (const slot of slotsOf[t]) p.targetsPsi[slot] = psi;
      Object.values(wheels).forEach((w) => w.classList.remove('hl'));
      if (wheels[t]) wheels[t].classList.add('hl');
    };
    const tyreSlider = ([t, label, , note]) => {
      sliders[t] = slider({
        name: label, min: R.min, max: R.max, step: R.step, unit: UNIT_LABEL[u],
        value: +S.fromPsi(valueOf(t), u).toFixed(decimals(R.step)),
        cls: 'press', noRange: true, onInput: (v) => setTyre(t, v), onCommit: () => changed(),
      });
      // temperatures from the reading picked on the Readings page, under the tyre's slider
      // always shown; "–" until a reading with temperatures is loaded
      const temps = h('div', { class: 'press-temps' }, tempBoxes(reading ? reading.tyres[LOG_TYRE[t]] : NO_TEMPS, veh === 'car' ? t.startsWith('L') : veh === 'drag' && t === 'L'));
      return h('div', {}, sliders[t], note ? h('small', { class: 'tyre-note' }, note) : null, temps);
    };
    const reading = shownReading();

    // the picture: start tyre marked "1" (in 2-tyre mode the gauge starts at F. or R.)
    const two = p.gaugeMode === 'twoTyres';
    const startKey = two ? keys[p.startTyre] : S.START_TYRE[p.startTyre];
    const pic = h('div', { class: `car veh-${veh}` });
    const wheelKeys = veh === 'car' ? ['LF', 'RF', 'LR', 'RR'] : veh === 'motorcycle' ? ['F', 'R'] : ['xLF', 'xRF', 'L', 'R'];
    for (const t of wheelKeys) {
      const w = h('div', { class: `wheel w-${t.toLowerCase()}${t === startKey ? ' start' : ''}${t.startsWith('x') ? ' off' : ''}` });
      if (!t.startsWith('x')) wheels[t] = w;
      pic.append(w);
      // average tread temperature of the shown reading, on the wheel
      if (!t.startsWith('x')) {
        const avg = reading ? reading.tyres[LOG_TYRE[t]].tempAvg : null;
        pic.append(h('div', { class: `rd-avg a-${t.toLowerCase()}`, title: 'Average tire temperature' }, avg === null ? '–' : `${fmtT(avg)}°`));
      }
    }
    if (veh === 'car') pic.append(h('div', { class: 'dir dim' }, p.direction === 'CW' ? '↻' : '↺'));
    const readingNote = reading
      ? h('p', { class: 'desc temps-note' }, Object.values(reading.tyres).every((x) => x.tempAvg === null)
        ? `The reading at ${reading.time.replace('T', ' ')} has no temperatures (taken without the temperature probe), so the boxes show –. Pick another on the Readings page.`
        : `Tire temperatures from the reading at ${reading.time.replace('T', ' ')} (${TU()}). Pick another on the Readings page.`)
      : h('div', { class: 'temps-note-row' },
        h('p', { class: 'desc temps-note' }, gaugeLog && gaugeLog.layout !== 'tyres'
          ? 'The log was recorded in Gauge only mode, so it has no per-tire temperatures. See it on the Readings page.'
          : gaugeLog ? 'The gauge log has no readings yet. Take some readings, then read the log again.'
          : gauge ? 'Read the gauge log to show each tire\'s temperatures here.' : 'Connect the gauge (or open a saved RaceSense.CSV on the Readings page) to show each tire\'s temperatures here.'),
        gauge && !gauge.others.length ? h('button', { class: 'btn', onclick: (e) => busy(e.currentTarget, async () => {
          const r = await api.readGaugeLog(targetRoot());
          gaugeLog = r; selReading = firstWithTemps(r); render();
          toast(r.readings.length ? `${r.readings.length} readings read from the gauge` : 'No readings stored on the gauge');
        }, { gaugeOp: true }) }, 'Read gauge log') : null);

    // notes for this preset: kept on this PC only (Setup.bin has no room for them)
    const presetIdx = active;
    const notesBox = h('textarea', { class: 'notes', rows: '4', maxlength: '2000', placeholder: 'Track, weather, tire set, changes made, how the car felt…', 'aria-label': 'Notes for this preset' });
    notesBox.value = notes[presetIdx] || '';
    notesBox.addEventListener('input', () => { notes[presetIdx] = notesBox.value; persist(); });
    const notesField = h('div', { class: 'notes-field' },
      h('div', { class: 'slider-head' }, h('span', { class: 'name' }, 'Notes'), h('span', { class: 'range' }, 'Saved on this PC with this preset · not written to the gauge')),
      notesBox);

    const pickVehicle = (v) => {
      if (v === p.vehicle) return;
      // leaving race car: remember its four pressure builds (2-tire vehicles copy one tire onto
      // another), and put them back on return unless a pressure was changed in between
      if (p.vehicle === 'car') carTargets.set(p, { targets: { ...p.targetsPsi }, changed: false });
      const kept = v === 'car' ? carTargets.get(p) : null;
      p.vehicle = v;
      if (kept && !kept.changed) Object.assign(p.targetsPsi, kept.targets);
      if (v === 'car') { if (p.gaugeMode === 'twoTyres') p.gaugeMode = 'fourTyres'; } else { p.gaugeMode = 'twoTyres'; p.startTyre = Math.min(p.startTyre, 1); }
      S.mirrorTargets(v, p.targetsPsi);
      changed(true);
      if (v !== 'car') toast(v === 'drag'
        ? 'Drag racing uses the gauge\'s 2-tire mode: measure the left rear when it shows F. and the right rear at R.'
        : 'Motorcycle uses the gauge\'s 2-tire mode: F. is the front tire, R. the rear.');
    };

    const colL = keys.length === 4 ? [tyreSlider(TYRES[0]), tyreSlider(TYRES[1])] : [tyreSlider(TYRES[0])];
    const colR = keys.length === 4 ? [tyreSlider(TYRES[2]), tyreSlider(TYRES[3])] : [tyreSlider(TYRES[1])];

    return [
      title('Pressure', 'preset'),
      h('div', { class: 'grid' },
        card('press wide', 'Vehicle', 'What this preset is for. Motorcycle and drag racing use the gauge\'s 2-tire mode; a race car uses 4 tires.',
          row('Vehicle', veh === 'drag' ? 'Rear tires only' : veh === 'motorcycle' ? 'Front and rear' : 'Four tires',
            seg([['car', 'Race car'], ['motorcycle', 'Motorcycle'], ['drag', 'Drag racing']], veh, pickVehicle))),
        card('press wide', 'Pressure builds', 'The pressure build for each tire. Type a value or use − and +; the gauge stores all units, so switching units later keeps your values.',
          h('div', { class: 'tyres' },
            h('div', { class: 'tyre-col' }, ...colL),
            pic,
            h('div', { class: 'tyre-col' }, ...colR)),
          readingNote,
          h('div', { class: 'link-row' }, notesField)),
        card('press', 'Units', 'Pressure units shown on the gauge for this preset.',
          row('Pressure units', null, seg([['psi', 'psi'], ['bar', 'bar'], ['kPa', 'kPa'], ['kgf', 'kg/cm²']], u, (v) => {
            // each unit has its own allowed range on the gauge; show what will really be written
            const before = JSON.stringify(p.targetsPsi);
            p.units = v;
            const R2 = S.RANGE[v];
            for (const k of S.TYRE_SLOT) {
              const x = S.fromPsi(p.targetsPsi[k], v);
              if (x > R2.max || x < R2.min) p.targetsPsi[k] = S.toPsi(Math.min(Math.max(x, R2.min), R2.max), v);
            }
            changed(true);
            if (JSON.stringify(p.targetsPsi) !== before) toast(`Some pressure builds were outside the ${UNIT_LABEL[v]} range (${R2.min}–${R2.max}) and were adjusted.`, 'warn');
          }))),
        card('press', 'Readout', 'How pressures appear on the gauge screen.',
          row('Show as', 'Actual pressure, or the difference from the pressure build', seg([['actual', 'Actual'], ['offset', 'Offset']], p.display, (v) => { p.display = v; changed(); })),
          row('Resolution', 'High shows an extra decimal', seg([['normal', 'Normal'], ['high', 'High']], p.displayResolution, (v) => { p.displayResolution = v; changed(); }))),
      ),
    ];
  }

  function sectionTemperature() {
    const p = preset();
    const g = cfg.global;
    return [
      title('Temperature', 'preset'),
      h('div', { class: 'grid' },
        card('temp', 'Units', 'Temperature units on the gauge. Applies to every preset.',
          row('Temperature units', 'Global', seg([['C', '°C'], ['F', '°F']], g.tempUnits, (v) => { g.tempUnits = v; changed(); }))),
        card('temp', 'Tire probe', 'Where each tire temperature run starts across the tread.',
          row('Start measuring at', 'Inner or outer edge of the tread', seg([['in', 'Inner'], ['out', 'Outer']], p.tempStart, (v) => { p.tempStart = v; changed(); }))),
        card('temp', 'Track temperature', 'When the gauge asks for the track temperature.',
          row('Record track temp', null, seg([['user', 'Manual'], ['start', 'At start'], ['end', 'At end']], p.trackTemp, (v) => { p.trackTemp = v; changed(); }))),
      ),
    ];
  }

  function sectionGauge() {
    const p = preset();
    const two = p.gaugeMode === 'twoTyres';
    const startOpts = !two ? [[0, 'RF'], [1, 'RR'], [2, 'LR'], [3, 'LF']]
      : p.vehicle === 'drag' ? [[0, 'Left rear (F.)'], [1, 'Right rear (R.)']] : [[0, 'Front'], [1, 'Rear']];
    // a file may hold a 2-tyre start value we haven't mapped; show it rather than nothing
    if (two && p.startTyre > 1) startOpts.push([p.startTyre, `Other (${p.startTyre})`]);
    return [
      title('Measuring', 'preset'),
      h('div', { class: 'grid' },
        card('disp', 'Car', 'Identifies the car in the gauge log (RaceSense.CSV).',
          slider({ name: 'Car number', min: 0, max: 255, step: 1, value: p.carNumber, unit: '', rangeText: '0–255',
            onInput: (v) => { p.carNumber = Math.round(v); }, onCommit: () => { changed(); renderPresets(); refreshTitle(); } })),
        card('disp', 'Mode', 'How many tires the gauge walks through.',
          row('Gauge mode', null, seg([['gauge', 'Gauge only'], ['fourTyres', '4 tires'], ['twoTyres', '2 tires']], p.gaugeMode, (v) => {
            p.gaugeMode = v;
            // keep the vehicle (Pressure page) in step with the mode
            if (v === 'twoTyres') {
              p.startTyre = Math.min(p.startTyre, 1);
              if (p.vehicle === 'car') {
                // remember the four pressure builds so switching back puts them back (as on the Pressure page)
                carTargets.set(p, { targets: { ...p.targetsPsi }, changed: false });
                p.vehicle = 'motorcycle'; S.mirrorTargets('motorcycle', p.targetsPsi);
              }
            } else if (p.vehicle !== 'car') {
              const kept = carTargets.get(p);
              p.vehicle = 'car';
              if (kept && !kept.changed) Object.assign(p.targetsPsi, kept.targets);
            }
            changed(true);
          }))),
        card('disp', 'Tire sequence', 'Which tire comes first and which way round the car you walk.',
          row('Start tire', null, seg(startOpts, p.startTyre, (v) => { p.startTyre = v; changed(); })),
          row('Direction', two ? 'Not used in 2-tire mode' : 'Around the car', seg([['CW', 'Clockwise'], ['CCW', 'Counterclockwise']], p.direction, (v) => { p.direction = v; changed(); }, two))),
        card('disp', 'Measurement order', 'What the gauge asks for at each tire.',
          row('Order', null, seg([['pressuresFirst', 'P first'], ['tempsFirst', 'T first'], ['pressuresOnly', 'P only'], ['tempsOnly', 'T only']], p.ordering, (v) => { p.ordering = v; changed(); }))),
        card('disp', 'Tire labels', 'Extra tags recorded with each set of readings.',
          row('Labels', null, seg([['none', 'None'], ['hotCold', 'Hot / cold'], ['setNo', '+ Set no.'], ['liners', '+ Liners']], p.tyreLabels, (v) => { p.tyreLabels = v; changed(); }))),
      ),
    ];
  }

  function sectionDisplay() {
    const g = cfg.global;
    const bi = S.BRIGHTNESS.indexOf(g.brightness);
    // preview uses the selected preset's real RF target and units
    const p = preset();
    const R = S.RANGE[p.units];
    const rf = S.fromPsi(p.targetsPsi.RF, p.units).toFixed(decimals(R.step));
    const preview = h('div', { class: `oled ${g.brightness}` },
      h('div', { class: 'big' }, `RF ${rf} ${p.units === 'kgf' ? 'KG' : p.units.toUpperCase()}`),
      h('div', { class: 'small' }, h('span', {}, g.dateFormat === 'mdy' ? '12/05/2026' : g.dateFormat === 'ymd' ? '2026/12/05' : '05/12/2026'),
        h('span', {}, g.tempUnits === 'F' ? 'TRK 70°F' : 'TRK 21°C')));
    return [
      title('Display', 'global'),
      h('div', { class: 'grid' },
        card('disp', 'Screen', 'OLED brightness for every preset. Lower saves battery.',
          slider({ name: 'Brightness', min: 0, max: 2, step: 1, value: bi, ticks: ['Low', 'Medium', 'Bright'], rangeText: '',
            onInput: (v) => { g.brightness = S.BRIGHTNESS[v]; preview.className = `oled ${g.brightness}`; }, onCommit: () => changed() }),
          h('div', { style: 'margin-top:16px' }, preview)),
        card('disp', 'Date', 'Date format shown on the gauge screen. The log file (RaceSense.CSV) always uses dd/mm/yyyy.',
          row('Date format', null, seg([['dmy', 'dd/mm/yyyy'], ['mdy', 'mm/dd/yyyy'], ['ymd', 'yyyy/mm/dd']], g.dateFormat, (v) => { g.dateFormat = v; changed(true); }))),
      ),
    ];
  }

  function sectionSessions() {
    const g = cfg.global;
    const inputs = g.sessionLabels.map((lab, i) => {
      const inp = h('input', { maxlength: 4, value: lab, placeholder: '—', 'aria-label': `Session ${i + 1} label` });
      inp.addEventListener('input', () => {
        const clean = inp.value.toUpperCase().replace(/[^A-Z0-9 +\-]/g, '');
        if (clean !== inp.value) {
          // keep the cursor where the user is typing
          const pos = Math.max(0, (inp.selectionStart || 0) - (inp.value.length - clean.length));
          inp.value = clean;
          inp.setSelectionRange(pos, pos);
        }
        g.sessionLabels[i] = inp.value;
        edited = true; editGen++; // a gauge setting: a gauge plugged in now mustn't replace it
        markEnds(); persist();
      });
      return inp;
    });
    const labelNote = h('p', { class: 'note', role: 'status' });
    const markEnds = () => {
      const end = g.sessionLabels.findIndex((s) => !s);
      inputs.forEach((inp, i) => inp.classList.toggle('end', end !== -1 && i > end));
      const used = end === -1 ? 8 : end;
      // per the gauge manual: a blank first label turns labelling off, and at least 2 are needed
      labelNote.textContent = used === 0 ? 'Session labels are off (first label blank).'
        : used === 1 ? 'The gauge needs at least 2 labels; with only one, add a second or clear it to turn session labels off.' : '';
      labelNote.hidden = !labelNote.textContent;
    };
    markEnds();
    return [
      title('Sessions', 'global'),
      h('div', { class: 'grid' },
        card('disp wide', 'Session labels', 'Up to 8 session names (max 4 characters), e.g. FP1, Q, R1. Use at least 2. The first blank label ends the list; leave the first blank to turn session labels off. After readings the gauge lets you scroll the list and pick one.',
          h('div', { class: 'labels' }, inputs.map((inp, i) => h('div', { class: 'lab' }, h('small', {}, `Session ${i + 1}`), inp))),
          labelNote)),
    ];
  }

  const baseName = (p) => String(p || '').split(/[\\/]/).pop();

  function sectionDevice() {
    const fwInfo = h('div');
    const installBtn = h('button', { class: 'btn primary' }, 'Install on gauge');
    const renderFw = () => {
      fwInfo.replaceChildren(firmware
        ? h('dl', { class: 'kv' },
            h('dt', {}, 'File'), h('dd', {}, baseName(firmware.path)),
            h('dt', {}, 'Size'), h('dd', {}, `${firmware.size.toLocaleString()} bytes`),
            h('dt', {}, 'Type'), h('dd', {}, firmware.kind === 'rebooter' ? 'Rebooter (step 1)' : firmware.kind === 'firmware' ? 'Firmware (step 2)' : '—'),
            h('dt', {}, 'Version'), h('dd', {}, firmware.version || 'unknown'),
            h('dt', {}, 'Check'), h('dd', { class: firmware.looksValid ? 'good' : 'bad' },
              firmware.looksValid ? '✓ Looks like a RaceSense package' : `✗ ${firmware.problem || 'Not a RaceSense package'}`))
        : h('p', { class: 'desc' }, 'No package selected.'));
      installBtn.disabled = !firmware || !firmware.looksValid || !gauge || gaugeOpRunning;
      installBtn.title = !gauge ? 'Connect the gauge first' : !firmware ? 'Choose a package first' : '';
    };
    installBtn.addEventListener('click', () => busy(installBtn, async () => {
      const root = gauge && gauge.root;
      const reb = firmware.kind === 'rebooter';
      const ok = await confirmBox(`Install ${reb ? 'the Rebooter (step 1)' : 'firmware'}? (experimental)`,
        `This writes ${baseName(firmware.path)} to App.bin on the gauge (${driveLabel(root)}). Keep the USB cable connected until it says it's finished. If this copy is interrupted the gauge stays in USB update mode and you can install again.` +
        (reb ? '\n\nWARNING: after this copy, the Rebooter replaces the gauge\'s bootloader when you switch the gauge on. If the gauge loses power during that step it can be bricked (only a hardware programmer could fix it). Charge the gauge fully first. Only use the Rebooter if Fastmate\'s instructions for your update call for it.' : ''), 'Install');
      if (!ok) return;
      const r = await api.installFirmware(root);
      if (r.kind === 'rebooter') {
        await confirmBox('Rebooter copied: finish step 1',
          'Make sure the gauge is charged. Unplug the USB cable and make sure the gauge is off (screen blank). Then press and hold the power button until the screen shows "Rebooter" and "Done 0", and let go.\n\nDo not press buttons or let the battery run down while it shows "Rebooter".\n\nAfter that, turn it off, plug it back in and install the firmware package (step 2).', 'OK');
      } else {
        toast('Firmware written. Unplug the gauge; it starts the new firmware when switched on.');
      }
      if (r.warning) toast(r.warning, 'warn');
    }, { gaugeOp: true }));
    renderFw();

    const pickBtn = h('button', { class: 'btn' }, 'Choose package…');
    pickBtn.addEventListener('click', () => {
      if (gaugeOpRunning) { toast('Wait for the current gauge operation to finish.', 'warn'); return; }
      busy(pickBtn, async () => {
        const r = await api.pickFirmware();
        if (r) { firmware = r; renderFw(); if (!r.looksValid) toast(`Not a RaceSense firmware package: ${r.problem}`, 'warn'); }
      });
    });

    const restoreBtn = h('button', { class: 'btn ghost', disabled: !gauge || gaugeOpRunning, title: gauge ? 'Write back firmware saved before an earlier install' : 'Connect the gauge first' }, 'Restore previous firmware…');
    restoreBtn.addEventListener('click', () => busy(restoreBtn, async () => {
      const root = gauge && gauge.root;
      const b = await api.pickRestore();
      if (!b) return;
      if (!b.ok) { toast(`Can't restore ${baseName(b.path)}: ${b.problem}`, 'warn'); return; }
      const when = new Date(b.saved).toLocaleString();
      const ok = await confirmBox('Restore previous firmware? (experimental)',
        `This writes the firmware saved in ${baseName(b.path)} (${when}) back to App.bin on the gauge (${driveLabel(root)}). ` +
        (b.verified
          ? 'This copy was made by this app when it installed that firmware, so it is known to be complete.'
          : 'This copy was read off the gauge before an install. The app checks it is gauge firmware and that it wasn\'t saved after an unfinished write, but can\'t prove every byte; if the gauge misbehaves afterwards, install a Fastmate package.') +
        ' Keep the USB cable connected until it says it\'s finished.', 'Restore');
      if (!ok) return;
      const r = await api.restoreFirmware(root);
      toast(r.warning || 'Firmware restored. Unplug the gauge; it starts that firmware when switched on.', r.warning ? 'warn' : 'ok');
    }, { gaugeOp: true }));

    const clockBtn = h('button', { class: 'btn', disabled: !gauge, title: gauge ? '' : 'Connect the gauge first' }, 'Set gauge clock');
    clockBtn.addEventListener('click', () => busy(clockBtn, async () => {
      const r = await api.setGaugeClock(gauge && gauge.root);
      toast(`Clock set to ${new Date(r.time).toLocaleString()}. Unplug the gauge to apply it.`);
    }, { gaugeOp: true }));

    const logBtn = h('button', { class: 'btn ghost' }, 'Show log file');
    logBtn.addEventListener('click', () => busy(logBtn, () => api.openLog()));

    return [
      title('Device', 'global'),
      h('div', { class: 'grid' },
        card('disp', 'Gauge connection', 'The gauge appears as a USB drive when plugged in.',
          h('dl', { class: 'kv' },
            h('dt', {}, 'Status'), h('dd', { class: gauge && gauge.others.length ? 'bad' : '' },
              !gauge ? 'Not connected' : gauge.others.length ? `More than one gauge drive found (${[gauge.root, ...gauge.others].map(driveLabel).join(', ')}). Unplug the others.` : 'Connected'),
            h('dt', {}, 'Drive'), h('dd', {}, gauge ? driveLabel(gauge.root) : '—'),
            h('dt', {}, 'Files'), h('dd', {}, gauge ? gauge.files.join(', ') : '—'))),
        card('disp', 'Battery', null,
          h('div', { class: 'note' }, 'Battery level will show in the top bar once the gauge reports it. The current gauge firmware (v1.44) shows battery warnings on its own screen but doesn\'t put the level in any file on its USB drive.')),
        card('disp', 'Presets', 'How many presets the gauge lets you choose from. Use + on the tab bar to add one.',
          slider({ name: 'Active presets', min: 1, max: S.MAX_PRESETS, step: 1, value: cfg.global.limitPresets, unit: `of ${S.MAX_PRESETS}`, rangeText: '',
            onInput: (v) => { cfg.global.limitPresets = Math.round(v); }, onCommit: () => { active = Math.min(active, cfg.global.limitPresets - 1); changed(); renderPresets(); } })),
        card('disp', 'Gauge setup menu', 'Locked stops anyone changing settings on the gauge itself (and hides advanced recall), so settings only come from this app. Same as Fastmate\'s NoSetup.bin. Takes effect when written to the gauge.',
          seg([['open', 'Open'], ['locked', 'Locked']], cfg.global.setupLocked ? 'locked' : 'open', (v) => { cfg.global.setupLocked = v === 'locked'; changed(); })),
        card('disp', 'Clock', 'The gauge takes its time and date from ReadMe.txt on its drive. This re-saves that file with the PC\'s current time, as the gauge\'s own ReadMe describes.',
          h('div', { class: 'btn-row' }, clockBtn)),
        card('disp', 'Firmware update', 'Fastmate updates are two steps: install the Rebooter (rebooter144.bin), unplug and hold power until "Done 0", then install the firmware (firmware_144.bin). Experimental: worked out from the gauge\'s bootloader and not yet tried on a gauge.',
          fwInfo,
          h('div', { class: 'btn-row' }, pickBtn, installBtn),
          h('p', { class: 'desc' }, 'Before every install the app saves the gauge\'s current firmware on this PC. Restore writes one of those back.'),
          h('div', { class: 'btn-row' }, restoreBtn)),
        card('disp wide', 'Gauge tips', 'From the RaceSense manual and Fastmate\'s FAQ.',
          h('dl', { class: 'kv' },
            h('dt', {}, 'Connecting'), h('dd', {}, 'Turn the gauge OFF (hold ON), then plug it in. It only shows up as a USB drive when it was off.'),
            h('dt', {}, 'Frozen gauge'), h('dd', {}, 'Hardware reset: hold the bottom (SELECT) button for 15 seconds until it restarts. Settings and readings are kept.'),
            h('dt', {}, 'Stuck in USB mode'), h('dd', {}, 'If it always comes up as a drive and never runs, the firmware failed its check: install the firmware package again (or Restore previous firmware).'),
            h('dt', {}, 'Charging'), h('dd', {}, 'Turn it off and charge about 2 hours (2–3 h from empty). Don\'t leave it on charge overnight. It won\'t charge below 0 °C or above 40 °C. The battery icon shows voltage, so it can drop a little after charging.'),
            h('dt', {}, 'Memory'), h('dd', {}, 'Holds the last 64 sets of readings; the oldest is overwritten. Copy RaceSense.CSV off the drive to keep them.'),
            h('dt', {}, 'Factory reset'), h('dd', {}, 'Gauge Setup menu → Factory: deletes all readings AND presets. Memory clear deletes readings only.'),
            h('dt', {}, 'Phone app'), h('dd', {}, 'Tap the phone to the NFC logo (iPhone: press SCAN first). Remove thick phone cases if it won\'t read.'),
            h('dt', {}, 'Probe'), h('dd', {}, 'Set the needle depth to 3–5 mm, push in straight into a tread block, and wait 3–4 s until the arrows go.'))),
        card('disp', 'About', null,
          h('dl', { class: 'kv' },
            h('dt', {}, 'App'), h('dd', {}, appInfo ? `${appInfo.name} v${appInfo.version}` : '—'),
            h('dt', {}, 'Built on'), h('dd', {}, appInfo ? `Electron ${appInfo.electron}` : '—'),
            h('dt', {}, 'Setup format'), h('dd', {}, 'Setup.bin, 2048 bytes (gauge firmware v1.44)'),
            h('dt', {}, 'Log file'), h('dd', { class: 'mono' }, appInfo ? appInfo.logFile : '—')),
          h('div', { class: 'btn-row' }, logBtn)),
        updateCard(),
      ),
    ];
  }

  // ---------- app updates (GitHub Releases) ----------
  let update = { state: 'idle' };
  function updateCard() {
    const s = update;
    const text = {
      idle: 'Updates are checked automatically when the app starts.',
      dev: 'Updates only work in the installed app (not when run from source).',
      checking: 'Checking for updates…',
      none: `You have the latest version${s.version ? ` (v${s.version})` : ''}.`,
      available: `Version ${s.version} found. Downloading…`,
      downloading: `Downloading v${s.version}: ${Math.round(s.percent || 0)}%`,
      ready: `Version ${s.version} is ready. Restart to install it.`,
      error: `Update check failed: ${s.error}`,
    }[s.state] || '';
    const checkBtn = h('button', { class: 'btn', disabled: ['checking', 'available', 'downloading', 'dev'].includes(s.state) }, 'Check for updates');
    checkBtn.addEventListener('click', () => busy(checkBtn, () => api.checkForUpdates()));
    const installBtn = s.state === 'ready'
      ? h('button', { class: 'btn primary', onclick: () => busy(null, async () => {
          if (gaugeOpRunning) { toast('Wait for the current gauge operation to finish.', 'warn'); return; }
          if (await confirmBox('Restart and update?', `RaceSense Studio closes, installs v${s.version} and opens again. Your settings are kept.`, 'Restart now')) await api.installUpdate();
        }) }, 'Restart and update')
      : null;
    return card('disp', 'App updates', null,
      h('p', { class: `desc update-${s.state}`, role: 'status' }, text),
      s.state === 'downloading' ? h('div', { class: 'progress' }, h('div', { class: 'bar', style: `width:${Math.round(s.percent || 0)}%` })) : null,
      h('div', { class: 'btn-row' }, checkBtn, installBtn));
  }

  api.onUpdate((s) => {
    const prev = update;
    update = s || { state: 'idle' };
    if (update.state === 'ready' && prev.state !== 'ready') toast(`RaceSense Studio v${update.version} is ready. Restart from Device › App updates.`, 'ok');
    // progress events are frequent: only redraw on state change or every 5%
    const step = (x) => Math.floor((x.percent || 0) / 5);
    if (section !== 'device' || gaugeOpRunning) return; // redrawn when the operation ends
    if (prev.state !== update.state) return render();
    // during a download just move the bar, so focus and anything being typed aren't lost
    const bar = document.querySelector('.progress .bar');
    const txt = document.querySelector('.update-downloading');
    if (bar && update.state === 'downloading' && step(prev) !== step(update)) {
      bar.style.width = `${Math.round(update.percent || 0)}%`;
      if (txt) txt.textContent = `Downloading v${update.version}: ${Math.round(update.percent || 0)}%`;
    }
  });
  api.updateStatus().then((s) => { if (s) update = s; }).catch(() => {});

  function sectionHelp() {
    // ----- code decoder -----
    const out = h('div', { class: 'decode-out' });
    const stepIn = h('input', { class: 'code-in', maxlength: 10, placeholder: '46' });
    const fIn = h('input', { class: 'code-in', maxlength: 6, placeholder: '00' });
    const sure = (x) => (x.sure ? null : h('span', { class: 'guess', title: 'Worked out from the surrounding firmware code, not seen directly' }, 'best guess'));
    const decode = () => {
      const rows = [];
      // the whole message typed or pasted into one box, e.g. "LAST 46 F00": split it into both boxes
      const both = /^\s*last\s*([0-9a-f]{1,2})\s*f\s*([0-9a-f]{1,2})\s*$/i.exec(stepIn.value);
      if (both) { stepIn.value = both[1].toUpperCase(); fIn.value = both[2].padStart(2, '0').toUpperCase(); }
      if (stepIn.value.trim()) {
        const s = M.step(stepIn.value);
        rows.push(s
          ? h('div', { class: 'decode-row' }, h('b', {}, `Step ${s.code.toString(16).toUpperCase()}: ${s.name}`), sure(s), h('p', {}, s.meaning))
          : h('div', { class: 'decode-row bad' }, 'Step code must be a hex number, e.g. 46 or 4C.'));
      }
      if (fIn.value.trim()) {
        const f = M.faults(fIn.value);
        if (!f) rows.push(h('div', { class: 'decode-row bad' }, 'F code must be a hex number, e.g. 00 or 03.'));
        // "F3" reads as the value F3; the gauge always shows two digits after the F, so say so
        if (f && /^f[0-9a-e]$/i.test(fIn.value.trim())) rows.push(h('div', { class: 'decode-row bad' }, `Read as F${fIn.value.trim().slice(1).toUpperCase()} hex. If the gauge shows "F0${fIn.value.trim().slice(1).toUpperCase()}", type 0${fIn.value.trim().slice(1).toUpperCase()}.`));
        if (!f) { /* handled below */ } else if (!f.value) rows.push(h('div', { class: 'decode-row' }, h('b', {}, 'F00: no faults recorded')));
        else {
          f.known.forEach((x) => rows.push(h('div', { class: 'decode-row' }, h('b', {}, `Fault ${x.bit.toString(16).padStart(2, '0').toUpperCase()}: ${x.name}`), sure(x), h('p', {}, x.meaning))));
          if (f.unknown) rows.push(h('div', { class: 'decode-row' }, h('b', {}, `Fault bits ${f.unknown.toString(16).toUpperCase()}: not identified`), h('p', {}, 'Set by a part of the firmware we have not mapped yet.')));
        }
      }
      out.replaceChildren(...(rows.length ? rows : [h('p', { class: 'desc' }, 'Type the number shown on the gauge.')]));
    };
    stepIn.addEventListener('input', decode);
    fIn.addEventListener('input', decode);
    decode();

    const LEVEL = { fault: 'Fault', warn: 'Warning', info: 'Info' };
    const ORDER = [0x40, 0x41, 0x42, 0x44, 0x45, 0x46, 0x4B, 0x4C, 0x4D, 0x43, 0x47, 0x48, 0x50, 0x51, 0x52, 0x53, 0x54, 0x55, 0x56, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18];
    const stepRows = ORDER.map((c) => [c, M.STEPS[c]]).filter(([, s]) => s)
      .map(([c, s]) => h('tr', {}, h('td', { class: 'mono' }, Number(c).toString(16).toUpperCase()), h('td', {}, s.name, ' ', sure(s)), h('td', {}, s.meaning)));

    return [
      title('Gauge messages', null),
      h('div', { class: 'grid' },
        card('disp wide', 'Decode a code', 'At start-up the gauge shows a step code in the bottom-right corner (e.g. 46). After a crash or fault it shows "LAST xx Fxx". Type the numbers here.',
          h('div', { class: 'code-form' },
            h('label', {}, 'LAST / step code', stepIn), h('label', {}, 'F code (optional)', fIn)),
          out),
        card('disp wide', 'Screen messages', 'Every message the gauge can show (firmware v1.44 and its USB update screens), in plain English.',
          h('div', { class: 'msg-list' }, M.MESSAGES.map((m) => h('div', { class: `msg ${m.level}` },
            h('div', { class: 'msg-head' }, h('span', { class: 'oled-text' }, m.text), h('span', { class: `lvl ${m.level}` }, LEVEL[m.level]), sure(m)),
            h('p', {}, m.meaning),
            h('p', { class: 'fix' }, h('b', {}, 'What to do: '), m.fix))))),
        card('disp wide', 'Start-up step codes', 'In start-up order. The gauge only shows codes on screen while it is starting; 50 means it started normally.',
          h('table', { class: 'codes' }, h('thead', {}, h('tr', {}, h('th', {}, 'Code'), h('th', {}, 'Step'), h('th', {}, 'Meaning'))), h('tbody', {}, stepRows))),
      ),
    ];
  }

  // ---------- readings (RaceSense.CSV) ----------
  let gaugeLog = null; // { source, name, layout, readings, skipped }
  let selReading = 0; // row shown in the vehicle picture
  let readVehicle = null; // vehicle used to draw readings (defaults to the active preset's)

  /**
   * One reading drawn on the vehicle: the tyre's average temperature on the wheel, and beside it
   * the end (max) pressure and the three tread temperatures laid out as across the tyre (outer
   * edge on the outside of the vehicle). In 2-tyre mode the gauge logs F. as RF and R. as RR.
   */
  const fmt1 = (v) => (v === null || v === undefined ? '–' : Number(v).toFixed(1));
  // the gauge logs temperatures in °C whatever its display unit; show them in the Temperature units setting
  const inF = () => !!(cfg && cfg.global && cfg.global.tempUnits === 'F');
  const fmtT = (v) => (v === null || v === undefined ? '–' : (inF() ? v * 9 / 5 + 32 : Number(v)).toFixed(1));
  const TU = () => (inF() ? '°F' : '°C');
  /** In / Mid / Out tread temperatures and their average. `outerFirst` lays them out as on a left-side tyre. */
  function tempBoxes(t, outerFirst) {
    const temps = [['In', t.tempIn], ['Mid', t.tempMid], ['Out', t.tempOut]];
    if (outerFirst) temps.reverse();
    return h('div', { class: 'rd-temps' }, temps.map(([l, v]) => h('div', { class: 'rd-t' }, h('small', {}, l), fmtT(v))),
      h('div', { class: 'rd-t avg' }, h('small', {}, 'Avg'), fmtT(t.tempAvg)));
  }
  /** Log tyre (RF/RR/LR/LF) for a Pressure-page tyre key; 2-tyre readings are logged as RF (F.) and RR (R.). */
  const LOG_TYRE = { LF: 'LF', LR: 'LR', RF: 'RF', RR: 'RR', F: 'RF', R: 'RR', L: 'RF' };
  /** Index of the newest reading that has tire temperatures (0 if none do), so a reading taken without the probe doesn't hide them. */
  const firstWithTemps = (log) => Math.max(0, (log && log.readings || []).findIndex((x) => x.tyres && Object.values(x.tyres).some((t) => t.tempAvg !== null)));
  /** Race-car pressure builds remembered while a preset is switched to a 2-tire vehicle. */
  const carTargets = new WeakMap();
  const NO_TEMPS = { tempIn: null, tempMid: null, tempOut: null, tempAvg: null };
  const shownReading = () => (gaugeLog && gaugeLog.layout === 'tyres' && gaugeLog.readings.length
    ? gaugeLog.readings[Math.min(selReading, gaugeLog.readings.length - 1)] : null);

  function readingPicture(r, veh) {
    const fmt = (v) => (v === null || v === undefined ? '–' : Number(v).toFixed(1));
    const TY = {
      car: { left: [['LF', 'Left front'], ['LR', 'Left rear']], right: [['RF', 'Right front'], ['RR', 'Right rear']], wheels: { LF: 'lf', LR: 'lr', RF: 'rf', RR: 'rr' } },
      motorcycle: { left: [['RF', 'Front']], right: [['RR', 'Rear']], wheels: { RF: 'f', RR: 'r' } },
      drag: { left: [['RF', 'Left rear']], right: [['RR', 'Right rear']], wheels: { RF: 'l', RR: 'r' } },
    }[veh];
    const box = ([k, name], side) => {
      const t = r.tyres[k];
      return h('div', { class: 'rd-tyre' },
        h('div', { class: 'rd-head' }, h('b', {}, name), h('span', {}, `${fmt(t.endPressure)} psi`, h('small', {}, ` max ${fmt(t.maxPressure)}`))),
        tempBoxes(t, side === 'left' && veh !== 'motorcycle'));
    };
    const pic = h('div', { class: `car veh-${veh} rd-pic` });
    const wheelSet = veh === 'car' ? ['LF', 'RF', 'LR', 'RR'] : veh === 'motorcycle' ? ['RF', 'RR'] : ['xLF', 'xRF', 'RF', 'RR'];
    for (const k of wheelSet) {
      if (k.startsWith('x')) { pic.append(h('div', { class: `wheel w-${k.toLowerCase()} off` })); continue; }
      const cls = TY.wheels[k];
      const avg = r.tyres[k].tempAvg;
      pic.append(h('div', { class: `wheel w-${cls}` }), h('div', { class: `rd-avg a-${cls}`, title: 'Average tire temperature' }, avg === null ? '–' : `${fmtT(avg)}°`));
    }
    return h('div', { class: 'tyres rd' },
      h('div', { class: 'tyre-col' }, TY.left.map((t) => box(t, 'left'))),
      pic,
      h('div', { class: 'tyre-col' }, TY.right.map((t) => box(t, 'right'))));
  }

  function sectionReadings() {
    const usable = gauge && !gauge.others.length;
    const fmt = (v, dp = 1) => (v === null || v === undefined ? '–' : Number(v).toFixed(dp));
    const loaded = (r, what) => {
      if (!r) return;
      gaugeLog = r; selReading = firstWithTemps(r);
      render();
      const extra = r.skipped ? ` (${r.skipped} line${r.skipped === 1 ? '' : 's'} could not be read)` : '';
      toast(r.readings.length ? `${r.readings.length} reading${r.readings.length === 1 ? '' : 's'} ${what}${extra}` : `No readings stored ${what}${extra}`, r.skipped ? 'warn' : 'ok');
    };

    const readBtn = h('button', { class: 'btn primary', disabled: !usable || gaugeOpRunning,
      title: !gauge ? 'Connect the gauge first' : !usable ? 'More than one gauge drive is connected' : '' }, 'Read from gauge');
    readBtn.addEventListener('click', () => busy(readBtn, async () => loaded(await api.readGaugeLog(targetRoot()), 'read from the gauge'), { gaugeOp: true }));
    const openBtn = h('button', { class: 'btn' }, 'Open CSV file…');
    openBtn.addEventListener('click', () => busy(openBtn, async () => { const r = await api.openLogFile(); if (r) loaded(r, `in ${r.name}`); }));
    const jsonBtn = h('button', { class: 'btn', disabled: !gaugeLog }, 'Export JSON…');
    jsonBtn.addEventListener('click', () => busy(jsonBtn, async () => {
      const r = await api.exportReadingsJson();
      if (r) toast(`Exported ${r.count} reading${r.count === 1 ? '' : 's'} to ${r.path}`);
    }));
    const csvBtn = h('button', { class: 'btn ghost', disabled: !gaugeLog }, 'Save CSV copy…');
    csvBtn.addEventListener('click', () => busy(csvBtn, async () => { const r = await api.saveLogCsv(); if (r) toast(`Saved ${r.path}`); }));

    const cards = [
      card('disp wide', 'Gauge log', 'The gauge keeps its last 64 sets of readings and shows them as RaceSense.CSV on its USB drive. Read them here, then export them as JSON (pressures in psi, temperatures in °C) or keep a copy of the CSV.',
        h('div', { class: 'btn-row' }, readBtn, openBtn, jsonBtn, csvBtn),
        gaugeLog ? h('p', { class: 'desc' }, `${gaugeLog.readings.length} reading${gaugeLog.readings.length === 1 ? '' : 's'} from ${gaugeLog.source === 'gauge-csv' ? 'the gauge' : gaugeLog.name}.`) : null),
    ];

    if (gaugeLog && gaugeLog.readings.length) {
      let thead; let rows;
      const cell = (v, cls) => ({ v, cls });
      if (gaugeLog.layout === 'tyres') {
        const W = [['RF', 'Right front'], ['RR', 'Right rear'], ['LR', 'Left rear'], ['LF', 'Left front']];
        const SUB = ['psi', 'In', 'Mid', 'Out', 'Avg'];
        const lead = ['Time', 'Car', 'Session', 'Set', 'Hot/cold'];
        const tail = [`Amb ${TU()}`, `Track ${TU()}`];
        // two header rows: each tyre spans its pressure, the three tread temperatures and their average
        thead = h('thead', {},
          h('tr', {}, lead.map((t) => h('th', { rowspan: '2' }, t)), W.map(([, name]) => h('th', { colspan: '5', class: 'grp' }, name)), tail.map((t) => h('th', { rowspan: '2' }, t))),
          h('tr', { class: 'sub' }, W.flatMap(() => SUB.map((s, i) => h('th', { class: i === 0 ? 'grp-start' : s === 'Avg' ? 'avg' : '' }, s === 'psi' ? 'psi' : `${s} ${TU()}`)))));
        rows = gaugeLog.readings.map((r) => [
          cell(r.time.replace('T', ' ')), cell(r.car ?? '–'), cell(r.session || '–'), cell(r.tyreSet ?? '–'),
          cell(r.hotCold && r.hotCold !== 'none' ? `${r.hotCold}${r.tyreType === 'liner' ? ' · liner' : ''}` : (r.tyreType === 'liner' ? 'liner' : '–')),
          ...W.flatMap(([w]) => {
            const t = r.tyres[w];
            return [cell(`${fmt(t.endPressure)} (max ${fmt(t.maxPressure)})`, 'grp-start'),
              cell(fmtT(t.tempIn)), cell(fmtT(t.tempMid)), cell(fmtT(t.tempOut)), cell(fmtT(t.tempAvg), 'avg')];
          }),
          cell(fmtT(r.ambientTemp)), cell(fmtT(r.trackTemp)),
        ]);
      } else {
        thead = h('thead', {}, h('tr', {}, ['Time', 'Pressures (psi)', `Amb ${TU()}`].map((t) => h('th', {}, t))));
        rows = gaugeLog.readings.map((r) => [cell(r.time.replace('T', ' ')), cell(r.pressures.map((v) => fmt(v)).join(', ') || '–'), cell(fmtT(r.ambientTemp))]);
      }
      if (selReading >= gaugeLog.readings.length) selReading = 0;
      if (gaugeLog.layout === 'tyres') {
        const veh = readVehicle || preset().vehicle;
        const r = gaugeLog.readings[selReading];
        cards.push(card('temp wide', `Reading · ${r.time.replace('T', ' ')}`, 'Average tread temperature on each tire, with the inside, middle and outside temperatures and the pressure beside it. Click a row in the table below to show another reading.',
          row('Show on', 'The log doesn\'t record the vehicle; 2-tire readings are F. and R.',
            seg([['car', 'Race car'], ['motorcycle', 'Motorcycle'], ['drag', 'Drag racing']], veh, (v) => { readVehicle = v; render(); })),
          readingPicture(r, veh)));
      }
      cards.push(card('disp wide', 'Readings', 'In the order the gauge stores them. Pressures are end (max). For each tire: inside, middle and outside tread temperature, and their average. – means not measured.',
        h('div', { class: 'table-scroll' }, h('table', { class: 'codes readings' }, thead,
          h('tbody', {}, rows.map((cells, i) => h('tr', { class: i === selReading ? 'sel' : '', title: 'Show this reading on the vehicle',
            onclick: () => { selReading = i; render(); } }, cells.map((c) => h('td', { class: c.cls || '' }, String(c.v))))))))));
    }
    return [title('Readings', null), h('div', { class: 'grid' }, ...cards)];
  }

  const SECTIONS = { pressure: sectionPressure, temperature: sectionTemperature, gauge: sectionGauge, display: sectionDisplay, sessions: sectionSessions, readings: sectionReadings, device: sectionDevice, help: sectionHelp };

  // ---------- preset tabs ----------
  function renderPresets() {
    const bar = $('#presetBar');
    bar.replaceChildren();
    const n = cfg.global.limitPresets;
    bar.setAttribute('role', 'tablist');
    for (let i = 0; i < n; i++) {
      // the tab is a focusable element so presets can be picked and renamed from the keyboard
      const tab = h('div', { class: `preset${i === active ? ' active' : ''}`, role: 'tab', tabindex: '0',
        'aria-selected': String(i === active), title: 'Double-click or press F2 to rename' },
        h('span', { class: 'num' }, `P${i + 1}`), h('span', { class: 'nm', title: presetName(i) }, presetName(i)));
      const select = () => {
        if (i === active) return; // don't rebuild the tabs, or a double-click would land on a removed tab
        active = i;
        bar.querySelectorAll('.preset').forEach((t, k) => { t.classList.toggle('active', k === i); t.setAttribute('aria-selected', String(k === i)); });
        render();
      };
      tab.addEventListener('click', select);
      tab.addEventListener('dblclick', () => renameTab(tab, i));
      tab.addEventListener('keydown', (e) => {
        if (e.target !== tab) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); }
        if (e.key === 'F2') { e.preventDefault(); select(); renameTab(tab, i); }
      });
      if (n > 1) {
        tab.append(h('button', { class: 'close', title: `Remove ${presetName(i)}`, 'aria-label': `Remove ${presetName(i)}`, onclick: (e) => {
          e.stopPropagation();
          // remove straight away; Undo in the toast brings it back
          const removedName = presetName(i);
          const [removed] = cfg.presets.splice(i, 1); cfg.presets.push(S.defaultPreset());
          const [removedLabel] = names.splice(i, 1);
          const [removedNotes] = notes.splice(i, 1);
          const wasActive = i === active;
          cfg.global.limitPresets--;
          if (i < active) active--; // keep the same preset selected after the ones above it shift up
          active = Math.min(active, cfg.global.limitPresets - 1);
          changed(); renderPresets(); render();
          // Undo puts back only the removed preset, so edits made since are kept
          toast(`Removed ${removedName}`, 'ok', ['Undo', () => {
            const n = cfg.global.limitPresets;
            if (n >= S.MAX_PRESETS) { toast(`Can't bring back ${removedName}: all ${S.MAX_PRESETS} preset slots are in use.`, 'warn'); return; }
            const at = Math.min(i, n);
            cfg.presets.splice(at, 0, removed);
            cfg.presets.length = S.MAX_PRESETS; // drop the blank slot that was added at the end on removal
            names.splice(at, 0, removedLabel || '');
            notes.splice(at, 0, removedNotes || '');
            cfg.global.limitPresets = n + 1;
            if (wasActive) active = at; else if (at <= active) active++;
            changed(); renderPresets(); render();
            toast(`${removedName} restored`);
          }]);
        } }, '×'));
      }
      bar.append(tab);
    }
    const add = h('button', { class: 'add-preset', title: n >= S.MAX_PRESETS ? `The gauge holds up to ${S.MAX_PRESETS} presets` : 'Add preset', disabled: n >= S.MAX_PRESETS }, '+');
    add.addEventListener('click', () => {
      // A preset hidden by lowering "Active presets" is shown again rather than overwritten.
      const hidden = cfg.presets[n];
      // (a hidden preset with default settings still counts if it has a name or notes)
      if (hidden && (JSON.stringify(hidden) !== JSON.stringify(S.defaultPreset()) || names[n] || notes[n])) {
        cfg.global.limitPresets = n + 1;
        active = n;
        changed(); renderPresets(); render();
        toast(`Showing ${presetName(n)} again (it was hidden when Active presets was lowered)`);
        return;
      }
      // new preset starts as a copy of the current one
      const from = presetName(active);
      cfg.presets[n] = JSON.parse(JSON.stringify(preset()));
      names[n] = '';
      notes[n] = '';
      cfg.global.limitPresets = n + 1;
      active = n;
      changed(); renderPresets(); render();
      toast(`Added preset ${n + 1} (copied from ${from})`);
    });
    bar.append(add, h('span', { class: 'preset-hint' }, `${n} of ${S.MAX_PRESETS} · double-click a tab (or F2) to rename`));
  }

  function renameTab(tab, i) {
    if (!tab.isConnected || tab.querySelector('input.rename')) return;
    const inp = h('input', { class: 'rename', value: names[i] || '', placeholder: presetName(i), maxlength: 18, 'aria-label': `Name for preset ${i + 1}` });
    let finished = false;
    const finish = (save, refocus) => {
      if (finished) return; // Enter/Escape re-render the tabs, which also fires blur
      finished = true;
      if (save) { names[i] = inp.value.trim(); persist(); }
      renderPresets();
      if (save) refreshTitle();
      // after Enter/Escape go back to the tab; after clicking elsewhere, leave focus there
      const t = refocus && $('#presetBar').querySelectorAll('.preset')[i];
      if (t) t.focus();
    };
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true, true);
      if (e.key === 'Escape') finish(false, true);
    });
    inp.addEventListener('click', (e) => e.stopPropagation());
    inp.addEventListener('blur', () => finish(true, false));
    tab.querySelector('.nm').replaceWith(inp);
    inp.focus(); inp.select();
  }

  const driveLabel = (root) => String(root || '').replace(/\\$/, '');

  // ---------- main render ----------
  function render() {
    const content = $('#content');
    const top = content.scrollTop;
    try {
      content.replaceChildren(...SECTIONS[section]());
    } catch (e) {
      api.log('error', `render ${section}: ${e && e.stack}`);
      content.replaceChildren(h('section', { class: 'card disp' },
        h('h3', {}, 'This page could not be shown'),
        h('p', { class: 'desc' }, errMsg(e)),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => { section = 'pressure'; render(); } }, 'Back to Pressure'))));
    }
    content.scrollTop = top;
    document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('active', b.dataset.section === section));
  }

  document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', () => { section = b.dataset.section; $('#content').scrollTop = 0; render(); }));

  // ---------- gauge status ----------
  function refreshButtons() {
    const usable = gauge && !gauge.others.length;
    for (const id of ['#btnRead', '#btnWrite']) {
      const b = $(id);
      if (b.dataset.busy) continue;
      b.disabled = !usable;
      b.title = !gauge ? 'Connect the gauge first' : !usable ? 'More than one gauge drive is connected' : b.dataset.unsaved || b.dataset.tip || '';
    }
    for (const id of ['#btnOpen', '#btnSave']) if (!$(id).dataset.busy) $(id).disabled = false;
  }

  /** The drive the user is looking at; main refuses the operation if it changed meanwhile. */
  function targetRoot() {
    if (!gauge) throw new Error('Tire gauge not connected.');
    if (gauge.others.length) throw new Error(`More than one gauge drive is connected (${[gauge.root, ...gauge.others].map(driveLabel).join(', ')}). Unplug the others first.`);
    return gauge.root;
  }

  let pollFails = 0;
  let polling = false;
  async function pollGauge() {
    if (polling) return;
    polling = true;
    const before = gauge ? `${gauge.root}|${gauge.others.join(',')}` : '';
    try {
      const found = await api.findGauge(); pollFails = 0;
      // a drive can drop out of one check for a moment; only call it unplugged when it's gone twice running
      if (!found && gauge && !pollGauge.missedOnce) pollGauge.missedOnce = true;
      else { gauge = found; pollGauge.missedOnce = false; }
    } catch (e) {
      gauge = null;
      if (++pollFails === 3) toast(`Can't check for the gauge: ${errMsg(e)}`, 'err');
    } finally { polling = false; }
    const after = gauge ? `${gauge.root}|${gauge.others.join(',')}` : '';
    const pill = $('#gaugePill');
    pill.className = `pill ${gauge ? (gauge.others.length ? 'warn' : 'ok') : 'off'}`;
    $('#gaugeText').textContent = !gauge ? 'Gauge not connected'
      : gauge.others.length ? `${gauge.others.length + 1} gauge drives found` : `Gauge on ${driveLabel(gauge.root)}`;
    refreshButtons();
    if (pollGauge.started && before !== after) {
      if (!before !== !after) toast(gauge ? `Gauge connected on ${driveLabel(gauge.root)}` : 'Gauge disconnected', gauge ? 'ok' : 'warn');
      else if (gauge && gauge.others.length) toast('More than one gauge drive is connected. Unplug the others before reading or writing.', 'warn');
      // don't rebuild the Device page mid-operation (that would re-enable its buttons)
      // (other pages too, so their gauge buttons appear/disappear; not while the user is typing)
      const typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
      if (!gaugeOpRunning && (section === 'device' || !typing)) render();
    }
    // a gauge just appeared (or was there at start-up): pull its setup and log
    if (gauge && !gauge.others.length && before !== after) autoPull(gauge.root);
    pollGauge.started = true;
  }

  /** Try `fn` a few times: a gauge shows up as a drive a moment before its files can be read. */
  async function retry(fn, tries = 5, waitMs = 1500) {
    for (let i = 1; ; i++) {
      try { return await fn(); } catch (e) {
        if (i >= tries || (gauge && gauge.others.length) || !gauge) throw e;
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }

  /**
   * Pull everything from a gauge that just connected: its setup (unless there are changes here
   * not yet written to it) and its log, so the tire temperatures show straight away.
   */
  async function autoPull(root) {
    if (gaugeOpRunning) { api.log('info', 'auto pull skipped: a gauge operation is running'); return; }
    gaugeOpRunning = true; refreshButtons();
    api.log('info', `auto pull from ${root} (setup ${edited ? 'kept: changes here not written yet' : 'will be read'})`);
    const where = `the gauge (${driveLabel(root)})`;
    const done = [];
    let warn = null;
    try {
      if (!edited) {
        try {
          const r = await retry(() => api.readSetupFromGauge(root));
          // the user may have changed something while it was retrying: don't overwrite that
          if (!edited) {
            loadConfig(r.config, where, r.warnings, { quiet: true });
            if (!r.blank) inSyncWithGauge(); // blank gauge: the defaults shown aren't on it
            if (r.warnings && r.warnings.length) warn = `Loaded from ${where}, but: ${r.warnings.join(' ')}`;
            done.push('setup');
          }
        } catch (e) {
          api.log('warn', `auto read of the gauge setup: ${errMsg(e)}`);
          warn = `Couldn't read the setup from ${where}: ${errMsg(e)} Try Read gauge.`;
        }
      }
      try {
        const r = await retry(() => api.readGaugeLog(root));
        gaugeLog = r; selReading = firstWithTemps(r);
        const withT = r.readings.filter((x) => x.tyres && Object.values(x.tyres).some((t) => t.tempAvg !== null)).length;
        api.log('info', `auto pull: log layout ${r.layout}, ${r.readings.length} readings, ${withT} with temperatures, ${r.skipped} lines skipped`);
        done.push(r.readings.length ? `${r.readings.length} readings` : 'the log (no readings stored)');
      } catch (e) {
        api.log('warn', `auto read of the gauge log: ${errMsg(e)}`);
        warn = warn || `Couldn't read the log from ${where}: ${errMsg(e)} Try Read gauge log.`;
      }
    } finally {
      gaugeOpRunning = false; refreshButtons();
    }
    if (section === 'pressure' || section === 'readings') render();
    if (warn) toast(warn, 'warn');
    else if (edited) toast(`Read ${done.join(' and ')} from ${where}. Your setup here has changes not written to the gauge, so it was kept; use Read gauge to load the gauge's setup instead.`);
    else if (done.length) toast(`Loaded the ${done.join(' and ')} from ${where}`);
  }

  function loadConfig(c, from, warnings, { quiet = false } = {}) {
    // an Undo still on screen (e.g. for a deleted preset) belongs to the old setup: drop it so it
    // can't put that preset into this one
    if (toast.hasAction) {
      clearTimeout(toast.t); toast.hasAction = false; toast.queued = null;
      const t = $('#toast'); t.className = 'toast'; t.replaceChildren();
    }
    const before = cfg;
    cfg = S.normalize(c);
    // A drag preset with the same target on both rears looks exactly like a motorcycle in the
    // file; keep calling it drag if that's what this preset was here.
    cfg.presets.forEach((p, i) => {
      const old = before.presets[i];
      if (p.vehicle === 'motorcycle' && old && old.vehicle === 'drag' && Math.abs(p.targetsPsi.RF - p.targetsPsi.RR) < 1e-4) p.vehicle = 'drag';
    });
    // preset names are only stored on this PC and are just labels for the tabs; keep them all
    // (including for presets that are hidden right now). Rename a tab if it no longer fits.
    // stay on the same preset tab if the loaded setup still has it
    if (active >= cfg.global.limitPresets) active = 0;
    changed();
    renderPresets(); render();
    if (quiet) return;
    if (warnings && warnings.length) toast(`Loaded from ${from}, but: ${warnings.join(' ')}`, 'warn');
    else toast(`Loaded setup from ${from}`);
  }

  $('#btnRead').dataset.tip = $('#btnRead').title;
  $('#btnOpen').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const ok = await confirmBox('Open a setup file?', 'This replaces the settings in this window with the ones in the file. Use Save first if you want to keep the current ones.', 'Choose file…');
    if (!ok) return;
    const r = await api.loadSetupFile();
    if (r) loadConfig(r.config, baseName(r.path), r.warnings);
  }));
  $('#btnSave').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const r = await api.saveSetupFile(cfg);
    if (r) toast(`Saved ${baseName(r.path)}`);
  }));
  $('#btnRead').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const root = targetRoot();
    const ok = await confirmBox('Read setup from gauge?', `This replaces the settings in this window with the ones on the gauge (${driveLabel(root)}). Use Save first if you want to keep the current ones.`, 'Read');
    if (!ok) return;
    const r = await api.readSetupFromGauge(root);
    loadConfig(r.config, `the gauge (${driveLabel(root)})`, r.warnings);
    if (!r.blank) inSyncWithGauge(); // blank gauge: the defaults shown aren't on it
  }, { gaugeOp: true }));
  $('#btnWrite').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const root = targetRoot();
    const ok = await confirmBox('Write setup to gauge?', `Replaces Setup.bin on the gauge (${driveLabel(root)}) with ${cfg.global.limitPresets === 1 ? 'this preset' : `these ${cfg.global.limitPresets} presets`} and global settings. The current Setup.bin is backed up on this PC first.`, 'Write');
    if (!ok) return;
    const gen = editGen;
    const r = await api.writeSetupToGauge(cfg, root);
    inSyncWithGauge(gen); // a change made while it was writing isn't on the gauge: keep it marked
    toast(r.warning ? `Setup written to ${driveLabel(r.root)}, but: ${r.warning}` : `Setup written to ${driveLabel(r.root)}. Unplug the gauge to use it.`, r.warning ? 'warn' : 'ok');
  }, { gaugeOp: true }));

  // ---------- start ----------
  try {
    renderPresets();
    render();
  } catch (e) {
    api.log('error', `startup: ${e && e.stack}`);
    cfg = S.defaultConfig(); names = []; notes = [];
    renderPresets(); render();
    toast('Your saved settings could not be loaded, so defaults were used.', 'warn');
  }
  if (restoreProblem) toast('Your saved settings were damaged, so defaults were used.', 'warn');

  api.appInfo().then((info) => {
    appInfo = info;
    $('#appVersion').textContent = `v${info.version}`;
    document.title = `RaceSense Studio v${info.version}`;
    if (section === 'device') render();
  }).catch((e) => api.log('warn', `appInfo: ${errMsg(e)}`));

  pollGauge();
  setInterval(pollGauge, 3000);
})();
