from obd_live.pids import format_row, magnitude


class _Q:
    def __init__(self, m):
        self.magnitude = m


def test_magnitude_unwraps_pint_quantity():
    assert magnitude(_Q(812.5)) == 812.5


def test_magnitude_passes_plain_numbers_and_none():
    assert magnitude(42) == 42
    assert magnitude(None) is None


def test_format_row_rounds_and_keeps_none():
    row = format_row({"RPM": _Q(812.456), "SPEED": None}, ts="2026-12-13T10:00:00")
    assert row == {"ts": "2026-12-13T10:00:00", "RPM": 812.46, "SPEED": None}


def test_format_row_does_not_mutate_input():
    snap = {"RPM": _Q(1.0)}
    format_row(snap, ts="t")
    assert list(snap) == ["RPM"] and isinstance(snap["RPM"], _Q)
