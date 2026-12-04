import { madridNow } from './clock.js';
// Разбор часов работы в формате OpenStreetMap (opening_hours) — частые случаи:
//   "Mo-Fr 09:00-14:00,17:00-22:00; Sa 10:00-14:00; Su off"
//   "Mo-Su 18:00-01:00" (через полночь), "24/7", "PH closed" (праздники пропускаем)
// openState(oh, date) → { open, until?, opensAt? } или null, если не поняли.

const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const RU = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];

function parseDays(spec) {
  const set = new Set();
  for (const part of spec.split(',')) {
    const m = part.trim().match(/^(Mo|Tu|We|Th|Fr|Sa|Su)(?:-(Mo|Tu|We|Th|Fr|Sa|Su))?$/);
    if (!m) return null;
    const a = DAYS.indexOf(m[1]);
    const b = m[2] ? DAYS.indexOf(m[2]) : a;
    for (let i = a; ; i = (i + 1) % 7) {
      set.add(i);
      if (i === b) break;
    }
  }
  return set;
}

function parseTimes(spec) {
  const out = [];
  for (const part of spec.split(',')) {
    const m = part.trim().match(/^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})\+?$/);
    if (!m) return null;
    const from = +m[1] * 60 + +m[2];
    let to = +m[3] * 60 + +m[4];
    if (to <= from) to += 24 * 60; // через полночь
    out.push([from, to]);
  }
  return out;
}

// → массив 7 дней (0 = понедельник), в каждом — интервалы в минутах от полуночи.
export function parseHours(oh) {
  if (!oh) return null;
  const s = oh.trim();
  if (s === '24/7') return Array.from({ length: 7 }, () => [[0, 24 * 60]]);
  const week = Array.from({ length: 7 }, () => []);
  let understood = false;
  for (const raw of s.split(';')) {
    const rule = raw.trim();
    if (!rule) continue;
    if (/^PH\b/.test(rule) || /^SH\b/.test(rule)) continue; // праздники — не знаем дат
    let m = rule.match(/^([A-Za-z,\- ]+?)\s+(off|closed)$/);
    if (m) {
      const days = parseDays(m[1].replace(/\s/g, ''));
      if (!days) return null;
      for (const d of days) week[d] = [];
      understood = true;
      continue;
    }
    m = rule.match(/^([A-Za-z,\-]+)\s+([\d:,\-+ ]+)$/);
    let days, times;
    if (m) {
      days = parseDays(m[1]);
      times = parseTimes(m[2].replace(/\s/g, ''));
    } else if (/^[\d:,\-+ ]+$/.test(rule)) {
      days = new Set([0, 1, 2, 3, 4, 5, 6]); // «каждый день»
      times = parseTimes(rule.replace(/\s/g, ''));
    }
    if (!days || !times) return null;
    for (const d of days) week[d] = times; // более позднее правило перекрывает
    understood = true;
  }
  return understood ? week : null;
}

const fmt = (min) => {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

export function openState(oh, date = madridNow()) {
  const week = parseHours(oh);
  if (!week) return null;
  const day = (date.getDay() + 6) % 7;
  const now = date.getHours() * 60 + date.getMinutes();
  // Сегодняшние интервалы и вчерашние «хвосты» после полуночи.
  const yesterday = (day + 6) % 7;
  for (const [a, b] of week[yesterday]) {
    if (b > 1440 && now < b - 1440) return { open: true, until: fmt(b) };
  }
  for (const [a, b] of week[day]) {
    if (now >= a && now < b) return { open: true, until: a === 0 && b === 1440 ? null : fmt(b) };
  }
  // Когда откроется.
  for (let k = 0; k < 7; k++) {
    const d = (day + k) % 7;
    const starts = week[d].map(([a]) => a).filter((a) => k > 0 || a > now).sort((x, y) => x - y);
    if (starts.length) return { open: false, opensAt: (k === 0 ? '' : k === 1 ? 'завтра ' : RU[d] + ' ') + fmt(starts[0]) };
  }
  return { open: false };
}

// Открыто ли в какой-то момент в интервале [fromMin, toMin) дня dayIdx (0=пн).
export function openDuring(oh, dayIdx, fromMin, toMin) {
  const week = parseHours(oh);
  if (!week) return null;
  const spans = week[dayIdx].concat(week[(dayIdx + 6) % 7].filter(([, b]) => b > 1440).map(([, b]) => [0, b - 1440]));
  return spans.some(([a, b]) => a < toMin && b > fromMin);
}
