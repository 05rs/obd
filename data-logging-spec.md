# Data logging v2: record everything, raw first, robust to crashes

> Status (2026-12-13): phase 1 implemented — bridge recorder with `elm`, `fix`, `imu`, `baro`, `device`, `sync`,
> `utc`, `sensor_meta` and mirrored web rows; segment files with recovery; folder transfer in `tools/pull_trips.py`;
> `tools/ingest.py`. Decoded `pid` rows are not duplicated in Kotlin: the web app's `v` rows (mirrored as `web` rows)
> carry the decoded values, and `elm` rows allow re-decoding. GPS uses `LocationManager`, not Fused Location, to keep
> the bridge free of Play Services. Phases 2–4 are not started.

## Context

The trip recorder plan (schema v1/v2) logs from the web app into IndexedDB. That is enough for OBD tuning, but not
for the next phase (clean → segment → find patterns → build features), which needs phone motion at a usable rate,
barometer, GNSS quality, thermal state and exact timing across all sources. A browser tab gives ~60 Hz motion, no
barometer, no GNSS detail, and gets throttled or killed when the screen dims. The bridge app already sits in the OBD
data path and runs natively.

Goal: one recording per trip that contains every signal we can cheaply get, on one clock, that survives app kills,
and that can be re-decoded later when decoders improve.

## Principles

1. **Log raw, derive later.** Store the ELM327 request/response traffic, raw sensor events and raw GPS fixes. Decoded
   and derived rows are also stored (to diff "what the screen showed"), but raw is the source of truth.
2. **One clock.** Every row carries `ns` = `SystemClock.elapsedRealtimeNanos()` (the same base Android uses for
   sensor and location timestamps). Wall-clock UTC is recorded only at sync points.
3. **Flag, never drop.** Bad values, gaps and mount shifts are recorded as rows; cleaning happens on the Mac.
4. **Append-only, small segments.** A crash loses at most a few seconds and never corrupts earlier data.
5. **Know what is missing.** Every stream reports expected vs actual sample counts.

## Architecture decision: the recorder moves into the bridge

| Concern | Web recorder (today) | Bridge recorder (proposed) |
|---------|----------------------|----------------------------|
| Survives screen off / tab kill | no | yes (foreground service) |
| Motion rate | ~60 Hz, jittery | 100 Hz steady, 400 Hz bursts |
| Barometer, light, magnetometer, thermal, GNSS satellites | no | yes |
| Raw ELM327 traffic with exact timing | partial | yes (it owns the socket) |
| Clock | `performance.now()` | `elapsedRealtimeNanos`, shared with sensors and GNSS |

- The bridge records all native streams itself.
- The web app keeps computing derived state, UI and alerts, and streams those rows to the bridge over the existing
  WebSocket as `web.row` messages. The bridge stamps arrival time and stores them.
- **Clock sync:** every 10 s the bridge sends `clock.ping {ns}`; the web app replies `clock.pong {ns, perf}`. Keep the
  sample with the smallest round-trip per minute to map `performance.now()` → `ns`. Store every ping as a `sync` row.
- **Web Serial mode** (no bridge): the web recorder from the v2 plan stays as a fallback with reduced streams, and
  marks the trip `source: web` in its header.

## Stream inventory

Rates are targets; each stream logs its achieved rate in the trip `end` record.

### 1. OBD (bridge, ELM327 socket)

| Stream | Rate | Content |
|--------|------|---------|
| `elm` raw traffic | every request | `ns_tx`, `ns_rx`, command, raw response lines, error token (`NO DATA`, `CAN ERROR`, `BUFFER FULL`, `STOPPED`, `?`), retries, batch size |
| `pid` decoded | per response | PID, value, unit, decoder version (re-derivable from `elm`, kept for convenience) |
| Mode 01 status | 1 per 30 s | PID 01 (MIL, DTC count, monitors since clear), PID 41 (monitors this drive cycle) |
| Mode 03 / 07 / 0A | trip start, trip end, on MIL change | stored, pending, permanent DTCs |
| Mode 02 | when a DTC appears | full freeze frame |
| Mode 06 | trip start; trip end if warm > 10 min | all supported MIDs/TIDs with value, min, max |
| Mode 09 | trip start | VIN, calibration ID (CALID), CVN (detects ECU reflash), in-use performance counters (09 08) |
| Adapter | trip start + 1 per 60 s | `ATI`, `ATDP` protocol, `ATRV` voltage, link reconnects, achieved cycle Hz per PID tier |
| Mode 22 (optional, phase 4) | discovery run only | read-only probe of Ford enhanced DIDs; never write services; results to a separate `probe` file |

### 2. Location and GNSS (bridge, FusedLocationProvider + `GnssStatus`)

| Stream | Rate | Content |
|--------|------|---------|
| `fix` | 1 Hz (max the chip gives) | lat, lon, alt, accuracy, vertical accuracy, speed, speed accuracy, bearing, bearing accuracy, provider, `isMock`, fix `ns` vs receive `ns` |
| `gnss` | 1 per 5 s | satellites visible / used, per constellation (GPS, GLONASS, Galileo, BeiDou, NavIC), mean C/N0 of used satellites |
| `utc` | 1 per 60 s | GNSS UTC time vs phone wall clock vs `ns` (absolute time reference) |

### 3. Map context (web app, from the region pack)

| Stream | Rate | Content |
|--------|------|---------|
| `pack` | trip start | pack id, version, sha256, and every source version from the pack manifest (so matching can be redone offline) |
| `match` | per fix | way id, match confidence, road class, ref, name, speed limit + `limit_src` + `limit_conf`, grade, lanes, surface, oneway, bridge/tunnel |
| `ahead` | 1 Hz | hazards within 2 km: id, kind (camera, breaker, toll, signals, crossing, curve, blackspot), distance, advisory speed, source list |
| `incident` | per fetch | TomTom incidents returned (ids, type, geometry hash) |

### 4. Phone motion (bridge, `SensorManager`)

| Stream | Rate | Content |
|--------|------|---------|
| `imu` | 100 Hz continuous | accelerometer (incl. gravity), gyroscope, game rotation vector (quaternion), sensor event `ns` |
| `imu_burst` | 400 Hz, 30 s | during the parked idle health check only (needs `HIGH_SAMPLING_RATE_SENSORS`) |
| `mag` | 25 Hz | magnetometer (heading when GPS is slow or stopped) |
| `baro` | 10 Hz | pressure hPa (gradient, altitude) |
| `light` | on change, max 2 Hz | ambient lux (night, tunnels, glare) |
| `sensor_meta` | trip start | sensor names, vendors, ranges, resolution, min delay (needed to interpret values) |
| `mount` | on change | orientation calibration result, drift detected, mount re-seated |

Encoding: `imu` and `mag` are **binary**, not JSON (see file format). 100 Hz JSON would be ~50 MB/h.

### 5. Phone and environment state (bridge)

| Stream | Rate | Content |
|--------|------|---------|
| `device` | 1 per 10 s | battery %, charging, power source, battery temp, thermal status + headroom, screen on, Doze, free storage |
| `net` | on change | network type, cellular signal level, Wi-Fi yes/no (explains fetch failures) |
| `activity` | on transition | Activity Recognition: in vehicle, on foot, still (trip end and parked-location detection) |
| `audio_route` | on change | media playing yes/no, output route (BT car audio / speaker), voice alert ducking |
| `noise` (optional, off by default) | 1 Hz | cabin sound level in dBA only, computed on device; no audio stored |
| `weather` | 1 per 10 min | Open-Meteo at current position: temp, humidity, rain, wind speed + direction, visibility, cloud cover |
| `sun` | 1 per 60 s | computed sun elevation and azimuth (night, glare against heading) |

### 6. App state (web app → bridge)

| Stream | Rate | Content |
|--------|------|---------|
| `d` derived | 1 Hz | as in the v1 plan (gear, airflow, fuel, trip accumulators, charge state…) |
| `e` events | on change | footer transitions, spoken alerts, settings patches, view switches, errors |
| `ui` | on interaction | taps (target id, view, speed at tap); measures which controls are used while moving |
| `err` | on error | `window.onerror` / unhandled rejections with stack, app version |
| `params` | trip start | `params.json` hash + full content |

### 7. Annotations (manual, low effort)

| Stream | How | Content |
|--------|-----|---------|
| `mark` | big **Mark** button in the drive view (one tap), also a bridge notification action | "something happened here"; optional voice note later from the trips sheet |
| `tag` | trip sheet, after the trip | passengers, load, AC mostly on/off, driver, purpose |
| `lbl` | trip sheet | alert useful / false alarm (v2 plan) |
| `fill` | Fill-up button | litres, rupees, odometer, full tank yes/no |
| `service` | Settings → Service log | oil change, tyres, battery, repairs, mechanic findings, tyre pressures |

## File format and layout

```
trips/<tripId>/
  manifest.json            # header: schema versions, app/bridge versions, VIN, sensors, settings, params hash
  seg-0001.jsonl.gz        # low-rate rows (everything except imu/mag), 5-minute segments
  seg-0001.imu.bin.gz      # binary high-rate motion for the same 5 minutes
  ...
  end.json                 # totals, reports, per-stream expected vs actual counts, recovery flags
```

- **JSONL rows:** `{"s":"<stream>","ns":<int>,...}`. Stream names as in the tables above.
- **Binary motion:** 32-byte block header (`stream id, ns of first sample, sample count, scale factors`), then
  little-endian int16 samples (accelerometer at 1 mg/bit over ±32 g, gyro at 0.01 °/s/bit; quaternion as int16 ×
  1/32767) with int32 `ns` deltas. ~2.5 KB/s raw, ~1 KB/s gzipped.
- **Segments:** a segment is written to `seg-NNNN.*.part`, flushed and `fsync`ed every 5 s, then gzipped, checksummed
  (sha256 in the manifest) and renamed when it closes. Startup recovery seals any `.part` left by a crash with a
  `recovered: true` flag.
- **Trip id:** `trip-YYYYMMDD-HHMM` from the first UTC sync, plus a suffix on collision.
- The sync plan (`pull_trips.py`) transfers the whole trip folder; the Mac side converts it to Parquet per stream.

## Storage and battery budget (per hour of driving)

| Part | Approx. compressed size |
|------|-------------------------|
| `elm` + `pid` | 1 MB |
| `imu` + `mag` (binary) | 4 MB |
| everything else | 1 MB |
| **Total** | **~6 MB/h** → about 200 MB/month at 1 h/day |

- Bridge retention: as in the sync plan (pulled trips kept 30 days, unpulled up to a 500 MB cap).
- Thermal guard: a phone on a dashboard in the Indian sun, charging, with GPS and screen on, will throttle. On thermal
  status ≥ SEVERE, drop `imu` to 50 Hz and `mag` off, and log a `degrade` event; restore when cooler.

## Permissions (bridge)

Foreground service types `connectedDevice` + `location` + `dataSync`; `ACCESS_FINE_LOCATION`; `ACTIVITY_RECOGNITION`;
`HIGH_SAMPLING_RATE_SENSORS` (bursts only); `BLUETOOTH_CONNECT`; `POST_NOTIFICATIONS`; `RECORD_AUDIO` only if the
optional noise stream is enabled. Each permission that is denied disables its stream and is noted in the manifest.

## Quality metrics written to `end.json`

- Per stream: expected samples, actual samples, longest gap, achieved median rate.
- Clock: offset drift between web and bridge, sync round-trip median.
- OBD: error tokens by type, reconnects, per-PID achieved Hz.
- GPS: share of fixes with accuracy > 20 m, time without fix.
- Mount: number of re-calibrations, minutes flagged as mount-unstable.
- A single **trip quality score** (0–100) the Mac pipeline uses to weight or skip trips.

## Privacy

- VIN, GPS tracks and service records never leave the phone except to paired computers.
- Optional home/work privacy zones: inside a zone, `fix` and `match` rows are written with coordinates rounded to
  ~1 km; the raw values are not stored.
- No audio, camera, contacts or notifications content is ever recorded.

## Open data sources and the region pack

The phone stays offline-first: everything static is folded into the region pack on the Mac, and the pack records
where each feature came from, so logged drives can later show which sources are right.

### Sources

| Dataset | What we take | Refresh | Licence / attribution |
|---------|--------------|---------|-----------------------|
| OpenStreetMap (Geofabrik India extract) | roads, `maxspeed`, `traffic_calming`, `highway=speed_camera`, `barrier=toll_booth`, `tunnel`, `bridge`, signals, crossings, fuel stations | weekly | ODbL, "© OpenStreetMap contributors" |
| Overture Maps transportation | segment speed limits and road class where they differ from OSM; stable segment ids | each Overture release | ODbL for OSM-derived parts, per-feature `sources` |
| Mapillary map features (traffic-sign layer, vector tiles) | speed limit signs and other regulatory/warning signs with position and facing direction | monthly | CC BY-SA 4.0, "© Mapillary" |
| MoRTH / NHAI black spot lists | accident-prone locations on National Highways | on each new MoRTH list | Government open data, cite MoRTH |
| Official camera lists (Kerala MVD, Delhi Traffic Police, city documents) | fixed speed and red-light cameras | on publication | cite each publisher |
| Copernicus DEM GLO-30 (fallback ISRO Bhuvan CartoDEM) | elevation along each road way | once, then on new release | Copernicus licence, attribution required |
| Open-Meteo | weather (runtime fetch, already in use) | runtime | CC BY 4.0 |
| TomTom Snap to Roads | speed limits and traffic signs for gaps (runtime fetch) | runtime | TomTom terms; check storage rules before logging values |
| OBDb (incl. `SAEJ1979` set) | PID scalings, DTC texts, candidate Ford DIDs (Focus/Fiesta) for the phase 4 Mode 22 probe | when updating the decoder | CC BY-SA 4.0 |
| Research driving datasets (UAH-DriveSet, PVS) | pre-training the jerk/aggressiveness and breaker/surface detectors before own data is enough | once | per dataset; Mac only, never shipped in the pack |

### Pack builder: `tools/pack/build.py` (Mac)

1. **Fetch** each source for the pack's bounding box into `packs/src/<source>/<version>/` (git-ignored cache).
2. **Normalise** every feature to one schema:
   `{kind, lat, lon, way_id, heading?, value?, source, source_id, source_version, confidence, observed_at}`.
   Kinds: `limit`, `camera`, `breaker`, `toll`, `signals`, `crossing`, `tunnel`, `bridge`, `blackspot`, `sign`.
3. **Conflate:** same kind within 30 m (and, for directional features, heading within 45°) merge into one feature that
   keeps the list of all contributing sources. Confidence = highest source confidence, raised by one step for each
   independent agreeing source.
4. **Speed-limit fusion per way and direction**, first match wins, and the winner's source is stored:
   1. explicit OSM `maxspeed` / `maxspeed:forward|backward`;
   2. Mapillary speed sign within 30 m of the way, facing the direction of travel (min. 2 detections), applied
      along the way until the next sign, junction with a higher road class, or way end;
   3. Overture `speed_limits` where it differs from OSM (keeps any non-OSM source it carries);
   4. road-class default from `params.json` (user-set, India values), marked `source: default`.
   TomTom is never baked into the pack; the app may query it at runtime only where the pack limit is `default`.
5. **Gradient:** sample the DEM every 25 m along each way, smooth over 100 m, store grade per 100 m stretch.
   At runtime the barometer refines it; disagreements are logged for later DEM correction.
6. **Black spots:** a one-off `tools/pack/blackspots.py` parses the MoRTH state PDFs (place name, NH number,
   chainage), geocodes each against OSM (snap to the way with matching `ref`, then nearest named place; Nominatim
   at ≤ 1 request/s), and writes `data/blackspots.csv` with a `geocode_confidence` column. Rows below the threshold
   are reviewed by hand; the reviewed CSV is committed (public data).
7. **Learned features:** confirmed detections from logged drives (breakers, potholes, unmarked slowdowns; ≥ 2
   detections on separate trips within 15 m) are merged with `source: own`. They stay in a separate pack layer so
   they can be switched off or rebuilt.
8. **Write** the pack in the existing format plus `manifest.json`: per-source version, fetch date, feature counts,
   sha256, and the attribution text.

### Provenance in the logs

- The `pack` row (trip start) records the pack sha256 **and** every source version from the pack manifest.
- `match` rows add `limit_src` (`osm`, `mapillary`, `overture`, `tomtom`, `default`) and `limit_conf`.
- `ahead` rows carry each hazard's source list.
- A weekly Mac report, `tools/pack/suspects.py`, lists ways where the posted limit looks wrong against real driving
  (e.g. free-flowing traffic consistently well under or over the limit, a sign seen by Mapillary but not in OSM,
  a breaker detected repeatedly but missing from OSM). Fixes can be contributed back to OSM by hand.

### Attribution in the app

Settings → About → Map data lists every source from the pack manifest with its licence line. This is required by
ODbL, CC BY-SA, CC BY and the Copernicus licence.

## Hook points

- Bridge: new `Recorder` (segment writer, recovery, manifest), `ImuStream`, `BaroStream`, `GnssStream`,
  `DeviceStateStream`, `ActivityStream`, `ClockSync`; ELM socket wrapper emits `elm` rows; `TripBoundary` reuses the
  web app's rule (connect / disconnect / `RUN_TIME` reset) plus Activity Recognition as a backup.
- Web: `js/log/recorder.js` keeps the row builders but sends rows through `bridge.send('web.row', row)` when the
  bridge is the transport; falls back to IndexedDB in Web Serial mode. Adds the Mark button, `ui` and `err` streams,
  and the weather and sun rows.
- Mac: `tools/ingest.py` (trip folder → Parquet per stream, joins on `ns`), `docs/data-dictionary.md` generated from
  a single schema file shared by bridge, web and Mac.

## Rollout

1. **Phase 1:** bridge recorder with `elm`, `pid`, `fix`, `imu`, `baro`, `device`, `sync` + web `d`/`e` rows. Start
   collecting.
2. **Phase 2:** `gnss`, `mag`, `light`, `activity`, `audio_route`, `match`/`ahead`, weather, sun, annotations.
   Pack builder v1: OSM + Mapillary signs + DEM gradient + official camera lists, with provenance and attribution.
   Black spot geocoding as a one-off job alongside.
3. **Phase 3:** idle health check bursts, Mode 06/09 extras, thermal degrade logic, privacy zones.
   Pack builder v2: Overture conflation, learned `own` layer, `suspects.py` weekly report, TomTom runtime gap fill.
4. **Phase 4 (optional):** Mode 22 discovery probe, cabin noise level.

## Verification

1. Unit tests for the binary encoder/decoder round-trip (bridge Kotlin and Mac Python agree byte for byte).
2. Kill the bridge mid-trip: restart recovers the `.part` segment, `end.json` shows `recovered: true`, no earlier
   segment is damaged.
3. 30-minute mock drive: every stream's actual count is within 2 % of expected; `imu` median rate 100 ± 2 Hz.
4. Clock: a deliberate 500 ms web-side delay shows up in `sync` rows and is corrected in Parquet joins.
5. Thermal: simulated SEVERE status drops `imu` to 50 Hz and logs `degrade`.
6. Real drive: `tools/ingest.py` produces Parquet for every stream; the trip quality score is above 90 on a clean run.
7. Pack builder: building twice from the same cached sources gives an identical pack sha256; the manifest lists
   every source with version and attribution; a known OSM breaker and a nearby Mapillary-only speed sign both appear,
   each with the right `source`.
8. Speed-limit fusion unit tests: one fixture per rule (explicit tag, sign propagation stopping at a junction,
   Overture override, default), and a fixture where two sources disagree.
9. Black spots: a 20-row hand-checked sample of geocoded MoRTH entries lands within 200 m of the true location.
10. Real drive with the new pack: `match` rows carry `limit_src` on every fix, and `suspects.py` runs on the trip.