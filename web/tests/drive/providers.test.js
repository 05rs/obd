import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOverpass } from "../../js/drive/providers/osm.js";
import { rainHazards, openMeteoUrl } from "../../js/drive/providers/weather.js";
import { parseIncidents, incidentsUrl, parseSnapLimits } from "../../js/drive/providers/tomtom.js";
import { nearestToll, carFee, parseNhaiRows } from "../../js/drive/providers/tolls.js";

const overpass = { elements: [
  { type: "node", id: 1, lat: 28.4, lon: 76.9, tags: { highway: "speed_camera", maxspeed: "80", direction: "315" } },
  { type: "node", id: 2, lat: 28.41, lon: 76.91, tags: { man_made: "surveillance", "surveillance:zone": "traffic" } },
  { type: "node", id: 3, lat: 28.42, lon: 76.92, tags: { man_made: "surveillance", "surveillance:type": "ALPR" } },
  { type: "node", id: 4, lat: 28.43, lon: 76.93, tags: { man_made: "surveillance", "surveillance:zone": "parking" } },
  { type: "node", id: 5, lat: 28.44, lon: 76.94, tags: { traffic_calming: "hump" } },
  { type: "node", id: 6, lat: 28.45, lon: 76.95, tags: { traffic_calming: "rumble_strip" } },
  { type: "node", id: 7, lat: 28.46, lon: 76.96, tags: { barrier: "toll_booth", name: "Kherki Daula Toll Plaza" } },
  { type: "way", id: 10, tags: { highway: "trunk", ref: "NH 48", maxspeed: "100", oneway: "yes" }, nodes: [100, 101],
    geometry: [{ lat: 28.4, lon: 76.9 }, { lat: 28.5, lon: 76.9 }] },
] };

test("parseOverpass: both camera tag families, calming kinds, toll booths, ways", () => {
  const { ways, hazards } = parseOverpass(overpass);
  const byKind = (k) => hazards.filter((h) => h.kind === k);
  assert.equal(byKind("camera").length, 1);
  assert.equal(byKind("anpr").length, 2, "surveillance cameras are a separate kind so they are not announced as speed cameras");
  assert.equal(hazards.find((h) => h.id === "n1").data.limit, 80);
  assert.equal(hazards.find((h) => h.id === "n1").bearing, 315);
  assert.ok(hazards.find((h) => h.id === "n3").confidence < hazards.find((h) => h.id === "n1").confidence);
  const rev = parseOverpass({ elements: [{ type: "way", id: 11, tags: { highway: "primary", oneway: "-1" }, nodes: [1, 2], geometry: [{ lat: 1, lon: 1 }, { lat: 2, lon: 2 }] }] }).ways[0];
  assert.deepEqual([rev.oneway, rev.nodes, rev.points[0].lat], [true, [2, 1], 2], "oneway=-1 is stored forward");
  assert.equal(byKind("breaker").length, 2);
  assert.equal(hazards.find((h) => h.id === "n5").data.slowTo, 20);
  assert.equal(hazards.find((h) => h.id === "n6").data.slowTo, 40);
  assert.equal(byKind("toll")[0].data.name, "Kherki Daula Toll Plaza");
  assert.equal(ways.length, 1);
  assert.deepEqual(ways[0], { id: 10, highway: "trunk", ref: "NH 48", name: null, maxspeed: "100", oneway: true, nodes: [100, 101],
    points: [{ lat: 28.4, lon: 76.9 }, { lat: 28.5, lon: 76.9 }] });
});

test("weather: hourly precipitation → heavy rain hazard with start time", () => {
  const hourly = { time: ["2026-12-13T14:00", "2026-12-13T15:00", "2026-12-13T16:00"], precipitation: [0.1, 8.2, 3.0] };
  const samples = [{ distM: 18_000, lat: 28, lon: 76, hourly }];
  const hz = rainHazards(samples, Date.parse("2026-12-13T14:20"));
  assert.equal(hz.length, 1);
  assert.equal(hz[0].kind, "rain");
  assert.equal(hz[0].data.intensity, "Heavy");
  assert.equal(hz[0].data.from, "15:00");
  assert.equal(hz[0].distM, 18_000);
  assert.equal(rainHazards([{ distM: 1000, lat: 28, lon: 76, hourly: { time: hourly.time, precipitation: [0, 1, 0.5] } }], Date.now()).length, 0);
  assert.match(openMeteoUrl(28.5, 77.1), /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?latitude=28\.5&longitude=77\.1&hourly=precipitation/);
});

test("tomtom: incidents parse, url needs a key, snap limits", () => {
  const json = { incidents: [
    { type: "Feature", geometry: { type: "LineString", coordinates: [[76.95, 28.47], [76.96, 28.48]] },
      properties: { iconCategory: 9, magnitudeOfDelay: 2, events: [{ description: "Roadworks", code: 701 }], roadNumbers: ["NH48"], delay: 120 } },
    { type: "Feature", geometry: { type: "Point", coordinates: [76.97, 28.49] }, properties: { iconCategory: 1, events: [{ description: "Accident" }] } },
    { type: "Feature", geometry: { type: "Point", coordinates: [76.98, 28.5] }, properties: { iconCategory: 6, events: [{ description: "Queuing traffic" }] } },
  ] };
  const hz = parseIncidents(json);
  assert.deepEqual(hz.map((h) => h.kind), ["roadworks", "accident", "jam"]);
  assert.equal(hz[0].lat, 28.47); assert.equal(hz[0].lon, 76.95);
  assert.equal(hz[0].data.description, "Roadworks");
  assert.equal(hz[0].source, "tomtom");
  assert.throws(() => incidentsUrl({ minLon: 76, minLat: 28, maxLon: 77, maxLat: 29 }, ""));
  assert.match(incidentsUrl({ minLon: 76, minLat: 28, maxLon: 77, maxLat: 29 }, "KEY"), /bbox=76,28,77,29/);
  assert.deepEqual(parseSnapLimits({ route: [{ properties: { speedLimit: "80.00KPH", roadName: "NH 48" } }] }), [{ kmh: 80, roadName: "NH 48" }]);
});

test("tolls: nearest plaza and car fee", () => {
  const rows = [{ name: "Kherki Daula", lat: 28.4055, lon: 76.9843, nh: "NH 48", car_single: 95, car_return: 140, car_monthly: 3100 }];
  const pack = parseNhaiRows(rows);
  const plaza = nearestToll(pack, { lat: 28.4058, lon: 76.985 }, 300);
  assert.equal(plaza.name, "Kherki Daula");
  assert.equal(carFee(plaza, { fastag: true }), 95);
  assert.equal(carFee(plaza, { fastag: false }), 190, "cash pays double without FASTag");
  assert.equal(carFee(plaza, { fastag: true, returnTrip: true }), 140);
  assert.equal(nearestToll(pack, { lat: 28.5, lon: 77 }, 300), null);
});
