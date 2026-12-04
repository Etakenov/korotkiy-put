// «Тут не пройти» и история мест. Всё хранится в localStorage телефона.

function load(storage, key, fallback) {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function createBlocks(storage) {
  const KEY = 'kp.blocked';
  const set = new Set(load(storage, KEY, []));
  const save = () => storage.setItem(KEY, JSON.stringify([...set]));
  return {
    set,
    has: (id) => set.has(id),
    add(id) { set.add(id); save(); },
    remove(id) { set.delete(id); save(); },
    clear() { set.clear(); save(); },
    list: () => [...set],
  };
}

export function createHistory(storage, max = 10) {
  const KEY = 'kp.history';
  let items = load(storage, KEY, []);
  return {
    list: () => items.slice(),
    push(place) {
      items = [place, ...items.filter((p) => p.label !== place.label)].slice(0, max);
      storage.setItem(KEY, JSON.stringify(items));
    },
  };
}
