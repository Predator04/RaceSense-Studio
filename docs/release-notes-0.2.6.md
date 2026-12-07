Vehicle types, and fixes from testing with files from a real gauge.

### New: vehicle types (Pressure page)
- **Car**: four tyres, as before.
- **Motorcycle**: front and rear targets. Uses the gauge's 2-tyre mode, which shows the tyres as "F." and "R.".
- **Drag racing**: rear tyres only. Also uses 2-tyre mode: measure the **left rear when the gauge shows F.** and the **right rear at R.**
- Set per preset. The Measuring page's gauge mode and start tyre follow the vehicle.

### Fixes from a real gauge's files
- No more "The first 1 KB should be empty" warning when reading a gauge. A gauge shows the start of `Setup.bin` as blank flash, which is normal. Writing a setup keeps it exactly as it is.
- Readings: atmospheric pressure is in millibar (from the gauge ReadMe). Readings taken without the temperature probe show no temperatures instead of 0 °C.
- Checked against copies of a real gauge's `Setup.bin` and `RaceSense.CSV`: the setup reads and writes back cleanly, and all 64 readings are read and exported.

Already installed? The app updates itself: **Device → App updates → Restart and update**.
