Fixes from the second full audit (Sonnet, Opus and Haiku, every finding checked against the code).

### Safer writes to the gauge
- **No more half-written files.** `Setup.bin` and `App.bin` are now written to a temporary copy on the gauge, checked, then swapped in. Unplugging mid-write leaves the old file in place. If the gauge is too full for a temporary copy, the app writes in place and puts the backup back if that fails.
- **One gauge operation at a time, for real.** This is now enforced by the app itself, not just the window. The installed app also no longer has the hidden reload / developer-tools shortcuts.
- **Set gauge clock** now only updates `ReadMe.txt`'s saved time; the file itself is no longer rewritten.
- **Look-alike drives ignored:** a USB stick only counts as the gauge if its `Setup.bin` is the real 2048-byte size.
- If the app is closed during a write, you can now choose **Close anyway** (useful if a USB drive hangs).

### Presets
- **Undo only brings back the removed preset.** Changes you made after removing it are kept.
- The Undo message is no longer replaced by "Gauge connected" style messages, and its button can't be reached once it has gone.
- **+ no longer overwrites a hidden preset.** If you lowered *Active presets*, + shows the hidden one again.
- Preset names are kept when reading the gauge or opening a file.

### Other fixes
- Switching pressure units now adjusts targets that are outside the new unit's range, and tells you (e.g. 7.00 bar → 99.9 psi).
- The code decoder accepts "LAST 46".
- The Display preview shows the preset's real target and units.
- The Device page refreshes after a gauge operation (Install no longer stays greyed out), and the update progress bar no longer redraws the whole page.
- If gauge detection misses a newly plugged gauge, it tries again within 15 s instead of waiting for a replug. Drives that stop responding are skipped for 30 s.
- Accessibility: the "same target for all four tyres" switch works from the keyboard, session label boxes have names, and renaming a tab no longer pulls focus away from what you clicked.
- The "NFC CRC Error!" help warns that a factory reset clears stored readings.
- The app's executable is hardened (Electron fuses: no run-as-Node, no inspector, app code is only loaded from its own package, which is checked for tampering).

Already installed? The app updates itself: **Device → App updates → Restart and update**.
