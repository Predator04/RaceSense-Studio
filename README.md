<div align="center">

# RaceSense Studio

**A modern Windows setup app for the RaceSense tire-pressure and temperature gauge.**

Every setting on one clean page: sliders for numbers, toggles for choices, grouped by what they do.

[![Latest release](https://img.shields.io/github/v/release/Predator04/RaceSense-Studio?label=download&color=ffd21f)](https://github.com/Predator04/RaceSense-Studio/releases/latest)
![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0e1116)
![Gauge firmware](https://img.shields.io/badge/gauge%20firmware-v1.44-4cc3ff)

![RaceSense Studio – Pressure page](docs/screenshots/pressure.jpg)

</div>

---

## Contents

- [Download and install](#download-and-install)
- [What it does](#what-it-does)
- [Tour of the app](#tour-of-the-app)
  - [Top bar](#top-bar) · [Presets](#presets) · [Pressure](#pressure) · [Temperature](#temperature) · [Measuring](#measuring) · [Display](#display) · [Sessions](#sessions) · [Device](#device) · [Gauge messages](#gauge-messages)
- [Gauge error codes explained](#gauge-error-codes-explained)
- [Automatic updates](#automatic-updates)
- [Safety: how it protects your gauge](#safety-how-it-protects-your-gauge)
- [Troubleshooting](#troubleshooting)
- [Where things are stored](#where-things-are-stored)
- [For developers](#for-developers)
- [Notes](#notes)

---

## Download and install

1. Go to the **[latest release](https://github.com/Predator04/RaceSense-Studio/releases/latest)**.
2. Download **`RaceSense-Studio-Setup-x.y.z.exe`**.
3. Run it. The app installs for your Windows user only (no admin needed) and opens straight away.

> **"Windows protected your PC"?** The installer isn't code-signed yet, so Windows SmartScreen
> may warn you the first time. Click **More info → Run anyway**.

After that, the app keeps itself up to date (see [Automatic updates](#automatic-updates)).

---

## What it does

RaceSense Studio replaces the original *RaceSense Tyre Gauge Setup/Update Tool*. It reads and
writes the gauge's settings file (`Setup.bin`), which the gauge shows as a USB drive when you
plug it into the PC.

| | Original tool | RaceSense Studio |
|---|---|---|
| Layout | One crowded window | Settings grouped into pages |
| Numbers | Typed into boxes | Slider **and** number box, with the allowed range shown |
| Presets | Fixed P1–P7 tabs | Tabs you add (**+**), remove (**×**, with Undo) and name |
| Pressure builds | One unit at a time | psi, bar, kPa or kg/cm², all kept in step |
| Gauge errors | — | Every screen message and start-up code explained in plain English |
| Clock | Save ReadMe.txt by hand | One button |
| Backups | — | Old `Setup.bin` / `App.bin` saved on the PC before every write |
| Updates | Manual | Automatic from GitHub |
| Battery level | — | Placeholder in the top bar, ready for when the gauge reports it |

---

## Tour of the app

Settings marked **Preset** belong to the selected preset tab. Settings marked **Global** apply
to every preset. Each page shows which it is next to its title.

### Top bar

| Item | What it does |
|---|---|
| **Gauge status** | Green when the gauge's USB drive is found, red when not. Amber if more than one gauge-like drive is plugged in (the app then refuses to read or write until you unplug the others). |
| **Battery** | Placeholder. Gauge firmware v1.44 doesn't report battery level over USB. |
| **Open** | Load a `Setup.bin` saved on this PC. Asks first, because it replaces what's on screen. |
| **Save** | Save the current settings as a `Setup.bin` on this PC. |
| **Read gauge** | Load the settings that are on the gauge now. This also happens by itself when the gauge is plugged in, unless you have changes here that aren't written to the gauge yet. |
| **Write to gauge** | Send these settings to the gauge. The old file is backed up on the PC first. |

Your settings are also saved automatically on this PC, so closing the app never loses work.

### Presets

The preset tabs sit along the top of every settings page.

- The gauge holds up to **7 presets** (for example one per car, or Dry/Wet).
- **+** adds a preset as a copy of the current one.
- **×** removes a preset straight away. Click **Undo** in the message that appears to bring it back.
- **Double-click** a tab, or select it and press **F2**, to give it a name. Names are only for
  this app; on the gauge, presets are numbered.

### Pressure

![Pressure page](docs/screenshots/pressure.jpg)

| Setting | Scope | Options |
|---|---|---|
| **Vehicle** | Preset | Race car (4 tires), Motorcycle (front and rear) or Drag racing (rear tires only). Motorcycle and drag racing use the gauge's 2-tire mode, which labels the tires "F." and "R."; for drag racing measure the left rear at F. and the right rear at R. |
| **Pressure builds** | Preset | One number box per tire (type a value or use − and +), laid out around a picture of the vehicle. Under each one are In, Mid, Out and Avg temperature boxes; they fill in when the gauge log is read (automatically when the gauge connects, or with Read gauge log). Each tire also shows its inside, middle and outside temperature and their average, with the average on the wheel. Ranges: 4.0–99.9 psi, 0.27–7.00 bar, 27–690 kPa, 0.28–7.00 kg/cm². |
| **Notes** | Preset | Free-text notes under the pressure builds (track, weather, tire set, changes, how it felt). Kept on this PC with the preset; not written to the gauge. |
| **Pressure units** | Preset | psi, bar, kPa, kg/cm². Switching units keeps your pressure builds (the gauge stores all four units). |
| **Show as** | Preset | **Actual** pressure, or **Offset** (difference from the pressure build). |
| **Resolution** | Preset | Normal, or High (one extra decimal place). |

The car diagram marks the **start tire** with a **1** and shows the walking **direction** (↻ / ↺).

### Temperature

![Temperature page](docs/screenshots/temperature.jpg)

| Setting | Scope | Options |
|---|---|---|
| **Temperature units** | Global | °C or °F |
| **Start measuring at** | Preset | Inner or Outer edge of the tread |
| **Record track temp** | Preset | Manual, At start, or At end of the session |

### Measuring

![Measuring page](docs/screenshots/measuring.jpg)

| Setting | Scope | Options |
|---|---|---|
| **Car number** | Preset | 0–255. Written into the gauge's log (`RaceSense.CSV`). |
| **Gauge mode** | Preset | Gauge only, 4 tires, 2 tires |
| **Start tire** | Preset | RF, RR, LR, LF (Front / Rear in 2-tire mode) |
| **Direction** | Preset | Clockwise or Anticlockwise round the car (not used in 2-tire mode) |
| **Measurement order** | Preset | P first, T first, P only, T only (a preset set to "pressures with temps" on the gauge shows as P first) |
| **Tire labels** | Preset | None, Hot / cold, + Set no., + Liners |

### Display

![Display page](docs/screenshots/display.jpg)

| Setting | Scope | Options |
|---|---|---|
| **Brightness** | Global | Low, Medium, Bright. The preview shows roughly how it looks. Lower saves battery. |
| **Date format** | Global | dd/mm/yyyy, mm/dd/yyyy, yyyy/mm/dd |

### Sessions

![Sessions page](docs/screenshots/sessions.jpg)

| Setting | Scope | Options |
|---|---|---|
| **Session labels** | Global | Up to 8 names, 4 characters each (e.g. FP1, Q, R1). Use at least 2. The first blank one ends the list on the gauge (later boxes are dimmed); a blank first label turns labelling off. |
| **Gauge setup menu** | Global | Open or Locked. Locked turns off the gauge's own Setup menu (and advanced recall) so settings only come from this app, like Fastmate's `NoSetup.bin`. |

### Device

![Device page](docs/screenshots/device.jpg)

| Card | What it does |
|---|---|
| **Gauge connection** | Which drive the gauge is on and which of its files were found. |
| **Battery** | Explains why the level isn't available yet. |
| **Presets** | How many presets the gauge lets you choose from (1–7). |
| **Readings** | Reads the gauge's last 64 readings (`RaceSense.CSV`) or a saved copy, shows them in a table and on a picture of the vehicle (each tire's average temperature on the wheel, with its inside, middle and outside temperatures), and exports them as JSON (psi and °C; format in [docs/READINGS_JSON.md](docs/READINGS_JSON.md), shared with the phone app) or saves a CSV copy. |
| **Gauge tips** | From the manual and Fastmate's FAQ: plug in only when the gauge is off, hardware reset (hold the bottom button 15 s), charging, 64-log memory, factory reset vs memory clear, phone NFC and probe tips. |
| **Clock** | **Set gauge clock** sets the gauge's time and date from the PC. The gauge reads its clock from when `ReadMe.txt` was last saved, so the app updates that saved time (the file's contents aren't changed). Unplug the gauge afterwards to apply it. |
| **Firmware update** | Fastmate's two steps: install the Rebooter (`rebooter144.bin`), unplug and hold power until the screen shows "Rebooter / Done 0", then install the firmware (`firmware_144.bin`). The app checks the package, builds the 64 KB `App.bin` image with the checksum header the gauge's bootloader checks, and writes it in place page by page. If a write is interrupted the bootloader refuses the half-written firmware and stays in USB update mode, so you can install again. **Restore previous firmware** writes back a copy the app saved before an earlier install (or the exact image it installed), with a fresh checksum header. **Experimental:** tested against an emulation of the bootloader, not yet on a real gauge. See [docs/FIRMWARE_UPDATE.md](docs/FIRMWARE_UPDATE.md). |
| **About** | App version, and a button to show the log file. |
| **App updates** | Update status, **Check for updates**, and **Restart and update** when a new version is ready. |

### Gauge messages

![Gauge messages page](docs/screenshots/gauge-messages.jpg)

Type the number shown on the gauge (like the **46** in the corner, or the **LAST xx Fxx** start-up
message) and the app explains it. Below that is every screen message in the firmware, and the
full list of start-up steps:

![Start-up step codes](docs/screenshots/step-codes.jpg)

---

## Gauge error codes explained

Worked out from gauge firmware **v1.44**. Items marked *(best guess)* come from studying the
surrounding firmware code rather than seeing the message directly.

### Screen messages

| Message | Meaning | What to do |
|---|---|---|
| **P-SENSOR ERR** | The pressure sensor chip didn't answer. At power-up the gauge asks it up to 400 times. | Hardware fault (sensor or loose connection inside the gauge). Settings can't cause it. Contact the maker if it keeps happening. |
| **WDOG RST** | The gauge froze and its watchdog restarted it. Shown with a LAST code. | Once is harmless. If it repeats, reinstall the firmware. |
| **LAST xx Fxx** | The previous run didn't end cleanly. LAST = last start-up step reached; F = fault flags. | Decode both numbers on the Gauge messages page. |
| **Battery low! Please charge** | The battery check failed more than twice in a row. | Charge over USB. |
| **NFC CRC Error!** *(best guess)* | A block of stored data failed its checksum check. | Factory reset from the gauge's Setup menu, then reinstall the firmware. |
| **Please set clock** / **Use USB to set the Time and Date** | The clock isn't set. | Device → **Set gauge clock**. |
| **Plug in T probe** | Temperature mode, but no probe connected. | Plug in the probe, or set Measurement order to "P only". |
| **Empty log** | No readings stored yet. | — |
| **LOW / HIGH** | Reading is outside what the gauge can measure. | Check the probe or hose connection. |
| **N/A** | Not measured in this mode. | — |

### Start-up step codes (the number in the corner)

While starting, the gauge shows a step number in hex at the bottom right. If it stops, that
number tells you where.

| Code | Step |
|---|---|
| 40 | Power on |
| 41 | Clocks started |
| 42 | Screen on, loading settings *(best guess)* |
| 44 | Reading sensor calibration *(best guess)* |
| 45 | Starting timers and clock *(best guess)* |
| **46** | **Checking for a pressure-sensor fault.** With P-SENSOR ERR, the sensor has failed. |
| 4B / 4C / 4D | Opening / preparing / finished the log memory *(best guess)* |
| 43 | Waiting for the pressure sensor (up to 400 tries) |
| 47 | Starting USB drive *(best guess)* |
| 48 | Checking stored data (CRC) |
| **50** | **Start-up complete.** "LAST 50 F00" means the last run was clean. |
| 51, 54, 55, 56 | Normal running / sleep and wake (not shown on screen) *(best guess)* |

### Fault flags (the Fxx number)

| Bit | Meaning |
|---|---|
| 01 | The 32 kHz clock crystal didn't start, so the clock may drift. |
| 02 | The pressure sensor didn't answer (same as P-SENSOR ERR). |
| 10 | Stored-data check *(best guess)* |

Flags add together: **F03** = 01 + 02.

---

## Automatic updates

- When the app starts (and every 6 hours), it checks this repository's
  [Releases](https://github.com/Predator04/RaceSense-Studio/releases) for a newer version.
- If there is one, it downloads it in the background.
- When it's ready you'll see a message, and **Device → App updates → Restart and update**
  installs it and reopens the app. If you don't click it, the update installs the next time you
  close the app.
- Your settings are kept.
- The app won't restart for an update while it's writing to the gauge.

Updates only work in the installed app, not when running from source.

---

## Safety: how it protects your gauge

- **Only removable USB drives are checked.** Hard disks, network drives and CD drives are never
  looked at, so a backup folder can't be mistaken for the gauge.
- **One gauge at a time.** If more than one gauge-like drive is connected, reading and writing
  are blocked until you unplug the others.
- **Same drive check.** If the gauge's drive letter changes between you clicking and the app
  writing, the write is cancelled.
- **Backups.** Before overwriting `Setup.bin` or `App.bin`, the old file is copied to the PC
  (the last 30 of each are kept). To restore one, use **Open** and pick it from the backups folder.
- **Gauge files are written in place.** The gauge's drive only saves fixed parts of its disk, so
  `Setup.bin` and `App.bin` are overwritten in place, page by page, never copied and renamed. If a
  `Setup.bin` write fails, the backup is written back. A cut-off firmware write fails the gauge's
  start-up check, so it stays in USB update mode until you install again. Files on the PC are
  written to a temporary copy first, then swapped in.
- **Read-back check.** Every file is read back after writing and compared.
- **One gauge operation at a time**, enforced even if the window is reloaded, and the app asks
  before closing in the middle of a write.
- **Look-alike drives are ignored.** A USB stick only counts as the gauge if its `Setup.bin` is
  the real 2048-byte size.
- **Values are checked** before writing: anything out of range or damaged is corrected or
  rejected, never sent to the gauge as-is.
- **Locked-down app.** The window can't navigate to websites or open new windows, and only the
  app's own page can talk to your files.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| "Gauge not connected" | Use a data USB cable (not charge-only), switch the gauge on, wait a few seconds for its drive to appear in File Explorer. |
| "More than one gauge drive found" | Unplug USB sticks or other gauges that have `Setup.bin` / `App.bin` on them. |
| "Windows refused access" | The drive may be read-only, or another program (e.g. Excel with `RaceSense.CSV`) has a file open. Close it and try again. |
| "Setup.bin looks damaged" | Write a fresh setup from the app, or restore a backup (see below). |
| Settings didn't change on the gauge | Unplug the gauge after writing; it reads the new file when it disconnects. |
| Gauge shows **P-SENSOR ERR** | Hardware fault. See [Gauge error codes](#gauge-error-codes-explained). |
| Update check says "No internet" | The app needs internet only for updates; everything else works offline. |
| Something else | Device → **Show log file**, and include that file when reporting a problem. |

---

## Where things are stored

| What | Where |
|---|---|
| App settings (auto-saved) | Inside the app's data folder |
| Backups of gauge files | `%APPDATA%\RaceSense Studio\backups\` |
| Log file | `%APPDATA%\RaceSense Studio\racesense-studio.log` |

The app sends nothing anywhere. The only network access is the update check to GitHub.

---

## For developers

Plain HTML/CSS/JavaScript on Electron. No build step for the app itself.

```powershell
npm install
npm start          # run from source
npm test           # Setup.bin codec, firmware image and safety tests
npm run dist       # build the installer into dist\ (no upload)
```

### Releasing a new version

1. Bump `version` in `package.json` (e.g. `0.2.0` → `0.2.1`) and commit.
2. Build and upload (needs a GitHub token with `repo` scope):

   ```powershell
   $env:GH_TOKEN = (gh auth token); npm run release
   ```

3. If it stops with **422 "Published releases must have a valid tag"**, run the same command
   again. It's a timing problem in electron-builder's parallel upload; the second run finishes
   the release.
4. Installed copies pick it up automatically.

### Project layout

| Path | Contents |
|---|---|
| `src/main.js` | Main process: gauge drive detection, file reads/writes, backups, firmware, logging |
| `src/updater.js` | Self-update from GitHub Releases |
| `src/preload.js` | The small, safe API the page is allowed to use |
| `src/shared/setupbin.js` | `Setup.bin` reader/writer (2048 bytes, 7 presets) |
| `src/shared/gaugemessages.js` | Gauge messages, step codes and fault flags |
| `src/renderer/` | The app window (HTML, CSS, JS) |
| `test/` | Tests, with sample `Setup.bin` files written by the original tool |

---

## Notes

- Not affiliated with or endorsed by the maker of the RaceSense gauge.
- The `Setup.bin` format was worked out by changing one setting at a time in the original tool
  and comparing the files it wrote.
- Tested without a gauge connected. Reading/writing a real gauge, setting the clock and the
  firmware install still need checking on real hardware.
