// Speed-breaker evidence: DeviceMotion runs continuously, but only a short window around a vertical-acceleration
// peak is kept (1 s before, 1 s after), at most one window every 3 s. All three axes plus the gravity estimate are
// stored so the detector can be re-oriented later for any phone mount. The detector is pure; attach() is the glue.
export const MOTION_DEFAULTS = Object.freeze({ thresholdMs2: 3.0, preMs: 1000, postMs: 1000, minGapMs: 3000, gravityAlpha: 0.05, maxSamples: 400 });
const r2 = (x) => Math.round(x * 100) / 100;

export class MotionDetector {
  constructor(opts = {}) {
    this.o = { ...MOTION_DEFAULTS, ...opts };
    this.buf = []; this.g = null; this.capture = null; this.lastWindowT = -Infinity;
  }

  /** Feed one sample {t, ax, ay, az} (acceleration including gravity, m/s²). Returns a finished window or null. */
  push(s) {
    this.g = this.g == null ? { x: s.ax, y: s.ay, z: s.az } : lowPass(this.g, s, this.o.gravityAlpha);
    const vertical = verticalMs2(s, this.g);
    this.buf.push({ ...s, v: vertical });
    const keepFrom = (this.capture ? this.capture.t0 : s.t) - this.o.preMs;   // during a capture keep the second before the peak
    while (this.buf.length && this.buf[0].t < keepFrom) this.buf.shift();
    if (this.buf.length > this.o.maxSamples) this.buf.shift();
    if (this.capture) {
      if (Math.abs(vertical) > Math.abs(this.capture.peak)) this.capture.peak = vertical;
      if (s.t - this.capture.t0 >= this.o.postMs) { const w = this.finish(s.t); this.capture = null; return w; }
      return null;
    }
    if (Math.abs(vertical) >= this.o.thresholdMs2 && s.t - this.lastWindowT >= this.o.minGapMs) {
      this.capture = { t0: s.t, peak: vertical, g: { ...this.g } };
      this.lastWindowT = s.t;
    }
    return null;
  }

  finish(tEnd) {
    const c = this.capture, samples = this.buf.filter((x) => x.t >= c.t0 - this.o.preMs && x.t <= tEnd);
    const span = samples.length > 1 ? samples.at(-1).t - samples[0].t : 0;
    return { t0: c.t0, peak: r2(c.peak), hz: span > 0 ? Math.round(((samples.length - 1) / span) * 1000) : null,
      gx: r2(c.g.x), gy: r2(c.g.y), gz: r2(c.g.z), ax: samples.map((x) => r2(x.ax)), ay: samples.map((x) => r2(x.ay)), az: samples.map((x) => r2(x.az)) };
  }
}

const lowPass = (g, s, a) => ({ x: g.x + a * (s.ax - g.x), y: g.y + a * (s.ay - g.y), z: g.z + a * (s.az - g.z) });
/** Component of (a − g) along the gravity direction: positive = pushed up into the seat. */
export function verticalMs2(s, g) {
  const n = Math.hypot(g.x, g.y, g.z);
  if (!n) return 0;
  return ((s.ax - g.x) * g.x + (s.ay - g.y) * g.y + (s.az - g.z) * g.z) / n;
}

/** Listen to devicemotion and hand finished windows to `onWindow(win)`. Returns a stop function. */
export function attachMotion(onWindow, { win = globalThis, detector = new MotionDetector() } = {}) {
  if (!win?.addEventListener || typeof win.DeviceMotionEvent === "undefined") return null;
  const handler = (e) => {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null) return;
    const w = detector.push({ t: e.timeStamp ?? Date.now(), ax: a.x, ay: a.y, az: a.z });
    if (w) onWindow(w);
  };
  win.addEventListener("devicemotion", handler);
  return () => win.removeEventListener("devicemotion", handler);
}
