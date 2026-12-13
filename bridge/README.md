# OBD Bridge (Android)

A 200-line companion app for phones whose ELM327 adapter has no Serial Port Profile record, so Chrome's Web Serial
picker cannot list it. The bridge opens the adapter the way native OBD apps do (SPP first, then RFCOMM channel 1) and
serves the byte stream on a local WebSocket, `ws://127.0.0.1:8765`, which the HTTPS web app may use because Chrome treats
localhost as a secure origin.

Install: download `obd-bridge.apk` from the repo's **bridge-latest** release on the phone and open it (allow "install
unknown apps" once). The APK is built by GitHub Actions (`.github/workflows/bridge.yml`); nothing is needed on a laptop.

Use: open OBD Bridge → pick the adapter → **Start bridge** (a persistent notification appears) → open OBD Drive →
Settings → Adapter connection → **OBD Bridge app** → Connect. Stop the bridge from its notification when done.

## Trips

OBD Drive records every drive (Settings → Trips). When the car connection runs through the bridge, each finished trip
is handed to this app over `ws://127.0.0.1:8765/trips` (a `trip.put` message with name, size and SHA-256, then the
gzipped file in binary chunks, answered by `trip.ack` once the hash has been checked). Files are kept app-private in
`files/trips/` with an `index.json`; pulled trips are deleted after 30 days, the store is capped at 500 MB (oldest
pulled first). Tick **Also copy new trips to Downloads/OBD Drive** to get a public copy for a USB cable or a file
manager (Android 10+). Nothing leaves the phone from here except to a computer you pair (below).

## Native recording (data logging v2, phase 1)

While OBD Drive is connected through the bridge, the bridge records the trip itself, in parallel with the web app's
own file: raw ELM327 traffic (`elm`: command, reply, error token, send and reply times), GPS fixes from the phone
(`fix`, 1 Hz, with accuracy fields), motion at the accelerometer rate (`imu`, 100 Hz target, binary blocks with
gyroscope and rotation vector), barometer (`baro`, 10 Hz), battery/thermal/screen state (`device`, every 10 s), a
`sensor_meta` row, `utc` wall-clock marks, and every row the web app produces (`web`, with the web's own `t`/`m`).
Every row carries `ns` = `elapsedRealtimeNanos`, the clock Android stamps sensor and location events with; a
`clock.ping`/`clock.pong` exchange every 10 s on the `/rec` socket yields `sync` rows so `tools/ingest.py` can place
the web rows on the same clock.

Layout: `files/trips/<trip-id>/manifest.json`, `seg-NNNN.jsonl.gz` + `seg-NNNN.imu.bin.gz` (5-minute segments,
fsynced every 5 s while open, gzipped and hashed when sealed), `end.json` (per-stream expected vs actual counts,
longest gap, a 0–100 quality score). A `.part` left by a crash is sealed on the next start with `recovered: true`.
The trip starts and ends with the web app's trip (`trip.begin` / `trip.end` on `/rec`, including engine-restart
splits) or when the web app disappears. Folders are listed with their files in the sync index and fetched file by
file by `tools/pull_trips.py`; `python3 tools/ingest.py logs/trips/<trip-id>` turns a folder into one table per
stream (Parquet with pyarrow, else CSV) and decodes the binary motion blocks.

GPS recording needs the Location permission (the bridge's foreground service then also carries the `location` type);
without it the trip still records everything else and `sensor_meta` says `location: denied`.

## Sync to a computer (home Wi-Fi, no cloud)

During a **sync window** the app runs a small HTTPS server on port 8766, bound to the Wi-Fi address only (never
cellular, never `0.0.0.0`), and advertises `_obddrive._tcp` over mDNS. The certificate is self-signed from a software
RSA key kept in a PKCS#12 file in the app's private storage (AndroidKeyStore-backed keys fail inside Conscrypt's TLS
signing on Samsung phones: "RSA routines: OPENSSL_internal: internal error"); the computer pins the certificate's
SHA-256 fingerprint at pairing time and every request carries a bearer token that only paired computers have (the
phone stores a hash of it). Ten bad tokens close the window.

Windows open: for 15 minutes after a drive on a **trusted Wi-Fi** (SSID list in the app; reading the SSID needs the
Location permission, otherwise only manual windows work); while charging on a trusted Wi-Fi (WorkManager, at most
every 2 h, 20 min); from **Sync now**; from the **Sync trips** Quick Settings tile; or for pairing. A window closes
early once the computer has fetched everything. A `dataSync` foreground notification shows the time left and the
number of trips waiting.

Pair once: app → **Pair a computer** (shows a 6-digit code and the certificate fingerprint), then on the Mac

```sh
python3 tools/pull_trips.py pair            # discovers the phone, prints the fingerprint, asks for the code
python3 tools/pull_trips.py --wait 600 --report   # later: fetch every new trip into logs/trips/, verify, acknowledge
```

The script uses macOS `dns-sd` for discovery (or `--host <ip>`), stores `{fingerprint, token}` in
`~/.config/obd-drive/pairing.json` (mode 600), resumes interrupted downloads, verifies each file's SHA-256 before
acknowledging, and exits 0 when it pulled something, 3 when nothing was new, 4 when no bridge was found, 5 on an
authentication or certificate failure. Paired computers can be revoked in the app.

Endpoints (all need `Authorization: Bearer <token>`, except pair): `GET /v1/health`, `GET /v1/trips?since=<ms>`,
`GET /v1/trips/<name>` (Range supported, `ETag` is the SHA-256), `POST /v1/trips/<name>/ack {sha256}`,
`POST /v1/pair {code, name}` (only while the pairing screen is open).

The app has no other network access and keeps nothing except the chosen adapter's address, the trip files above,
the trusted Wi-Fi names and the pairing records of computers you approve.
