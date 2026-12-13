import csv

from obd_live.stream import CsvLogger, pick_supported, render_line


class _Cmd:
    def __init__(self, name):
        self.name = name


def test_pick_supported_filters_by_connection_support():
    wanted = [_Cmd("RPM"), _Cmd("FUEL_LEVEL")]
    supported = {_Cmd("RPM").name}
    chosen, dropped = pick_supported(wanted, lambda c: c.name in supported)
    assert [c.name for c in chosen] == ["RPM"]
    assert [c.name for c in dropped] == ["FUEL_LEVEL"]


def test_render_line_shows_dash_for_none():
    line = render_line({"ts": "t", "RPM": 800.0, "SPEED": None})
    assert "RPM=800.0" in line and "SPEED=-" in line


def test_csv_logger_writes_header_once(tmp_path):
    path = tmp_path / "log.csv"
    with CsvLogger(path, ["ts", "RPM"]) as log:
        log.write({"ts": "a", "RPM": 1})
        log.write({"ts": "b", "RPM": None})
    rows = list(csv.reader(path.open()))
    assert rows == [["ts", "RPM"], ["a", "1"], ["b", ""]]


def test_open_without_drain_neuters_flush():
    from obd_live.stream import open_without_drain

    class _Port:
        flushed = False

        def flush(self):
            self.flushed = True

    port = open_without_drain(lambda url, **kw: _Port())("x")
    port.flush()
    assert port.flushed is False
