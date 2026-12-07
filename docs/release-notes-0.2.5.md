Read the gauge's stored readings and export them as JSON.

### New: Readings page
- **Read from gauge** reads the last 64 sets of readings the gauge keeps (`RaceSense.CSV` on its USB drive). **Open CSV file…** opens a copy saved earlier.
- The readings are shown in a table: end and max pressure per tyre, car, session, tyre set, hot/cold, ambient and track temperature.
- **Export JSON…** saves them as JSON: pressures in psi, temperatures in °C, times as the gauge's clock time. The format is described in [docs/READINGS_JSON.md](https://github.com/Predator04/RaceSense-Studio/blob/main/docs/READINGS_JSON.md) and is shared with the upcoming phone app.
- **Save CSV copy…** keeps the gauge's original file on your PC.
- The plain single-gauge mode's log layout is read too.

The CSV layout was taken from the gauge's own bootloader code. Not yet tried with a file from a real gauge.

Already installed? The app updates itself: **Device → App updates → Restart and update**.
