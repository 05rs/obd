# OBD Drive

Live engine dashboard for the phone. A plain web page (PWA) that talks to an ELM327 **Bluetooth Classic**
adapter directly from **Chrome for Android (138 or newer)** using Web Serial over Bluetooth RFCOMM.
No native app, no account, no server: all OBD logic runs in the page.

## Phone setup (once)

1. Plug the adapter into the car, ignition on. In Android **Settings → Bluetooth**, pair the adapter
   (commonly named **OBDII**, PIN 1234 or 0000).
2. Disconnect any other OBD app (Car Scanner etc.); the adapter serves one client at a time.
3. Open the dashboard URL in **Chrome** (not Samsung Internet). Menu → **Add to Home screen** to install it.
4. Tap **Connect**, pick the adapter in the port picker. Gauges appear within a few seconds.

Later launches: open the app, tap Connect (Chrome remembers the port, so the picker is skipped).

## What it shows

One fixed screen, no scrolling, laid out for the phone in landscape. Values marked ◇ are calculated from other
sensors (the footer legend says so); this car has no MAF, torque or oil-temperature PIDs.

**Speed cluster (left):** speed, estimated gear ◇ (rpm ÷ km/h matched against a per-gear table: seeded for the Figo 1.2,
set exactly from Settings → Gears by tapping "Set" once in each gear; "–" means clutch in, neutral or no match), a segmented tachometer with the redline hatched, throttle and pedal bars, acceleration ◇ in g,
and the best 0–100 km/h time this trip ◇.

**Tile grid (right), four columns of five:**
- *Engine*: coolant (with the trip analysis below: cold start / warm-up rate / thermostat opening / fan cycling / trend),
  catalyst temperature (oil temperature takes this slot on cars that report it), load (absolute load, PID 43, when the car
  reports it: Ford's calculated load hits 100 % at a light pedal), timing, manifold vacuum ◇
  (barometric minus intake pressure; at a warm idle 55 to 70 kPa is normal, under 45 raises a "Low idle vacuum" warning).
- *Fuel*: economy now ◇, trip average ◇, fuel flow ◇ (with idle flow), tank in litres and %, range ◇ at trip average.
- *Air and mixture*: intake air (ambient as sub), airflow ◇ (speed-density from intake pressure, rpm, intake temperature,
  displacement and volumetric efficiency from Settings), short and long fuel trim as centred bars, lambda with O2 voltage.
- *Power and trip*: battery volts with charge state and remembered state of charge, power ◇ and torque ◇ from airflow,
  distance ◇ with fuel used, average speed ◇ with idle share of time.

**Header:** live rate and sensor count, MIL, stored-code count, readiness monitors ready/supported, trip time, clock.
**Footer:** the most important message right now. Red for engine hot / not charging, amber for trims, low fuel, weak
battery and thermostat or fan suspicions, grey for warming up or engine off, otherwise "All systems normal". The tile
that owns an alert gets a matching frame. **Night panel** (☾) dims tiles until they are relevant; alerts always light up.
Tap any tile for a sparkline of the last minutes (coolant marks the thermostat knee and fan peaks/troughs).
**Codes** reads (mode 03) and clears (mode 04) trouble codes; Settings → All sensors lists every supported PID.

Portrait shows the speed cluster and the ten most useful tiles in two columns, still without scrolling.

## Drive view

The **Drive** switch in the header shows a heading-up map (MapLibre + OpenFreeMap, no account), an "Ahead on this road"
list, and a speed panel with the posted limit, gear, rpm and six tiles. Hazards come from a region pack built from
OpenStreetMap (speed cameras including ANPR cameras, speed breakers, toll booths and the road network), from the road
geometry itself (sharp curves with a safe speed), from NHAI published car fees (toll price), from Open-Meteo (rain ahead,
optional) and from TomTom (roadworks, incidents and posted limits, only when you add an API key in Settings). Alerts are
spoken (Voice button) and shown in the footer with a progress line: "Speed camera in 450 m · Limit 80 km/h, you're at 87.
Slow down." Tap the map chip to switch between heading-up with auto zoom and north-up.

Honest limits: India has no official camera feed, so camera coverage is whatever OpenStreetMap has (dense in Delhi NCR,
Bengaluru and Kerala, thin elsewhere). Speed limits fall back to road-class defaults, shown dashed. The pack holds roads
and hazards, not map tiles; tiles you have driven past are cached by the service worker. Privacy: your position leaves the
phone only for Open-Meteo (if enabled) and TomTom (if a key is set); map tiles reveal the area you are viewing.

Region packs: see `packs/README.md` (`tools/build_region_pack.py`, Haryana + Delhi + Rajasthan first).
Demo: `?mock=1&scenario=drive&gps=1&view=drive` replays a synthetic NH 48 route with invented hazards. Add `&bridge=1`
on the phone with the OBD Bridge app running to test recording and sync without the car: the simulated trip is
mirrored into the bridge's native recording and uploaded to it on disconnect.

## Settings

Fuel: economy unit (km/L or L/100 km), "cluster shows N km/L → Match" calibration, automatic calibration from the
fuel-level drop over distance, long-run average used for Range at the start of a trip. Gears: per-gear ratio table with
Set buttons. Drive data: Open-Meteo rain on/off, TomTom key, region pack refresh. Tank capacity (L), redline, coolant warning threshold, engine displacement (L) and volumetric efficiency (defaults match a
Ford Figo Aspire 1.2 Ti-VCT: 42 L, 1.2 L, 120 Nm) (for the airflow
family of estimates), peak torque (fallback power estimate on cars without intake pressure), idle throttle limit, keep
screen awake. Night panel is remembered from the header button. The Vehicle section shows VIN, adapter, protocol and
the batch size that worked; Debug lists the last raw command/reply pairs.

## Trip recorder

Every connection is recorded on the phone (Settings → Trips, on by default). An engine restart closes the trip and opens
the next. One file per trip, JSON Lines, one object per line with `k` (kind), `t` (epoch ms) and `m` (ms since the trip
started, monotonic):

| kind | when | content |
|------|------|---------|
| `hdr` | start | schema, app/build, VIN, adapter, protocol, batch size, supported PIDs, settings (TomTom key redacted) |
| `v` | every poll cycle | the raw PID values that arrived in that cycle, plus the cycle time |
| `d` | 1 Hz | gear, airflow, fuel flow, km/L, trip km/L/idle/acceleration, vacuum, charge and idle state, range |
| `g` | each GPS fix | position, speed, heading, accuracy, matched road id, resolved limit and its source |
| `e` | on change | footer transitions, spoken alerts, settings patches (gear table, calibration), DTC reads, view switches, gaps > 2 s |
| `mo` | on a bump | 2 s of accelerometer data (all axes + gravity estimate) around a vertical peak, for speed-breaker tuning |
| `m6` | 5 s after Live, and at the end of a warm 10 min+ drive | Mode 06 monitor test results (CAN only) |
| `fill` | Fill-up button | litres, rupees, odometer, full/partial |
| `lbl` | Trips sheet | your verdict on an alert: useful / false alarm / skip |
| `end` | stop | trip report, coolant and battery findings |

Settings → Trips… lists trips with Share (Android share sheet: Drive, Gmail, Quick Share…), Save (download), Delete and
Share new. Tap a trip to label its alerts. Storage is capped (200 MB by default, oldest trips evicted). About 1.5 MB per
hour before compression, 250 KB after.

When the car connection runs through the OBD Bridge app, the bridge also records the trip natively (raw adapter traffic,
GPS, 100 Hz motion, barometer, phone state; see `bridge/README.md` → Native recording) with this app's rows mirrored
into it over `/rec`; each finished web trip is still handed to the bridge over `/trips`, and `python3 tools/pull_trips.py` on a paired computer fetches new trips over home
Wi-Fi during a sync window (see `bridge/README.md`). Either way the files end up in `logs/trips/` (git-ignored: they
hold the VIN and the GPS track), and then:

```sh
node web/tools/replay.js logs/trips/trip-20261213-0905.jsonl.gz --csv /tmp/trip.csv   # re-run the analysers, diff vs the phone
node web/tools/replay.js logs/trips/trip-….jsonl.gz --set volumetricEff=0.85 --freeze-settings   # try a different setting
python3 tools/trip_report.py logs/trips/*.jsonl.gz                                   # summary, anomalies, labelled alerts
node web/tools/slice.js logs/trips/trip-….jsonl.gz --from 300 --to 340 --anonymise --out web/tests/fixtures/x.jsonl
```

`replay.js` runs `js/analysis.js`, the same function the dashboard uses per snapshot, so an unmodified replay reports
"identical to the phone"; after a code change the diff shows exactly which derived values moved. Slices drop the VIN,
GPS rows and positions so they can be committed as regression fixtures (accumulators such as distance start from zero
in a slice, so compare shapes, not totals).

## Adapter has no serial profile? Use the OBD Bridge app

Chrome's picker says "No compatible devices found" for many ELM327 clones because their firmware publishes no Serial Port
Profile record; native apps get around it by opening RFCOMM channel 1 directly, which a browser cannot do. The companion
app in `bridge/` does that and serves the adapter on `ws://127.0.0.1:8765`. Install it from the repo's **bridge-latest**
release, start it, then set Settings → **Adapter connection → OBD Bridge app** and tap Connect. See `bridge/README.md`.

When the connection runs through the bridge, spoken alerts are produced by the bridge app itself as navigation guidance,
so Android lowers music from other apps while the alert plays and restores it afterwards. Browser speech is the fallback.

## Troubleshooting

- **"Web Serial is not available"**: not Chrome, Chrome older than 138, or the page is not served over HTTPS.
- **Port picker says "No compatible devices found"**: (1) another app (Car Scanner) is still connected to the adapter —
  disconnect it and force-stop it; (2) Chrome lacks the **Nearby devices** permission — Android Settings → Apps → Chrome →
  Permissions → Nearby devices → Allow; (3) the adapter is not paired in Android Bluetooth settings, or is unpowered.
- **"Adapter answered but the car did not"**: ignition off, or the ECU is still waking up. Tap Connect again.
- **Connect fails or everything reads "–"**: another app holds the adapter, or the adapter has a stale link.
  Unplug it from the OBD port for 5 s, plug it back in, tap Connect.
- **Slow first connect**: the app probes which multi-PID batch size the adapter accepts (6 → 3 → 2). It remembers
  the result, so later connects are fast.

## Development

```sh
cd web
node --test tests/*.test.js                 # unit + integration tests against the fake adapter/car
python3 -m http.server 8077                 # then open http://127.0.0.1:8077/?mock=1&scenario=drive
```

`?mock=1` swaps the Bluetooth transport for `js/fake-elm.js` (scenarios: `idle`, `drive`, `start`, `hot`), a replay of a real ELM327 v2.1 clone on a
small Ford (same PID support masks, idle values, and the quirk of going silent on requests with more than
two PIDs; the VIN is synthetic). `dev/frame.html?p=s25l` (832×384), `?p=s25l-chrome` (832×300) and `?p=s25p` (384×740) render the page at S25
viewports for screenshots; `?w=&h=&q=` still work for custom sizes.

## Privacy

Engine data, settings, trip state and the region pack stay on the phone (localStorage and IndexedDB). The page is static:
nothing is sent to the host beyond ordinary page loads. Three things reach other services, all visible in Settings:

- **Map tiles** (OpenFreeMap): the area you are looking at is implied by which tiles are requested. No account, no key.
- **Rain ahead** (Open-Meteo): off by default; when on, sampled points 8 and 18 km ahead of you are sent every 15 minutes.
- **TomTom**: only if you paste a key; then a bounding box around the road ahead and single snap points are sent.

The VIN is read from the car and shown in Settings → Vehicle; it never leaves the device. Recorded trips (Settings →
Trips) contain the VIN and the GPS track; they stay in the phone's IndexedDB until you share or delete them, and on the
computer they live in `logs/` which is git-ignored, like the raw adapter captures made with the Python tools.

Road data © OpenStreetMap contributors, ODbL; map tiles by OpenFreeMap / OpenMapTiles.
