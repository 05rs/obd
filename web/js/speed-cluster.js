// Left panel: big speed, gear box, segmented rpm bar with redline, and four compact tiles.
import { Tile } from "./tiles.js";
import { CLUSTER_TILES } from "./tile-map.js";
import { fmtInt, signed } from "./format.js";

const SEGMENT_RPM = 1000;

/** Segment markup for a redline setting: one box per 1000 rpm, red hatched inside the redline zone. */
export function segmentsMarkup(settings) {
  const top = Math.ceil(settings.redline / SEGMENT_RPM) * SEGMENT_RPM, n = top / SEGMENT_RPM;
  return Array.from({ length: n }, (_, i) => `<i class="seg${(i + 1) * SEGMENT_RPM > settings.redline - 500 ? " red" : ""}"><b></b></i>`).join("");
}
export function fillSegments(segs, rpm) {
  segs.forEach((b, i) => { b.style.width = `${(rpm == null ? 0 : Math.max(0, Math.min(1, (rpm - i * SEGMENT_RPM) / SEGMENT_RPM))) * 100}%`; });
}

export class SpeedCluster {
  constructor(settings) {
    const top = Math.ceil(settings.redline / SEGMENT_RPM) * SEGMENT_RPM, n = top / SEGMENT_RPM;
    this.top = top;
    this.el = document.createElement("div");
    this.el.className = "speed-cluster";
    const segs = segmentsMarkup(settings);
    const labels = Array.from({ length: n + 1 }, (_, i) => `<span>${i}</span>`).join("");
    this.el.innerHTML = `
      <div class="speed-top">
        <div class="speed"><b class="speed-num">–</b><small>km/h</small></div>
        <div class="gear"><div class="gear-box">–</div><div class="gear-label">Gear<i class="dx">◇</i></div></div>
      </div>
      <div class="rpm-row"><span>Engine speed</span><span class="rpm-val"><b>–</b> rpm</span></div>
      <div class="segments">${segs}</div>
      <div class="seg-labels">${labels}</div>
      <div class="cluster-tiles"></div>`;
    this.speedNum = this.el.querySelector(".speed-num");
    this.gearBox = this.el.querySelector(".gear-box");
    this.rpmVal = this.el.querySelector(".rpm-val b");
    this.segs = [...this.el.querySelectorAll(".seg b")];
    this.tiles = Object.fromEntries(CLUSTER_TILES.map((t) => [t.key, new Tile(t, settings)]));
    this.el.querySelector(".cluster-tiles").append(...Object.values(this.tiles).map((t) => t.el));
  }

  update({ speed, gear, rpm, throttle, pedal, accelG, best100s, rpmStatus }) {
    this.speedNum.textContent = speed == null ? "–" : String(Math.round(speed));
    this.gearBox.textContent = gear == null ? "–" : String(gear);
    this.rpmVal.textContent = fmtInt(rpm);
    fillSegments(this.segs, rpm);
    if (rpmStatus && rpmStatus !== "ok") this.el.dataset.rpm = rpmStatus; else delete this.el.dataset.rpm;
    this.tiles.THROTTLE.update({ value: throttle });
    this.tiles.PEDAL.update({ value: pedal });
    this.tiles.ACCEL.update({ value: accelG, text: accelG == null ? "–" : signed(accelG, 2) });
    this.tiles.BEST100.update({ value: best100s, sub: "this trip" });
  }
}
