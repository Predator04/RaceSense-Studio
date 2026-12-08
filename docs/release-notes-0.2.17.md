## What's new in 0.2.17

### Gauge messages and fault codes (checked against the gauge firmware)
- The explanations for **F10, F20, F40 and F80** are now correct. F10: the memory chip didn't answer. F20: the gauge switched itself off because its clock stopped ticking. F40: the clock's wake-up timer was slow to start. F80: start-up gave up waiting for the clock.
- Step codes **47, 48 and 51 to 56** now have the right meaning. **LAST 55** is the clock switch-off you're most likely to see.
- A failed pressure sensor normally shows as **F02** at the next start-up.
- Added 4 gauge screens that were missing from the list.
- The decoder now understands a whole "LAST 55 F20" typed into one box, and asks whether "F3" meant "F03".

### Fixes
- A log file re-saved by Excel now opens.
- Impossible dates (like 31 Feb) no longer end up in the export.
- A brand-new gauge shows one clear message instead of 21 warnings.
- Undo can no longer put a deleted preset into a different setup.
- Pressing + no longer wipes a hidden preset's name and notes.
- The app's own log file keeps its older part instead of being wiped.
- When a write to the gauge fails, the message says whether the old setup was put back.

### Look and feel
- **Write to gauge** shows an orange dot when your changes aren't on the gauge yet.
- Cleaner page badges ("Preset 1"), and no badge on pages where it meant nothing.
- Stray labels removed, one main button on Readings, and long preset names are shortened with "…".
- In number boxes, the ↑ and ↓ keys change the value and Esc undoes typing.

Already installed? The app updates itself: **Device → App updates → Restart and update**.
