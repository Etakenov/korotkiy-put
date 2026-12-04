// Метро La Canyada ↔ дом на автобусе через остановку у поликлиники (Carrer 29 – Ambulatori).
// По официальным расписаниям Paternabus (3B — будни, 4 — выходные).
import { busDepartures } from './bus.js';
import { departures } from './metro.js';

const hmOf = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

// К метро. → [{ bus, line, leave, leaveIn, atStation, train, headsign, walkLeave, gainMin }]
//   leave — когда выйти из дома; walkLeave — когда выйти, чтобы на тот же поезд успеть пешком;
//   gainMin — на сколько минут позже можно выйти, если ехать (≤0 — автобус не выгоден, ∞ — пешком уже не успеть).
export function busToMetro(bus, metro, {
  now, dir, walkToStopMin, walkToMetroMin, override = null, busBufferMin = 2, metroBufferMin = 5, count = 3,
}) {
  const cfg = bus.toMetro;
  if (!cfg) return [];
  const walkFromStopMin = Math.ceil(cfg.walkM / 80);
  const out = [];
  for (const d of busDepartures(bus, new Date(now.getTime() + walkToStopMin * 60e3), { hours: 6, override })) {
    const rule = cfg.out[d.line];
    if (d.stop !== cfg.stop || !rule || (rule.only && !rule.only.includes(hmOf(d.time)))) continue;
    const leave = new Date(d.time - (walkToStopMin + busBufferMin) * 60e3);
    const leaveIn = Math.round((leave - now) / 60e3);
    if (leaveIn < -busBufferMin) continue;
    const atStation = new Date(d.time.getTime() + (rule.rideMin + walkFromStopMin) * 60e3);
    const [train] = departures(metro, dir, new Date(atStation.getTime() + metroBufferMin * 60e3), 6);
    if (!train) continue;
    const walkLeave = new Date(train.time - (walkToMetroMin + metroBufferMin) * 60e3);
    out.push({
      bus: d.time, line: d.line, leave, leaveIn, atStation, train: train.time, headsign: train.headsign,
      walkLeave, gainMin: walkLeave < now ? Infinity : Math.round((leave - walkLeave) / 60e3),
    });
    if (out.length >= count) break;
  }
  return out;
}

// От метро домой. from — когда вы на станции (сейчас или прибытие поезда).
// → [{ bus, line, est, leave, waitMin, homeAt, walkHomeAt, gainMin }]
//   leave — когда уйти со станции к остановке; homeAt — когда будете дома на автобусе;
//   walkHomeAt — когда были бы дома, если пойти пешком сразу; gainMin — на сколько раньше дома на автобусе.
export function metroToHome(bus, {
  from, walkToStopMin, walkStopHomeMin, walkMetroHomeMin, override = null, busBufferMin = 2, count = 3,
}) {
  const cfg = bus.toMetro?.back;
  if (!cfg) return [];
  const walkHomeAt = new Date(from.getTime() + walkMetroHomeMin * 60e3);
  const pseudo = { holidays: bus.holidays, trips: cfg.trips };
  const out = [];
  for (const d of busDepartures(pseudo, new Date(from.getTime() + (walkToStopMin + busBufferMin) * 60e3), { hours: 6, override })) {
    const leave = new Date(d.time - (walkToStopMin + busBufferMin) * 60e3);
    const homeAt = new Date(d.time.getTime() + (d.trip.rideMin + walkStopHomeMin) * 60e3);
    out.push({
      bus: d.time, line: d.line, est: !!d.trip.est, leave, waitMin: Math.round((leave - from) / 60e3),
      homeAt, walkHomeAt, gainMin: Math.round((walkHomeAt - homeAt) / 60e3),
    });
    if (out.length >= count) break;
  }
  return out;
}
