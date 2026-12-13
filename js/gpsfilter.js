// Фильтр позиций GPS. Телефон сообщает точность каждой точки (accuracy, метры):
// на улице ±5–15 м, у стены или в магазине — ±50 м и хуже. Плохие точки не должны
// двигать маршрут, а направление нельзя считать по двум соседним «дрожащим» точкам.
import { haversine } from './geo.js';

export const MAX_ACCURACY_M = 35;   // хуже — точку не используем для маршрута и направления
export const HEADING_STEP_M = 12;   // направление по движению — только после такого сдвига
export const MAX_WALK_MPS = 3.5;    // быстрее пешеход не ходит: значит, это прыжок GPS

function bearing(a, b) {
  const r = Math.PI / 180;
  const y = Math.sin((b[1] - a[1]) * r) * Math.cos(b[0] * r);
  const x = Math.cos(a[0] * r) * Math.sin(b[0] * r) - Math.sin(a[0] * r) * Math.cos(b[0] * r) * Math.cos((b[1] - a[1]) * r);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

// fix: { lat, lon, accuracy, heading, speed, t (мс) }
// → { good, pos, accuracy, heading, headingAt, speed }
//   good=false — точка неточная: показать можно, но маршрут по ней не трогать.
export function createGpsFilter() {
  let anchor = null;  // { pos, t } — от неё меряем сдвиг для направления
  let last = null;    // последняя хорошая точка
  let heading = null, headingAt = null, speed = 0;
  let sm = null;      // сглаженная позиция: дрожание гасится, движение остаётся
  let pending = null; // направление-кандидат: принимаем, когда следующий отрезок его подтвердит
  return function update(fix) {
    const pos = [fix.lat, fix.lon];
    const acc = fix.accuracy ?? 999;
    const good = acc <= MAX_ACCURACY_M;
    if (!good) return { good, pos, accuracy: acc, heading, headingAt, speed };
    // Прыжок: за секунду «прошли» 50 м — не верим, ждём следующую точку.
    if (last) {
      const dt = Math.max(1, (fix.t - last.t) / 1000);
      const d = haversine(last.pos, pos);
      if (d > 20 && d / dt > MAX_WALK_MPS * 2) {
        last = { pos, t: fix.t, jumps: (last.jumps || 0) + 1 };
        if (last.jumps < 2) return { good: false, pos, accuracy: acc, heading, headingAt, speed };
      }
    }
    last = { pos, t: fix.t };
    // Сглаживание: чем точнее точка, тем сильнее ей верим.
    const k = acc <= 10 ? 0.5 : 0.35;
    sm = sm ? [sm[0] + (pos[0] - sm[0]) * k, sm[1] + (pos[1] - sm[1]) * k] : pos;
    // Курс от телефона — только когда он уверенно движется.
    if (fix.heading != null && !Number.isNaN(fix.heading) && fix.heading >= 0 && (fix.speed ?? 0) >= 0.8) {
      heading = fix.heading;
      headingAt = fix.t;
      speed = fix.speed;
      anchor = { pos: sm, t: fix.t };
      return { good, pos: sm, accuracy: acc, heading, headingAt, speed };
    }
    // Иначе — по сдвигу от якоря: не меньше 12 м и больше, чем погрешность.
    if (!anchor) anchor = { pos: sm, t: fix.t };
    const moved = haversine(anchor.pos, sm);
    const dt = Math.max(1, (fix.t - anchor.t) / 1000);
    if (moved >= Math.max(HEADING_STEP_M, acc) && moved / dt <= MAX_WALK_MPS) {
      const b = bearing(anchor.pos, sm);
      // Дрожание даёт случайные направления, ходьба — одно и то же. Нужны два согласных отрезка.
      if (pending != null && Math.abs(((b - pending + 540) % 360) - 180) <= 45) {
        heading = b;
        headingAt = fix.t;
        speed = moved / dt;
      }
      pending = b;
      anchor = { pos: sm, t: fix.t };
    } else if (fix.t - anchor.t > 15000 && moved < HEADING_STEP_M) {
      speed = 0; // стоим на месте — пусть работает компас
      pending = null;
      anchor = { pos: sm, t: fix.t };
    } else if (fix.speed != null && fix.speed >= 0) {
      speed = Math.min(speed, fix.speed);
    }
    return { good, pos: sm, accuracy: acc, heading, headingAt, speed };
  };
}
