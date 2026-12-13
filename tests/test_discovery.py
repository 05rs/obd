from obd_live.discovery import discover_supported, parse_bitmask


def test_parse_bitmask_0100():
    # BE 3E B8 13 is what the real car answered to 0100
    pids = parse_bitmask("00", "41 00 BE 3E B8 13")
    assert pids == frozenset({"01", "03", "04", "05", "06", "07", "0B", "0C", "0D", "0E", "0F",
                              "11", "13", "14", "15", "1C", "1F", "20"})
    assert "10" not in pids  # this car has no MAF


def test_parse_bitmask_returns_empty_on_error():
    assert parse_bitmask("00", "NO DATA") == frozenset()


def test_discover_follows_next_block_bit():
    replies = {"0100": "41 00 BE 3E B8 13", "0120": "41 20 80 00 00 01", "0140": "41 40 40 00 00 00"}
    pids = discover_supported(lambda c: replies.get(c, "NO DATA"))
    assert "21" in pids and "42" in pids
    assert {"00", "20", "40", "60"}.isdisjoint(pids)  # block markers are not sensors
