import { haversine } from './geo.js';

// Кратчайшие пешие маршруты по МЕТРАМ — те же правила, что в graphhopper/korotkiy.json:
// дворы/проезды (service, living_street), дорожки, тропы и лестницы чуть «дешевле»
// остальных улиц (~2,8%), переходы без зебры не запрещены, частные участки не в графе.
// Длина в ответе — всегда настоящие метры.
//
// findRoutes(graph, from, to, { blocked, k, maxSnap })
//   → [{ length, coords, edgeIds }] по возрастанию длины
//   бросает Error('OUT_OF_AREA') / Error('NO_ROUTE')

const MAX_SNAP_M = 150;
const MAX_OVERLAP = 0.7;   // доля длины альтернативы, общая с уже выбранными
const MAX_STRETCH = 1.25;  // альтернатива не длиннее 1.25 × кратчайшего
const PENALTY = 1.4;       // во сколько раз «дорожают» уже использованные рёбра
const MAX_ITER = 12;

const S = '__S', T = '__T';

// В GraphHopper вес = d·0,72/priority + d·0,07 (скорость 5 км/ч, distance_influence 70);
// priority 1 для «любимых» типов и 0,97 для прочих → прочие дороже в 0,8123/0,79 ≈ 1,028 раза.
const PREFERRED = new Set(['footway', 'pedestrian', 'path', 'steps', 'living_street', 'service']);
export const OTHER_FACTOR = (0.72 / 0.97 + 0.07) / (0.72 + 0.07);
export const costFactor = (hw) => (PREFERRED.has(hw) ? 1 : OTHER_FACTOR);

export function findRoutes(graph, from, to, opts = {}) {
  const blocked = opts.blocked || new Set();
  const k = opts.k ?? 3;
  const maxSnap = opts.maxSnap ?? MAX_SNAP_M;
  const ok = (e) => !blocked.has(e.id) && graph.inMain(e);

  const sSnap = graph.nearestEdge(from, ok);
  const tSnap = graph.nearestEdge(to, ok);
  for (const [snap, p] of [[sSnap, from], [tSnap, to]]) {
    if (snap && snap.dist <= maxSnap) continue;
    // Рядом есть улица, но она заблокирована → маршрута нет; иначе — вне карты.
    const any = graph.nearestEdge(p);
    throw new Error(any && any.dist <= maxSnap ? 'NO_ROUTE' : 'OUT_OF_AREA');
  }

  const virt = buildVirtual(graph, sSnap, tSnap);
  const neighbors = makeNeighbors(graph, blocked, virt);
  const goal = to;
  const h = (node) => haversine(posOf(graph, virt, node), goal);

  const weight = new Map(); // ключ куска → множитель штрафа
  const found = [];
  const accepted = [];

  for (let iter = 0; iter < MAX_ITER && accepted.length < k; iter++) {
    const path = astar(S, T, neighbors, (piece) => piece.len * costFactor(piece.hw) * (weight.get(piece.key) || 1), h);
    if (!path) break;
    const route = toRoute(path);
    for (const piece of path) weight.set(piece.key, (weight.get(piece.key) || 1) * PENALTY);

    if (found.some((r) => sameRoute(r, route))) continue;
    found.push(route);

    if (accepted.length === 0) {
      accepted.push(route);
      continue;
    }
    if (route.length > accepted[0].length * MAX_STRETCH) break; // дальше только длиннее
    if (accepted.every((a) => overlap(route, a) < MAX_OVERLAP)) accepted.push(route);
  }

  if (accepted.length === 0) throw new Error('NO_ROUTE');
  accepted.sort((a, b) => a.length - b.length);
  return accepted.map(({ length, coords, edgeIds, parts }) => ({ length, coords, edgeIds, parts }));
}

// Из нескольких мест (например, все Mercadona) выбирает то, до которого
// короче всего идти ПО УЛИЦАМ. → { item, routes } или null, если ни до одного нет пути.
export function pickNearest(graph, from, items, opts = {}) {
  let best = null;
  for (const item of items) {
    let routes;
    try {
      routes = findRoutes(graph, from, [item.lat, item.lon], opts);
    } catch {
      continue;
    }
    if (!best || routes[0].length < best.routes[0].length) best = { item, routes };
  }
  return best;
}

// --- виртуальные куски от точки старта/финиша до концов ребра ---------------

function splitGeom(edge, snap) {
  const g = edge.geom;
  const head = g.slice(0, snap.seg).concat([snap.point]); // u → точка
  const tail = [snap.point].concat(g.slice(snap.seg));     // точка → v
  return { head, tail };
}

function buildVirtual(graph, sSnap, tSnap) {
  const pieces = new Map(); // node → [piece]
  const add = (p) => {
    if (!pieces.has(p.a)) pieces.set(p.a, []);
    if (!pieces.has(p.b)) pieces.set(p.b, []);
    pieces.get(p.a).push(p);
    pieces.get(p.b).push(p);
  };
  const pos = new Map([[S, sSnap.point], [T, tSnap.point]]);

  const attach = (name, snap) => {
    const e = graph.edges[snap.edgeIndex];
    const { head, tail } = splitGeom(e, snap);
    add({ key: `${name}:u`, baseId: e.id, name: e.name, hw: e.hw, a: e.u, b: name, len: snap.offset, geom: head });
    add({ key: `${name}:v`, baseId: e.id, name: e.name, hw: e.hw, a: name, b: e.v, len: Math.max(0, e.len - snap.offset), geom: tail });
  };
  attach(S, sSnap);
  attach(T, tSnap);

  if (sSnap.edgeIndex === tSnap.edgeIndex) {
    const e = graph.edges[sSnap.edgeIndex];
    const [first, second] = sSnap.offset <= tSnap.offset ? [sSnap, tSnap] : [tSnap, sSnap];
    const geom = [first.point]
      .concat(e.geom.slice(first.seg, second.seg))
      .concat([second.point]);
    const a = first === sSnap ? S : T;
    const b = first === sSnap ? T : S;
    add({ key: 'ST', baseId: e.id, name: e.name, hw: e.hw, a, b, len: Math.abs(tSnap.offset - sSnap.offset), geom });
  }
  return { pieces, pos };
}

function posOf(graph, virt, node) {
  return virt.pos.get(node) || graph.nodes.get(node);
}

function makeNeighbors(graph, blocked, virt) {
  const cache = new Map();
  return (node) => {
    if (cache.has(node)) return cache.get(node);
    const out = [];
    for (const i of graph.adj.get(node) || []) {
      const e = graph.edges[i];
      if (blocked.has(e.id)) continue;
      out.push({ key: e.id, baseId: e.id, name: e.name, hw: e.hw, a: e.u, b: e.v, len: e.len, geom: e.geom });
    }
    for (const p of virt.pieces.get(node) || []) out.push(p);
    cache.set(node, out);
    return out;
  };
}

// --- A* -------------------------------------------------------------------

function astar(src, dst, neighbors, cost, h) {
  const g = new Map([[src, 0]]);
  const prev = new Map(); // node → { node, piece }
  const heap = new MinHeap();
  heap.push(h(src), src);
  const closed = new Set();

  while (heap.size) {
    const cur = heap.pop();
    if (closed.has(cur)) continue;
    if (cur === dst) break;
    closed.add(cur);
    const gc = g.get(cur);
    for (const piece of neighbors(cur)) {
      const nxt = piece.a === cur ? piece.b : piece.a;
      if (closed.has(nxt)) continue;
      const ng = gc + cost(piece);
      if (ng < (g.get(nxt) ?? Infinity)) {
        g.set(nxt, ng);
        prev.set(nxt, { node: cur, piece });
        heap.push(ng + h(nxt), nxt);
      }
    }
  }
  if (!g.has(dst)) return null;

  const path = [];
  for (let n = dst; n !== src; ) {
    const step = prev.get(n);
    path.push({ ...step.piece, from: step.node, to: n });
    n = step.node;
  }
  return path.reverse();
}

class MinHeap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v;
    const top = v[0];
    const lk = k.pop(), lv = v.pop();
    if (k.length) {
      let i = 0;
      const n = k.length;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}

// --- сборка результата ------------------------------------------------------

function toRoute(path) {
  const coords = [];
  const edgeIds = [];
  const lenByBase = new Map();
  const parts = []; // { name, start } — с какого индекса coords начинается кусок улицы
  let length = 0;
  for (const p of path) {
    const geom = p.from === p.a ? p.geom : p.geom.slice().reverse();
    if (p.len > 0) parts.push({ name: p.name || '', hw: p.hw || '', start: Math.max(0, coords.length - 1) });
    for (const c of geom) {
      const last = coords[coords.length - 1];
      if (!last || last[0] !== c[0] || last[1] !== c[1]) coords.push(c);
    }
    length += p.len;
    if (p.len > 0) {
      if (edgeIds[edgeIds.length - 1] !== p.baseId) edgeIds.push(p.baseId);
      lenByBase.set(p.baseId, (lenByBase.get(p.baseId) || 0) + p.len);
    }
  }
  return { length, coords, edgeIds, lenByBase, parts };
}

function sameRoute(a, b) {
  return a.edgeIds.length === b.edgeIds.length && a.edgeIds.every((id, i) => id === b.edgeIds[i]);
}

// Доля длины маршрута r, проходящая по тем же рёбрам, что и маршрут other.
function overlap(r, other) {
  let shared = 0;
  for (const [id, len] of r.lenByBase) {
    if (other.lenByBase.has(id)) shared += Math.min(len, other.lenByBase.get(id));
  }
  return r.length > 0 ? shared / r.length : 1;
}
