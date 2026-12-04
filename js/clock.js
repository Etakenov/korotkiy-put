// Всё расписание (метро, автобусы, часы работы) — по испанскому времени,
// даже если на телефоне или ноутбуке стоит другой часовой пояс (например, Алматы).
export const TZ = 'Europe/Madrid';

const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

// Date, у которого getHours()/getDay()/… показывают время в Валенсии.
export function madridNow(d = new Date()) {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return new Date(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second, d.getMilliseconds());
}
