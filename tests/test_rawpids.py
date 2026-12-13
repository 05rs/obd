import pytest

from obd_live.rawpids import RAW_PIDS, decode, parse_voltage


def test_decode_rpm_from_standard_reply():
    assert decode("0C", "41 0C 1A F8") == 1726.0


def test_decode_handles_header_noise_and_no_spaces():
    assert decode("0D", "7E8 03 41 0D 3C") == 60.0
    assert decode("0D", "410D3C") == 60.0


def test_decode_coolant_offset():
    assert decode("05", "41 05 7B") == 83.0


@pytest.mark.parametrize("reply", ["NO DATA", "SEARCHING...", "UNABLE TO CONNECT", "", "41 0C"])
def test_decode_returns_none_for_errors_and_short_replies(reply):
    assert decode("0C", reply) is None


def test_parse_voltage():
    assert parse_voltage("12.4V") == 12.4
    assert parse_voltage("?") is None


def test_raw_pid_table_matches_watch_names():
    assert [p.name for p in RAW_PIDS][:3] == ["RPM", "SPEED", "COOLANT_TEMP"]


def test_poll_once_builds_row_from_sender():
    from obd_live.raw_stream import poll_once

    replies = {"010C": "41 0C 1A F8", "010D": "41 0D 3C", "ATRV": "12.4V"}
    row = poll_once(lambda c: replies.get(c, "NO DATA"))
    assert row["RPM"] == 1726.0 and row["SPEED"] == 60.0 and row["ELM_VOLTAGE"] == 12.4
    assert row["MAF"] is None
