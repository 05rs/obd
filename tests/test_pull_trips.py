"""pull_trips.py against a local fake bridge: TLS with a self-signed cert, bearer token, list/file/ack/pair endpoints."""
import gzip, hashlib, http.server, json, ssl, subprocess, threading, importlib.util
from pathlib import Path
from types import SimpleNamespace

import pytest

spec = importlib.util.spec_from_file_location("pull_trips", Path(__file__).resolve().parents[1] / "tools" / "pull_trips.py")
pt = importlib.util.module_from_spec(spec); spec.loader.exec_module(pt)

TOKEN = "ab" * 32
CODE = "123456"


def make_cert(tmp: Path, cn: str = "OBD Bridge") -> Path:
    pem = tmp / f"{cn.replace(' ', '')}.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", str(pem), "-out", str(pem), "-days", "2",
                    "-subj", f"/CN={cn}"], check=True, capture_output=True)
    return pem


class FakeBridge:
    def __init__(self, tmp: Path, trips: list[tuple[str, bytes]], cert: Path | None = None):
        self.files = {n: b for n, b in trips}
        self.index = [{"name": n, "bytes": len(b), "sha256": hashlib.sha256(b).hexdigest(), "start": 1, "end": 2, "km": 12.5, "receivedAt": i, "pulledAt": None} for i, (n, b) in enumerate(trips)]
        self.acks, self.pairs, self.pairing_open = [], [], True
        bridge = self
        cert = cert or make_cert(tmp)

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def _json(self, status, obj):
                data = json.dumps(obj).encode(); self.send_response(status); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
            def _auth(self):
                if self.headers.get("Authorization") != f"Bearer {TOKEN}":
                    self._json(401, {"error": "unauthorized"}); return False
                return True
            def do_GET(self):
                if not self._auth(): return
                if self.path.startswith("/v1/trips?"): return self._json(200, bridge.index)
                name = self.path.rsplit("/", 1)[-1]
                if "/files/" in self.path:
                    folder = self.path.split("/")[3]
                    name = f"{folder}/{name}"
                body = bridge.files.get(name)
                if body is None: return self._json(404, {"error": "no"})
                start = 0
                rng = self.headers.get("Range")
                if rng: start = int(rng.split("=")[1].split("-")[0])
                data = body[start:]
                self.send_response(206 if rng else 200); self.send_header("Content-Type", "application/gzip"); self.send_header("Content-Length", str(len(data)))
                if rng: self.send_header("Content-Range", f"bytes {start}-{len(body)-1}/{len(body)}")
                self.end_headers(); self.wfile.write(data)
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0)) or 0) or b"{}")
                if self.path == "/v1/pair":
                    bridge.pairs.append(body)
                    if bridge.pairing_open and body.get("code") == CODE: return self._json(200, {"token": TOKEN})
                    return self._json(403, {"error": "wrong or expired code"})
                if not self._auth(): return
                name = self.path.split("/")[3]
                bridge.acks.append((name, body.get("sha256")))
                for t in bridge.index:
                    if t["name"] == name: t["pulledAt"] = 99
                return self._json(200, {"ok": True})

        self.httpd = http.server.HTTPServer(("127.0.0.1", 0), H)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain(str(cert))
        self.httpd.socket = ctx.wrap_socket(self.httpd.socket, server_side=True)
        self.port = self.httpd.server_address[1]
        self.fp = pt.fingerprint(_der(cert))
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def add_folder(self, name: str, files: dict[str, bytes]):
        for fn, b in files.items():
            self.files[f"{name}/{fn}"] = b
        self.index.append({"name": name, "bytes": sum(len(b) for b in files.values()), "sha256": hashlib.sha256(files["manifest.json"]).hexdigest(), "start": 1, "end": 2, "km": None,
                           "receivedAt": 50, "pulledAt": None, "files": [{"name": fn, "bytes": len(b), "sha256": hashlib.sha256(b).hexdigest()} for fn, b in files.items()]})

    def close(self): self.httpd.shutdown()


def _der(pem_path: Path) -> bytes:
    import base64
    text = pem_path.read_text()
    body = text[text.index("-----BEGIN CERTIFICATE-----") + len("-----BEGIN CERTIFICATE-----"):text.index("-----END CERTIFICATE-----")]
    return base64.b64decode("".join(body.split()))


def args(**kw):
    base = dict(host=None, port=pt.PORT, wait=0, dest="logs/trips", name="mac-test", report=False, dry_run=False, command="pull")
    base.update(kw)
    return SimpleNamespace(**base)


@pytest.fixture
def bridge(tmp_path):
    trips = [(f"trip-20261213-090{i}.jsonl.gz", gzip.compress(f'{{"k":"hdr","i":{i}}}\n'.encode() * 50)) for i in range(2)]
    b = FakeBridge(tmp_path, trips)
    yield b
    b.close()


def test_pair_then_pull_then_nothing_new(tmp_path, bridge, capsys):
    cfg = tmp_path / "pairing.json"
    answers = iter(["y", CODE])
    rc = pt.cmd_pair(args(host="127.0.0.1", port=bridge.port), cfg, ask=lambda _: next(answers))
    assert rc == 0 and json.loads(cfg.read_text())["token"] == TOKEN and (cfg.stat().st_mode & 0o777) == 0o600
    assert bridge.pairs == [{"code": CODE, "name": "mac-test"}]
    dest = tmp_path / "logs" / "trips"
    rc = pt.cmd_pull(args(host="127.0.0.1", port=bridge.port, dest=str(dest)), cfg)
    assert rc == 0
    assert sorted(p.name for p in dest.iterdir() if p.is_file()) == ["trip-20261213-0900.jsonl.gz", "trip-20261213-0901.jsonl.gz"]
    assert [a[0] for a in bridge.acks] == ["trip-20261213-0900.jsonl.gz", "trip-20261213-0901.jsonl.gz"]
    assert not list((dest / ".partial").iterdir())
    assert pt.cmd_pull(args(host="127.0.0.1", port=bridge.port, dest=str(dest)), cfg) == pt.EXIT_NOTHING
    out = capsys.readouterr().out
    assert "2 new trips, 25 km" in out and "Nothing new" in out


def test_wrong_token_swapped_cert_and_bad_code(tmp_path, bridge):
    cfg = tmp_path / "pairing.json"
    pt.save_config({"host": "127.0.0.1", "port": bridge.port, "fingerprint": bridge.fp, "token": "bad"}, cfg)
    with pytest.raises(pt.PullError) as e:
        pt.cmd_pull(args(host="127.0.0.1", port=bridge.port, dest=str(tmp_path / "d")), cfg)
    assert e.value.code == pt.EXIT_AUTH
    pt.save_config({"host": "127.0.0.1", "port": bridge.port, "fingerprint": "00" * 32, "token": TOKEN}, cfg)
    with pytest.raises(pt.PullError) as e:
        pt.cmd_pull(args(host="127.0.0.1", port=bridge.port, dest=str(tmp_path / "d")), cfg)
    assert e.value.code == pt.EXIT_AUTH and "pinned" in str(e.value)
    answers = iter(["y", "000000"])
    assert pt.cmd_pair(args(host="127.0.0.1", port=bridge.port), cfg, ask=lambda _: next(answers), out=lambda *_: None) == pt.EXIT_AUTH
    assert pt.cmd_pair(args(host="127.0.0.1", port=bridge.port), cfg, ask=lambda _: "n", out=lambda *_: None) == pt.EXIT_AUTH


def test_resume_partial_download_and_not_found(tmp_path, bridge):
    cfg = tmp_path / "pairing.json"
    pt.save_config({"host": "127.0.0.1", "port": bridge.port, "fingerprint": bridge.fp, "token": TOKEN}, cfg)
    dest = tmp_path / "logs"
    (dest / ".partial").mkdir(parents=True)
    name = "trip-20261213-0900.jsonl.gz"
    (dest / ".partial" / name).write_bytes(bridge.files[name][:40])
    assert pt.cmd_pull(args(host="127.0.0.1", port=bridge.port, dest=str(dest), dry_run=True), cfg) == 0
    assert pt.cmd_pull(args(host="127.0.0.1", port=bridge.port, dest=str(dest)), cfg) == 0
    assert (dest / name).read_bytes() == bridge.files[name]
    with pytest.raises(pt.PullError) as e:
        pt.cmd_pull(args(host="127.0.0.1", port=1, dest=str(dest)), cfg)
    assert e.value.code == pt.EXIT_NOT_FOUND
    assert pt.main(["--host", "127.0.0.1", "--port", "1"], config_path=cfg) == pt.EXIT_NOT_FOUND
    assert pt.main(["--host", "127.0.0.1"], config_path=tmp_path / "missing.json") == pt.EXIT_AUTH


def test_folder_trip_is_fetched_file_by_file_and_acked_with_the_manifest_hash(tmp_path, bridge):
    cfg = tmp_path / "pairing.json"
    pt.save_config({"host": "127.0.0.1", "port": bridge.port, "fingerprint": bridge.fp, "token": TOKEN}, cfg)
    files = {"manifest.json": b'{"schema":3}', "seg-0001.jsonl.gz": gzip.compress(b'{"s":"utc","ns":1}\n'), "seg-0001.imu.bin.gz": gzip.compress(b"\x00" * 10), "end.json": b"{}"}
    bridge.add_folder("trip-20261213-1000", files)
    dest = tmp_path / "logs"
    assert pt.cmd_pull(args(host="127.0.0.1", port=bridge.port, dest=str(dest)), cfg) == 0
    folder = dest / "trip-20261213-1000"
    assert sorted(p.name for p in folder.iterdir()) == sorted(files) and (folder / "manifest.json").read_bytes() == files["manifest.json"]
    assert ("trip-20261213-1000", hashlib.sha256(files["manifest.json"]).hexdigest()) in bridge.acks
    assert not (dest / ".partial" / "trip-20261213-1000").exists()
    assert pt.cmd_pull(args(host="127.0.0.1", port=bridge.port, dest=str(dest)), cfg) == pt.EXIT_NOTHING
