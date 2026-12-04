// Поездки на метро и трамвае: самый ранний приезд с пересадками (алгоритм Connection Scan).
// transit — содержимое data/transit.json (scripts/build_transit.py). Время — испанское (madridNow).

export const TRANSFER_MIN = 3; // на пересадку внутри станции

const ymd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

// Все перегоны «станция → следующая станция» рейсов, которые идут в окне [from, from + hours].
export function connections(transit, from, hours = 4) {
  const start = from.getTime();
  const end = start + hours * 3600e3;
  const out = [];
  const calls = []; // рейс → [[станция, прибытие, отправление]]
  let tripNo = 0;
  for (let shift = -1; shift <= 0; shift++) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + shift);
    const base = day.getTime();
    for (const sid of transit.dates[ymd(day)] || []) {
      for (const [pi, t0] of transit.services[sid] || []) {
        const p = transit.patterns[pi];
        const first = base + (t0 + p.dep[0]) * 1e3;
        const last = base + (t0 + p.arr[p.arr.length - 1]) * 1e3;
        if (last < start || first > end) continue;
        const trip = tripNo++;
        calls[trip] = p.stops.map((st, i) => [st, base + (t0 + p.arr[i]) * 1e3, base + (t0 + p.dep[i]) * 1e3]);
        for (let i = 0; i + 1 < p.stops.length; i++) {
          const dep = base + (t0 + p.dep[i]) * 1e3;
          const arr = base + (t0 + p.arr[i + 1]) * 1e3;
          if (dep < start || dep > end) continue;
          out.push({ dep, arr, from: p.stops[i], to: p.stops[i + 1], trip, line: p.line, headsign: p.to });
        }
      }
    }
  }
  out.sort((a, b) => a.dep - b.dep || a.arr - b.arr);
  out.calls = calls;
  return out;
}

// Один лучший вариант. access/egress — { индекс станции: минуты пешком }.
// depart — не раньше этого момента выйти. → { leave, arrive, walkIn, walkOut, legs:[{line, headsign, from, to, dep, arr}] } или null
export function earliest(transit, conns, { depart, access, egress, transferMin = TRANSFER_MIN }) {
  const n = transit.stations.length;
  const best = new Array(n).fill(Infinity); // когда можно сесть на станции (с учётом пересадки)
  const via = new Array(n).fill(null); // как попали на станцию: null — пешком, иначе последний отрезок поездки
  const arrAt = new Array(n).fill(Infinity);
  const boarded = new Map(); // рейс → { enter: перегон посадки, prev: как попали на станцию посадки }
  for (const [s, min] of Object.entries(access)) best[+s] = Math.min(best[+s], depart.getTime() + min * 60e3);
  let target = Infinity, last = null;
  for (const c of conns) {
    if (c.dep >= target) break;
    if (!boarded.has(c.trip) && best[c.from] <= c.dep) boarded.set(c.trip, { enter: c, prev: via[c.from] });
    const b = boarded.get(c.trip);
    if (!b || c.arr >= arrAt[c.to]) continue;
    arrAt[c.to] = c.arr;
    const leg = { trip: c.trip, line: c.line, headsign: c.headsign, from: b.enter.from, to: c.to, dep: b.enter.dep, arr: c.arr, prev: b.prev };
    const ready = c.arr + transferMin * 60e3;
    if (ready < best[c.to]) { best[c.to] = ready; via[c.to] = leg; }
    if (egress[c.to] != null && c.arr + egress[c.to] * 60e3 < target) { target = c.arr + egress[c.to] * 60e3; last = leg; }
  }
  if (!last) return null;
  const legs = [];
  for (let l = last; l; l = l.prev) legs.unshift({ trip: l.trip, line: l.line, headsign: l.headsign, from: l.from, to: l.to, dep: l.dep, arr: l.arr });
  simplify(legs, conns.calls, access, depart.getTime(), transferMin);
  for (const l of legs) { l.dep = new Date(l.dep); l.arr = new Date(l.arr); }
  const walkIn = access[legs[0].from];
  return {
    leave: new Date(legs[0].dep.getTime() - walkIn * 60e3), // выйти так, чтобы прийти к посадке вовремя
    arrive: new Date(target),
    walkIn,
    walkOut: egress[legs[legs.length - 1].to],
    legs,
  };
}

// Убрать лишние пересадки: если более поздний поезд проходит станцию, где мы уже были раньше
// (и успеваем на него), садимся на него сразу там. Время приезда не меняется.
function simplify(legs, calls, access, departMs, transferMin) {
  if (!calls) return;
  for (let changed = true; changed;) {
    changed = false;
    outer: for (let j = legs.length - 1; j > 0; j--) {
      const c = calls[legs[j].trip];
      for (let i = 0; i < j; i++) {
        const st = legs[i].from;
        const call = c.find(([s]) => s === st);
        const posTo = c.findIndex(([s]) => s === legs[j].to);
        if (!call || c.indexOf(call) >= posTo) continue;
        const readyAt = i === 0 ? departMs + access[st] * 60e3 : legs[i - 1].arr + transferMin * 60e3;
        if (call[2] < readyAt) continue;
        legs.splice(i, j - i + 1, { ...legs[j], from: st, dep: call[2] });
        changed = true;
        break outer;
      }
    }
  }
}

// Несколько вариантов подряд: каждый следующий — с более поздним отправлением.
export function plan(transit, { from, access, egress, count = 3, hours = 4, transferMin = TRANSFER_MIN }) {
  if (!Object.keys(access).length || !Object.keys(egress).length) return [];
  const conns = connections(transit, from, hours);
  const out = [];
  let depart = from;
  for (let i = 0; i < count * 8; i++) {
    const j = earliest(transit, conns, { depart, access, egress, transferMin });
    if (!j) break;
    const prev = out[out.length - 1];
    if (prev && j.arrive.getTime() <= prev.arrive.getTime()) out[out.length - 1] = j; // тот же приезд, но выйти можно позже
    else if (out.length === count) break;
    else out.push(j);
    depart = new Date(j.leave.getTime() + 60e3);
  }
  return out;
}
