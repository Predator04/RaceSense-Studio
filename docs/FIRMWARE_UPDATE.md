# How a RaceSense gauge firmware update works

Worked out from the bootloader carried inside Fastmate's `rebooter144.bin` and from
`firmware_144.bin`. Nothing here has been confirmed on a real gauge yet; it is what the code says.
The app's implementation is in `src/shared/firmware.js` and `src/gaugefile.js`, and
`test/firmware.test.js` runs both real packages through an emulation of the bootloader.

## Flash layout (STM32L4-class, 2 KB pages)

| Address | What |
|---|---|
| `0x08000000`–`0x0800B7FF` | Bootloader (23 pages). Shows `vX.Y`, `CALn` and the time in USB mode. |
| `0x0800B800` | `App.bin` offset 0: 12-byte check header, rest of the first 0x200 bytes unused |
| `0x0800BA00` | Program vector table and code (`App.bin` offset 0x200). Both firmware and Rebooter set VTOR here. |
| `0x0801B800` | ReadMe page |
| `0x0801C800` | `Setup.bin` (2 KB of settings) |
| `0x0801F800` | Calibration |
| `0x0801FC00` | Settings block read by the bootloader ("GFCH") |

## The USB drive is made up

In USB mode the bootloader presents a 173-sector FAT12 disk built in RAM. Only fixed sectors
reach flash:

| Sectors | File | Goes to |
|---|---|---|
| 0–2 | boot sector, FAT, root directory | RAM only |
| 5–132 | `App.bin` (65,536 bytes) | `0x0800B800` onward |
| 133–136 | `ReadMe.txt` | ignored on write |
| 137–140 | `Setup.bin` | `0x0801C800` (a first sector of bytes 0..255 enters factory calibration) |
| 141–164 | `RaceSense.CSV` | generated on read |

Writes to other sectors are dropped. A flash page is erased only when a write starts on its first
sector, then each 512-byte sector is programmed. So:

- Files must be **overwritten in place**, whole pages in order. Copying a new file, or writing a
  temp file and renaming it, puts data in sectors the gauge throws away.
- Any write to the root directory sets the gauge clock from `ReadMe.txt`'s saved time (if the
  year is 2020 or later). The app re-stamps `ReadMe.txt` after every write so the clock isn't
  rolled back.

## The check before the firmware runs

On every start the bootloader (step code 0x12):

1. stays in USB mode if pin PB5 is high (USB plugged in);
2. reads `n = word[0x0800B800]` (must be below 0x10000), `expected = word[+4]`, `init = word[+8]`;
3. runs a CRC over `n` 32-bit words from `0x0800BA00`: polynomial `0x04C11DB7`, MSB first, bytes
   in memory order, starting from `init`, result inverted (CRC-32/BZIP2 when `init` is
   `0xFFFFFFFF`);
4. if it matches, sets the stack pointer and jumps to the reset vector (step 0x13); if not, it
   stays in USB update mode.

That makes a failed or interrupted install recoverable: the half-written image fails the CRC and
the gauge waits in USB mode for another try. (Proven for every interruption point in the tests.)

## Fastmate packages and what the app writes

A package (`firmware_144.bin`, `rebooter144.bin`) is the ReadMe text padded to 0x1000 bytes,
then the program linked for `0x0800BA00`. The header is **not** in the package. The app builds:

```
App.bin[0x000] = word count  = ceil(program bytes / 4)
App.bin[0x004] = CRC of those words (init 0xFFFFFFFF)
App.bin[0x008] = 0xFFFFFFFF  (CRC start value)
App.bin[0x200..] = package[0x1000..], rest 0xFF
```

v1.44 values: firmware 15,970 words, CRC `c879c3f8`; Rebooter 14,896 words, CRC `da0e1f30`.
The original tool's exact header values weren't traced; any self-consistent header passes.

## Restoring earlier firmware

Before each install the app copies the gauge's `App.bin` to the backups folder (`App-<time>.bin`),
and after a firmware install it also keeps the exact image it wrote (`Installed-<time>.bin`).
Reading `App.bin` off the gauge gives an info block in place of the header, so **Restore previous
firmware** recomputes the header over the code (trailing 0xFF trimmed) before writing. Images the
app wrote itself already carry a matching header and are marked verified; a copy read off a
half-updated gauge could be incomplete, and then the rebuilt image may still pass the check.
Rebooter and blank backups are refused. The app sets a marker before every firmware write and
clears it only when the write finished; an `App.bin` copied off the gauge while that marker is
set is saved as `App-incomplete-<time>.bin` and Restore refuses it.

## The Rebooter

The Rebooter is an ordinary app in the same slot. When run (unplug, hold power) it erases the
23 bootloader pages, writes the bootloader image embedded in it (file offset 0x118C, 0xB800
bytes), compares, retries up to 3 times and shows `Done n` (n = retries). Then the firmware
package must be installed (step 2), because the Rebooter is still in the app slot.

**Danger:** this is the one step that can brick a gauge. Power loss while the Rebooter is
erasing/writing the bootloader leaves no USB mode to recover with; only a SWD programmer would.

## Making your own firmware

- Link the program for `0x0800BA00` (vector table first), at most 0xFE00 bytes, and set VTOR to
  `0x0800BA00` early in start-up.
- Wrap it as a package (any RaceSense ReadMe text padded to 0x1000 bytes, then the binary) and
  install with the app, or build `App.bin` directly with the layout above.
- Don't touch pages below `0x0800B800` unless you mean to replace the bootloader.
- Kick the independent watchdog; the bootloader enables it.
- Keep the gauge's flash data pages (`0x0801B800` and up) if you want settings, calibration and
  logs to survive.
