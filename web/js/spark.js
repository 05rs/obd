// Sparkline on a canvas: a series of [ts, value] plus optional marks [{ts, kind}].
const MARK_COLOR = { thermostat: "--warn", peak: "--crit", trough: "--good" };

export function drawSpark(canvas, series, marks = [], styleSource = canvas) {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== w * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!series || series.length < 2) return;
  const style = getComputedStyle(styleSource);
  const color = (name) => style.getPropertyValue(name).trim();
  const t0 = series[0][0], t1 = series[series.length - 1][0] || t0 + 1;
  let lo = Math.min(...series.map((p) => p[1])), hi = Math.max(...series.map((p) => p[1]));
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const x = (t) => ((t - t0) / Math.max(1, t1 - t0)) * (w - 4) + 2;
  const y = (v) => h - 3 - ((v - lo) / (hi - lo)) * (h - 6);
  ctx.beginPath();
  series.forEach((p, i) => (i ? ctx.lineTo(x(p[0]), y(p[1])) : ctx.moveTo(x(p[0]), y(p[1]))));
  ctx.strokeStyle = color("--accent"); ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.stroke();
  for (const m of marks) {
    if (m.ts < t0 || m.ts > t1) continue;
    const near = series.reduce((a, p) => (Math.abs(p[0] - m.ts) < Math.abs(a[0] - m.ts) ? p : a));
    ctx.beginPath(); ctx.arc(x(m.ts), y(near[1]), 3.5, 0, 2 * Math.PI);
    ctx.fillStyle = color(MARK_COLOR[m.kind] ?? "--text-2"); ctx.fill();
  }
  return { lo, hi };
}
