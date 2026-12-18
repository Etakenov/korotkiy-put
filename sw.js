// Работа без интернета. Страница, данные и карта района хранятся в телефоне.
// Свои файлы — сначала сеть (чтобы приходили обновления), без сети — из кэша.
// Тайлы, шрифты, значки карты и библиотека MapLibre не меняются по одному адресу — сначала кэш.
const APP = 'kp-app-v17';
const MAP = 'kp-map-v1';
const SHELL = [
  './', 'index.html', 'css/app.css', 'manifest.webmanifest', 'icon.svg',
  'js/app.js', 'js/mapview.js', 'js/ghrouter.js', 'js/graph.js', 'js/routing.js', 'js/geo.js', 'js/blocks.js',
  'js/geocode.js', 'js/guidance.js', 'js/alerts.js', 'js/metro.js', 'js/hours.js', 'js/food.js', 'js/offline.js', 'js/bus.js', 'js/clock.js', 'js/tometro.js', 'js/transit.js', 'js/compass.js', 'js/gpsfilter.js', 'data/transit.json',
  'data/graph.json', 'data/places.json', 'data/metro.json', 'data/food.json', 'data/bus.json',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(APP).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => ![APP, MAP].includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const IMMUTABLE = [
  /^https:\/\/tiles\.openfreemap\.org\/planet\/[^/]+\/\d+\/\d+\/\d+\.pbf$/,
  /^https:\/\/tiles\.openfreemap\.org\/(fonts|sprites|natural_earth)\//,
  /^https:\/\/cdn\.jsdelivr\.net\/npm\/maplibre-gl@/,
];
const MAP_META = [/^https:\/\/tiles\.openfreemap\.org\/(styles\/|planet$)/];

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = req.url.split('#')[0];
  if (IMMUTABLE.some((r) => r.test(url))) return e.respondWith(cacheFirst(req, MAP));
  if (MAP_META.some((r) => r.test(url))) return e.respondWith(networkFirst(req, MAP));
  if (new URL(url).origin === self.location.origin) return e.respondWith(networkFirst(req, APP, true));
  // Поиск адресов, GraphHopper, спутник — только по сети.
});

async function cacheFirst(req, name) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) (await caches.open(name)).put(req, res.clone());
  return res;
}

async function networkFirst(req, name, ignoreSearch = false) {
  try {
    // no-cache: всегда сверяться с сервером (иначе браузер до 10 минут отдаёт старую версию данных)
    const res = await fetchWithTimeout(new Request(req, { cache: 'no-cache' }), 4000);
    if (res.ok) (await caches.open(name)).put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await caches.match(req, { ignoreSearch });
    if (hit) return hit;
    throw err;
  }
}

function fetchWithTimeout(req, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(req).then((r) => { clearTimeout(t); resolve(r); }, (e) => { clearTimeout(t); reject(e); });
  });
}
