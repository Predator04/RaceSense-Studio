Firmware updates rebuilt from the gauge's own bootloader.

### Firmware update (still experimental)
- **The install now writes what the gauge actually checks.** The gauge's bootloader only starts firmware whose 12-byte checksum header matches, and that header isn't in Fastmate's package files. The app now builds the exact 64 KB `App.bin` image with the header and writes it in place, page by page. The old method (copying the package as `App.bin`) would have left the gauge stuck in USB update mode.
- **Rebooter and Firmware are told apart.** The Device page shows which step a file is. After the Rebooter it walks you through Fastmate's next step: unplug, hold power until "Rebooter / Done 0", then install the firmware.
- **Interrupted installs are recoverable.** If a firmware write is cut off, the bootloader refuses the half-written firmware and stays in USB update mode, so you can install again. Tested against an emulation of the bootloader at every possible stopping point. The Rebooter step is the exception: don't let the gauge lose power while it shows "Rebooter".
- Not yet tried on a real gauge.

### Safer gauge writes
- `Setup.bin` is now written in place too. The 0.2.2 "temporary copy then swap" method doesn't suit the gauge's drive, which only saves fixed parts of the disk.
- After any write the app re-stamps `ReadMe.txt` with the current time, because the gauge resets its clock from that file whenever the drive changes.

### More gauge codes
- Five more Fxx fault flags decoded: stuck sensor bus (F04, F08), temperature chip slow to answer (F40), and two timing markers (F20, F80).
- LAST codes 10–18 come from the bootloader (USB update mode). LAST 12 means the firmware failed its check: install it again.
- New screen texts explained: "Rebooter / Done n" and the USB-mode version/CAL screen.

How it works: [docs/FIRMWARE_UPDATE.md](https://github.com/Predator04/RaceSense-Studio/blob/main/docs/FIRMWARE_UPDATE.md).

Already installed? The app updates itself: **Device → App updates → Restart and update**.
