import { haversine, projectOnSegment } from './geo.js';

// Подсказки поворотов для пешехода.
// buildSteps(route) → [{ type, angle, name, at, coord }]  (at — метры от начала маршрута)
// progressOnRoute(route, p) → { at, dist }   где человек на маршруте
// nextStep(steps, at) → { step, distance } | null

const MIN_TURN = 35;   // градусов: меньше — «прямо», подсказку не даём
const LOOK_M = 15;     // на каком отрезке меряем направление до/после перекрёстка
const MERGE_M = 8;     // два поворота ближе — показываем как один
const MIN_GAP_M = 20;  // подсказки чаще, чем раз в 20 м, пешеходу бесполезны

// Безымянные куски называем по типу пути.
const GENERIC = {
  footway: 'дорожку', path: 'дорожку', cycleway: 'дорожку', bridleway: 'дорожку',
  steps: 'лестницу', pedestrian: 'пешеходную зону', track: 'грунтовку',
  service: 'проезд', living_street: 'жилую улицу', corridor: 'проход',
};
const partLabel = (p) => p.name || GENERIC[p.hw] || '';

function bearing(a, b) {
  const toR = Math.PI / 180;
  const y = Math.sin((b[1] - a[1]) * toR) * Math.cos(b[0] * toR);
  const x =
    Math.cos(a[0] * toR) * Math.sin(b[0] * toR) -
    Math.sin(a[0] * toR) * Math.cos(b[0] * toR) * Math.cos((b[1] - a[1]) * toR);
  return (Math.atan2(y, x) * 180) / Math.PI;
}

function cumulative(coords) {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]));
  return cum;
}

// Точка на маршруте на расстоянии d (метры от начала).
function pointAt(coords, cum, d) {
  d = Math.max(0, Math.min(cum[cum.length - 1], d));
  let i = 1;
  while (i < cum.length - 1 && cum[i] < d) i++;
  const seg = cum[i] - cum[i - 1] || 1;
  const t = (d - cum[i - 1]) / seg;
  const a = coords[i - 1], b = coords[i];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export function turnType(angle) {
  const a = Math.abs(angle);
  const side = angle > 0 ? 'right' : 'left';
  if (a < MIN_TURN) return 'straight';
  if (a < 60) return `slight_${side}`;
  if (a < 135) return side;
  return `sharp_${side}`;
}

export function buildSteps(route) {
  const { coords, parts = [] } = route;
  const cum = cumulative(coords);
  const total = cum[cum.length - 1];
  const steps = [];
  for (let k = 1; k < parts.length; k++) {
    const j = parts[k].start;
    if (j <= 0 || j >= coords.length - 1) continue;
    const at = cum[j];
    const before = pointAt(coords, cum, at - LOOK_M);
    const after = pointAt(coords, cum, at + LOOK_M);
    let angle = bearing(coords[j], after) - bearing(before, coords[j]);
    while (angle > 180) angle -= 360;
    while (angle <= -180) angle += 360;
    const type = turnType(angle);
    if (type === 'straight') continue;
    // Изгиб той же улицы (до и после — одно название) — не развилка, молчим.
    const inName = parts[k - 1].name, outName = parts[k].name;
    if (inName && inName === outName) continue;
    // Плавный изгиб безымянной дорожки, переходящей в такую же, — тоже.
    if (!inName && !outName && parts[k - 1].hw === parts[k].hw && Math.abs(angle) < 60) continue;
    const name = partLabel(parts[k]);
    const prev = steps[steps.length - 1];
    if (prev && at - prev.at >= MERGE_M && at - prev.at < MIN_GAP_M) continue;
    if (prev && at - prev.at < MERGE_M) {
      prev.angle += angle;
      prev.type = turnType(prev.angle);
      prev.name = name || prev.name;
      if (prev.type === 'straight') steps.pop();
      continue;
    }
    steps.push({ type, angle: Math.round(angle), name, at, coord: coords[j] });
  }
  // Первая подсказка: по какой улице идти.
  const firstName = parts.length ? partLabel(parts[0]) : '';
  steps.unshift({ type: 'depart', angle: 0, name: firstName, at: 0, coord: coords[0] });
  steps.push({ type: 'arrive', angle: 0, name: '', at: total, coord: coords[coords.length - 1] });
  return steps;
}

export function progressOnRoute(route, p, hintAt = null) {
  const { coords } = route;
  const cum = route._cum || (route._cum = cumulative(coords));
  let best = null;
  for (let i = 1; i < coords.length; i++) {
    const r = projectOnSegment(p, coords[i - 1], coords[i]);
    const at = cum[i - 1] + haversine(coords[i - 1], r.point);
    // если маршрут проходит рядом сам с собой — предпочитаем место ближе к прошлому
    const penalty = hintAt == null ? 0 : Math.max(0, Math.abs(at - hintAt) - 60) * 0.2;
    const score = r.dist + penalty;
    if (!best || score < best.score) best = { at, dist: r.dist, score };
  }
  return best ? { at: best.at, dist: best.dist } : { at: 0, dist: Infinity };
}

export function nextStep(steps, at) {
  const step = steps.find((s) => s.at > at + 3);
  return step ? { step, distance: step.at - at } : null;
}

const WORDS = {
  left: 'Поверните налево',
  right: 'Поверните направо',
  slight_left: 'Держитесь левее',
  slight_right: 'Держитесь правее',
  sharp_left: 'Резко налево',
  sharp_right: 'Резко направо',
  arrive: 'Вы на месте',
  depart: 'Идите',
};
const ARROWS = {
  left: '↰', right: '↱', slight_left: '↖', slight_right: '↗',
  sharp_left: '⤺', sharp_right: '⤻', arrive: '🏁', depart: '⬆',
};

export function describe(step) {
  if (step.type === 'depart') {
    const DAT = { 'дорожку': 'дорожке', 'лестницу': 'лестнице', 'пешеходную зону': 'пешеходной зоне', 'грунтовку': 'грунтовке', 'проезд': 'проезду', 'жилую улицу': 'жилой улице', 'проход': 'проходу' };
    return { arrow: ARROWS.depart, text: step.name ? `Идите по ${DAT[step.name] || step.name}` : 'Идите по линии маршрута' };
  }
  const text = WORDS[step.type] + (step.name && step.type !== 'arrive' ? ` на ${step.name}` : '');
  return { arrow: ARROWS[step.type], text };
}

export function fmtDistance(m) {
  if (m < 15) return 'сейчас';
  if (m < 100) return `через ${Math.round(m / 5) * 5} м`;
  if (m < 1000) return `через ${Math.round(m / 10) * 10} м`;
  return `через ${(m / 1000).toFixed(1).replace('.', ',')} км`;
}
