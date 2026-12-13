# OBD Bridge (Android)

A 200-line companion app for phones whose ELM327 adapter has no Serial Port Profile record, so Chrome's Web Serial
picker cannot list it. The bridge opens the adapter the way native OBD apps do (SPP first, then RFCOMM channel 1) and
serves the byte stream on a local WebSocket, `ws://127.0.0.1:8765`, which the HTTPS web app may use because Chrome treats
localhost as a secure origin.

Install: download `obd-bridge.apk` from the repo's **bridge-latest** release on the phone and open it (allow "install
unknown apps" once). The APK is built by GitHub Actions (`.github/workflows/bridge.yml`); nothing is needed on a laptop.

Use: open OBD Bridge → pick the adapter → **Start bridge** (a persistent notification appears) → open OBD Drive →
Settings → Adapter connection → **OBD Bridge app** → Connect. Stop the bridge from its notification when done.

The app has no network access beyond the local port and keeps nothing except the chosen adapter's address.
