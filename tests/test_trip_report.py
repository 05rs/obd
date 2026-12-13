import gzip, json, importlib.util, sys
from pathlib import Path

spec = importlib.util.spec_from_file_location("trip_report", Path(__file__).resolve().parents[1] / "tools" / "trip_report.py")
trip_report = importlib.util.module_from_spec(spec); spec.loader.exec_module(trip_report)

ROWS = [
    {"k": "hdr", "t": 1, "m": 0, "schema": 2, "app": "0.10.0", "vin": "V", "adapter": "ELM", "protocol": "A6", "batch": 2, "pids": ["0C"], "settings": {"fuelCal": 1.1, "volumetricEff": 0.8, "displacementL": 1.2, "tankL": 42}},
    {"k": "v", "t": 2, "m": 1000, "v": {"ENGINE_LOAD": 100, "ACCELERATOR_POS_D": 12, "SPEED": 40, "RPM": 2000}},
    {"k": "v", "t": 3, "m": 2000, "v": {"ENGINE_LOAD": 100}},
    {"k": "v", "t": 4, "m": 3000, "v": {"ENGINE_LOAD": 40}},
    {"k": "d", "t": 2, "m": 1000, "gear": 3}, {"k": "d", "t": 3, "m": 2000, "gear": None}, {"k": "d", "t": 4, "m": 3000, "gear": None},
    {"k": "e", "t": 5, "m": 2500, "e": "alert", "kind": "camera", "distM": 450, "title": "Speed camera in 450 m", "spoken": "ducked"},
    {"k": "e", "t": 5, "m": 2600, "e": "footer", "level": "warn", "title": "Low idle vacuum"},
    {"k": "e", "t": 5, "m": 2700, "e": "gap", "ms": 4000, "vis": "hidden"},
    {"k": "fill", "t": 6, "m": 4000, "litres": 30.5, "rupees": 2900, "odoKm": 45000, "full": True},
    {"k": "lbl", "ref": 2500, "v": "false"},
    {"k": "end", "t": 7, "m": 5000, "reason": "disconnect", "km": 1.2, "L": 0.1, "kmpl": 12, "maxSpeed": 40},
]


def test_analyse_counts_anomalies_and_labels(tmp_path):
    rep = trip_report.analyse(ROWS)
    assert rep["anomalies"]["load_saturated_s"] == 2
    assert rep["anomalies"]["gear_unknown_moving_s"] == 2
    assert rep["anomalies"]["gaps"] == 1 and rep["anomalies"]["vacuum_warnings"] == 1
    assert rep["alerts"] == [{"m": 2500, "title": "Speed camera in 450 m", "kind": "camera", "label": "false"}]
    assert rep["km"] == 1.2 and rep["duration_ms"] == 5000 and rep["fills"][0]["litres"] == 30.5
    text = trip_report.render(Path("trip-x.jsonl.gz"), rep)
    assert "FALSE ALARM" in text and "load ≥99 % at light pedal 2 s" in text and "30.5 L ₹2900 @ 45000 km full" in text


def test_reads_gzip_and_plain(tmp_path):
    plain = tmp_path / "a.jsonl"; plain.write_text("\n".join(json.dumps(r) for r in ROWS) + "\n")
    gz = tmp_path / "b.jsonl.gz"
    with gzip.open(gz, "wt") as f:
        f.write("\n".join(json.dumps(r) for r in ROWS) + "\nnot json\n")
    assert len(trip_report.read_rows(plain)) == len(ROWS)
    rows = trip_report.read_rows(gz)
    assert rows[-1]["k"] == "bad" and trip_report.analyse(rows)["anomalies"]["bad_lines"] == 1
    assert trip_report.main([str(plain), "--json"]) == 0
    assert trip_report.main([]) == 2
