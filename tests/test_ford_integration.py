"""Drive the real ElmLink + Poller against the Ford fake on a pty (no hardware)."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
from fake_elm import start  # noqa: E402

from obd_live.dashboard.poller import Poller
from obd_live.elm import ElmLink

SHORT_TIMEOUT = 0.4


@pytest.fixture
def ford():
    path, fake, stop = start(max_batch=2)
    link = ElmLink(path, timeout=SHORT_TIMEOUT)
    link.initialise()
    yield link, fake
    link.close()
    stop.set()


def test_init_discovers_ford_pid_set_and_vin(ford):
    link, fake = ford
    assert link.ident == "ELM327 v2.1" and link.protocol == "A6"
    p = Poller(link)
    p.start_sync()
    assert p.vin == "MAJ0FAKEVIN000001"
    assert {"0C", "0D", "04", "11", "2F", "4C"} <= set(p.supported)
    assert "10" not in p.supported


def test_poller_converges_on_batch_size_the_clone_answers(ford):
    link, fake = ford
    p = Poller(link)
    p.start_sync()
    assert p.batch_size == 2  # probed 6 -> 3 -> 2 at startup, never larger again
    n_before = len(fake.log)
    snap = p.poll_once()
    assert snap["values"]["RPM"] > 700 and snap["values"]["SPEED"] == 0.0
    assert snap["values"]["ENGINE_LOAD"] is not None and snap["values"]["THROTTLE_POS"] is not None
    assert snap["mil"] is False and snap["dtc_count"] == 0
    sent_after = fake.log[n_before:]
    assert all(len(c) <= 2 + 2 * 2 for c in sent_after if c.startswith("01"))  # max 2 PIDs per request


def test_cycle_is_fast_once_settled(ford):
    import time

    link, _ = ford
    p = Poller(link)
    p.start_sync()
    t0 = time.monotonic()
    p.poll_once()
    assert time.monotonic() - t0 < SHORT_TIMEOUT  # no timeouts inside a steady-state cycle
