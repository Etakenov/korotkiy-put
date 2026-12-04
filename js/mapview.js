// Обёртка над MapLibre GL JS. Весь остальной код работает с точками [lat, lon];
// MapLibre и GeoJSON — [lng, lat]. Переводим только здесь.
import { Map as MLMap, Marker, LngLatBounds, Popup } from 'https://cdn.jsdelivr.net/npm/maplibre-gl@6.21.0/dist/maplibre-gl.mjs';

const ll = (p) => [p[1], p[0]];
const line = (coords, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords.map(ll) } });
const fc = (features) => ({ type: 'FeatureCollection', features });

// Бесплатные открытые источники, без ключей:
// OpenFreeMap (векторные тайлы OSM, схема OpenMapTiles) и PNOA (аэрофото IGN Испании).
export const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const PNOA =
  'https://www.ign.es/wmts/pnoa-ma?service=WMTS&request=GetTile&version=1.0.0&layer=OI.OrthoimageCoverage' +
  '&style=default&format=image/jpeg&tilematrixset=GoogleMapsCompatible&tilematrix={z}&tilerow={y}&tilecol={x}';

// Базовые POI стиля прячем: у нас свои значки, иначе они спорят за внимание.
const HIDE_LAYERS = ['poi_r20', 'poi_r7', 'poi_r1', 'poi_transit'];

export function createMapView(container, { center, zoom }) {
  const map = new MLMap({
    container,
    style: STYLE,
    center: ll(center),
    zoom,
    attributionControl: { compact: true },
    dragRotate: true,
    pitchWithRotate: false,
    maxPitch: 0,
  });

  const handlers = { click: [], routeClick: null, dragstart: [] };
  let ready = false;
  const pending = [];
  const whenReady = (fn) => (ready ? fn() : pending.push(fn));

  map.on('load', () => {
    for (const id of HIDE_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none');
    // Пешеходные дорожки и лестницы делаем заметнее — это главная сеть приложения.
    if (map.getLayer('road_path_pedestrian')) {
      map.setPaintProperty('road_path_pedestrian', 'line-color', '#c2410c');
      map.setPaintProperty('road_path_pedestrian', 'line-opacity', 0.8);
    }
    map.addSource('pnoa', { type: 'raster', tiles: [PNOA], tileSize: 256, maxzoom: 19, attribution: 'PNOA © IGN' });
    map.addLayer({ id: 'pnoa', type: 'raster', source: 'pnoa', layout: { visibility: 'none' } }, firstSymbolLayer());

    // Наши данные — поверх всего, включая подписи (маршрут важнее названий улиц).
    map.addSource('blocks', { type: 'geojson', data: fc([]) });
    map.addLayer({ id: 'blocks', type: 'line', source: 'blocks', paint: { 'line-color': '#dc2626', 'line-width': 6, 'line-dasharray': [1, 1] } });
    map.addSource('routes', { type: 'geojson', data: fc([]) });
    map.addLayer({
      id: 'routes-alt', type: 'line', source: 'routes', filter: ['==', ['get', 'on'], false],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#94a3b8', 'line-width': 5, 'line-opacity': 0.9 },
    });
    map.addLayer({
      id: 'routes-on-casing', type: 'line', source: 'routes', filter: ['==', ['get', 'on'], true],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 10 },
    });
    map.addLayer({
      id: 'routes-on', type: 'line', source: 'routes', filter: ['==', ['get', 'on'], true],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#2563eb', 'line-width': 6 },
    });
    // Широкая невидимая линия — чтобы пальцем легко попасть по маршруту.
    map.addLayer({ id: 'routes-hit', type: 'line', source: 'routes', paint: { 'line-color': '#000', 'line-width': 24, 'line-opacity': 0 } });

    ready = true;
    pending.splice(0).forEach((fn) => fn());
  });

  function firstSymbolLayer() {
    return map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
  }

  map.on('click', (e) => {
    if (e.originalEvent?._markerClick) return;
    if (handlers.routeClick && ready) {
      const hit = map.queryRenderedFeatures(e.point, { layers: ['routes-hit'] })[0];
      if (hit && handlers.routeClick(hit.properties.i) === true) return;
    }
    const p = [e.lngLat.lat, e.lngLat.lng];
    handlers.click.forEach((fn) => fn(p));
  });
  map.on('dragstart', () => handlers.dragstart.forEach((fn) => fn()));

  // --- маркеры -----------------------------------------------------------------
  function htmlMarker({ className, html, anchor = 'center', title, onClick, tooltip }) {
    const el = document.createElement('div');
    el.className = className;
    el.innerHTML = html;
    if (title) el.title = title;
    const m = new Marker({ element: el, anchor });
    if (onClick) {
      el.style.cursor = 'pointer';
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ev._markerClick = true;
        onClick();
      });
    }
    if (tooltip) {
      const pop = new Popup({ closeButton: false, closeOnClick: false, offset: 18, className: 'tip' }).setText(tooltip);
      el.addEventListener('mouseenter', () => pop.setLngLat(m.getLngLat()).addTo(map));
      el.addEventListener('mouseleave', () => pop.remove());
    }
    return m;
  }

  const me = htmlMarker({ className: 'me', html: '<div class="me-arrow" hidden></div>' });
  const start = htmlMarker({ className: 'pin', html: '🟢' });
  const dest = htmlMarker({ className: 'pin', html: '📍', anchor: 'bottom' });
  const groups = { places: [], food: [] };

  const show = (marker, p) => (p ? marker.setLngLat(ll(p)).addTo(map) : marker.remove());

  return {
    raw: map,
    onClick: (fn) => handlers.click.push(fn),
    onRouteClick: (fn) => (handlers.routeClick = fn),
    onDragStart: (fn) => handlers.dragstart.push(fn),
    getZoom: () => map.getZoom(),

    setMe(p, heading) {
      show(me, p);
      const arrow = me.getElement().querySelector('.me-arrow');
      if (p && heading != null) {
        arrow.hidden = false;
        // Стрелка относительно карты: если карта повёрнута, вычитаем её поворот.
        arrow.style.transform = `rotate(${heading - map.getBearing()}deg)`;
      }
    },
    setStart: (p) => show(start, p),
    setDest: (p) => show(dest, p),

    setRoutes(routes, selected) {
      whenReady(() => {
        const feats = routes.map((r, i) => line(r.coords, { i, on: i === selected }));
        // Выбранный — последним, чтобы рисовался сверху.
        feats.sort((a, b) => a.properties.on - b.properties.on);
        map.getSource('routes').setData(fc(feats));
      });
    },
    setBlocks(geoms) {
      whenReady(() => map.getSource('blocks').setData(fc(geoms.map((g) => line(g)))));
    },

    setMarkers(group, items) {
      groups[group].forEach((m) => m.remove());
      groups[group] = items.map((it) =>
        htmlMarker({ className: it.className, html: it.html, title: it.title, tooltip: it.tooltip, onClick: it.onClick })
          .setLngLat(ll([it.lat, it.lon]))
          .addTo(map),
      );
    },

    fitTo(points, padding) {
      if (!points.length) return;
      const b = new LngLatBounds(ll(points[0]), ll(points[0]));
      for (const p of points) b.extend(ll(p));
      map.fitBounds(b, { padding, maxZoom: 18, duration: 400, bearing: 0 });
    },
    setView(p, zoom) {
      map.jumpTo({ center: ll(p), zoom });
    },
    // Режим навигации: карта едет за мной и поворачивается по ходу движения.
    // insets — сколько пикселей сверху и снизу закрыто шапкой и панелью.
    follow(p, heading, zoom, insets = { top: 0, bottom: 0 }) {
      const h = map.getContainer().clientHeight;
      const top = insets.top, bottom = h - insets.bottom;
      // Я — в нижней трети видимой части экрана, чтобы видеть путь впереди.
      const y = top + (bottom - top) * 0.72;
      map.easeTo({
        center: ll(p),
        zoom: Math.max(map.getZoom(), zoom),
        bearing: heading ?? map.getBearing(),
        duration: 800,
        offset: [0, Math.round(y - h / 2)],
      });
    },
    resetNorth: () => map.easeTo({ bearing: 0, duration: 400 }),
    setSatellite(on) {
      whenReady(() => map.setLayoutProperty('pnoa', 'visibility', on ? 'visible' : 'none'));
    },
  };
}
