// Carte : fonds IGN, pistes, remontées, position, membres du groupe.
//
// Aucune police de carte : les couches de texte de MapLibre exigent un serveur de glyphes,
// que l'application n'aurait plus hors réseau. Les noms de pistes sont dessinés dans de
// petites images, les remontées sont des étiquettes HTML.

import { Map as MaplibreMap, Marker, ScaleControl, setWorkerUrl } from '../vendor/maplibre-gl.js';
import { initials, memberColor } from './group.js';
import { levelOf, shortName, stateLabel, stateOf } from './status.js';

// Le bundle cherche son worker en `.mjs`, or vendor/ le range en `.js`. Sans cette ligne la
// panne est muette : les fonds s'affichent, mais aucune source GeoJSON.
setWorkerUrl(new URL('../vendor/maplibre-gl-worker.js', import.meta.url).href);

const IGN_WMTS = 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0'
  + '&LAYER={layer}&STYLE=normal&FORMAT={format}&TILEMATRIXSET=PM'
  + '&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}';
const ATTRIBUTION = '© IGN — Géoplateforme · Pistes © OpenStreetMap · États © Les 7 Laux';

const BASEMAPS = {
  // Le Plan IGN est un plan d'été, très vert : désaturé, il laisse la couleur aux pistes.
  plan: {
    layer: 'GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2', format: 'image/png', maxzoom: 18,
    paint: { 'raster-saturation': -0.75, 'raster-brightness-min': 0.12 },
  },
  photo: {
    layer: 'ORTHOIMAGERY.ORTHOPHOTOS', format: 'image/jpeg', maxzoom: 19,
    paint: { 'raster-saturation': -0.35 },
  },
};

const tileUrl = ({ layer, format }) => IGN_WMTS
  .replace('{layer}', layer).replace('{format}', encodeURIComponent(format));

const EMPTY = { type: 'FeatureCollection', features: [] };
const MAX_PIXEL_RATIO = 2; // au-delà, le téléphone chauffe sans que l'œil y gagne
const LABEL_ZOOM = 13.4;

const width = (base) => ['interpolate', ['linear'], ['zoom'], 11, base * 0.75, 14, base, 17, base * 2.2];
const only = (kind, ...tones) => ['all', ['==', ['get', 'kind'], kind], ['in', ['get', 'tone'], ['literal', tones]]];
const ROUND = { 'line-cap': 'round', 'line-join': 'round' };

function buildStyle(basemap) {
  const lines = (id, filter, paint, layout = ROUND) => ({ id, type: 'line', source: 'domain', filter, paint, layout });
  return {
    version: 8,
    sources: {
      ...Object.fromEntries(Object.entries(BASEMAPS).map(([key, b]) => [key, {
        type: 'raster', tiles: [tileUrl(b)], tileSize: 256, maxzoom: b.maxzoom, attribution: ATTRIBUTION,
      }])),
      domain: { type: 'geojson', data: EMPTY },
      accuracy: { type: 'geojson', data: EMPTY },
    },
    layers: [
      ...Object.entries(BASEMAPS).map(([key, b]) => ({
        id: `fond-${key}`, type: 'raster', source: key, paint: b.paint,
        layout: { visibility: key === basemap ? 'visible' : 'none' },
      })),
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
      // Bande invisible et large : une piste fait quatre pixels, un doigt en fait quarante.
      lines('touche', ['has', 'id'], { 'line-color': '#000', 'line-opacity': 0, 'line-width': 26 }),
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
  constructor(container, { bounds, basemap, domain }) {
    super();
    this.bounds = bounds;
    this.domain = domain;
    this.members = new Map();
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
      attributionControl: { compact: true },
      dragRotate: false, pitchWithRotate: false, touchPitch: false,
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.keyboard.disableRotation();
    this.map.addControl(new ScaleControl({ maxWidth: 90 }), 'bottom-left');

    this.ready = new Promise((resolve) => { this.map.once('load', resolve); });
    // Les crédits s'ouvrent d'eux-mêmes et couvrent le bas de la carte : repliés derrière
    // leur bouton « i », ils restent à un appui.
    this.map.once('load', () => container.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
    const tag = () => container.classList.toggle('is-far', this.map.getZoom() < LABEL_ZOOM);
    this.map.on('zoom', tag);
    tag();

    // Un geste sur la carte rend la main : on ne ramène pas la vue de force.
    this.map.on('dragstart', () => this.setFollowing(false));
    this.map.on('click', (event) => {
      const hits = this.map.getLayer('touche')
        ? this.map.queryRenderedFeatures(event.point, { layers: ['touche'] }) : [];
      this.#pick(hits[0]?.properties.id ?? null);
    });
  }

  /** Marges qui tiennent le domaine hors du bandeau, des onglets et du panneau latéral. */
  #padding() {
    const wide = window.innerWidth >= 900 && document.body.classList.contains('has-sheet');
    return { top: 80, bottom: 100, left: wide ? 460 : 22, right: 22 };
  }

  #pick(id) { this.dispatchEvent(new CustomEvent('pick', { detail: { id } })); }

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
      button.addEventListener('click', (event) => { event.stopPropagation(); this.#pick(item.id); });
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
    this.setFollowing(false);
    const lons = points.map((p) => p[0]);
    const lats = points.map((p) => p[1]);
    this.map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {
      padding: { ...this.#padding(), bottom: 220 }, maxZoom: 15.5, duration: 700,
    });
  }

  hasTrace(id) { return this.domain.features.some((f) => f.properties.id === id); }

  setBasemap(key) {
    for (const name of Object.keys(BASEMAPS)) {
      this.map.setLayoutProperty(`fond-${name}`, 'visibility', name === key ? 'visible' : 'none');
    }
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
    if (this.following) this.map.easeTo({ center: at, duration: 600 });
  }

  goTo(lon, lat, zoom = 15) {
    this.map.flyTo({ center: [lon, lat], zoom: Math.max(zoom, this.map.getZoom()), duration: 900 });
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
