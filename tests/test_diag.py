from obd_live.diag import parse_dtcs, parse_mil_status, parse_vin


def test_parse_dtcs_multiple_and_padding():
    assert parse_dtcs("43 01 33 C1 23 00 00") == ["P0133", "U0123"]


def test_parse_dtcs_none():
    assert parse_dtcs("43 00") == []
    assert parse_dtcs("NO DATA") == []


def test_parse_mil_status():
    mil, count = parse_mil_status("41 01 83 07 65 04")
    assert mil is True and count == 3
    mil, count = parse_mil_status("41 01 00 07 65 04")
    assert mil is False and count == 0


def test_parse_vin_from_can_multiline():
    reply = "014 0: 49 02 01 57 56 57 1: 5A 5A 5A 31 4A 5A 58 2: 57 30 30 30 30 30 31"
    assert parse_vin(reply) == "WVWZZZ1JZXW000001"


def test_parse_vin_none_on_error():
    assert parse_vin("NO DATA") is None
