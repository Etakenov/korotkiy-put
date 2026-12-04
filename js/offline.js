// Сохраняет приложение и карту Ла-Каньяды в телефоне, чтобы на улице всё работало без сети.
// Скачивание идёт через sw.js: всё, что прошло через него, остаётся в кэше.

const BBOX = { s: 39.49, w: -0.53, n: 39.57, e: -0.43 }; // район с запасом
// Места в Валенсии: центр (Túria … Colón) и пляж — их карта и улицы тоже сохраняются.
const EXTRA = [{ s: 39.455, w: -0.405, n: 39.49, e: -0.358 }, { s: 39.455, w: -0.345, n: 39.485, e: -0.315 }];
const DATA = ['data/graph-valencia.json'];
const MAX_Z = 14; // глубже у OpenFreeMap тайлов нет — карта растягивает z14
const FONTS = ['Noto Sans Regular', 'Noto Sans Italic', 'Noto Sans Bold'];
const RANGES = ['0-255', '256-511', '8192-8447'];
const SPRITE = 'https://tiles.openfreemap.org/sprites/ofm_f384/ofm';
const VERSION = 2; // поменять, если список выше изменится

const lon2x = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

export function tileList(template, maxZ = MAX_Z, bbox = BBOX) {
  const out = [];
  for (let z = 0; z <= maxZ; z++) {
    for (let x = lon2x(bbox.w, z); x <= lon2x(bbox.e, z); x++) {
      for (let y = lat2y(bbox.n, z); y <= lat2y(bbox.s, z); y++) {
        out.push(template.replace('{z}', z).replace('{x}', x).replace('{y}', y));
      }
    }
  }
  return out;
}

export async function setupOffline({ styleUrl, onDone } = {}) {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
  } catch {
    return; // например, страница открыта по http с другого компьютера — без офлайна
  }
  if (!navigator.onLine) return;
  const tj = await fetch('https://tiles.openfreemap.org/planet').then((r) => r.json()).catch(() => null);
  if (!tj) return;
  const key = `${VERSION}|${tj.tiles[0]}`;
  if (localStorage.getItem('kp.offline') === key) return; // эта версия карты уже сохранена

  const urls = [
    styleUrl,
    ...tileList(tj.tiles[0]),
    ...EXTRA.flatMap((b) => tileList(tj.tiles[0], MAX_Z, b).filter((u) => /\/1[2-4]\//.test(u))),
    ...DATA,
    ...tileList('https://tiles.openfreemap.org/natural_earth/ne2sr/{z}/{x}/{y}.png', 6),
    ...FONTS.flatMap((f) => RANGES.map((r) => `https://tiles.openfreemap.org/fonts/${encodeURIComponent(f)}/${r}.pbf`)),
    ...['.json', '.png', '@2x.json', '@2x.png'].map((s) => SPRITE + s),
  ];
  let ok = 0;
  for (let i = 0; i < urls.length; i += 6) {
    const res = await Promise.all(urls.slice(i, i + 6).map((u) => fetch(u).then((r) => r.ok, () => false)));
    ok += res.filter(Boolean).length;
  }
  if (ok >= urls.length - 3) {
    localStorage.setItem('kp.offline', key);
    onDone?.(ok);
  }
}
