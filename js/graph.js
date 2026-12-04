import { haversine, projectOnSegment, polylineLength } from './geo.js';

// Граф улиц. json = { nodes: {id: [lat,lon]}, edges: [{id,u,v,len?,geom}] }
export class Graph {
  constructor(json) {
    this.nodes = new Map(Object.entries(json.nodes).map(([k, v]) => [String(k), v]));
    this.edges = json.edges.map((e) => ({
      id: e.id,
      u: String(e.u),
      v: String(e.v),
      geom: e.geom,
      len: e.len ?? polylineLength(e.geom),
      name: e.name || '',
      hw: e.hw || '',
    }));
    this.adj = new Map();
    this.edges.forEach((e, i) => {
      if (!this.adj.has(e.u)) this.adj.set(e.u, []);
      if (!this.adj.has(e.v)) this.adj.set(e.v, []);
      this.adj.get(e.u).push(i);
      if (e.v !== e.u) this.adj.get(e.v).push(i);
    });
    this._buildIndex();
    this._buildComponents();
  }

  // Куски карты, не связанные с основной сетью улиц (обрывки дорожек), к ним
  // нельзя привязывать старт/финиш — оттуда никуда не дойти.
  _buildComponents() {
    this.comp = new Map();
    const size = [];
    for (const start of this.adj.keys()) {
      if (this.comp.has(start)) continue;
      const id = size.length;
      let n = 0;
      const stack = [start];
      this.comp.set(start, id);
      while (stack.length) {
        const cur = stack.pop();
        n++;
        for (const i of this.adj.get(cur)) {
          const e = this.edges[i];
          const nxt = e.u === cur ? e.v : e.u;
          if (!this.comp.has(nxt)) {
            this.comp.set(nxt, id);
            stack.push(nxt);
          }
        }
      }
      size.push(n);
    }
    this.mainComp = size.indexOf(Math.max(...size, 0));
    // В карте Валенсии два больших куска (центр и пляж) — к обоим можно привязываться.
    const max = Math.max(...size, 0);
    this.bigComps = new Set(size.map((n, i) => (i === this.mainComp || (n >= max * 0.1 && n >= 200) ? i : -1)).filter((i) => i >= 0));
  }

  inMain(edge) {
    return this.bigComps.has(this.comp.get(edge.u));
  }

  // Простая сетка ~200 м для быстрого поиска ближайшего ребра.
  _buildIndex() {
    this.cell = 0.002;
    this.index = new Map();
    this.edges.forEach((e, i) => {
      let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
      for (const [la, lo] of e.geom) {
        minLat = Math.min(minLat, la); maxLat = Math.max(maxLat, la);
        minLon = Math.min(minLon, lo); maxLon = Math.max(maxLon, lo);
      }
      for (let x = Math.floor(minLat / this.cell); x <= Math.floor(maxLat / this.cell); x++)
        for (let y = Math.floor(minLon / this.cell); y <= Math.floor(maxLon / this.cell); y++) {
          const k = x + ':' + y;
          if (!this.index.has(k)) this.index.set(k, []);
          this.index.get(k).push(i);
        }
    });
  }

  _candidates(p, ring) {
    const cx = Math.floor(p[0] / this.cell), cy = Math.floor(p[1] / this.cell);
    const out = new Set();
    for (let x = cx - ring; x <= cx + ring; x++)
      for (let y = cy - ring; y <= cy + ring; y++)
        for (const i of this.index.get(x + ':' + y) || []) out.add(i);
    return out;
  }

  // Ближайшая точка на ребре: { edgeIndex, point, dist, offset } (offset — метры от u).
  nearestEdge(p, filter = null) {
    let best = null;
    for (const ring of [1, 3]) {
      for (const i of this._candidates(p, ring)) {
        if (filter && !filter(this.edges[i])) continue;
        const g = this.edges[i].geom;
        let acc = 0;
        for (let s = 1; s < g.length; s++) {
          const r = projectOnSegment(p, g[s - 1], g[s]);
          if (!best || r.dist < best.dist) {
            best = {
              edgeIndex: i,
              point: r.point,
              dist: r.dist,
              offset: acc + haversine(g[s - 1], r.point),
              seg: s,
            };
          }
          acc += haversine(g[s - 1], g[s]);
        }
      }
      if (best) break;
    }
    return best;
  }
}
