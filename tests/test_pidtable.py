from obd_live.pidtable import PID_SPECS, decode_payload, spec_for


def test_table_has_core_pids_with_units():
    rpm = spec_for("0C")
    assert rpm.name == "RPM" and rpm.unit == "rpm" and rpm.nbytes == 2
    assert spec_for("5C").name == "OIL_TEMP"
    assert len(PID_SPECS) >= 30


def test_decode_payload_single_pid():
    assert decode_payload("41 0C 1A F8", ["0C"]) == {"0C": 1726.0}


def test_decode_payload_multi_pid_in_one_reply():
    out = decode_payload("41 0C 1A F8 0D 3C 05 7B", ["0C", "0D", "05"])
    assert out == {"0C": 1726.0, "0D": 60.0, "05": 83.0}


def test_decode_payload_skips_missing_and_errors():
    assert decode_payload("NO DATA", ["0C"]) == {}
    assert decode_payload("41 0D 3C", ["0C", "0D"]) == {"0D": 60.0}


def test_fuel_trim_signed_percent():
    assert decode_payload("41 06 80", ["06"]) == {"06": 0.0}
    assert decode_payload("41 06 FF", ["06"])["06"] > 99
