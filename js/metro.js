// «Во сколько выходить», чтобы быть на станции за N минут до поезда.
// metro — содержимое data/metro.json (см. scripts/build_metro.py).
// Время — местное время устройства (в Испании совпадает со временем метро).

const ymd = (d) =>
  `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

// Отправления в направлении dir от момента from в течение hours часов.
export function departures(metro, dir, from, hours = 6) {
  const out = [];
  const end = from.getTime() + hours * 3600e3;
  // Вчерашний день тоже: поезда «после 24:00» относятся к нему.
  for (let shift = -1; shift <= 1; shift++) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + shift);
    for (const sid of metro.dates[ymd(day)] || []) {
      for (const [sec, headsign] of metro.services[sid]?.[dir] || []) {
        const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, 0, sec);
        if (t >= from && t.getTime() <= end) out.push({ time: t, headsign });
      }
    }
  }
  out.sort((a, b) => a.time - b.time);
  return out.filter((d, i) => i === 0 || d.time - out[i - 1].time > 30e3); // без дублей
}

// Ближайшие поезда, на которые ещё можно успеть, и когда выходить.
// → [{ train, leave, leaveIn (мин), headsign }]
export function planLeave(metro, { dir, now, walkMin, bufferMin = 5, count = 3 }) {
  const need = (walkMin + bufferMin) * 60e3;
  return departures(metro, dir, new Date(now.getTime() + walkMin * 60e3), 8)
    .map((d) => ({
      train: d.time,
      headsign: d.headsign,
      leave: new Date(d.time.getTime() - need),
    }))
    .map((x) => ({ ...x, leaveIn: Math.round((x.leave - now) / 60e3) }))
    .filter((x) => x.leaveIn >= -Math.max(0, bufferMin - 1)) // ещё успеваю, пусть и без полного запаса
    .slice(0, count);
}

// Уже в пути: на какой поезд успеваю и с каким запасом.
export function onTheWay(metro, { dir, now, walkMin }) {
  const arrive = new Date(now.getTime() + walkMin * 60e3);
  const [next] = departures(metro, dir, arrive, 8);
  if (!next) return null;
  return { train: next.time, headsign: next.headsign, spareMin: Math.round((next.time - arrive) / 60e3) };
}

export const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
