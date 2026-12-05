// Автобусы с остановок у дома: Paternabus (3B, 4, 2B, 2C) и Metrobús 140A.
// Данные — data/bus.json, переписаны вручную из официальных PDF (paternabus.com, metgovalencia.com).
//
// Типы дней: wd — будни (пн–пт, не праздник, не август), aug — будни августа,
// sat — суббота (не праздник), sun — воскресенье или праздник.
// В августе 3B, 2B, 2C не ходят; у 140A своё августовское расписание.

const ymd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

export function dayType(bus, date) {
  const wd = date.getDay();
  if (wd === 0 || bus.holidays.includes(ymd(date))) return 'sun';
  if (wd === 6) return 'sat';
  return date.getMonth() === 7 ? 'aug' : 'wd';
}

export const DAY_LABEL = { wd: 'будни', aug: 'будни августа', sat: 'суббота', sun: 'воскресенье / праздник' };

// Рейсы с момента from в течение hours часов. override — тип дня, выбранный вручную (на сегодня).
// → [{ time: Date, line, net, to, stop }]
export function busDepartures(bus, from, { hours = 4, override = null } = {}) {
  const out = [];
  const end = from.getTime() + hours * 3600e3;
  for (let shift = -1; shift <= 1; shift++) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + shift);
    const type = shift === 0 && override ? override : dayType(bus, day);
    for (const tr of bus.trips) {
      if (!tr.days.includes(type)) continue;
      for (const hm of tr.times) {
        const [h, m] = hm.split(':').map(Number);
        const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
        if (t >= from && t.getTime() <= end) out.push({ time: t, line: tr.line, net: tr.net, to: tr.to, stop: tr.stop, trip: tr });
      }
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

// Первый рейс после окна — чтобы показать «следующий только завтра в 06:00».
export function nextAfter(bus, from, opts = {}) {
  return busDepartures(bus, from, { ...opts, hours: 36 })[0] || null;
}

// Поездки с известным временем прибытия: list — [{ line, days, dep:[], arr:[], est? }].
// Рейсы, отправляющиеся в [from, from + hours]. → [{ line, dep: Date, arr: Date, est }]
export function legTrips(bus, list, from, { hours = 6, override = null } = {}) {
  const out = [];
  const end = from.getTime() + hours * 3600e3;
  const at = (day, hm) => {
    const [h, m] = hm.split(':').map(Number);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
  };
  for (let shift = -1; shift <= 1; shift++) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + shift);
    const type = shift === 0 && override ? override : dayType(bus, day);
    for (const tr of list) {
      if (!tr.days.includes(type)) continue;
      tr.dep.forEach((hm, i) => {
        if (!hm || !tr.arr[i]) return; // автобус эту остановку пропускает
        const dep = at(day, hm);
        if (dep >= from && dep.getTime() <= end) out.push({ line: tr.line, dep, arr: at(day, tr.arr[i]), est: !!tr.est });
      });
    }
  }
  return out.sort((a, b) => a.dep - b.dep);
}

// Рейсы к месту назначения (dest из bus.json → dests) или обратно.
// dir: 'out' — от остановки у дома до остановки at; 'back' — от остановки at домой.
export function destTrips(bus, dest, at, from, { dir = 'out', hours = 12, override = null } = {}) {
  const list = (dir === 'out' ? dest.out : dest.back)
    .filter((tr) => tr.stops[at])
    .map((tr) => (dir === 'out'
      ? { line: tr.line, days: tr.days, est: tr.est, dep: tr.dep, arr: tr.stops[at] }
      : { line: tr.line, days: tr.days, est: tr.est, dep: tr.stops[at], arr: tr.arr }));
  return legTrips(bus, list, from, { hours, override }).map((t) => ({ ...t, at }));
}
