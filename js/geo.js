// Геометрия на сфере. Точки — [lat, lon] в градусах, расстояния — в метрах.
const R = 6371008.8;
const toRad = (d) => (d * Math.PI) / 180;

export function haversine(a, b) {
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

// Проекция точки p на отрезок ab в локальной плоскости (для отрезков в
// десятки-сотни метров ошибка пренебрежимо мала).
export function projectOnSegment(p, a, b) {
  const kx = Math.cos(toRad((a[0] + b[0]) / 2));
  const ax = a[1] * kx, ay = a[0];
  const bx = b[1] * kx, by = b[0];
  const px = p[1] * kx, py = p[0];
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  return { point, t, dist: haversine(p, point) };
}

// Где человек на маршруте: сколько метров осталось и как далеко он от линии.
export function remainingAlong(coords, p) {
  let best = null;
  let acc = 0;
  for (let i = 1; i < coords.length; i++) {
    const r = projectOnSegment(p, coords[i - 1], coords[i]);
    const at = acc + haversine(coords[i - 1], r.point);
    if (!best || r.dist < best.dist) best = { dist: r.dist, at };
    acc += haversine(coords[i - 1], coords[i]);
  }
  return best ? { remaining: Math.max(0, acc - best.at), dist: best.dist } : { remaining: 0, dist: Infinity };
}

export function polylineLength(coords) {
  let s = 0;
  for (let i = 1; i < coords.length; i++) s += haversine(coords[i - 1], coords[i]);
  return s;
}
