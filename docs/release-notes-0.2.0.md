First public release of **RaceSense Studio**, a redesigned Windows setup app for the RaceSense tyre gauge.

![Pressure page](https://raw.githubusercontent.com/Predator04/RaceSense-Studio/main/docs/screenshots/pressure.jpg)

### Install
Download **RaceSense-Studio-Setup-0.2.0.exe** below and run it. If Windows SmartScreen warns you, click **More info → Run anyway** (the installer isn't code-signed yet). After this, the app updates itself.

### What's in it
- **Settings grouped by page:** Pressure, Temperature, Measuring, Display, Sessions, Device.
- **Sliders and toggles** for every setting, with the allowed range shown.
- **Presets you manage:** add with **+**, remove with **×** (with Undo), double-click to rename. Up to 7.
- **Target pressures** in psi, bar, kPa or kg/cm², per tyre, with an optional "same for all four" link.
- **Read / write the gauge**, and open / save `Setup.bin` files on the PC.
- **Gauge messages page:** every screen message, start-up step code and fault flag explained in plain English (from firmware v1.44), plus a decoder for the numbers the gauge shows.
- **Set gauge clock** in one click.
- **Firmware install** (experimental; not yet tried on a real gauge).
- **Battery** placeholder, ready for when the gauge reports it.
- **Automatic updates** from GitHub Releases.
- **Safety:** backups of gauge files before every write, read-back checks, one-gauge-only and same-drive checks, value checks before writing.

### Known limits
- Tested without a gauge connected. Reading/writing a real gauge, the clock and firmware install still need checking on hardware.
- The Sessions page label boxes can overflow in this build; fixed in the next update.

Full documentation: [README](https://github.com/Predator04/RaceSense-Studio#readme)
