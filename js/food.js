import { madridNow } from './clock.js';
import { openState, openDuring } from './hours.js';

// Группы кухни для выпадающего списка. Одно заведение может быть в нескольких.
export const CUISINES = [
  { key: 'all', label: 'Любая кухня' },
  { key: 'spanish', label: 'Испанская / местная', tags: ['spanish', 'regional', 'tapas', 'paella', 'mediterranean', 'valencian'] },
  { key: 'pizza', label: 'Пицца', tags: ['pizza'] },
  { key: 'italian', label: 'Итальянская', tags: ['italian', 'pasta'] },
  { key: 'asian', label: 'Азиатская', tags: ['chinese', 'asian', 'japanese', 'sushi', 'thai', 'vietnamese', 'indian', 'wok'] },
  { key: 'burger', label: 'Бургеры', tags: ['burger', 'american'] },
  { key: 'kebab', label: 'Кебаб', tags: ['kebab', 'turkish', 'doner'] },
  { key: 'chicken', label: 'Курица', tags: ['chicken'] },
  { key: 'cafe', label: 'Кафе / кофе', kinds: ['cafe'], tags: ['coffee_shop', 'breakfast'] },
  { key: 'bar', label: 'Бар / паб', kinds: ['bar', 'pub'] },
  { key: 'fast', label: 'Фастфуд', kinds: ['fast_food'] },
  { key: 'icecream', label: 'Мороженое', kinds: ['ice_cream'], tags: ['ice_cream'] },
  { key: 'unknown', label: 'Кухня не указана' },
];

export const WHEN = [
  { key: 'any', label: 'В любое время' },
  { key: 'now', label: 'Открыто сейчас' },
  { key: 'evening', label: 'Сегодня вечером (20–23)' },
  { key: 'weekend', label: 'В выходные' },
];

const KIND_RU = { restaurant: 'ресторан', cafe: 'кафе', fast_food: 'фастфуд', bar: 'бар', pub: 'паб', ice_cream: 'мороженое' };
const CUISINE_RU = {
  pizza: 'пицца', regional: 'местная', spanish: 'испанская', chinese: 'китайская', burger: 'бургеры',
  italian: 'итальянская', kebab: 'кебаб', asian: 'азиатская', chicken: 'курица', japanese: 'японская',
  sushi: 'суши', tapas: 'тапас', mediterranean: 'средиземноморская', coffee_shop: 'кофе', ice_cream: 'мороженое',
};

export function matchesCuisine(place, key) {
  if (key === 'all') return true;
  if (key === 'unknown') return place.cuisine.length === 0;
  const c = CUISINES.find((x) => x.key === key);
  if (!c) return true;
  return (c.kinds || []).includes(place.kind) || place.cuisine.some((t) => (c.tags || []).includes(t));
}

// true / false / null (часы неизвестны или непонятны)
export function matchesWhen(place, key, now = madridNow()) {
  if (key === 'any') return true;
  if (key === 'now') return openState(place.oh, now)?.open ?? null;
  const today = (now.getDay() + 6) % 7;
  if (key === 'evening') return openDuring(place.oh, today, 20 * 60, 23 * 60);
  if (key === 'weekend') {
    const sat = openDuring(place.oh, 5, 0, 1440);
    const sun = openDuring(place.oh, 6, 0, 1440);
    return sat == null ? null : sat || sun;
  }
  return true;
}

// → { shown: [...], unknownHours: число скрытых из‑за неизвестных часов }
export function filterFood(places, { cuisine = 'all', when = 'any', now = madridNow() } = {}) {
  const shown = [];
  let unknownHours = 0;
  for (const p of places) {
    if (!matchesCuisine(p, cuisine)) continue;
    const w = matchesWhen(p, when, now);
    if (w === null) { unknownHours++; continue; }
    if (w) shown.push(p);
  }
  return { shown, unknownHours };
}

export function title(p) {
  return p.name || KIND_RU[p.kind] || 'заведение';
}

export function subtitle(p) {
  const parts = [KIND_RU[p.kind] || p.kind];
  const c = p.cuisine.map((x) => CUISINE_RU[x] || x.replace(/_/g, ' '));
  if (c.length) parts.push(c.join(', '));
  return parts.join(' · ');
}

export function hoursText(p, now = madridNow()) {
  const s = openState(p.oh, now);
  if (!p.oh) return { cls: 'unk', text: 'часы неизвестны' };
  if (!s) return { cls: 'unk', text: p.oh };
  if (s.open) return { cls: 'open', text: s.until ? `открыто до ${s.until}` : 'открыто круглосуточно' };
  return { cls: 'closed', text: s.opensAt ? `закрыто · откроется ${s.opensAt}` : 'закрыто' };
}
