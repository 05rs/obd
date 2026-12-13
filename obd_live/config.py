"""Connection and logging defaults for the ELM327 Bluetooth adapter."""
from pathlib import Path

PORT = "/dev/cu.OBDII"
BAUD = 38400
# Bluetooth ELM327 clones are slow; python-obd's default 0.1s is far too short.
TIMEOUT_S = 4.0
PROBE_TIMEOUT_S = 3.0
SAMPLE_INTERVAL_S = 0.5
CSV_DIR = Path(__file__).resolve().parent.parent / "logs"
PROBE_COMMANDS = ("ATZ", "ATE0", "ATL0", "ATI", "ATRV", "ATSP0", "0100")
