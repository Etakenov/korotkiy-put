import { madridNow } from './clock.js';
import { Graph } from './graph.js';
import { findRoutes, pickNearest } from './routing.js';
import { remainingAlong, haversine } from './geo.js';
import { createBlocks, createHistory } from './blocks.js';
import { searchPlaces } from './geocode.js';
import { buildSteps, progressOnRoute, nextStep, describe, fmtDistance } from './guidance.js';
import { createAlerts } from './alerts.js';
import { planLeave, onTheWay, hhmm } from './metro.js';
import { CUISINES, WHEN, filterFood, title, subtitle, hoursText } from './food.js';
import { openState } from './hours.js';
import { busDepartures, nextAfter, dayType, DAY_LABEL } from './bus.js';
import { createMapView, STYLE } from './mapview.js';
import { setupOffline } from './offline.js';
import { ghRoutes, ghAvailable } from './ghrouter.js';
import { busToMetro, metroToHome } from './tometro.js';

const $ = (id) => document.getElementById(id);
const WALK_M_PER_MIN = 80; // ~4.8 км/ч
const OFF_ROUTE_M = 40;    // дальше от линии — пересчитываем маршрут
const BLOCK_TAP_M = 30;    // радиус попадания пальцем по улице в режиме блокировки

const blocks = createBlocks(localStorage);
const history = createHistory(localStorage);

const state = {
  graph: null,
  gps: null,          // [lat, lon] последняя позиция
  manualStart: null,  // [lat, lon] если старт выбран на карте
  dest: null,         // { lat, lon, label }
  routes: [],
  selected: 0,
  blocking: false,
  armStart: false,
  armHome: false,     // ждём касания карты, чтобы отметить дом
  steps: [],          // подсказки поворотов выбранного маршрута
  navAt: null,        // где я на маршруте (метры от начала)
  nav: false,         // режим «Идти»
  follow: true,       // карта следует за мной
  announced: new Set(),
  heading: null,
  metro: null,        // расписание La Canyada
  metroDir: localStorage.getItem('kp.metroDir') || 'valencia',
};
const METRO_BUFFER_MIN = 5; // быть на станции за 5 минут до поезда
const alerts = createAlerts();
const ALERT_M = 30; // за сколько метров до поворота вибрировать

// --- карта -----------------------------------------------------------------

// MapLibre + бесплатные векторные тайлы OpenFreeMap (OSM). Точки везде [lat, lon].
// Если браузер не умеет WebGL2, карты не будет, но маршруты, подсказки и метро работают.
let view;
try {
  view = createMapView('map', { center: [39.532, -0.484], zoom: 15 });
} catch (e) {
  console.error(e);
  const noop = () => {};
  view = new Proxy({}, { get: (_, k) => (k === 'getZoom' ? () => 15 : noop) });
  document.getElementById('map').innerHTML =
    '<div class="nomap">Карта не показывается: браузер без WebGL2. Маршруты и подсказки работают.</div>';
}

// --- сообщения ---------------------------------------------------------------

let toastTimer;
function toast(msg, ms = 3500) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

const fmtM = (m) => (m >= 1000 ? (m / 1000).toFixed(2).replace('.', ',') + ' км' : Math.round(m) + ' м');
const fmtMin = (m) => `~${Math.max(1, Math.round(m / WALK_M_PER_MIN))} мин`;

// --- маршрут ------------------------------------------------------------------

// Старт: точка на карте → GPS → дом (если GPS нет, например на компьютере).
function startPoint() {
  if (state.manualStart) return state.manualStart;
  if (state.gps) return state.gps;
  const h = state.places?.home;
  return h ? [h.lat, h.lon] : null;
}

// Маршрутизатор: свой GraphHopper (custom model «короткий путь»), а если он не запущен —
// встроенный A* по data/graph.json. Оба считают по тем же данным OpenStreetMap.
// GraphHopper живёт на Mac, поэтому спрашиваем его, только когда страница открыта с самого Mac.
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
let ghUp = LOCAL ? null : false; // null — ещё не проверяли
async function checkGh() {
  if (!LOCAL) return;
  const was = ghUp;
  ghUp = await ghAvailable();
  if (was !== null && was !== ghUp && state.dest) recompute({ keepView: true });
}
setInterval(() => { if (!document.hidden && !ghUp) checkGh(); }, 30000);

function blockedGeoms() {
  if (!state.graph) return [];
  const byId = new Map(state.graph.edges.map((e) => [e.id, e]));
  return blocks.list().map((id) => byId.get(id)?.geom).filter(Boolean);
}

async function routeBetween(from, to, k = 3) {
  if (ghUp === null) await checkGh();
  if (ghUp) {
    try {
      return { routes: await ghRoutes(from, to, { blockedGeoms: blockedGeoms(), k }), engine: 'gh' };
    } catch (e) {
      if (e.message === 'OUT_OF_AREA' || e.message === 'NO_ROUTE') throw e;
      ghUp = false; // сервер пропал — дальше встроенный, раз в 30 с проверяем снова
    }
  }
  return { routes: findRoutes(state.graph, from, to, { blocked: blocks.set, k }), engine: 'local' };
}

let routeSeq = 0;
async function recompute({ keepView = false } = {}) {
  const seq = ++routeSeq;
  if (!state.graph || !state.dest) {
    state.routes = [];
    view.setRoutes([], 0);
    renderRoutes();
    return;
  }
  const from = startPoint();
  if (from && !state.gps) view.setStart(from); // старт от дома/точки
  else if (!state.manualStart) view.setStart(null);
  if (!from) {
    $('hint').textContent = 'Нет GPS. Нажмите «Старт» и коснитесь карты, чтобы поставить начало.';
    return;
  }
  try {
    const { routes, engine } = await routeBetween(from, [state.dest.lat, state.dest.lon]);
    if (seq !== routeSeq) return; // пока считали, пользователь выбрал другое
    state.routes = routes;
    state.engine = engine;
    state.selected = 0;
    $('hint').textContent = '';
  } catch (e) {
    if (seq !== routeSeq) return;
    state.routes = [];
    $('hint').textContent =
      e.message === 'OUT_OF_AREA'
        ? 'Точка вне района карты (Ла-Каньяда) или дальше 150 м от улицы.'
        : 'Маршрут не найден — возможно, всё перекрыто блокировками.';
  }
  drawRoutes();
  renderRoutes();
  computeSteps();
  if (!keepView && !state.nav && state.routes.length) {
    view.fitTo(state.routes.flatMap((r) => r.coords), { top: document.querySelector('.top').offsetHeight + 16, left: 30, right: 30, bottom: $('sheet').offsetHeight + 20 });
  }
}

function drawRoutes() {
  view.setRoutes(state.routes, state.selected);
}
// Касание по линии маршрута выбирает его (кроме режимов блокировки и выбора старта).
view.onRouteClick((i) => {
  if (state.blocking || state.armStart) return false;
  select(i);
  return true;
});

function select(i) {
  state.selected = i;
  drawRoutes();
  renderRoutes();
  computeSteps();
}

// --- подсказки поворотов ----------------------------------------------------------

function computeSteps() {
  const r = state.routes[state.selected];
  state.steps = r ? buildSteps(r) : [];
  state.navAt = null;
  state.announced = new Set();
  renderBanner();
}

// --- метро: во сколько выходить ------------------------------------------------------

function isMetroDest() {
  const m = state.metro?.station;
  return !!(m && state.dest && haversine([m.lat, m.lon], [state.dest.lat, state.dest.lon]) < 250);
}

function renderMetro() {
  const box = $('metro');
  const r = state.routes[state.selected];
  if (!r || !isMetroDest()) { box.hidden = true; return; }
  box.hidden = false;
  box.querySelectorAll('.metro-dirs button').forEach((b) => b.classList.toggle('on', b.dataset.dir === state.metroDir));
  const list = $('metro-list');
  const now = madridNow();
  const left = state.navAt != null ? Math.max(0, r.length - state.navAt) : r.length;
  const walkMin = Math.ceil(left / WALK_M_PER_MIN);

  renderMetroBus(now, walkMin);
  if (state.nav && state.gps && state.navAt != null) {
    const w = onTheWay(state.metro, { dir: state.metroDir, now, walkMin });
    list.innerHTML = w
      ? `<li class="${w.spareMin >= METRO_BUFFER_MIN ? 'ok' : w.spareMin >= 1 ? 'soon' : 'now'}"><span class="tr">${hhmm(w.train)}</span>` +
        `<span class="lv">успеваете</span><span class="in">запас ${w.spareMin} мин</span></li>` +
        `<div class="metro-note">Дойдёте за ~${walkMin} мин</div>` + metroSourceNote()
      : '<li>Сегодня поездов больше нет</li>';
    return;
  }
  const plan = planLeave(state.metro, { dir: state.metroDir, now, walkMin, bufferMin: METRO_BUFFER_MIN });
  if (!plan.length) { list.innerHTML = '<li>В ближайшие часы поездов нет</li>'; return; }
  list.innerHTML =
    plan
      .map((p) => {
        const cls = p.leaveIn <= 0 ? 'now' : p.leaveIn <= 5 ? 'soon' : '';
        const when = p.leaveIn < 0 ? `бегом! запас ${METRO_BUFFER_MIN + p.leaveIn} мин` : p.leaveIn === 0 ? 'выходите сейчас' : `через ${p.leaveIn} мин`;
        return `<li class="${cls}"><span class="tr">${hhmm(p.train)}</span><span class="lv">выйти в ${hhmm(p.leave)}</span><span class="in">${when}</span></li>`;
      })
      .join('') +
    `<div class="metro-note">Пешком ~${walkMin} мин + ${METRO_BUFFER_MIN} мин на станции</div>` +
    metroSourceNote();
}

// До метро на автобусе (3B / 4 от C/221 – C/205 до поликлиники на Carrer 29) — если это быстрее, чем пешком.
function renderMetroBus(now, walkMin) {
  const box = $('metro-bus');
  const cfg = state.bus?.toMetro;
  const stop = cfg && state.bus.stops.find((s) => s.id === cfg.stop);
  const w = stop && !state.nav ? walkingDistance(stop) : null;
  if (!w || w.m > 1500) { box.hidden = true; return; }
  const walkToStopMin = Math.ceil(w.m / WALK_M_PER_MIN);
  const opts = busToMetro(state.bus, state.metro, {
    now, dir: state.metroDir, walkToStopMin, walkToMetroMin: walkMin, override: busOverride, busBufferMin: BUS_BUFFER_MIN, metroBufferMin: METRO_BUFFER_MIN,
  });
  box.hidden = false;
  const gainText = (g) => (g === Infinity ? 'пешком на этот поезд уже не успеть' : g > 0 ? `можно выйти на ${g} мин позже, чем пешком` : g === 0 ? 'выходить так же, как пешком' : `пешком можно выйти на ${-g} мин позже`);
  const rows = opts.map((o) => {
    const cls = o.leaveIn <= 0 ? 'now' : o.leaveIn <= 5 ? 'soon' : '';
    const when = o.leaveIn <= 0 ? 'выходите сейчас' : `через ${o.leaveIn} мин`;
    return `<li class="${cls}${o.gainMin > 0 ? ' win' : ' lose'}" data-t="${+o.bus}" data-line="${escapeHtml(o.line)}">` +
      `<span class="tr">${hhmm(o.bus)}</span>` +
      `<span class="lv"><b class="bus-line pb">${escapeHtml(o.line)}</b> выйти в ${hhmm(o.leave)} → поезд ${hhmm(o.train)}<small>${gainText(o.gainMin)}</small></span>` +
      `<span class="in">${when}</span></li>`;
  }).join('');
  box.innerHTML =
    `<div class="metro-bus-head">🚌 Или на автобусе</div>` +
    (rows ? `<ol class="metro-list">${rows}</ol>` : '<div class="metro-note">В ближайшие часы автобусов к метро нет.</div>') +
    `<div class="metro-note">${escapeHtml(stop.name)} (${escapeHtml(stop.side)}, ~${walkToStopMin} мин пешком) → ` +
    `выйти на 3-й остановке <b>${escapeHtml(cfg.alight.name)}</b>, оттуда ~${Math.ceil(cfg.walkM / WALK_M_PER_MIN)} мин до станции. ${escapeHtml(cfg.note)}</div>`;
  box.querySelectorAll('li[data-t]').forEach((li) => {
    li.onclick = () => setDest({ lat: stop.lat, lon: stop.lon, label: `Остановка ${stop.name} (${li.dataset.line} в ${hhmm(new Date(+li.dataset.t))} → метро)` });
  });
}

// Откуда расписание и насколько оно свежее. Опоздания в реальном времени не учтены.
function metroSourceNote() {
  const built = state.metro?.built ? new Date(state.metro.built) : null;
  const days = built ? Math.floor((Date.now() - built) / 86400e3) : null;
  const d = built ? built.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) : '?';
  const stale = days == null || days > 7;
  return (
    `<div class="metro-note${stale ? ' stale' : ''}">` +
    (stale ? '⚠️ Расписание устарело (от ' + d + '), обновите. ' : `По плановому расписанию FGV от ${d}. `) +
    'Опоздания и сбои не учтены — <a href="https://www.metrovalencia.es" target="_blank" rel="noopener">проверить на metrovalencia.es</a></div>'
  );
}
$('metro').querySelectorAll('.metro-dirs button').forEach((b) => {
  b.onclick = () => {
    state.metroDir = b.dataset.dir;
    localStorage.setItem('kp.metroDir', state.metroDir);
    renderMetro();
  };
});
setInterval(() => { if (!document.hidden) renderMetro(); }, 20000);

function renderBanner() {
  renderMetro();
  const r = state.routes[state.selected];
  const banner = $('banner');
  $('btn-go').hidden = !r;
  if (!r || (!state.nav && !state.gps)) {
    // Без GPS и до «Идти» показываем только первую подсказку.
    banner.hidden = !r;
    if (r) showStep(state.steps[0], null);
    return;
  }
  const useGps = state.gps && !state.manualStart;
  let at = 0;
  if (useGps) {
    const pr = progressOnRoute(r, state.gps, state.navAt);
    if (pr.dist < OFF_ROUTE_M) at = state.navAt = pr.at;
    else if (state.navAt != null) at = state.navAt;
  }
  const n = nextStep(state.steps, at);
  banner.hidden = false;
  if (!n) return showStep({ type: 'arrive' }, 0);
  showStep(n.step, n.distance);
  if (state.nav && useGps && n.distance <= ALERT_M) {
    const key = n.step.type + '@' + Math.round(n.step.at);
    if (!state.announced.has(key)) {
      state.announced.add(key);
      n.step.type === 'arrive' ? alerts.arrive() : alerts.turn();
    }
  }
}

function showStep(step, distance) {
  if (!step) return;
  const d = describe(step);
  $('nb-arrow').textContent = d.arrow;
  const noDist = step.type === 'depart' || distance == null || (step.type === 'arrive' && distance < 15);
  $('nb-dist').textContent = noDist ? '' : fmtDistance(distance);
  $('nb-text').textContent = d.text;
  $('nb-dist').hidden = !$('nb-dist').textContent;
}

// Сколько карты закрыто сверху (поиск, подсказка) и снизу (панель маршрутов).
function insets() {
  return { top: document.querySelector('.top').offsetHeight + 8, bottom: $('sheet').offsetHeight };
}

function setNav(on) {
  state.nav = on;
  document.body.classList.toggle('navigating', on);
  $('btn-go').textContent = on ? '■ Стоп' : '▶ Идти';
  $('btn-go').classList.toggle('stop', on);
  alerts.keepAwake(on);
  if (!on) view.resetNorth();
  if (on) {
    alerts.unlock();
    setBlocking(false);
    state.follow = true;
    $('btn-locate').classList.remove('off');
    if (state.gps) view.follow(state.gps, state.heading, 18, insets());
    else toast('Жду GPS… Подсказки появятся, когда телефон определит место.');
  }
  renderBanner();
}
$('btn-go').onclick = () => setNav(!state.nav);
// Двинули карту пальцем — перестаём следовать, пока не нажмут ◎.
view.onDragStart(() => {
  if (!state.nav) return;
  state.follow = false;
  $('btn-locate').classList.add('off');
});

function renderRoutes() {
  const ol = $('routes');
  ol.innerHTML = '';
  const best = state.routes[0]?.length;
  state.routes.forEach((r, i) => {
    const li = document.createElement('li');
    li.className = i === state.selected ? 'on' : '';
    const diff = i === 0 ? 'кратчайший' : `+${Math.round(r.length - best)} м`;
    li.innerHTML = `<span class="dot"></span><span class="m">${fmtM(r.length)}</span><span class="t">${fmtMin(r.length)}</span><span class="d">${diff}</span>`;
    if (i === state.selected && state.gps && !state.manualStart) {
      const { remaining, dist } = remainingAlong(r.coords, state.gps);
      if (dist < OFF_ROUTE_M && remaining < r.length - 20) {
        li.querySelector('.t').innerHTML = `<span class="left">осталось ${fmtM(remaining)}</span>`;
      }
    }
    li.onclick = () => select(i);
    ol.appendChild(li);
  });
  $('google-row').hidden = state.routes.length === 0;
  const eng = $('engine');
  eng.hidden = state.routes.length === 0;
  eng.textContent = state.engine === 'gh'
    ? 'Маршруты: свой GraphHopper · дворы и дорожки, лестницы, переходы без зебры'
    : LOCAL ? 'Маршруты: встроенный роутер (GraphHopper не запущен) · те же правила' : 'Маршруты считает телефон · дворы и дорожки, лестницы, переходы без зебры';
  renderSaving();
}

function renderSaving() {
  const g = Number($('google-m').value);
  const r = state.routes[state.selected];
  const el = $('saving');
  el.className = '';
  el.textContent = '';
  if (!g || !r) return;
  const d = g - r.length;
  el.className = d >= 0 ? 'plus' : 'minus';
  el.textContent = d >= 0 ? `экономия ${Math.round(d)} м (${Math.round((d / g) * 100)}%)` : `длиннее на ${Math.round(-d)} м`;
}
$('google-m').addEventListener('input', renderSaving);

function setDest(place) {
  if (document.body.classList.contains('food-open')) closeFood();
  state.dest = place;
  view.setDest([place.lat, place.lon]);
  $('q').value = place.label || '';
  $('q-clear').hidden = !place.label;
  $('google-m').value = '';
  recompute();
}

// --- GPS ---------------------------------------------------------------------

let lastRoutedFrom = null;
function onGps(pos) {
  const prev = state.gps;
  state.gps = [pos.coords.latitude, pos.coords.longitude];
  // Направление: от GPS, а если его нет — по последнему сдвигу больше 3 м.
  if (pos.coords.heading != null && !Number.isNaN(pos.coords.heading) && pos.coords.speed > 0.3) state.heading = pos.coords.heading;
  else if (prev && haversine(prev, state.gps) > 3) state.heading = bearingDeg(prev, state.gps);
  if (state.nav && state.follow) view.follow(state.gps, state.heading, 17, insets());
  view.setMe(state.gps, state.heading);
  if (state.manualStart || !state.dest) return;
  const r = state.routes[state.selected];
  const off = r ? remainingAlong(r.coords, state.gps).dist : Infinity;
  if (!r || (off > OFF_ROUTE_M && (!lastRoutedFrom || haversine(lastRoutedFrom, state.gps) > 15))) {
    lastRoutedFrom = state.gps;
    recompute({ keepView: !!r });
    if (r && state.nav) toast('Перестроил маршрут');
  } else {
    renderRoutes();
    renderBanner();
  }
}

function bearingDeg(a, b) {
  const toR = Math.PI / 180;
  const y = Math.sin((b[1] - a[1]) * toR) * Math.cos(b[0] * toR);
  const x = Math.cos(a[0] * toR) * Math.sin(b[0] * toR) - Math.sin(a[0] * toR) * Math.cos(b[0] * toR) * Math.cos((b[1] - a[1]) * toR);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}
if ('geolocation' in navigator) {
  navigator.geolocation.watchPosition(onGps, () => {
    if (!state.manualStart) toast('GPS недоступен — маршруты строю от дома. Другой старт: кнопка «Старт».');
  }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
}
$('btn-locate').onclick = () => {
  state.follow = true;
  $('btn-locate').classList.remove('off');
  if (state.gps) state.nav ? view.follow(state.gps, state.heading, 17, insets()) : view.setView(state.gps, Math.max(view.getZoom(), 17));
  else toast('Ещё нет позиции GPS');
};

let sat = false;
$('btn-layer').onclick = () => {
  sat = !sat;
  view.setSatellite(sat);
  $('btn-layer').textContent = sat ? '🗺' : '🛰';
};

// --- старт вручную -------------------------------------------------------------

function renderStartBtn() {
  const b = $('btn-start');
  b.classList.toggle('arm', state.armStart);
  b.textContent = state.armStart
    ? 'Коснитесь карты…'
    : state.manualStart
      ? 'Старт: точка на карте ✕'
      : state.gps || !state.places?.home ? 'Старт: моё место' : 'Старт: дом';
}
$('btn-start').onclick = () => {
  if (state.manualStart) {
    state.manualStart = null;
    view.setStart(null);
    renderStartBtn();
    recompute();
    return;
  }
  state.armStart = !state.armStart;
  if (state.armStart) setBlocking(false);
  renderStartBtn();
};

// --- блокировки ----------------------------------------------------------------

function drawBlocks() {
  if (!state.graph) return;
  const byId = new Map(state.graph.edges.map((e) => [e.id, e]));
  view.setBlocks(blocks.list().map((id) => byId.get(id)?.geom).filter(Boolean));
  $('blocks-n').textContent = blocks.list().length;
  $('btn-blocks').hidden = blocks.list().length === 0;
}

function setBlocking(on) {
  state.blocking = on;
  document.body.classList.toggle('blocking', on);
  $('btn-block').classList.toggle('on', on);
  $('btn-block').textContent = on ? '⛔ Коснитесь улицы… (готово)' : '⛔ Тут не пройти';
}
$('btn-block').onclick = () => {
  setBlocking(!state.blocking);
  if (state.blocking) {
    state.armStart = false;
    renderStartBtn();
    toast('Коснитесь участка улицы, где не пройти. Повторное касание снимает блок.');
  }
};
$('btn-blocks').onclick = () => {
  if (confirm(`Снять все блокировки (${blocks.list().length})?`)) {
    blocks.clear();
    drawBlocks();
    recompute({ keepView: true });
  }
};

function toggleBlockAt(p) {
  // Касание у перекрёстка неоднозначно — сначала ищем среди участков
  // выбранного маршрута (обычно закрывают именно его), затем среди всех.
  // У маршрутов GraphHopper нет id наших рёбер — считаем «на маршруте» ребро, чья середина лежит на линии.
  const r = state.routes[state.selected];
  const onRoute = new Set(r?.edgeIds || []);
  const midOnRoute = (e) => {
    const i = Math.floor((e.geom.length - 1) / 2), a = e.geom[i], b = e.geom[i + 1];
    return r && remainingAlong(r.coords, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]).dist < 4;
  };
  const unblockTap = (e) => onRoute.has(e.id) || blocks.has(e.id) || (!onRoute.size && midOnRoute(e));
  let near = r ? state.graph.nearestEdge(p, unblockTap) : null;
  if (!near || near.dist > BLOCK_TAP_M) near = state.graph.nearestEdge(p);
  if (!near || near.dist > BLOCK_TAP_M) {
    toast('Рядом нет улицы — коснитесь точнее');
    return;
  }
  const e = state.graph.edges[near.edgeIndex];
  if (blocks.has(e.id)) {
    blocks.remove(e.id);
    toast('Блок снят');
  } else {
    blocks.add(e.id);
    toast(`Участок ${Math.round(e.len)} м закрыт`);
  }
  drawBlocks();
  recompute({ keepView: true });
}

// --- касание карты ----------------------------------------------------------------

view.onClick((p) => {
  hideSuggest();
  if (!state.graph) return;
  if (state.blocking) return toggleBlockAt(p);
  if (state.armHome) {
    state.armHome = false;
    state.places.home = { lat: p[0], lon: p[1], label: 'Дом' };
    localStorage.setItem('kp.home', JSON.stringify(state.places.home)); // только в этом телефоне
    drawPlaces();
    renderQuick();
    renderStartBtn();
    toast('Дом отмечен. Чтобы перенести — подержите кнопку «Дом».');
    if (state.dest) recompute({ keepView: true });
    return;
  }
  if (state.armStart) {
    state.armStart = false;
    state.manualStart = p;
    view.setStart(p);
    renderStartBtn();
    recompute();
    return;
  }
  $('quick').querySelectorAll('button').forEach((x) => x.classList.remove('on'));
  setDest({ lat: p[0], lon: p[1], label: '' });
});

// --- поиск ------------------------------------------------------------------------

const q = $('q');
const sug = $('suggest');
let searchTimer, searchSeq = 0;

function hideSuggest() { sug.hidden = true; }
function showList(items, recent = false) {
  sug.innerHTML = '';
  if (!items.length) return hideSuggest();
  for (const it of items) {
    const li = document.createElement('li');
    if (recent) li.className = 'recent';
    const [main, ...rest] = it.label.split(',');
    li.innerHTML = `${escapeHtml(main)}<small>${escapeHtml(rest.join(',').trim())}</small>`;
    li.onclick = () => {
      hideSuggest();
      q.blur();
      history.push(it);
      setDest(it);
    };
    sug.appendChild(li);
  }
  sug.hidden = false;
}
function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

q.addEventListener('focus', () => { if (!q.value.trim()) showList(history.list(), true); });
q.addEventListener('input', () => {
  $('q-clear').hidden = !q.value;
  clearTimeout(searchTimer);
  const text = q.value.trim();
  if (text.length < 3) return showList(text ? [] : history.list(), true);
  searchTimer = setTimeout(async () => {
    const seq = ++searchSeq;
    try {
      const res = await searchPlaces(text);
      if (seq !== searchSeq) return;
      if (!res.length) { showList([]); toast('Ничего не найдено в районе'); return; }
      showList(res);
    } catch {
      if (seq === searchSeq) toast('Поиск адреса недоступен — выберите финиш касанием карты');
    }
  }, 300);
});
q.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sug.querySelector('li')?.click();
});
$('q-clear').onclick = () => {
  q.value = '';
  $('q-clear').hidden = true;
  state.dest = null;
  view.setDest(null);
  recompute();
  q.focus();
};

// --- еда: кухня и часы работы -------------------------------------------------------------

const foodPrefs = JSON.parse(localStorage.getItem('kp.food') || '{"cuisine":"all","when":"any"}');
const fill = (sel, items, val) => {
  sel.innerHTML = items.map((i) => `<option value="${i.key}">${i.label}</option>`).join('');
  sel.value = val;
};
fill($('food-cuisine'), CUISINES, foodPrefs.cuisine);
fill($('food-when'), WHEN, foodPrefs.when);
for (const id of ['food-cuisine', 'food-when']) {
  $(id).addEventListener('change', () => {
    foodPrefs.cuisine = $('food-cuisine').value;
    foodPrefs.when = $('food-when').value;
    localStorage.setItem('kp.food', JSON.stringify(foodPrefs));
    renderFood();
  });
}

let walkCache = { key: '', map: new Map() };
function walkingDistance(place) {
  const from = startPoint();
  if (!from || !state.graph) return null;
  const key = from.join(',') + '|' + blocks.list().length;
  if (walkCache.key !== key) walkCache = { key, map: new Map() };
  const id = place.lat + ',' + place.lon;
  if (!walkCache.map.has(id)) {
    let d;
    try {
      d = { m: findRoutes(state.graph, from, [place.lat, place.lon], { blocked: blocks.set, k: 1 })[0].length, exact: true };
    } catch {
      d = { m: haversine(from, [place.lat, place.lon]) * 1.3, exact: false };
    }
    walkCache.map.set(id, d);
  }
  return walkCache.map.get(id);
}

function openFood() {
  document.body.classList.add('food-open');
  $('shops').hidden = true;
  $('food').hidden = false;
  $('sheet').scrollTop = 0;
  renderFood();
}
function closeFood() {
  document.body.classList.remove('food-open');
  $('food').hidden = true;
  $('shops').hidden = true;
  $('bus').hidden = true;
  view.setMarkers('food', []);
  $('quick').querySelectorAll('button').forEach((x) => x.classList.remove('on'));
}
$('food-close').onclick = closeFood;

function renderFood() {
  if (!state.food) return;
  const now = madridNow();
  const { shown, unknownHours } = filterFood(state.food.places, { cuisine: foodPrefs.cuisine, when: foodPrefs.when, now });
  const rows = shown
    .map((p) => ({ p, d: walkingDistance(p) }))
    .sort((a, b) => (a.d?.m ?? Infinity) - (b.d?.m ?? Infinity));
  const list = $('food-list');
  list.innerHTML = '';
  const markers = [];
  for (const { p, d } of rows) {
    const h = hoursText(p, now);
    const li = document.createElement('li');
    const dist = d ? `${d.exact ? '' : '~'}${fmtM(d.m)} · ${fmtMin(d.m).replace('~', '')}` : '';
    li.innerHTML =
      `<span class="fn">${escapeHtml(title(p))}</span><span class="fd">${dist}</span>` +
      `<span class="fs">${escapeHtml(subtitle(p))}${p.addr ? ' · ' + escapeHtml(p.addr) : ''}</span>` +
      `<span class="fh ${h.cls}">${escapeHtml(h.text)}</span>`;
    const go = () => {
      closeFood();
      setDest({ lat: p.lat, lon: p.lon, label: title(p) });
    };
    li.onclick = go;
    list.appendChild(li);
    markers.push({ lat: p.lat, lon: p.lon, className: 'poi poi-food', html: '<span>🍽</span>', tooltip: `${title(p)} — ${h.text}`, onClick: go });
  }
  view.setMarkers('food', markers);
  if (!rows.length) list.innerHTML = '<li class="empty">Ничего не нашлось с такими фильтрами</li>';
  const total = state.food.places.length;
  $('food-note').textContent =
    (unknownHours ? `Скрыто ${unknownHours} мест: у них неизвестны часы работы. ` : '') +
    `Данные OpenStreetMap: часы указаны у ${state.food.places.filter((p) => p.oh).length} из ${total} мест.`;
}

// --- быстрые кнопки: дом, метро, магазины ---------------------------------------------

// Постоянные значки на карте: дом, метро, супермаркеты, estancos.
// Касание значка — маршрут туда.
const PLACE_ICON = { school: '🏫', metro: '🚇', consum: 'C', mercadona: 'M', estanco: '🚬', pharmacy: '💊', greengrocer: '🥦', shop: '🛒' };

function drawPlaces() {
  if (!state.places) return;
  const items = [];
  const put = (place, emoji, kind) =>
    items.push({
      lat: place.lat, lon: place.lon, className: `poi poi-${kind}`, html: `<span>${emoji}</span>`,
      tooltip: place.label.replace(/ — .*/, '') + (place.oh ? ' — ' + hoursText({ oh: place.oh }).text : ''),
      onClick: () => {
        if (state.blocking || state.armStart) return;
        $('quick').querySelectorAll('button').forEach((x) => x.classList.remove('on'));
        setDest(place);
      },
    });
  for (const g of state.places.groups) for (const it of g.items) put(it, PLACE_ICON[g.key] || '📍', g.key);
  // Остановки автобуса: подпись — куда отсюда уезжают (важно: две остановки по разные стороны улицы).
  for (const st of state.bus?.stops || []) {
    items.push({
      lat: st.lat, lon: st.lon,
      className: `poi poi-bus${st.unknown ? ' unknown' : ''}`,
      html: `<span>🚌</span><b class="bus-tag">${escapeHtml(st.tag || '')}${st.unknown ? ' ?' : ''}</b>`,
      tooltip: `${st.name}${st.ref ? ` (№${st.ref})` : ""}, ${st.side}. ${st.note}`,
      onClick: () => {
        if (state.blocking || state.armStart) return;
        openBus();
      },
    });
  }
  if (state.places.home) put(state.places.home, '🏠', 'home'); // последним — поверх соседей
  view.setMarkers('places', items);
}

function renderQuick() {
  const box = $('quick');
  box.innerHTML = '';
  if (!state.places) return;
  const add = (text, onclick) => {
    const b = document.createElement('button');
    b.textContent = text;
    b.onclick = () => {
      box.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      onclick();
    };
    box.appendChild(b);
    return b;
  };
  const armHome = () => {
    state.armHome = true;
    setBlocking(false);
    state.armStart = false;
    toast('Коснитесь карты там, где ваш дом. Он сохранится только в этом телефоне.', 6000);
  };
  if (state.places.home) {
    const b = add('🏠 Дом', () => setDest(state.places.home));
    // Подержать кнопку ~0,7 с — перенести дом.
    let t;
    b.addEventListener('pointerdown', () => (t = setTimeout(() => { t = null; armHome(); }, 700)));
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => clearTimeout(t));
    b.addEventListener('click', (e) => { if (state.armHome) e.stopImmediatePropagation(); }, true);
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  } else {
    add('🏠 Отметить дом', armHome);
  }
  if (state.food) add('🍽 Рестораны', openFood);
  if (state.bus) add('🚌 Автобус', openBus);
  for (const [key, set] of Object.entries(SHOP_SETS)) {
    if (state.places.groups.some((g) => set.kinds.includes(g.key) && g.items.length)) add(set.button, () => openShops(key));
  }
  const inSets = Object.values(SHOP_SETS).flatMap((x) => x.kinds);
  for (const g of state.places.groups) {
    if (!g.items.length || inSets.includes(g.key)) continue;
    add(g.label, () => goNearest(g));
  }
}

// --- автобусы у дома: Paternabus и Metrobús ----------------------------------------------

const BUS_BUFFER_MIN = 2; // прийти на остановку за 2 минуты
const busDay = $('bus-day');
let busOverride = null; // тип дня, выбранный вручную (только на сегодня)

function openBus() {
  document.body.classList.add('food-open');
  $('food').hidden = true;
  $('shops').hidden = true;
  $('bus').hidden = false;
  $('sheet').scrollTop = 0;
  renderBus();
}
$('bus-close').onclick = closeFood;
busDay.onchange = () => {
  busOverride = busDay.value === 'auto' ? null : busDay.value;
  renderBus();
};

function renderBus() {
  const bus = state.bus;
  if (!bus) return;
  const now = madridNow();
  const auto = dayType(bus, now);
  busDay.innerHTML =
    `<option value="auto">Сегодня: ${DAY_LABEL[auto]}</option>` +
    Object.entries(DAY_LABEL).filter(([k]) => k !== auto).map(([k, v]) => `<option value="${k}">Считать, что сегодня ${v}</option>`).join('');
  busDay.value = busOverride || 'auto';

  const stops = Object.fromEntries(bus.stops.map((s) => [s.id, s]));
  const walk = Object.fromEntries(bus.stops.map((s) => [s.id, walkingDistance(s)]));
  $('bus-stops').innerHTML = bus.stops
    .map((s) => {
      const w = walk[s.id];
      return `<div class="bus-stop${s.unknown ? ' unknown' : ''}"><b>🚏 ${escapeHtml(s.name)}</b> <small>${s.ref ? '№' + s.ref : ''}${w ? ' · ' + fmtM(w.m) : ''}</small>` +
        `<div>${escapeHtml(s.side)} → <b>${escapeHtml(s.goes)}</b></div><div class="bus-stop-note">${escapeHtml(s.note)}</div></div>`;
    })
    .join('');

  const list = $('bus-list');
  list.innerHTML = '';
  const deps = busDepartures(bus, now, { hours: 4, override: busOverride }).slice(0, 12);
  for (const d of deps) {
    const st = stops[d.stop];
    const w = walk[d.stop];
    const walkMin = w ? Math.ceil(w.m / WALK_M_PER_MIN) : 0;
    const leave = new Date(d.time - (walkMin + BUS_BUFFER_MIN) * 60e3);
    const leaveIn = Math.round((leave - now) / 60e3);
    const cls = leaveIn < 0 ? 'late' : leaveIn <= 5 ? 'soon' : '';
    const when = leaveIn < -BUS_BUFFER_MIN ? 'не успеть' : leaveIn <= 0 ? 'выходите сейчас' : `выйти в ${hhmm(leave)} · через ${leaveIn} мин`;
    const li = document.createElement('li');
    li.className = cls;
    li.innerHTML =
      `<span class="fn"><span class="bus-time">${hhmm(d.time)}</span> <span class="bus-line ${d.net === 'Metrobús' ? 'mb' : 'pb'}">${escapeHtml(d.line)}</span> → ${escapeHtml(d.to)}</span>` +
      `<span class="fd">${escapeHtml(when)}</span>` +
      `<span class="fs">🚏 ${escapeHtml(st.name)} · ${escapeHtml(st.side)}${w ? ` · пешком ~${walkMin} мин` : ''}</span>` +
      `<span class="fh">${w ? `пешком ~${walkMin} мин` : ''}</span>`;
    li.onclick = () => {
      closeFood();
      setDest({ lat: st.lat, lon: st.lon, label: `Остановка ${st.name} (${d.line} в ${hhmm(d.time)})` });
    };
    list.appendChild(li);
  }
  if (!deps.length) {
    const n = nextAfter(bus, now, { override: busOverride });
    list.innerHTML = `<li class="empty">В ближайшие 4 часа автобусов нет.${n ? ` Следующий: ${n.line} в ${hhmm(n.time)}${n.time.getDate() !== now.getDate() ? ' (завтра)' : ''}.` : ''}</li>`;
  }
  renderBusHome(now);
  $('bus-note').innerHTML =
    `Плановое расписание (${bus.sources.map((s) => `<a href="${s.url}" target="_blank" rel="noopener">${escapeHtml(s.label)}</a>`).join('; ')}). ` +
    'Опоздания не видны. Местные праздники Патерны могут быть не учтены — тогда выберите день вручную. В августе 3B, 2B и 2C не ходят.';
}
setInterval(() => { if (!$('bus').hidden && !document.hidden) renderBus(); }, 30000);

// От метро La Canyada домой: 3B (будни) / 4 (выходные) от поликлиники на Carrer 29.
let homeWalk = null; // { key, metroHome, stopHome } — метры, считаются один раз для текущего дома
let busHomeIn = 0; // буду на станции через N минут
function routeLen(a, b) {
  try { return findRoutes(state.graph, a, b, { blocked: blocks.set, k: 1 })[0].length; } catch { return haversine(a, b) * 1.3; }
}
function renderBusHome(now) {
  const box = $('bus-home');
  const cfg = state.bus?.toMetro?.back;
  const home = state.places.home;
  const m = state.metro?.station;
  const stop = cfg && state.bus.stops.find((s) => s.id === cfg.stop);
  if (!cfg || !home || !m || !stop || !state.graph) { box.innerHTML = ''; return; }
  const key = `${home.lat},${home.lon}|${blocks.list().length}`;
  if (homeWalk?.key !== key) {
    homeWalk = { key, metroHome: routeLen([m.lat, m.lon], [home.lat, home.lon]), stopHome: routeLen([stop.lat, stop.lon], [home.lat, home.lon]) };
  }
  const min = (x) => Math.ceil(x / WALK_M_PER_MIN);
  const from = new Date(now.getTime() + busHomeIn * 60e3);
  const walkToStopMin = min(state.bus.toMetro.walkM);
  const opts = metroToHome(state.bus, {
    from, walkToStopMin, walkStopHomeMin: min(homeWalk.stopHome), walkMetroHomeMin: min(homeWalk.metroHome), override: busOverride, busBufferMin: BUS_BUFFER_MIN,
  });
  const rows = opts.map((o) => {
    const g = o.gainMin > 0 ? `дома на ${o.gainMin} мин раньше, чем пешком` : o.gainMin === 0 ? 'дома тогда же, что и пешком' : `пешком дома на ${-o.gainMin} мин раньше`;
    const wait = o.waitMin <= 0 ? 'идите к остановке сразу' : `от станции выйти в ${hhmm(o.leave)}`;
    return `<li class="${o.gainMin > 0 ? 'win' : 'lose'}"><span class="fn"><span class="bus-time">${o.est ? '~' : ''}${hhmm(o.bus)}</span> <span class="bus-line pb">${escapeHtml(o.line)}</span> у поликлиники</span>` +
      `<span class="fd">дома ~${hhmm(o.homeAt)}</span><span class="fs">${wait} · ${g}</span></li>`;
  }).join('');
  box.innerHTML =
    `<div class="bus-home-head"><b>🚇 → 🏠 От метро La Canyada домой</b>` +
    `<select id="bus-home-in" aria-label="Когда буду на станции">${[0, 10, 20, 30, 45, 60].map((n) => `<option value="${n}"${n === busHomeIn ? ' selected' : ''}>${n ? `на станции через ${n} мин` : 'я на станции сейчас'}</option>`).join('')}</select></div>` +
    `<div class="metro-note">Пешком от станции до дома ~${min(homeWalk.metroHome)} мин — были бы дома в ${hhmm(new Date(from.getTime() + min(homeWalk.metroHome) * 60e3))}.</div>` +
    (rows ? `<ol class="food-list bus-list">${rows}</ol>` : '<div class="metro-note">В ближайшие часы автобусов нет — идите пешком.</div>') +
    `<div class="metro-note">Остановка <b>Carrer 29 – Ambulatori</b> у поликлиники, ~${walkToStopMin} мин от станции, автобус в сторону la Canyada. ` +
    `Выходить на <b>${escapeHtml(stop.name)}</b> (${escapeHtml(stop.side)}), до дома ~${min(homeWalk.stopHome)} мин.` +
    `${opts.some((o) => o.est) ? ' «~» — время у поликлиники для линии 4 посчитано от соседней остановки в расписании.' : ''}</div>`;
  $('bus-home-in').onchange = (e) => { busHomeIn = +e.target.value; renderBus(); };
}

// --- продукты: Consum, Mercadona, овощные и другие магазины в одном списке ---------------

// Аптеки и Estanco — тоже одной кнопкой, чтобы в меню было место.
const PRODUCE = ['consum', 'mercadona', 'greengrocer', 'shop'];
const KIND_LABEL = {
  consum: 'Consum', mercadona: 'Mercadona', greengrocer: 'Овощи и фрукты', shop: 'Другие (Lidl, Aldi, Dia…)',
  pharmacy: 'Аптека', estanco: 'Estanco (табак, марки, лотерея)',
};
// Одна кнопка «Магазины»: продукты, аптеки, табачные. Фильтр: всё / все продукты / конкретный вид.
const SHOP_SETS = {
  shops: {
    button: '🛒 Магазины', title: '🛒 Магазины', kinds: [...PRODUCE, 'pharmacy', 'estanco'],
    filters: [
      ['all', 'Все магазины'],
      ['produce', '🥦 Продукты (все)'],
      ...PRODUCE.map((k) => [k, '   ' + KIND_LABEL[k]]),
      ['pharmacy', '💊 Аптеки'],
      ['estanco', '🚬 Табачные (Estanco)'],
    ],
    groups: { produce: PRODUCE },
  },
};
let shopSet = 'shops';
const shopKind = $('shops-kind');
shopKind.onchange = () => {
  localStorage.setItem('kp.shops.' + shopSet, shopKind.value);
  renderShops();
};

function openShops(key = 'shops') {
  shopSet = key;
  const set = SHOP_SETS[key];
  $('shops-title').textContent = set.title;
  shopKind.innerHTML = set.filters.map(([v, l]) => `<option value="${v}">${escapeHtml(l).replace(/^ +/, (m) => '&nbsp;'.repeat(m.length * 2))}</option>`).join('');
  const saved = localStorage.getItem('kp.shops.' + key);
  shopKind.value = set.filters.some(([v]) => v === saved) ? saved : 'all';
  document.body.classList.add('food-open');
  $('food').hidden = true;
  $('shops').hidden = false;
  $('sheet').scrollTop = 0;
  renderShops();
}
$('shops-close').onclick = closeFood;

function renderShops() {
  const now = madridNow();
  const set = SHOP_SETS[shopSet];
  const kinds = shopKind.value === 'all' ? set.kinds : set.groups[shopKind.value] || [shopKind.value];
  const rows = state.places.groups
    .filter((g) => kinds.includes(g.key))
    .flatMap((g) => g.items.map((it) => ({ it, kind: g.key, d: walkingDistance(it) })))
    .sort((a, b) => (a.d?.m ?? Infinity) - (b.d?.m ?? Infinity));
  const list = $('shops-list');
  list.innerHTML = '';
  for (const { it, kind, d } of rows) {
    const [name, ...addr] = it.label.split(',');
    const h = it.oh ? hoursText({ oh: it.oh }, now) : null;
    const li = document.createElement('li');
    li.innerHTML =
      `<span class="fn">${escapeHtml(name)}</span><span class="fd">${d ? `${d.exact ? '' : '~'}${fmtM(d.m)} · ${fmtMin(d.m).replace('~', '')}` : ''}</span>` +
      `<span class="fs">${escapeHtml(KIND_LABEL[kind].replace(/ \(.*/, ''))}${addr.length ? ' · ' + escapeHtml(addr.join(',').trim()) : ''}</span>` +
      `<span class="fh ${h ? h.cls : 'unk'}">${escapeHtml(h ? h.text : 'часы неизвестны')}</span>`;
    li.onclick = () => {
      closeFood();
      setDest({ ...it, label: it.label + (h ? ' · ' + h.text : '') });
    };
    list.appendChild(li);
  }
  if (!rows.length) list.innerHTML = '<li class="empty">Ничего такого в районе не нашлось</li>';
}

// Из всех мест группы выбираем то, до которого короче всего идти по улицам.
// Если у мест известны часы — сначала среди открытых сейчас (аптека в 22:00 должна быть открытой).
function goNearest(group) {
  const from = startPoint();
  if (!from || !state.graph) return toast('Нет старта: включите геолокацию, отметьте дом или нажмите «Старт» и коснитесь карты');
  const now = madridNow();
  const isOpen = (it) => openState(it.oh, now)?.open; // true / false / undefined (неизвестно)
  const notClosed = group.items.filter((it) => isOpen(it) !== false);
  const pool = notClosed.length ? notClosed : group.items;
  const best = pickNearest(state.graph, from, pool, { blocked: blocks.set });
  if (!best) return toast(`Не нашёл пешего пути ни до одного: ${group.label}`);
  const hours = best.item.oh ? ' · ' + hoursText({ oh: best.item.oh }, now).text : '';
  const label = (pool.length > 1 ? `${best.item.label} — ближайший пешком` : best.item.label) + hours;
  setDest({ ...best.item, label });
  if (!notClosed.length) toast('Сейчас всё закрыто — показываю ближайшее');
}

// --- загрузка графа -----------------------------------------------------------------

(async () => {
  try {
    const res = await fetch('data/graph.json');
    state.graph = new Graph(await res.json());
    try {
      state.places = await (await fetch('data/places.json')).json();
      // В публичной версии дома в файле нет — его отмечают на телефоне.
      // Отмеченный на телефоне дом важнее файла.
      state.places.home = JSON.parse(localStorage.getItem('kp.home') || 'null') || state.places.home || null;
      state.metro = await fetch('data/metro.json').then((r) => r.json()).catch(() => null);
      state.food = await fetch('data/food.json').then((r) => r.json()).catch(() => null);
      state.bus = await fetch('data/bus.json').then((r) => r.json()).catch(() => null);
      renderQuick();
      drawPlaces();
      renderStartBtn();
    } catch {
      /* без избранного тоже работаем */
    }
    drawBlocks();
    if (state.dest) recompute();
    setupOffline({ styleUrl: STYLE, onDone: () => toast('Карта района сохранена в телефоне — работает и без интернета', 5000) });
  } catch (e) {
    toast('Не удалось загрузить карту улиц: ' + e.message, 8000);
  }
})();

// Для отладки в консоли: kp.simulate(10) — «пройти» выбранный маршрут в 10 раз быстрее.
function simulate(speedup = 10) {
  const r = state.routes[state.selected];
  if (!r) return 'нет маршрута';
  const pts = r.coords;
  let i = 0, t = 0;
  const stepM = 1.4 * speedup; // за тик ~1 с ходьбы
  let cur = pts[0];
  const timer = setInterval(() => {
    let left = stepM;
    while (left > 0 && i < pts.length - 1) {
      const seg = haversine(cur, pts[i + 1]);
      if (seg <= left) { left -= seg; cur = pts[++i]; }
      else { const k = left / seg; cur = [cur[0] + (pts[i + 1][0] - cur[0]) * k, cur[1] + (pts[i + 1][1] - cur[1]) * k]; left = 0; }
    }
    onGps({ coords: { latitude: cur[0], longitude: cur[1], heading: null, speed: 1.4 } });
    t++;
    if (i >= pts.length - 1) clearInterval(timer);
  }, 1000 / Math.min(speedup, 10));
  return 'идём';
}
window.kp = { state, view, recompute, blocks, simulate, onGps };
