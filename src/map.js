// Carte : fond d'hiver, villages, pistes, remontées, position, groupe, trajet.
//
// Aucune police de carte : les couches de texte de MapLibre exigent un serveur de glyphes,
// que l'application n'aurait plus hors réseau. Les noms de pistes sont dessinés dans de
// petites images, les remontées sont des étiquettes HTML.

import { AttributionControl, Map as MaplibreMap, Marker, setWorkerUrl } from '../vendor/maplibre-gl.js';
import { icon } from './dom.js';
import { initials, memberColor } from './group.js';
import { levelOf, shortName, stateLabel, stateOf } from './status.js';

// Le bundle cherche son worker en `.mjs`, or vendor/ le range en `.js`. Sans cette ligne la
// panne est muette : les fonds s'affichent, mais aucune source GeoJSON.
setWorkerUrl(new URL('../vendor/maplibre-gl-worker.js', import.meta.url).href);

const PHOTO_URL = 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0'
  + '&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&FORMAT=image%2Fjpeg&TILEMATRIXSET=PM'
  + '&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}';
const ATTRIBUTION = '© IGN — Géoplateforme · Pistes © OpenStreetMap · États © Les 7 Laux';

// Emprises des deux fonds dessinés par tools/build_relief.py : [ouest, sud, est, nord].
const CORE = [5.940, 45.200, 6.110, 45.320];
const AROUND = [5.840, 45.100, 6.210, 45.420];
const corners = ([west, south, east, north]) => [[west, north], [east, north], [east, south], [west, south]];
const PLAN_LAYERS = ['fond-alentours', 'fond-plan', 'routes', 'batiments'];
const PHOTO_LAYERS = ['fond-photo'];

const EMPTY = { type: 'FeatureCollection', features: [] };
const MAX_PIXEL_RATIO = 2; // au-delà, le téléphone chauffe sans que l'œil y gagne
const LABEL_ZOOM = 13.4;
const SPOT_ZOOM = 13.7;    // de plus loin, les villages ne seraient plus qu'un tas de pastilles
const SPOTS = { // couleur et dessin de chaque sorte de lieu, sur une case de 24
  rescue: { color: '#0b7d45', path: 'M12 7v10M7 12h10', width: 3.4 },
  food: { color: '#a8480b', path: 'M9 6v12M6.8 6v3.6a2.2 2.2 0 0 0 4.400 0V6M15.800 18V6c-1.800.8-2.400 3-2.400 6.400h2.400', width: 1.7 },
  wc: { color: '#5746af', text: 'WC' },
  parking: { color: '#1f4fa3', text: 'P' },
};
const ROUTE_COLOR = '#ff6a00';
const DIMMED = { // couches atténuées pendant un guidage, et leur opacité normale
  'pistes-fermees': 0.9, 'pistes-bord': 0.92, 'pistes-prevues': 1, 'pistes-ouvertes': 1, 'remontees-bord': 0.9, remontees: 1,
};

const width = (base) => ['interpolate', ['linear'], ['zoom'], 11, base * 0.75, 14, base, 17, base * 2.2];
const only = (kind, ...tones) => ['all', ['==', ['get', 'kind'], kind], ['in', ['get', 'tone'], ['literal', tones]]];
const ROUND = { 'line-cap': 'round', 'line-join': 'round' };

function buildStyle(basemap) {
  const lines = (id, filter, paint, layout = ROUND) => ({ id, type: 'line', source: 'domain', filter, paint, layout });
  const shown = (photo) => ({ visibility: photo === (basemap === 'photo') ? 'visible' : 'none' });
  const route = (id, filter, paint) => ({ id, type: 'line', source: 'route', filter, paint, layout: ROUND });
  return {
    version: 8,
    sources: {
      photo: { type: 'raster', tiles: [PHOTO_URL], tileSize: 256, maxzoom: 19 },
      relief: { type: 'image', url: new URL('../data/relief.webp', import.meta.url).href, coordinates: corners(CORE) },
      around: { type: 'image', url: new URL('../data/alentours.webp', import.meta.url).href, coordinates: corners(AROUND) },
      decor: { type: 'geojson', data: new URL('../data/decor.json', import.meta.url).href },
      domain: { type: 'geojson', data: EMPTY, attribution: ATTRIBUTION },
      accuracy: { type: 'geojson', data: EMPTY },
      spots: { type: 'geojson', data: EMPTY },
      route: { type: 'geojson', data: EMPTY },
      other: { type: 'geojson', data: EMPTY },
    },
    layers: [
      { id: 'neige', type: 'background', paint: { 'background-color': '#dfe8f0' } },
      { id: 'fond-photo', type: 'raster', source: 'photo', paint: { 'raster-saturation': -0.35 }, layout: shown(true) },
      { id: 'fond-alentours', type: 'raster', source: 'around', layout: shown(false) },
      { id: 'fond-plan', type: 'raster', source: 'relief', layout: shown(false) },
      {
        id: 'routes', type: 'line', source: 'decor', filter: ['==', ['get', 'kind'], 'road'], minzoom: 11.5,
        paint: {
          'line-color': '#c9b8a0', 'line-opacity': 0.9,
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, ['case', ['has', 'major'], 1.6, 0.4], 17, ['case', ['has', 'major'], 9, 5]],
        },
        layout: { ...ROUND, ...shown(false) },
      },
      {
        id: 'batiments', type: 'fill', source: 'decor', filter: ['==', ['get', 'kind'], 'building'], minzoom: 13,
        paint: { 'fill-color': '#8a7766', 'fill-outline-color': '#6d5c4d' }, layout: shown(false),
      },
      // Halo de la sélection : dessous, pour laisser voir la couleur de la piste.
      lines('selection', ['==', ['get', 'id'], ''], { 'line-color': '#ffb000', 'line-width': width(13), 'line-opacity': 0.8 }),
      // Trois allures, lisibles sans distinguer les couleurs : trait plein = ouverte, trait
      // fin = prévue, pointillé gris = fermée. La couleur, elle, dit la difficulté.
      lines('pistes-fermees', only('piste', 'closed', 'unknown'), {
        'line-color': '#5c6873', 'line-width': width(1.8), 'line-dasharray': [0.2, 2], 'line-opacity': 0.9,
      }),
      lines('pistes-bord', only('piste', 'open', 'planned', 'held'), {
        'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 4.2, 14, 6.6, 17, 13], 'line-opacity': 0.92,
      }),
      lines('pistes-prevues', only('piste', 'planned', 'held'), { 'line-color': ['get', 'color'], 'line-width': width(1.9) }),
      lines('pistes-ouvertes', only('piste', 'open'), { 'line-color': ['get', 'color'], 'line-width': width(4) }),
      lines('remontees-bord', ['==', ['get', 'kind'], 'lift'], { 'line-color': '#ffffff', 'line-width': width(4.6), 'line-opacity': 0.9 }),
      lines('remontees', ['==', ['get', 'kind'], 'lift'], {
        'line-color': ['match', ['get', 'tone'], ['closed', 'unknown'], '#8b97a1', '#1b2430'], 'line-width': width(2.2),
      }),
      {
        id: 'noms', type: 'symbol', source: 'domain', minzoom: LABEL_ZOOM,
        filter: ['all', ['==', ['get', 'kind'], 'piste'], ['has', 'label']],
        layout: {
          'symbol-placement': 'line', 'symbol-spacing': 420,
          'icon-image': ['get', 'label'], 'icon-rotation-alignment': 'map', 'icon-keep-upright': true, 'icon-padding': 3,
        },
      },
      {
        id: 'lieux', type: 'symbol', source: 'spots', minzoom: SPOT_ZOOM,
        layout: { 'icon-image': ['concat', 'lieu-', ['get', 'kind']], 'icon-padding': 1, 'symbol-sort-key': ['get', 'rank'] },
      },
      // Bande invisible et large : une piste fait quatre pixels, un doigt en fait quarante.
      lines('touche', ['has', 'id'], { 'line-color': '#000', 'line-opacity': 0, 'line-width': 26 }),
      // Rendez-vous : le trajet de l'autre, sous le sien et dans la couleur de sa pastille.
      { ...route('autre-bord', ['literal', true], { 'line-color': '#ffffff', 'line-width': width(8.5) }), source: 'other' },
      { ...route('autre', ['literal', true], { 'line-color': ['get', 'color'], 'line-width': width(5) }), source: 'other' },
      // Trajet : par-dessus tout, dans une couleur qu'aucune piste ne porte.
      route('trajet-bord', ['!', ['get', 'done']], { 'line-color': '#ffffff', 'line-width': width(9.5) }),
      route('trajet-fait', ['get', 'done'], { 'line-color': '#8b97a1', 'line-width': width(4), 'line-opacity': 0.7 }),
      route('trajet', ['all', ['!', ['get', 'done']], ['!', ['get', 'lift']]], { 'line-color': ROUTE_COLOR, 'line-width': width(6) }),
      { ...route('trajet-remontee', ['all', ['!', ['get', 'done']], ['get', 'lift']], { 'line-color': ROUTE_COLOR, 'line-width': width(6), 'line-dasharray': [1.6, 1.1] }), layout: { 'line-cap': 'butt' } },
      {
        id: 'trajet-sens', type: 'symbol', source: 'route', filter: ['!', ['get', 'done']],
        layout: {
          'symbol-placement': 'line', 'symbol-spacing': 70, 'icon-image': 'fleche', 'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-padding': 0,
        },
      },
      { id: 'precision', type: 'fill', source: 'accuracy', paint: { 'fill-color': '#0a84ff', 'fill-opacity': 0.13 } },
    ],
  };
}

function circle(lon, lat, radius, sides = 48) {
  const kLat = 111320;
  const kLon = kLat * Math.cos((lat * Math.PI) / 180);
  const ring = Array.from({ length: sides + 1 }, (_, i) => {
    const a = (i / sides) * 2 * Math.PI;
    return [lon + (radius * Math.cos(a)) / kLon, lat + (radius * Math.sin(a)) / kLat];
  });
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } };
}

/** Milieu d'une ligne, en longueur et non en nombre de sommets. */
export function midpoint(line) {
  const steps = line.slice(1).map((b, i) => Math.hypot((b[0] - line[i][0]) * 0.704, b[1] - line[i][1]));
  let left = steps.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < steps.length; i += 1) {
    if (left <= steps[i] && steps[i] > 0) {
      const k = left / steps[i];
      return [line[i][0] + k * (line[i + 1][0] - line[i][0]), line[i][1] + k * (line[i + 1][1] - line[i][1])];
    }
    left -= steps[i];
  }
  return line[0];
}

const el = (tag, className, textContent = '') => Object.assign(document.createElement(tag), { className, textContent });

export class SkiMap extends EventTarget {
  constructor(container, { bounds, basemap, domain, villages, spots = [] }) {
    super();
    this.bounds = bounds;
    this.domain = domain;
    this.container = container;
    this.members = new Map();
    this.steps = [];
    this.lifts = new Map();
    this.me = null;
    this.following = false;

    this.map = new MaplibreMap({
      container,
      style: buildStyle(basemap),
      bounds,
      fitBoundsOptions: { padding: this.#padding() },
      minZoom: 10, maxZoom: 18.5,
      pixelRatio: Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO),
      maxBounds: basemap === 'photo' ? null : AROUND,
      attributionControl: false,
      dragRotate: false, pitchWithRotate: false, touchPitch: false,
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.keyboard.disableRotation();
    this.map.addControl(new AttributionControl({ compact: true }), 'top-right');

    this.ready = new Promise((resolve) => { this.map.once('load', resolve); });
    // Les crédits s'ouvrent d'eux-mêmes et couvrent le bas de la carte : repliés derrière
    // leur bouton « i », ils restent à un appui.
    this.map.once('load', () => container.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
    this.ready.then(() => this.#placeSpots(spots));
    const tag = () => container.classList.toggle('is-far', this.map.getZoom() < LABEL_ZOOM);
    this.map.on('zoom', tag);
    tag();
    this.#placeVillages(villages);

    // Un geste sur la carte rend la main : on ne ramène pas la vue de force.
    this.map.on('dragstart', () => this.setFollowing(false));
    this.map.on('click', (event) => {
      const { x, y } = event.point;
      const [spot] = this.map.getLayer('lieux')
        ? this.map.queryRenderedFeatures([[x - 8, y - 8], [x + 8, y + 8]], { layers: ['lieux'] }) : [];
      const hits = this.map.getLayer('touche')
        ? this.map.queryRenderedFeatures(event.point, { layers: ['touche'] }) : [];
      const { lng: lon, lat } = event.lngLat;
      this.dispatchEvent(new CustomEvent('pick', { detail: { id: hits[0]?.properties.id ?? null, lon, lat, spot: spot?.properties.id ?? null } }));
    });
  }

  /**
   * Les trois villages, toujours à l'écran : à leur place quand elle est visible, sinon
   * accrochés au bord avec une flèche. On sait ainsi de quel côté rentrer, même zoomé sur
   * une piste.
   */
  #placeVillages(villages) {
    this.villages = villages.map((village) => {
      const node = el('button', 'village');
      node.type = 'button';
      node.append(el('i', 'village__arrow'), icon('home'), el('span', '', village.name));
      node.setAttribute('aria-label', `Village : ${village.name}`);
      node.addEventListener('click', (event) => {
        event.stopPropagation();
        this.dispatchEvent(new CustomEvent('village', { detail: village }));
      });
      this.container.append(node);
      return { node, at: [village.lon, village.lat] };
    });
    this.map.on('render', () => this.layoutVillages());
  }

  #placeSpots(spots) {
    const size = 48;
    const kinds = Object.keys(SPOTS);
    for (const [kind, { color, path, text, width: line }] of Object.entries(SPOTS)) {
      const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
      const ctx = canvas.getContext('2d');
      Object.assign(ctx, { fillStyle: color, strokeStyle: '#fff', lineWidth: 3, lineCap: 'round', lineJoin: 'round' });
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, size / 2 - 2, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
      if (text) {
        Object.assign(ctx, { fillStyle: '#fff', textAlign: 'center', textBaseline: 'middle', font: `700 ${text.length > 1 ? 19 : 29}px system-ui, sans-serif` });
        ctx.fillText(text, size / 2, size / 2 + 2);
      } else {
        ctx.scale(size / 24, size / 24);
        ctx.lineWidth = line;
        ctx.stroke(new Path2D(path));
      }
      this.map.addImage(`lieu-${kind}`, ctx.getImageData(0, 0, size, size), { pixelRatio: 2 });
    }
    this.map.getSource('spots').setData({
      type: 'FeatureCollection',
      features: spots.map((s) => ({
        type: 'Feature', properties: { id: s.id, kind: s.kind, rank: kinds.indexOf(s.kind) }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
      })),
    });
  }

  layoutVillages() {
    const { clientWidth: w, clientHeight: hgt } = this.container;
    const inset = this.inset?.() ?? { top: 60, bottom: 80, left: 0, tools: 250 };
    const placed = [];
    for (const v of this.villages) {
      const p = this.map.project(v.at);
      const away = p.x < inset.left || p.x > w || p.y < inset.top || p.y > hgt - inset.bottom;
      v.node.classList.toggle('is-away', away); // avant la mesure : l'étiquette change de taille
      v.sizes ??= {};
      const size = v.sizes[away] ??= { w: v.node.offsetWidth, h: v.node.offsetHeight };
      const box = {
        left: inset.left + size.w / 2 + 6, right: w - size.w / 2 - 6,
        top: inset.top + size.h / 2 + 8, bottom: hgt - inset.bottom - size.h / 2 - 8,
      };
      let y = Math.min(Math.max(p.y - 16, box.top), box.bottom);
      // En bas à droite il y a les boutons : on s'arrête avant.
      if (y > hgt - inset.tools) box.right -= 56;
      // En haut à droite, celui des crédits.
      if (y < inset.top + 44) box.right -= 36;
      const x = Math.min(Math.max(p.x, box.left), box.right);
      // En bas à gauche, les boutons : on passe au-dessus.
      const above = hgt - (inset.launch?.top ?? 0) - size.h / 2;
      const lifted = Boolean(inset.launch) && window.innerWidth < 900 && x - size.w / 2 < inset.launch.width && y > above;
      if (lifted) y = above;
      // Deux villages du même côté : l'un sous l'autre plutôt que l'un sur l'autre.
      for (const q of placed) {
        if (Math.abs(q.x - x) < (q.w + size.w) / 2 && Math.abs(q.y - y) < size.h + 4) y = q.y + (lifted || q.y > hgt / 2 ? -1 : 1) * (size.h + 4);
      }
      placed.push({ x, y, w: size.w });
      v.node.style.transform = `translate(${Math.round(x - size.w / 2)}px, ${Math.round(y - size.h / 2)}px)`;
      if (away) v.node.style.setProperty('--turn', `${Math.atan2(p.y - y, p.x - x)}rad`);
    }
  }

  /** Marges qui tiennent le domaine hors du bandeau, des onglets et du panneau latéral. */
  #padding() {
    const wide = window.innerWidth >= 900 && document.body.classList.contains('has-sheet');
    const inset = this.inset?.();
    return { top: (inset?.top ?? 60) + 50, bottom: Math.min((inset?.bottom ?? 80) + 30, window.innerHeight * 0.6), left: wide ? 460 : 30, right: this.steps.length ? 78 : 30 };
  }

  /** Recolorie tout d'après le bulletin. */
  async setStatus(byId) {
    await this.ready;
    const features = this.domain.features.map((feature) => {
      const { id, kind } = feature.properties;
      const item = id ? byId.get(id) : null;
      const properties = { kind, tone: item ? stateOf(item).tone : 'unknown', color: levelOf(item).color };
      if (item) {
        properties.id = id;
        if (kind === 'piste') properties.label = this.#labelImage(item);
      }
      return { ...feature, properties };
    });
    this.map.getSource('domain').setData({ type: 'FeatureCollection', features });

    for (const feature of this.domain.features) {
      const { id, kind } = feature.properties;
      const item = byId.get(id);
      if (kind === 'lift' && item) this.#liftTag(item, feature.geometry.coordinates);
    }
  }

  #liftTag(item, line) {
    let tag = this.lifts.get(item.id);
    if (!tag) {
      const button = el('button', 'lifttag');
      button.type = 'button';
      button.append(el('i', 'lifttag__dot'), el('span', 'lifttag__name', shortName(item)));
      button.addEventListener('click', (event) => { event.stopPropagation(); this.dispatchEvent(new CustomEvent('pick', { detail: { id: item.id } })); });
      new Marker({ element: button }).setLngLat(midpoint(line)).addTo(this.map);
      this.lifts.set(item.id, tag = button);
    }
    tag.dataset.tone = stateOf(item).tone;
    tag.setAttribute('aria-label', `${item.name} : ${stateLabel(item)}`);
  }

  /** Nom de piste dessiné dans une image, faute de serveur de glyphes. */
  #labelImage(item) {
    const closed = ['closed', 'unknown'].includes(stateOf(item).tone);
    const key = `nom-${item.id}-${item.level}-${closed}`;
    if (this.map.hasImage(key)) return key;
    const ratio = 2;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const font = `600 ${11 * ratio}px system-ui, sans-serif`;
    ctx.font = font;
    canvas.width = Math.ceil(ctx.measureText(item.name).width) + 10 * ratio;
    canvas.height = 17 * ratio;
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4 * ratio;
    ctx.strokeStyle = '#ffffff';
    ctx.strokeText(item.name, canvas.width / 2, canvas.height / 2);
    ctx.fillStyle = closed ? '#5c6873' : levelOf(item).color;
    ctx.fillText(item.name, canvas.width / 2, canvas.height / 2);
    this.map.addImage(key, ctx.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: ratio });
    return key;
  }

  async select(id, { fly = false } = {}) {
    await this.ready;
    this.map.setFilter('selection', ['==', ['get', 'id'], id ?? '']);
    if (!id || !fly) return;
    const points = this.domain.features.filter((f) => f.properties.id === id).flatMap((f) => f.geometry.coordinates);
    if (!points.length) return;
    this.#frame(points);
  }

  #frame(points) {
    this.setFollowing(false);
    const lons = points.map((p) => p[0]);
    const lats = points.map((p) => p[1]);
    this.map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {
      padding: this.#padding(), maxZoom: 15.5, duration: 700,
    });
  }

  /** Trajet de l'autre personne, lors d'un rendez-vous. */
  async setOther(steps, color) {
    await this.ready;
    this.map.getSource('other').setData({
      type: 'FeatureCollection',
      features: steps.flatMap((s) => [s.approach, s.line, s.tail]).filter(Boolean).map((line) => ({
        type: 'Feature', properties: { color }, geometry: { type: 'LineString', coordinates: line.map((p) => p.slice(0, 2)) },
      })),
    });
  }

  /** Trace le trajet, une pastille numérotée au départ de chaque étape. `also` : points à
   *  garder dans le cadre en plus du trajet. */
  async setRoute(steps, { fit = false, also = [] } = {}) {
    await this.ready;
    if (!this.map.hasImage('fleche')) this.#arrowImage();
    if (steps !== this.steps) {
      this.steps.forEach((s) => s.marker?.remove());
      this.steps = steps;
      steps.forEach((s, i) => {
        s.marker = new Marker({ element: el('span', 'stepmark', String(i + 1)) }).setLngLat(s.line[0].slice(0, 2)).addTo(this.map);
      });
    }
    this.container.classList.toggle('is-guiding', steps.length + also.length > 0);
    for (const [layer, normal] of Object.entries(DIMMED)) this.map.setPaintProperty(layer, 'line-opacity', steps.length + also.length ? normal * 0.4 : normal);
    this.setStep(0);
    this.routePoints = [...steps.flatMap((s) => s.line), ...also];
    if (fit) this.frameRoute();
  }

  frameRoute() { if (this.routePoints?.length) this.#frame(this.routePoints); }

  /** Les étapes déjà faites passent en gris. */
  setStep(current) {
    this.steps.forEach((s, i) => {
      s.marker.getElement().classList.toggle('is-done', i < current);
      s.marker.getElement().classList.toggle('is-current', i === current);
    });
    this.map.getSource('route').setData({
      type: 'FeatureCollection',
      features: this.steps.flatMap((s, i) => [s.approach, s.line, s.tail].filter(Boolean).map((line) => ({
        type: 'Feature',
        properties: { done: i < current, lift: s.kind === 'lift' && line === s.line },
        geometry: { type: 'LineString', coordinates: line.map((p) => p.slice(0, 2)) },
      }))),
    });
  }

  #arrowImage() {
    const canvas = Object.assign(document.createElement('canvas'), { width: 20, height: 20 });
    const ctx = canvas.getContext('2d');
    Object.assign(ctx, { strokeStyle: '#fff', lineWidth: 4, lineCap: 'round', lineJoin: 'round' });
    ctx.stroke(new Path2D('M7 4l6 6-6 6'));
    this.map.addImage('fleche', ctx.getImageData(0, 0, 20, 20), { pixelRatio: 2 });
  }

  /** Repère d'un lieu choisi : 'to' (arrivée) ou 'from' (départ). `null` l'enlève. */
  setPin(kind, at) {
    this.pins ??= {};
    this.pins[kind]?.remove();
    this.pins[kind] = at && new Marker({ element: el('i', `pin pin--${kind}`), anchor: 'bottom' }).setLngLat([at.lon, at.lat]).addTo(this.map);
  }

  hasTrace(id) { return this.domain.features.some((f) => f.properties.id === id); }

  setBasemap(key) {
    const photo = key === 'photo';
    for (const id of PLAN_LAYERS) this.map.setLayoutProperty(id, 'visibility', photo ? 'none' : 'visible');
    for (const id of PHOTO_LAYERS) this.map.setLayoutProperty(id, 'visibility', photo ? 'visible' : 'none');
    // Au-delà du fond dessiné il n'y a rien à voir : on n'y laisse pas partir la carte.
    this.map.setMaxBounds(photo ? null : AROUND);
  }

  showDomain() {
    this.setFollowing(false);
    this.map.fitBounds(this.bounds, { padding: this.#padding(), duration: 700 });
  }

  setFollowing(value) {
    if (this.following === value) return;
    this.following = value;
    this.dispatchEvent(new Event('follow'));
  }

  async setPosition(position) {
    await this.ready;
    const at = [position.lon, position.lat];
    if (!this.me) {
      const dot = el('div', 'me');
      dot.setAttribute('role', 'img');
      dot.setAttribute('aria-label', 'Votre position');
      dot.append(el('i', 'me__cone'), el('i', 'me__dot'));
      this.me = new Marker({ element: dot, rotationAlignment: 'map' }).setLngLat(at).addTo(this.map);
    }
    this.me.setLngLat(at);
    const moving = Number.isFinite(position.heading) && (position.speed ?? 0) > 0.7;
    this.me.getElement().classList.toggle('is-moving', moving);
    if (moving) this.me.setRotation(position.heading);
    this.map.getSource('accuracy').setData(position.accuracy > 12 ? circle(...at, position.accuracy) : EMPTY);
    // Pas pendant un zoom : la position suivante l'arrêterait à mi-chemin.
    if (this.following && !this.map.isZooming()) this.map.easeTo({ center: at, duration: 600, offset: this.#offset() });
  }

  /** Décalage qui met un point au milieu de la partie visible, et non sous le panneau. */
  #offset() {
    const inset = this.inset?.();
    return inset ? [inset.left / 2, (inset.top - inset.bottom) / 2] : [0, 0];
  }

  goTo(lon, lat, zoom = 15) {
    this.map.flyTo({ center: [lon, lat], zoom: Math.max(zoom, this.map.getZoom()), duration: 900, offset: this.#offset() });
  }

  clearPosition() {
    this.me?.remove();
    this.me = null;
    this.setFollowing(false);
    this.ready.then(() => this.map.getSource('accuracy').setData(EMPTY));
  }

  /** `members` : positions du groupe ; `isOld` décide de l'estompage. */
  setMembers(members, isOld) {
    for (const [id, marker] of this.members) if (!members.has(id)) { marker.remove(); this.members.delete(id); }
    for (const [id, m] of members) {
      let marker = this.members.get(id);
      if (!marker) {
        const button = el('button', 'member');
        button.type = 'button';
        button.style.setProperty('--c', memberColor(id));
        button.append(el('b', 'member__initials'), el('span', 'member__name'));
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          this.dispatchEvent(new CustomEvent('member', { detail: { id } }));
        });
        marker = new Marker({ element: button, anchor: 'bottom' }).setLngLat([m.lon, m.lat]).addTo(this.map);
        this.members.set(id, marker);
      }
      marker.setLngLat([m.lon, m.lat]);
      const node = marker.getElement();
      node.querySelector('.member__initials').textContent = initials(m.name);
      node.querySelector('.member__name').textContent = m.name;
      node.classList.toggle('is-old', isOld(m));
      node.setAttribute('aria-label', `Position de ${m.name}`);
    }
  }
}
