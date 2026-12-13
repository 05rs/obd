// Open-Meteo hourly precipitation → rain hazards ahead. No key; location of the sampled points is sent to Open-Meteo.
import { makeHazard } from "../hazards.js";

const MODERATE_MM_H = 2.5, HEAVY_MM_H = 7.6, HOUR_MS = 3_600_000;

export const openMeteoUrl = (lat, lon) =>
  `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=precipitation&forecast_days=1&timezone=auto`;

/** samples: [{distM, lat, lon, hourly: {time[], precipitation[]}}] → rows with distM for the ahead list. */
export function rainHazards(samples, nowMs, { lookaheadH = 3 } = {}) {
  const out = [];
  for (const s of samples) {
    const { time = [], precipitation = [] } = s.hourly ?? {};
    for (let i = 0; i < time.length; i++) {
      const start = Date.parse(time[i]);
      if (Number.isNaN(start) || start + HOUR_MS <= nowMs || start > nowMs + lookaheadH * HOUR_MS) continue;
      const mm = precipitation[i];
      if (mm == null || mm < MODERATE_MM_H) continue;
      const h = makeHazard({ id: `rain-${time[i]}`, kind: "rain", lat: s.lat, lon: s.lon, source: "open-meteo", confidence: 0.6,
        data: { intensity: mm >= HEAVY_MM_H ? "Heavy" : "Moderate", from: time[i].slice(11, 16), mmPerH: mm } });
      out.push(Object.freeze({ ...h, distM: s.distM }));
      break;
    }
  }
  return out;
}
