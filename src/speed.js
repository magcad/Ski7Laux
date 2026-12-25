// Écran « Vitesse ». Fond noir, gros chiffres, un seul bouton à maintenir : il passe la
// descente allumé dans une poche, où tout ce qui se touche finit par être touché.

import { Descent, kmh } from './descent.js';
import { $, h, icon } from './dom.js';
import { formatDistance } from './geo.js';
import { holdButton } from './hold.js';
import { shortName } from './status.js';

const DIM_MS = 12000;
const PATIENCE_MS = 600000; // personne ne part : le GPS ne reste pas allumé pour rien

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const hour = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const figure = (id, label, value) => h('div', { class: 'fig' }, h('b', { id }, value), h('small', {}, label));

/** Descentes mesurées aujourd'hui, ou `null`. */
export function runsList(runs) {
  if (!runs.length) return null;
  return h('section', { class: 'speed__runs' }, h('h3', {}, 'Mes descentes mesurées'),
    h('ul', { class: 'rows' }, [...runs].reverse().map((r) => h('li', { class: 'row' },
      h('span', { class: 'row__main' }, h('b', {}, r.name), h('small', {}, `${hour(r.at)} · ${formatDistance(r.distance)} · moyenne ${kmh(r.average)} km/h`)),
      h('b', { class: 'row__end' }, `${kmh(r.max)} km/h`)))));
}

export class SpeedScreen {
  constructor(app) {
    this.app = app;
    this.node = $('speed');
    this.descent = null;
    this.node.addEventListener('cancel', (e) => { if (this.descent?.state === 'running') e.preventDefault(); });
    this.node.addEventListener('close', () => this.#leave());
    this.node.addEventListener('pointerdown', () => this.#light());
  }

  /** Le GPS doit tourner en continu, écran allumé. */
  get measuring() { return Boolean(this.descent) && this.descent.state !== 'done'; }
  get open() { return this.node.open; }

  start() {
    const { app } = this;
    this.descent = new Descent((lon, lat) => app.network?.altitudeAt(lon, lat) ?? null);
    this.trails = new Map();
    this.since = Date.now();
    if (!this.node.open) this.node.showModal();
    app.settings.update({ locate: true });
    app.tune();
    app.startGps();
    app.keepAwake();
    this.render();
    clearInterval(this.ticker);
    this.ticker = setInterval(() => this.#tick(), 1000);
  }

  /** Pleine lumière, puis pénombre tant qu'on ne touche à rien. */
  #light() {
    clearTimeout(this.dimming);
    this.node.classList.remove('is-dim');
    if (this.measuring) this.dimming = setTimeout(() => this.node.classList.add('is-dim'), DIM_MS);
  }

  push(position) {
    if (!this.measuring) return;
    this.position = position;
    const before = this.descent.state;
    const state = this.descent.push(position);
    if (state !== 'done') this.#noteTrail(position, state);
    if (state !== before) {
      if (state === 'done') this.#end(); else this.render();
    } else this.#refresh();
  }

  #noteTrail({ lon, lat }, state) {
    const hits = (this.app.network?.snap(lon, lat, 40) ?? []).filter((s) => s.edge.k === 'piste' && s.edge.id);
    const [hit] = hits;
    // Souvent, plusieurs pistes partent du même sommet.
    const tops = [...new Set(hits.filter((s) => s.at < 80).map((s) => s.edge.id))].slice(0, 3);
    this.here = hit ? { id: hit.edge.id, tops } : null;
    if (hit && state === 'running') this.trails.set(hit.edge.id, (this.trails.get(hit.edge.id) ?? 0) + 1);
  }

  #name(id) { const item = this.app.status.byId.get(id); return item ? shortName(item) : null; }

  /** Pistes vraiment parcourues, pas seulement croisées. */
  #names() {
    return [...this.trails].filter(([, n]) => n >= 8).map(([id]) => this.#name(id)).filter(Boolean);
  }

  #tick() {
    if (this.descent?.state === 'ready' && Date.now() - this.since > PATIENCE_MS) {
      this.node.close();
      this.app.toast('Aucun départ depuis 10 minutes : la mesure est arrêtée.');
    } else if (this.descent?.state === 'running') this.#refresh();
  }

  #end() {
    clearInterval(this.ticker);
    this.descent.finish();
    this.result = this.descent.result();
    if (this.result) {
      this.result.name = this.#names().join(' → ') || 'Descente';
      this.app.addRun(this.result);
    }
    this.app.tune();
    this.app.keepAwake();
    this.render();
  }

  #leave() {
    clearInterval(this.ticker);
    this.descent = null;
    this.#light();
    this.app.tune();
    this.app.keepAwake();
  }

  #where() {
    const { geo } = this.app;
    if (['denied', 'error', 'unsupported', 'imprecise'].includes(geo.status)) return geo.message;
    if (!this.position || geo.status !== 'active') return 'Recherche du signal GPS…';
    if (this.here?.tops.length) return `Départ : ${this.here.tops.map((id) => this.#name(id)).filter(Boolean).join(' ou ')}`;
    const name = this.here && this.#name(this.here.id);
    return name ? `Sur ${name}` : 'Aucune piste repérée ici, la mesure marche quand même.';
  }

  #refresh() {
    const { descent } = this;
    const set = (id, text) => { const node = $(id); if (node && node.textContent !== text) node.textContent = text; };
    if (descent.state === 'ready') { set('speed-where', this.#where()); return; }
    // Plus de position depuis 5 s : ne pas laisser croire que la dernière vitesse dure.
    const lost = Date.now() - this.app.geo.lastFixAt > 5000;
    set('speed-now', lost ? '--' : String(kmh(descent.speed)));
    set('speed-max', String(kmh(descent.run.max)));
    set('speed-avg', String(kmh(descent.average)));
    set('speed-dist', formatDistance(descent.run.distance));
    set('speed-drop', descent.drop == null ? '--' : `${Math.round(descent.drop)} m`);
    set('speed-time', clock((descent.last.timestamp - descent.run.start) / 1000));
    set('speed-name', lost ? 'Signal GPS perdu…' : (this.here && this.#name(this.here.id)) || 'Descente en cours');
  }

  #list() { return runsList(this.app.todayRuns()); }

  render() {
    const { state } = this.descent;
    const close = h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Fermer', onclick: () => this.node.close() }, icon('close'));
    const views = {
      ready: () => [
        h('header', { class: 'speed__head' }, h('h2', {}, 'Vitesse'), close),
        h('div', { class: 'speed__body' },
          h('p', { class: 'speed__ready' }, 'Prêt ! Partez quand vous voulez.'),
          h('p', { class: 'speed__where', id: 'speed-where' }, this.#where()),
          h('p', { class: 'hint' }, 'La mesure démarre dès que vous glissez. Elle s’arrête toute seule sur la remontée, ou après 3 minutes sans bouger.'),
          h('p', { class: 'speed__warn' }, 'Laissez cet écran ouvert et rangez le téléphone : verrouillé, il ne mesure plus. Regardez la piste, pas les chiffres.'),
          this.#list()),
      ],
      running: () => [
        h('header', { class: 'speed__head' }, h('h2', { id: 'speed-name' }, 'Descente en cours')),
        h('div', { class: 'speed__body speed__body--live' },
          h('p', { class: 'speed__now' }, h('b', { id: 'speed-now' }, '0'), h('small', {}, 'km/h')),
          h('div', { class: 'figs figs--two' }, figure('speed-max', 'max km/h', '0'), figure('speed-avg', 'moyenne km/h', '0')),
          h('div', { class: 'figs' }, figure('speed-dist', 'distance', '0 m'), figure('speed-drop', 'dénivelé', '--'), figure('speed-time', 'durée', '0:00'))),
        h('footer', { class: 'speed__foot' }, holdButton('stop', 'Maintenez pour arrêter', () => this.#end())),
      ],
      done: () => [
        h('header', { class: 'speed__head' }, h('h2', {}, this.result ? this.result.name : 'Vitesse'), close),
        h('div', { class: 'speed__body' }, this.result ? [
          h('p', { class: 'speed__now' }, h('b', {}, String(kmh(this.result.max))), h('small', {}, 'km/h max')),
          h('div', { class: 'figs figs--two' },
            figure(null, 'moyenne km/h', String(kmh(this.result.average))), figure(null, 'distance', formatDistance(this.result.distance))),
          h('div', { class: 'figs figs--two' },
            figure(null, 'dénivelé', this.result.drop == null ? '--' : `${Math.round(this.result.drop)} m`), figure(null, 'durée', clock(this.result.seconds))),
          this.result.lost ? h('p', { class: 'speed__warn' }, `Signal GPS perdu pendant ${this.result.lost} s : la vitesse max a pu échapper à la mesure.`) : null,
          h('p', { class: 'hint' }, 'Moyenne sans compter les arrêts.'),
        ] : h('p', { class: 'speed__where' }, 'Descente trop courte pour être mesurée.'), this.#list()),
        h('footer', { class: 'speed__foot' }, h('button', { class: 'btn btn--main', type: 'button', onclick: () => this.start() }, 'Nouvelle descente')),
      ],
    };
    this.#light();
    this.node.replaceChildren(...views[state]().flat(3).filter(Boolean));
    if (state === 'running') this.#refresh();
  }
}
