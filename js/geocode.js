// Поиск адреса: сначала CartoCiudad (госсервис Испании, точные номера домов),
// если пусто или ошибка — Nominatim (OpenStreetMap, названия мест).

// Район поиска (south, west, north, east) — совпадает с картой + запас.
export const AREA = [39.45, -0.53, 39.57, -0.31]; // Ла-Каньяда … Валенсия до моря

const inArea = (lat, lon) => lat >= AREA[0] && lat <= AREA[2] && lon >= AREA[1] && lon <= AREA[3];

async function cartociudad(q, fetchFn) {
  const url =
    'https://www.cartociudad.es/geocoder/api/geocoder/candidates?limit=15&q=' +
    encodeURIComponent(q);
  const res = await fetchFn(url);
  if (!res.ok) throw new Error('cartociudad ' + res.status);
  const data = await res.json();
  return (data || [])
    .filter((c) => c.lat != null && c.lng != null && inArea(c.lat, c.lng))
    .map((c) => ({ label: c.address, lat: c.lat, lon: c.lng }));
}

async function nominatim(q, fetchFn) {
  const [s, w, n, e] = AREA;
  const url =
    'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&bounded=1' +
    `&viewbox=${w},${n},${e},${s}&q=` +
    encodeURIComponent(q);
  const res = await fetchFn(url);
  if (!res.ok) throw new Error('nominatim ' + res.status);
  const data = await res.json();
  return (data || []).map((r) => ({ label: r.display_name, lat: Number(r.lat), lon: Number(r.lon) }));
}

export async function searchPlaces(q, { fetchFn = globalThis.fetch.bind(globalThis) } = {}) {
  let out = [];
  try {
    out = await cartociudad(q, fetchFn);
  } catch {
    out = [];
  }
  if (out.length) return out;
  return nominatim(q, fetchFn);
}
