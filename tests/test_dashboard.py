from fastapi.testclient import TestClient

from obd_live.dashboard.poller import Poller, plan_cycle
from obd_live.dashboard.server import create_app


class FakeLink:
    ident = "ELM327 v2.1 (fake)"
    protocol = "AUTO"

    def __init__(self):
        self.replies = {
            "0100": "41 00 00 18 00 00",  # bits for 0C, 0D
            "010C0D": "41 0C 1A F8 0D 3C",
            "010C": "41 0C 1A F8",
            "010D": "41 0D 3C",
            "ATRV": "12.4V",
            "03": "43 01 33 00 00 00 00",
            "0902": "49 02 01 57 56 57 5A 5A 5A 31 4A 5A 58 57 30 30 30 30 30 31",
        }
        self.sent = []

    def send(self, cmd):
        self.sent.append(cmd)
        return self.replies.get(cmd, "NO DATA")


def test_plan_cycle_fast_every_cycle_slow_round_robin():
    fast, slow = ["0C", "0D"], ["05", "2F", "46"]
    assert plan_cycle(fast, slow, cycle=0, slow_per_cycle=2) == ["0C", "0D", "05", "2F"]
    assert plan_cycle(fast, slow, cycle=1, slow_per_cycle=2) == ["0C", "0D", "46", "05"]


def test_poller_snapshot_uses_batching_when_supported():
    p = Poller(FakeLink())
    p.start_sync()
    snap = p.poll_once()
    assert snap["values"]["RPM"] == 1726.0 and snap["values"]["SPEED"] == 60.0
    assert snap["values"]["ELM_VOLTAGE"] == 12.4
    assert p.batching is True


def test_app_meta_and_dtcs():
    link = FakeLink()
    app = create_app(link, start_background=False)
    client = TestClient(app)
    meta = client.get("/api/meta").json()
    assert {"RPM", "SPEED"} <= {s["name"] for s in meta["sensors"]}
    assert meta["vin"] == "WVWZZZ1JZXW000001"
    assert client.post("/api/dtcs").json() == {"dtcs": ["P0133"]}
    assert client.get("/").status_code == 200


class FlakyBatchLink(FakeLink):
    """Answers 1- and 2-PID requests, times out (empty reply) on anything bigger."""

    def __init__(self):
        super().__init__()
        self.replies.update({
            "0100": "41 00 18 18 00 00",  # 04, 05, 0C, 0D
            "0104": "41 04 40", "0105": "41 05 7B",
            "01040C": "41 04 40 0C 1A F8", "010D": "41 0D 3C", "0105": "41 05 7B",
        })

    def send(self, cmd):
        self.sent.append(cmd)
        if cmd in self.replies or not cmd.startswith("01"):
            return self.replies.get(cmd, "NO DATA")
        pids = [cmd[i : i + 2] for i in range(2, len(cmd), 2)]
        if len(pids) > 2:
            return ""  # the clone goes silent on bigger batches
        parts = [self.replies.get("01" + p, "NO DATA")[3:] for p in pids]
        return "41 " + " ".join(x for x in parts if "DATA" not in x) if any("DATA" not in x for x in parts) else "NO DATA"


def test_poller_shrinks_batch_until_requests_succeed():
    link = FlakyBatchLink()
    p = Poller(link)
    p.start_sync()
    assert p.batch_size == 2  # startup ladder 6 -> 3 -> 2; the adapter answered 2
    snap = p.poll_once()
    assert snap["values"]["RPM"] == 1726.0 and snap["values"]["SPEED"] == 60.0
    p.poll_once(); p.poll_once()
    assert p.batch_size == 2
    assert all(len(c) <= 6 for c in link.sent[-6:])  # never more than 2 PIDs per request again


def test_raw_endpoint_sends_command():
    link = FakeLink()
    client = TestClient(create_app(link, start_background=False))
    r = client.post("/api/raw", json={"cmd": "ATRV"}).json()
    assert r == {"cmd": "ATRV", "reply": "12.4V"}
    assert client.post("/api/raw", json={"cmd": "bad cmd;"}).status_code == 422
