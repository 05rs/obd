"""FastAPI app: static dashboard + SSE stream of ECU snapshots."""
from __future__ import annotations

import asyncio
import json
import threading
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from obd_live import config
from obd_live.dashboard.poller import Link, Poller
from obd_live.pidtable import SPEC_BY_PID

STATIC = Path(__file__).parent / "static"


class RawCommand(BaseModel):
    cmd: str = Field(pattern=r"^[A-Za-z0-9 ]{1,20}$")


def create_app(link: Link, start_background: bool = True) -> FastAPI:
    poller = Poller(link)
    poller.start_sync()
    app = FastAPI(title="obd-live dashboard")
    if start_background:
        threading.Thread(target=poller.run_forever, daemon=True, name="obd-poller").start()

    @app.get("/")
    def index() -> FileResponse:
        return FileResponse(STATIC / "index.html")

    @app.get("/api/meta")
    def meta() -> dict:
        sensors = [
            {"pid": p, "name": s.name, "label": s.label, "unit": s.unit, "lo": s.lo, "hi": s.hi, "fast": s.fast}
            for p in poller.supported
            for s in [SPEC_BY_PID[p]]
        ]
        sensors.append({"pid": "RV", "name": "ELM_VOLTAGE", "label": "Battery voltage", "unit": "V", "lo": 8, "hi": 16, "fast": True})
        return {"adapter": link.ident, "protocol": link.protocol, "vin": poller.vin,
                "batching": poller.batching, "batch_size": poller.batch_size, "sensors": sensors}

    @app.get("/api/snapshot")
    def snapshot() -> dict:
        return poller.snapshot()

    @app.get("/api/history")
    def history() -> dict:
        return poller.history_copy()

    @app.post("/api/dtcs")
    def dtcs() -> dict:
        return {"dtcs": poller.read_dtcs()}

    @app.get("/api/debug")
    def debug() -> dict:
        return {"batch_size": poller.batch_size, "supported": poller.supported, "raw_log": poller.raw_log_copy()}

    @app.post("/api/raw")
    def raw(body: RawCommand) -> dict:
        """Diagnostics: send one AT/OBD command through the shared link."""
        return {"cmd": body.cmd, "reply": link.send(body.cmd.replace(" ", ""))}

    @app.post("/api/dtcs/clear")
    def clear() -> dict:
        return {"cleared": poller.clear_dtcs()}

    @app.get("/events")
    async def events() -> StreamingResponse:
        async def gen():
            last_ts = None
            while True:
                snap = poller.snapshot()
                if snap and snap.get("ts") != last_ts:
                    last_ts = snap["ts"]
                    yield f"data: {json.dumps(snap)}\n\n"
                await asyncio.sleep(0.2)

        return StreamingResponse(gen(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    app.state.poller = poller
    return app


def run_dashboard(portstr: str = config.PORT, host: str = "127.0.0.1", http_port: int = 8000) -> int:
    import sys

    import uvicorn

    from obd_live.elm import ElmLink

    try:
        link = ElmLink(portstr)
        link.initialise()
    except Exception as exc:  # noqa: BLE001 - surface any open/init failure to the user
        print(f"Could not initialise adapter on {portstr}: {exc}", file=sys.stderr)
        return 1
    print(f"Adapter: {link.ident} | protocol {link.protocol}")
    app = create_app(link)
    print(f"Supported PIDs: {len(app.state.poller.supported)} | batch size: {app.state.poller.batch_size} | VIN: {app.state.poller.vin}")
    print(f"Dashboard: http://{host}:{http_port}")
    try:
        uvicorn.run(app, host=host, port=http_port, log_level="warning")
    finally:
        app.state.poller.stop()
        link.close()
    return 0
