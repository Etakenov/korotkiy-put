// До метро на автобусе: доехать от домашней остановки до поликлиники (Carrer 29 – Ambulatori)
// и дойти до станции. Сравнивается с тем, когда надо выйти, чтобы успеть на тот же поезд пешком.
import { busDepartures } from './bus.js';
import { departures } from './metro.js';

// → [{ bus, line, leave, leaveIn, atStation, train, headsign, walkLeave, gainMin }]
//   leave — когда выйти из дома к автобусу; walkLeave — когда выйти, чтобы на тот же поезд успеть пешком;
//   gainMin — на сколько минут позже можно выйти, если ехать на автобусе (≤0 — автобус не выгоден).
export function busToMetro(bus, metro, {
  now, dir, walkToStopMin, walkToMetroMin, override = null, busBufferMin = 2, metroBufferMin = 5, count = 3,
}) {
  const cfg = bus.toMetro;
  if (!cfg) return [];
  const walkFromStopMin = Math.ceil(cfg.walkM / 80);
  const out = [];
  for (const d of busDepartures(bus, new Date(now.getTime() + walkToStopMin * 60e3), { hours: 4, override })) {
    if (d.stop !== cfg.stop || !cfg.lines.includes(d.line)) continue;
    const leave = new Date(d.time - (walkToStopMin + busBufferMin) * 60e3);
    const leaveIn = Math.round((leave - now) / 60e3);
    if (leaveIn < -busBufferMin) continue;
    const atStation = new Date(d.time.getTime() + (cfg.rideMin + walkFromStopMin) * 60e3);
    const [train] = departures(metro, dir, new Date(atStation.getTime() + metroBufferMin * 60e3), 6);
    if (!train) continue;
    const walkLeave = new Date(train.time - (walkToMetroMin + metroBufferMin) * 60e3);
    out.push({
      bus: d.time, line: d.line, leave, leaveIn, atStation, train: train.time, headsign: train.headsign,
      walkLeave, gainMin: Math.round((walkLeave < now ? Infinity : leave - walkLeave) / 60e3),
    });
    if (out.length >= count) break;
  }
  return out;
}
