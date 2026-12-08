Bug fixes and polish from a full check of the app.

- **Fix:** if you changed a setting while **Write to gauge** was running, that change could be replaced the next time you plugged the gauge in. It is now kept.
- **Fix:** a change made in the few seconds after plugging the gauge in, while the app was still reading it, could be overwritten. It is now kept.
- **Fix:** switching **Measuring → Mode** from 4 tires to 2 tires and back no longer copies the right-side pressures onto the left.
- **Fix:** after unplugging the gauge, the "Read from gauge" buttons now grey out instead of showing an error.
- **Fix:** a brief USB hiccup no longer shows "Gauge disconnected" and "connected" messages or jumps you back to the first preset. When a setup is loaded, you stay on the preset you were on.
- You now get one message when the gauge connects instead of two.
- The Pressure page now tells you when the log has no readings yet, or was recorded in Gauge only mode (no per-tire temperatures).
- Wording: "Counterclockwise" and "USB cable". The Date setting now explains that the log file always uses dd/mm/yyyy.
- The battery indicator is hidden for now, because the gauge doesn't report its battery level over USB.

Already installed? The app updates itself: **Device → App updates → Restart and update**.
