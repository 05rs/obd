"""ingest.py: binary IMU decode (mirrors ImuEncoder.kt byte for byte), clock fit, stream split, CSV output."""
import gzip, json, struct, importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location("ingest", Path(__file__).resolve().parents[1] / "tools" / "ingest.py")
ing = importlib.util.module_from_spec(spec); spec.loader.exec_module(ing)

ACC, GYRO, QUAT = 0.00980665, 0.000174533, 1 / 32767


def encode_block(samples):
    """Reference encoder with the layout documented in ImuEncoder.kt."""
    ns0 = samples[0][0]
    out = bytearray(ing.IMU_HEADER.pack(ing.IMU_MAGIC, 1, 1, len(samples), ns0, ACC, GYRO, QUAT, 0))
    for ns, a, g, q in samples:
        out += ing.IMU_SAMPLE.pack(ns - ns0, *[round(v / ACC) for v in a], *[round(v / GYRO) for v in g], *[round(v / QUAT) for v in q])
    return bytes(out)


def test_imu_roundtrip_and_truncation():
    samples = [(10_000_000_000 + i * 10_000_000, (0.1 * i, -9.81, 0.5), (0.01, -0.02, 0.5), (0, 0, 0.7071, 0.7071)) for i in range(5)]
    data = encode_block(samples[:3]) + encode_block(samples[3:])
    rows = ing.decode_imu(data)
    assert len(rows) == 5 and rows[0][0] == samples[0][0] and rows[4][0] == samples[4][0]
    assert abs(rows[1][1] - 0.1) < ACC and abs(rows[1][2] + 9.81) < ACC and abs(rows[1][6] - 0.5) < GYRO and abs(rows[1][10] - 0.7071) < 1e-4
    assert len(ing.decode_imu(data[:-10])) == 4, "a truncated last sample is dropped, the rest kept"
    try:
        ing.decode_imu(b"\x00" * 40); assert False
    except ValueError:
        pass


def test_clock_fit_and_web_mapping():
    # bridge clock runs 1e6 ns per ms of performance.now(); offset 5e9; keep the lowest-rtt pong per minute
    sync = [{"s": "sync", "ns": 60_000_000_000 * k + 1_000_000_000, "rx_ns": 0, "perf": 1000.0 + 60_000 * k, "rtt_ns": 4_000_000 if k != 1 else 40_000_000} for k in range(3)]
    sync.append({"s": "sync", "ns": 91_000_000_000, "rx_ns": 0, "perf": 1000.0 + 90_000, "rtt_ns": 2_000_000})   # lowest rtt in minute 1 wins
    a, b = ing.clock_fit(sync)
    assert abs(a - 1e6) < 10
    ns = ing.web_ns({"m": 500}, (a, b), 1000.0)
    expect = 1_000_000_000 + 2_000_000 + 500 * 1_000_000   # the fit passes through ns + rtt/2
    assert abs(ns - expect) < 20_000_000
    assert ing.clock_fit([]) is None and ing.web_ns({"m": 1}, None, 1.0) is None
    a1, b1 = ing.clock_fit(sync[:1]); assert a1 == 1e6


def test_ingest_folder_to_csv(tmp_path):
    folder = tmp_path / "trip-20261213-0905"; folder.mkdir()
    (folder / "manifest.json").write_text(json.dumps({"schema": 3, "id": folder.name, "web_perf_at_begin": 1000.0, "quality": 93}))
    rows = [{"s": "utc", "ns": 1, "wall_ms": 5}, {"s": "sync", "ns": 1_000_000_000, "rx_ns": 1_004_000_000, "perf": 1000.0, "rtt_ns": 4_000_000},
            {"s": "elm", "ns": 2, "rx_ns": 3, "cmd": "010C", "resp": "41 0C 1A F8", "err": None}, {"s": "web", "ns": 4, "k": "v", "t": 9, "m": 100, "v": {"RPM": 800}},
            {"s": "fix", "ns": 5, "lat": 28.5, "lon": 77.1}, {"s": "device", "ns": 6, "bat": 80}]
    with gzip.open(folder / "seg-0001.jsonl.gz", "wt") as f:
        f.write("\n".join(json.dumps(r) for r in rows) + "\nnot json\n")
    with gzip.open(folder / "seg-0001.imu.bin.gz", "wb") as f:
        f.write(encode_block([(100, (0, 0, 9.81), (0, 0, 0), (0, 0, 0, 1)), (110, (1, 0, 9.81), (0, 0, 0), (0, 0, 0, 1))]))
    out = tmp_path / "out"
    s = ing.ingest(folder, out, want_csv=True, log=lambda *_: None)
    assert s["imu_samples"] == 2 and s["streams"]["web_v"] == 1 and s["streams"]["bad"] == 1 and s["quality"] == 93
    web = list((out / "web_v.csv").read_text().splitlines())
    assert "ns_est" in web[0] and '"{""RPM"": 800}"' in web[1]
    assert (out / "imu.csv").read_text().splitlines()[0] == ",".join(ing.IMU_COLUMNS)
    assert ing.main([str(folder), "--out", str(out), "--csv"]) == 0 and ing.main([str(tmp_path)]) == 2
