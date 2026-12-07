# Readings JSON export (format `racesense-readings`, version 1)

Written by RaceSense Studio (from the gauge's `RaceSense.CSV`) and by the phone app (from NFC
scans). Both write the same shape, so other tools only need to read one format.

```json
{
  "format": "racesense-readings",
  "version": 1,
  "exportedAt": "2026-12-07T18:20:00.000Z",
  "exportedBy": "RaceSense Studio 0.2.5",
  "source": "gauge-csv",
  "units": { "pressure": "psi", "temperature": "C", "ambientPressure": "mbar" },
  "readings": [
    {
      "time": "2026-12-07T14:03:22",
      "car": 5,
      "session": "Q1",
      "tyreSet": 3,
      "hotCold": "hot",
      "tyreType": "tyre",
      "ambientTemp": 18.5,
      "ambientPressure": 1013,
      "trackTemp": 31.2,
      "flags": 0,
      "tyres": {
        "RF": { "maxPressure": 28.4, "endPressure": 28.1, "tempOut": 71.2, "tempMid": 74.0, "tempIn": 77.9, "tempAvg": 74.4 },
        "RR": { "...": "same fields" },
        "LR": { "...": "same fields" },
        "LF": { "...": "same fields" }
      }
    }
  ]
}
```

## Rules

- **Units are fixed**: pressures in psi, temperatures in °C, whatever units the app displays.
  `ambientPressure` is atmospheric pressure in millibar (from the gauge ReadMe).
- `time` is the gauge's local clock time, `YYYY-MM-DDTHH:MM:SS`, **no time zone** (the gauge
  has none). `exportedAt` is UTC.
- Any number the gauge didn't record (or that couldn't be read) is `null`. The gauge logs `000.0` for a tread position it didn't measure (all twelve when the temperature probe wasn't used, or some when one was skipped); each of those is `null`, not 0 °C. The same goes for ambient and track temperature logged as `00.0`.
- Temperatures are always °C here, as the gauge logs them, whatever its display unit (°C/°F) is set to.
- `hotCold`: `"none"`, `"cold"`, `"hot"` or `"unknown"`. `tyreType`: `"tyre"`, `"liner"` or
  `"unknown"`. `null` when the source has no value.
- `tempAvg` is the average of the tyre's measured tread temperatures (inside, middle, outside), to 0.1 °C; `null` when none were measured.
- `flags` is the gauge's raw `Offset` column (record byte 49; bit 0 = packed pressure format).
- Readings are in the order the source gives them (gauge memory order, not sorted).
- Readers must ignore fields they don't know. New optional fields don't change `version`.

## Source values

| `source` | Meaning |
|---|---|
| `gauge-csv` | Read from `RaceSense.CSV` on the gauge's USB drive (RaceSense Studio) |
| `csv-file` | Read from a copy of `RaceSense.CSV` saved on the PC (RaceSense Studio) |
| `nfc` | Scanned from the gauge over NFC (phone app) |

## Optional fields (phone app)

A phone reading may also have `location` (string), `latitude`/`longitude` (numbers), `notes`
(string) and `weather` (`{ "description": string, "windSpeedKmh": number, "windDir": string }`).

## Single-gauge mode

When the gauge is set to plain gauge mode, `RaceSense.CSV` has a different header (`Tyre1` …
`Tyre16`, `Ntyres`). Those readings have `time`, `ambientTemp`, `ambientPressure` and
`pressures` (a list of psi values in the order taken) instead of `tyres`.

## Where the CSV layout comes from

The gauge bootloader (v1.44) builds `RaceSense.CSV` when it shows the USB drive. Its header
string and row format (`hh:mm:ss,dd/mm/yyyy,` then 8 pressures, 12 temperatures,
`AmbT,AmbP,Car,Offset,TrackT,Hot,Set,Liners,Session`) were read from that code. Not yet checked
against a file from a real gauge.
