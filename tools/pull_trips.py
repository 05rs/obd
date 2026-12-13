#!/usr/bin/env python3
"""Pull recorded trips from the OBD Bridge app over home Wi-Fi into logs/trips/.

  python3 tools/pull_trips.py pair [--host IP]          one time: bridge → "Pair a computer", then run this
  python3 tools/pull_trips.py [pull] [--wait 600] [--report] [--dry-run] [--host IP] [--dest logs/trips]

Discovery uses macOS `dns-sd` (_obddrive._tcp). TLS: the bridge's self-signed certificate is pinned by SHA-256 at pairing
time; the bearer token lives in ~/.config/obd-drive/pairing.json (mode 600). Stdlib only.
Exit codes: 0 new trips pulled · 3 nothing new · 4 bridge not found · 5 auth or certificate failure.
"""
from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import os
import re
import socket
import ssl
import subprocess
import sys
import time
from pathlib import Path

PORT = 8766
SERVICE = "_obddrive._tcp"
CONFIG = Path(os.environ.get("OBD_PAIRING", Path.home() / ".config" / "obd-drive" / "pairing.json"))
NAME_RE = re.compile(r"^trip-\d{8}-\d{4}(-\d+)?(\.jsonl\.gz)?$")
FILE_RE = re.compile(r"^(manifest\.json|end\.json|seg-\d{4}\.(jsonl|imu\.bin)\.gz)$")
EXIT_OK, EXIT_NOTHING, EXIT_NOT_FOUND, EXIT_AUTH = 0, 3, 4, 5


class PullError(Exception):
    def __init__(self, message: str, code: int):
        super().__init__(message)
        self.code = code


# ---- config -----------------------------------------------------------------------------------------------------
def load_config(path: Path = CONFIG) -> dict | None:
    try:
        return json.loads(path.read_text())
    except (OSError, json.JSONDecodeError):
        return None


def save_config(cfg: dict, path: Path = CONFIG) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(cfg, indent=1))
    os.chmod(tmp, 0o600)
    tmp.replace(path)


# ---- discovery --------------------------------------------------------------------------------------------------
def run_dns_sd(args: list[str], seconds: float) -> str:
    """dns-sd never exits on its own; run it for a moment and keep what it printed."""
    try:
        proc = subprocess.run(["dns-sd", *args], capture_output=True, text=True, timeout=seconds)
        return proc.stdout
    except subprocess.TimeoutExpired as e:
        return (e.stdout or b"").decode() if isinstance(e.stdout, bytes) else (e.stdout or "")
    except FileNotFoundError:
        return ""


def discover(seconds: float = 3.0) -> tuple[str, int] | None:
    """(host, port) of the first advertised bridge, via dns-sd -B then -L."""
    browse = run_dns_sd(["-B", SERVICE, "local."], seconds)
    names = [line.split(SERVICE)[-1].strip() for line in browse.splitlines() if "Add" in line and SERVICE in line]
    names = [re.sub(r"^\S+\s+", "", n) for n in names] or []
    for name in names or ["OBD Bridge"]:
        lookup = run_dns_sd(["-L", name, SERVICE, "local."], seconds)
        m = re.search(r"can be reached at\s+(\S+?):(\d+)", lookup)
        if m:
            return m.group(1).rstrip("."), int(m.group(2))
    return None


def resolve(host: str) -> str:
    try:
        return socket.gethostbyname(host)
    except OSError as e:
        raise PullError(f"cannot resolve {host}: {e}", EXIT_NOT_FOUND) from e


# ---- TLS client -------------------------------------------------------------------------------------------------
def fingerprint(der: bytes) -> str:
    return hashlib.sha256(der).hexdigest().upper()


def fmt_fp(fp: str) -> str:
    return ":".join(fp[i:i + 2] for i in range(0, len(fp), 2))


class Bridge:
    """HTTPS to the bridge with a pinned certificate (no CA, no hostname check: the fingerprint is the identity)."""

    def __init__(self, host: str, port: int = PORT, pinned_fp: str | None = None, token: str | None = None, timeout: float = 20.0):
        self.host, self.port, self.pinned_fp, self.token, self.timeout = host, port, pinned_fp, token, timeout
        self.peer_der: bytes | None = None

    def _connect(self) -> http.client.HTTPSConnection:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        conn = http.client.HTTPSConnection(self.host, self.port, context=ctx, timeout=self.timeout)
        try:
            conn.connect()
        except (OSError, ssl.SSLError) as e:
            raise PullError(f"cannot reach {self.host}:{self.port}: {e}", EXIT_NOT_FOUND) from e
        der = conn.sock.getpeercert(binary_form=True)
        self.peer_der = der
        if self.pinned_fp and fingerprint(der) != self.pinned_fp.replace(":", "").upper():
            conn.close()
            raise PullError("certificate does not match the pinned fingerprint: refusing to talk to this bridge", EXIT_AUTH)
        return conn

    def request(self, method: str, path: str, body: dict | None = None, headers: dict | None = None, stream: bool = False):
        conn = self._connect()
        h = {"Accept": "application/json", **(headers or {})}
        if self.token:
            h["Authorization"] = f"Bearer {self.token}"
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        conn.request(method, path, body=data, headers=h)
        res = conn.getresponse()
        if res.status == 401:
            conn.close()
            raise PullError("the bridge rejected the token (revoked? pair again)", EXIT_AUTH)
        if stream:
            return res, conn
        payload = res.read()
        conn.close()
        return res.status, (json.loads(payload) if payload else None)

    def peer_fingerprint(self) -> str:
        self._connect().close()
        return fingerprint(self.peer_der or b"")


# ---- commands ---------------------------------------------------------------------------------------------------
def find_bridge(args) -> tuple[str, int]:
    if args.host:
        return args.host, args.port
    deadline = time.time() + (args.wait or 0)
    while True:
        found = discover()
        if found:
            return resolve(found[0]), found[1]
        if time.time() >= deadline:
            raise PullError("no OBD Bridge sync window found on this network (open one with Sync now on the phone)", EXIT_NOT_FOUND)
        time.sleep(10)


def cmd_pair(args, config_path: Path, ask=input, out=print) -> int:
    host, port = find_bridge(args)
    probe = Bridge(host, port)
    fp = probe.peer_fingerprint()
    out(f"Bridge at {host}:{port}\nCertificate SHA-256: {fmt_fp(fp)}")
    if ask("Does this match the fingerprint shown on the phone? [y/N] ").strip().lower() not in ("y", "yes"):
        out("Not paired.")
        return EXIT_AUTH
    code = ask("Pairing code from the phone: ").strip()
    name = args.name or socket.gethostname().split(".")[0]
    status, body = Bridge(host, port, pinned_fp=fp).request("POST", "/v1/pair", {"code": code, "name": name})
    if status != 200 or not body or "token" not in body:
        out(f"Pairing refused ({status}): {(body or {}).get('error', '')}")
        return EXIT_AUTH
    save_config({"host": host, "port": port, "fingerprint": fp, "token": body["token"], "name": name, "paired_at": int(time.time())}, config_path)
    out(f"Paired as '{name}'. Saved to {config_path}")
    return EXIT_OK


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(bridge: Bridge, meta: dict, dest: Path) -> Path:
    """One web-recorded file, or (meta["files"]) a bridge-recorded folder: every file verified, then renamed into place."""
    name = meta["name"]
    if not NAME_RE.match(name):
        raise PullError(f"bridge offered a bad file name: {name!r}", EXIT_AUTH)
    if meta.get("files"):
        staging = dest / ".partial" / name
        staging.mkdir(parents=True, exist_ok=True)
        for f in meta["files"]:
            if not FILE_RE.match(f.get("name", "")):
                raise PullError(f"{name}: bad file name inside the trip: {f.get('name')!r}", EXIT_AUTH)
            fetch_file(bridge, f"/v1/trips/{name}/files/{f['name']}", staging / f["name"], int(f["bytes"]), f["sha256"])
        final = dest / name
        if final.exists():
            raise PullError(f"{name}: already exists", EXIT_NOT_FOUND)
        staging.replace(final)
        return final
    partial_dir = dest / ".partial"
    partial_dir.mkdir(parents=True, exist_ok=True)
    partial = partial_dir / name
    fetch_file(bridge, f"/v1/trips/{name}", partial, int(meta["bytes"]), meta["sha256"])
    final = dest / name
    partial.replace(final)
    return final


def fetch_file(bridge: Bridge, path: str, partial: Path, size: int, sha256: str) -> None:
    """Download with resume into `partial`; verify size and hash, else delete it and fail."""
    if partial.exists() and partial.stat().st_size == size and sha256_file(partial) == sha256.lower():
        return
    have = partial.stat().st_size if partial.exists() else 0
    headers = {"Range": f"bytes={have}-"} if have else {}
    res, conn = bridge.request("GET", path, headers=headers, stream=True)
    try:
        if res.status == 416 or (have and res.status == 200):
            have = 0
            partial.unlink(missing_ok=True)
        if res.status not in (200, 206):
            raise PullError(f"{partial.name}: HTTP {res.status}", EXIT_NOT_FOUND)
        with partial.open("ab" if have and res.status == 206 else "wb") as f:
            for chunk in iter(lambda: res.read(1 << 16), b""):
                f.write(chunk)
    finally:
        conn.close()
    if partial.stat().st_size != size or sha256_file(partial) != sha256.lower():
        partial.unlink(missing_ok=True)
        raise PullError(f"{partial.name}: downloaded file does not match the announced size/hash", EXIT_NOT_FOUND)


def cmd_pull(args, config_path: Path, out=print) -> int:
    cfg = load_config(config_path)
    if not cfg:
        out(f"Not paired yet: run `python3 tools/pull_trips.py pair` while the phone shows a pairing code. ({config_path})")
        return EXIT_AUTH
    host, port = (args.host, args.port) if args.host else (None, None)
    if host is None:
        try:
            host, port = find_bridge(args)
        except PullError:
            host, port = cfg.get("host"), cfg.get("port", PORT)   # last known address, in case mDNS is blocked
            if not host:
                raise
    bridge = Bridge(host, port, pinned_fp=cfg["fingerprint"], token=cfg["token"])
    status, trips = bridge.request("GET", "/v1/trips?since=0")
    if status != 200 or not isinstance(trips, list):
        raise PullError(f"unexpected answer listing trips: HTTP {status}", EXIT_NOT_FOUND)
    dest = Path(args.dest)
    dest.mkdir(parents=True, exist_ok=True)
    new = [t for t in trips if NAME_RE.match(t.get("name", "")) and not (dest / t["name"]).exists()]
    already = [t for t in trips if (dest / t.get("name", "")).exists() and t.get("pulledAt") is None]
    for t in already:   # we have it (earlier run died before the ack): just acknowledge
        local = dest / t["name"]
        local_sha = sha256_file(local / "manifest.json") if local.is_dir() else sha256_file(local)
        if not args.dry_run and local_sha == t["sha256"].lower():
            bridge.request("POST", f"/v1/trips/{t['name']}/ack", {"sha256": t["sha256"]})
    if not new:
        out(f"Nothing new: {len(trips)} trip{'s' if len(trips) != 1 else ''} on the bridge, all already in {dest}")
        return EXIT_NOTHING
    if args.dry_run:
        for t in new:
            out(f"would fetch {t['name']} ({int(t['bytes']) // 1024} KB, {t.get('km')} km)")
        return EXIT_OK
    paths: list[Path] = []
    for t in sorted(new, key=lambda x: x.get("receivedAt", 0)):
        p = download(bridge, t, dest)
        bridge.request("POST", f"/v1/trips/{t['name']}/ack", {"sha256": t["sha256"]})
        paths.append(p)
    km = sum(float(t.get("km") or 0) for t in new)
    out(f"{len(paths)} new trip{'s' if len(paths) != 1 else ''}, {km:.0f} km")
    for p in paths:
        out(str(p))
    if args.report:
        files = [p for p in paths if p.is_file()]
        if files:
            subprocess.run([sys.executable, str(Path(__file__).with_name("trip_report.py")), *map(str, files)], check=False)
        for p in paths:
            if p.is_dir():
                subprocess.run([sys.executable, str(Path(__file__).with_name("ingest.py")), str(p)], check=False)
    return EXIT_OK


def main(argv: list[str] | None = None, config_path: Path = CONFIG) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", nargs="?", default="pull", choices=["pull", "pair"])
    ap.add_argument("--host"), ap.add_argument("--port", type=int, default=PORT)
    ap.add_argument("--wait", type=float, default=0, help="keep looking for a sync window for this many seconds")
    ap.add_argument("--dest", default="logs/trips"), ap.add_argument("--name", help="how the phone lists this computer")
    ap.add_argument("--report", action="store_true"), ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)
    try:
        return cmd_pair(args, config_path) if args.command == "pair" else cmd_pull(args, config_path)
    except PullError as e:
        print(f"error: {e}", file=sys.stderr)
        return e.code


if __name__ == "__main__":
    sys.exit(main())
