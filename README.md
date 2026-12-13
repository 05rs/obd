# obd-live

Stream live OBD-II data from a Bluetooth ELM327 (`/dev/cu.OBDII`) to the terminal and a CSV file.

```sh
uv sync
uv run python -m obd_live probe            # raw AT sanity check (ATZ/ATI/ATRV/0100)
uv run python -m obd_live dashboard        # browser dashboard at http://127.0.0.1:8000 (all supported PIDs, DTCs, VIN)
uv run python -m obd_live rawstream        # terminal stream + CSV via plain AT polling
uv run python -m obd_live stream           # same via python-obd
uv run python -m obd_live --port /dev/cu.X stream --csv-dir /tmp
uv run pytest
```

Ignition must be ON (engine running is best); otherwise `0100` sits at `SEARCHING...`.
The first open of /dev/cu.OBDII after pairing works; later opens often find the adapter silent.
`rawstream` opens the port exactly once. Run it first, straight after pairing.

## Test without a car (ELM327-emulator)

```sh
uv run elm -b /tmp/elm_batch.txt -s car &      # first line of the file is the pty path
uv run python -m obd_live --port "$(head -1 /tmp/elm_batch.txt)" stream
```

## macOS Bluetooth caveat

`tcdrain` (`Serial.flush()`) on `/dev/cu.OBDII` wedges the macOS Bluetooth serial driver in an
unkillable kernel wait and silences the adapter. `stream.py` neuters `flush()` on the port that
python-obd opens. If the adapter stops answering: Forget the device in Bluetooth settings
(this removes the device node and frees stuck processes), re-pair with PIN 1234, retry.

## Dashboard

`dashboard` opens the port once, discovers every mode-01 PID the ECU supports (0100/0120/... bitmasks),
probes whether the adapter accepts batched multi-PID requests, reads the VIN (09 02), then polls:
fast PIDs (RPM, speed, load, throttle, MAP, MAF, pedal, torque) every cycle and the rest round-robin.
The page (`obd_live/dashboard/static/index.html`) shows a stat tile per sensor with value, range bar
and sparkline (hover for exact values), MIL status, stored DTCs (mode 03) with clear (mode 04),
a table view, and light/dark theme. Data arrives over Server-Sent Events at `/events`;
`/api/meta`, `/api/snapshot`, `/api/history`, `/api/dtcs` are plain JSON.

## Offline development against a copy of the real car

`tools/fake_elm.py` is a pty-based fake of the actual adapter+car (ELM327 v2.1 clone on a Ford,
captured 2026-12-13): same PID support masks, VIN, idle values, and the clone's quirk of going
silent on mode-01 requests with more than two PIDs. `tests/test_ford_integration.py` drives the
real `ElmLink` + `Poller` against it.

```sh
uv run python tools/fake_elm.py            # prints the pty path
uv run python -m obd_live --port /dev/ttysNNN dashboard
```

Debugging a live adapter without restarting: `GET /api/debug` (batch size, supported PIDs, last
200 raw command/reply pairs) and `POST /api/raw {"cmd": "0101"}`.

## Phone dashboard (web/)

`web/` is a standalone PWA for Android Chrome (≥138) that connects to the same adapter over Web Serial /
Bluetooth RFCOMM, with no laptop involved. See `web/README.md`.

## Trip logs

The phone app (`web/`) records every drive. Pull them with `python3 tools/pull_trips.py` (bridge app paired over home
Wi-Fi) or share them from the phone into `logs/trips/`, then `python3 tools/trip_report.py logs/trips/*.jsonl.gz` and
`node web/tools/replay.js <file>`. See `web/README.md` → Trip recorder.
