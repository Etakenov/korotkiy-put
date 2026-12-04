// Маршруты через свой GraphHopper (localhost:8989, профиль foot_short из graphhopper/korotkiy.json).
// На выходе — тот же формат, что у встроенного роутера: { length, coords:[[lat,lon]], edgeIds, parts }.

export const GH_URL = 'http://localhost:8989';
const BLOCK_HALF_M = 6; // полуразмер квадрата вокруг середины заблокированного участка

const HW = { FOOTWAY: 'footway', PATH: 'path', STEPS: 'steps', PEDESTRIAN: 'pedestrian', LIVING_STREET: 'living_street', SERVICE: 'service', TRACK: 'track', CYCLEWAY: 'cycleway' };

// Заблокированный участок → маленький квадрат вокруг его середины.
// В custom model запроса такой квадрат получает priority 0 — GraphHopper его обходит.
export function blockAreas(geoms) {
  const features = geoms.map((g, i) => {
    const [lat, lon] = midpoint(g);
    const dLat = BLOCK_HALF_M / 111320;
    const dLon = BLOCK_HALF_M / (111320 * Math.cos((lat * Math.PI) / 180));
    const ring = [[lon - dLon, lat - dLat], [lon + dLon, lat - dLat], [lon + dLon, lat + dLat], [lon - dLon, lat + dLat], [lon - dLon, lat - dLat]];
    return { type: 'Feature', id: `b${i}`, properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } };
  });
  return { type: 'FeatureCollection', features };
}

function midpoint(g) {
  // середина по длине ломаной (в градусах достаточно точно для пары сотен метров)
  const seg = [];
  let total = 0;
  for (let i = 1; i < g.length; i++) {
    const d = Math.hypot(g[i][0] - g[i - 1][0], (g[i][1] - g[i - 1][1]) * Math.cos((g[i][0] * Math.PI) / 180));
    seg.push(d);
    total += d;
  }
  let left = total / 2;
  for (let i = 0; i < seg.length; i++) {
    if (left <= seg[i] && seg[i] > 0) {
      const k = left / seg[i];
      return [g[i][0] + (g[i + 1][0] - g[i][0]) * k, g[i][1] + (g[i + 1][1] - g[i][1]) * k];
    }
    left -= seg[i];
  }
  return g[0];
}

export function buildRequest(from, to, { blockedGeoms = [], k = 3 } = {}) {
  const body = {
    profile: 'foot_short',
    points: [[from[1], from[0]], [to[1], to[0]]],
    points_encoded: false,
    locale: 'ru',
    instructions: true,
    details: ['street_name', 'road_class'],
  };
  if (k > 1) Object.assign(body, { algorithm: 'alternative_route', 'alternative_route.max_paths': k, 'alternative_route.max_weight_factor': 1.4, 'alternative_route.max_share_factor': 0.7 });
  if (blockedGeoms.length) {
    const areas = blockAreas(blockedGeoms);
    body.custom_model = {
      areas,
      priority: areas.features.map((f) => ({ if: `in_${f.id}`, multiply_by: '0' })),
    };
  }
  return body;
}

// Путь GraphHopper → кусочки { name, hw, start } на границах улиц, типов дорог и инструкций.
export function toRoute(path) {
  const coords = path.points.coordinates.map(([lon, lat]) => [lat, lon]);
  const cuts = new Set([0]);
  const names = path.details?.street_name || [];
  const classes = path.details?.road_class || [];
  for (const [a] of names) cuts.add(a);
  for (const [a] of classes) cuts.add(a);
  for (const ins of path.instructions || []) if (ins.interval) cuts.add(ins.interval[0]);
  const valueAt = (list, idx) => list.find(([a, b]) => idx >= a && idx < b)?.[2];
  const parts = [...cuts]
    .filter((i) => i < coords.length - 1)
    .sort((a, b) => a - b)
    .map((start) => {
      const rc = valueAt(classes, start);
      return { name: valueAt(names, start) || '', hw: HW[rc] || (rc ? String(rc).toLowerCase() : ''), start };
    });
  return { length: path.distance, coords, edgeIds: [], parts, engine: 'gh' };
}

export async function ghRoutes(from, to, opts = {}, fetchFn = fetch) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 4000);
  try {
    const res = await fetchFn(`${GH_URL}/route`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildRequest(from, to, opts)),
      signal: ctrl.signal,
    });
    const json = await res.json();
    if (!res.ok) {
      const msg = json.message || '';
      const err = new Error(/Cannot find point|out of bounds/i.test(msg) ? 'OUT_OF_AREA' : 'NO_ROUTE');
      err.detail = msg;
      throw err;
    }
    // Варианты почти одинаковой длины (разница пара метров) — по сути один маршрут.
    const routes = json.paths.map(toRoute).sort((a, b) => a.length - b.length);
    return routes.filter((r, i) => i === 0 || r.length - routes[i - 1].length >= 3);
  } finally {
    clearTimeout(timer);
  }
}

export async function ghAvailable(fetchFn = fetch) {
  try {
    const res = await fetchFn(`${GH_URL}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}
