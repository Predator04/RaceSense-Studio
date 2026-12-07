Restore previous firmware, the gauge's setup lock, and tips from the user manual.

### Restore previous firmware (Device page)
- Puts back an `App.bin` the app saved before an earlier install. The checksum header is rebuilt, because reading `App.bin` off the gauge returns an info block in its place.
- Refuses blank backups, Rebooter backups, and copies saved after a firmware write that didn't finish (`App-incomplete-…`).
- After each firmware install the app keeps the exact image it wrote (`Installed-…`). Those are marked as proven complete.

### From the manual and Fastmate's site
- **Gauge setup menu: Open or Locked.** Fastmate's `NoSetup.bin` is a normal setup with one byte set. Before this, writing any setup from the app would quietly unlock a locked gauge.
- **Gauge tips card:** plug in only when the gauge is off, hardware reset (hold the bottom button 15 s), charging, the 64-log memory, factory reset vs memory clear, phone and probe tips.
- **Session labels:** warns when only one label is set, since the gauge needs at least 2.

### Fixes
- Setup writes start from the gauge's current `Setup.bin`, so settings the app doesn't model are kept.
- Clear warning before the Rebooter step: power loss while it rewrites the bootloader can brick the gauge, so charge it first.
- The gauge check no longer reads the drive during a firmware write (could show "Gauge disconnected" mid-install).
- Picking another package during an install no longer turns a good install into an error.
- Old backups are pruned per kind (30 each); the cleanup didn't run before.
- "Save setup" refuses to save onto the gauge drive; use **Write to gauge**.
- No "could not be put back" error when nothing was written.
- A clock re-stamp failure after a write is now shown instead of only logged.
- Drive-check backoff when PowerShell fails, better firmware version detection from file names, screen-reader alerts for errors, and a confirm-dialog timing fix.

Not yet tried on a real gauge.

Already installed? The app updates itself: **Device → App updates → Restart and update**.
