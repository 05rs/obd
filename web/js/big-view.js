// "Big" view for driving: huge speed, rpm bar, gear, and six large tiles. Same data as the dash, a third of the density.
import { Tile } from "./tiles.js";
import { COLUMNS } from "./tile-map.js";
import { TILE_UPDATERS } from "./tile-updaters.js";
import { segmentsMarkup, fillSegments } from "./speed-cluster.js";
import { fmtInt } from "./format.js";

export const BIG_KEYS = Object.freeze(["COOLANT", "BATTERY", "ECONOMY", "RANGE", "TANK", "INTAKE"]);

export class BigView {
  constructor(root, settings) {
    this.root = root; this.settings = settings;
    root.innerHTML = `
      <section class="card big-left">
        <div class="speed-top"><div class="speed"><b class="speed-num">–</b><small>km/h</small></div>
          <div class="gear"><div class="gear-box" id="big-gear">–</div><div class="gear-label">Gear<i class="dx">◇</i></div></div></div>
        <div class="rpm-row"><span>Engine speed</span><span class="rpm-val"><b id="big-rpm">–</b> rpm</span></div>
        <div class="segments" id="big-segments">${segmentsMarkup(settings)}</div>
      </section>
      <section class="card big-tiles" id="big-tiles"></section>`;
    const specs = COLUMNS.flatMap((c) => c.slots.flat());
    this.tiles = Object.fromEntries(BIG_KEYS.map((k) => [k, new Tile({ ...specs.find((t) => t.key === k) }, settings)]));
    for (const t of Object.values(this.tiles)) t.el.classList.add("big");
    root.querySelector("#big-tiles").append(...Object.values(this.tiles).map((t) => t.el));
    this.speedNum = root.querySelector(".speed-num"); this.gear = root.querySelector("#big-gear"); this.rpm = root.querySelector("#big-rpm");
    this.segs = [...root.querySelectorAll("#big-segments .seg b")];
  }

  update(ctx, lit) {
    const v = ctx.v;
    this.speedNum.textContent = v.SPEED == null ? "–" : String(Math.round(v.SPEED));
    this.gear.textContent = ctx.gear == null ? "–" : String(ctx.gear);
    this.rpm.textContent = fmtInt(v.RPM);
    fillSegments(this.segs, v.RPM);
    for (const [k, t] of Object.entries(this.tiles)) { const u = TILE_UPDATERS[k]?.(ctx); if (u) t.update({ ...u, lit: lit[k] ?? true }); }
  }
}
