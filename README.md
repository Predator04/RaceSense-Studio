# RaceSense Studio

A Windows app for setting up the RaceSense tyre-pressure gauge. It replaces the original
"RaceSense Tyre Gauge Setup/Update Tool" with a cleaner settings page: sliders for every
number, toggles for every either/or choice, and settings grouped into Pressure, Temperature,
Measuring, Display, Sessions and Device.

## Features

- Read and write `Setup.bin` on the gauge (it appears as a USB drive), with a backup of the
  old file kept on the PC before every write.
- Open and save setup files on the PC.
- Up to 7 presets as tabs (add with **+**, rename with double-click or F2).
- Target pressures in psi, bar, kPa or kg/cm².
- Gauge messages page: every screen message and start-up code from firmware v1.44, in plain
  English, with a decoder for the "46" / "LAST xx Fxx" codes.
- Set the gauge clock from the PC.
- Firmware update (experimental).
- Updates itself from this repository's GitHub Releases.

## Run from source

```powershell
npm install
npm start
npm test
```

## Release a new version

1. Bump `version` in `package.json` (e.g. `0.2.0` → `0.2.1`).
2. Commit and push.
3. Build and publish (needs a GitHub token with `repo` scope):

```powershell
$env:GH_TOKEN = (gh auth token); npm run release
```

This uploads the installer and `latest.yml` to a GitHub Release. Installed copies of the app
check for it at start-up (and every 6 hours), download it in the background and offer
**Restart and update** on the Device page.

## Notes

- Not affiliated with the gauge maker. The Setup.bin format was worked out by comparing files
  written by the original tool.
- Battery level isn't available over USB with gauge firmware v1.44, so the top bar shows a
  placeholder.
