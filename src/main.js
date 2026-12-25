// Assemblage : données, carte, feuilles, groupe.

import { $, h, icon } from './dom.js';
import { distanceMeters, Geolocator } from './geo.js';
import { formatCode, Group, newCode, parseCode } from './group.js';
import { SkiMap } from './map.js';
import { detailText, groupPanel, levelMark, listPanel, pill, webcamsPanel } from './panels.js';
import { Settings, today } from './settings.js';
import { ageMinutes, avalanche, formatAge, StatusSource, summary } from './status.js';
import { VERSION } from './version.js';

const MEMBER_OLD_MIN = 10;

const TABS = {
  remontees: { title: 'Remontées', render: () => listPanel(app, 'lifts') },
  pistes: { title: 'Pistes', render: () => listPanel(app, 'trails') },
  webcams: { title: 'Webcams', render: () => webcamsPanel(app) },
  groupe: { title: 'Groupe', render: () => groupPanel(app) },
};

const app = {
  config: null, settings: new Settings(), status: null, map: null, geo: new Geolocator(), group: null,
  filters: { lifts: { openOnly: false }, trails: { openOnly: false, level: null } },
  tab: 'carte', invite: null, selected: null, toastTimer: null,

  get sharing() {
    return Boolean(this.settings.get('groupCode')) && this.settings.get('sharingDay') === today();
  },

  // ------------------------------------------------------------------ feuilles

  renderSheet({ keepScroll = true } = {}) {
    const tab = TABS[this.tab];
    if (!tab) return;
    const body = $('sheet-body');
    // Un rafraîchissement ne doit pas effacer ce qu'on est en train de saisir.
    if (keepScroll && body.contains(document.activeElement) && document.activeElement.matches('input:not([type=checkbox])')) return;
    const { scrollTop } = body;
    body.replaceChildren(...tab.render().flat(3).filter(Boolean));
    body.scrollTop = keepScroll ? scrollTop : 0;
  },

  route() {
    const [, name = '', extra] = location.hash.split('/');
    if (name === 'groupe' && extra) {
      this.invite = parseCode(extra);
      if (!this.invite) this.toast('Ce lien d’invitation est incomplet.');
      // Le code sort de la barre d'adresse : elle se photographie et se recopie.
      history.replaceState(null, '', '#/groupe');
    }
    this.tab = TABS[name] ? name : 'carte';
    const open = this.tab !== 'carte';
    document.body.classList.toggle('has-sheet', open);
    $('sheet').hidden = !open;
    document.querySelectorAll('.tabs a').forEach((a) => {
      if (a.dataset.tab === this.tab) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    if (!open) return;
    this.pick(null);
    $('sheet-title').textContent = TABS[this.tab].title;
    $('sheet').dataset.tab = this.tab;
    this.renderSheet({ keepScroll: false });
  },

  toMap() { if (window.innerWidth < 900) location.hash = '#/'; },

  // ------------------------------------------------------------------ bandeau

  renderStrip() {
    const { data, failed, stale, age } = this.status;
    for (const [id, kind, noun] of [['count-lifts', 'lifts', 'remontées'], ['count-trails', 'trails', 'pistes']]) {
      const s = summary(data, kind);
      const node = $(id);
      node.querySelector('b').textContent = s ? `${s.open}/${s.total}` : '—';
      // Avant l'ouverture, « 0/22 » seul ferait croire à une station fermée.
      node.querySelector('small').textContent = s && !s.open && s.planned ? `${s.planned} prévues` : noun;
      if (s) node.setAttribute('aria-label', `${noun} ouvertes : ${s.open} sur ${s.total}${!s.open && s.planned ? `, ${s.planned} prévues` : ''}`);
    }
    const risk = avalanche(data);
    $('risk').hidden = !risk;
    if (risk) {
      $('risk').dataset.level = risk.level;
      $('risk').querySelector('b').textContent = `${risk.level}/5`;
      $('risk').title = `Risque d’avalanche ${risk.level} sur 5 : ${risk.label}`;
    }
    const button = $('age');
    button.textContent = data ? formatAge(age) : failed ? 'Hors réseau' : 'Chargement…';
    button.classList.toggle('is-stale', stale || failed);
    button.setAttribute('aria-label', `Relevé ${button.textContent}, actualiser`);
  },

  onStatus() {
    this.renderStrip();
    if (this.status.data) this.map?.setStatus(this.status.byId);
    if (['remontees', 'pistes'].includes(this.tab)) this.renderSheet();
    if (this.tab === 'webcams') this.refreshWebcams();
    if (this.selected) this.renderCard();
  },

  /** Ne redessine les panoramas que s'ils ont changé : on est peut-être en train d'en faire
   *  défiler un. */
  refreshWebcams() {
    const key = JSON.stringify(this.status.data?.webcams ?? []);
    if (key === this.webcamsKey) return;
    this.webcamsKey = key;
    this.renderSheet();
  },

  // ---------------------------------------------------------- fiche d'un élément

  pick(id) {
    this.selected = id;
    this.map?.select(id);
    this.renderCard();
  },

  showOnMap(id) {
    this.toMap();
    // Après le changement d'onglet, qui referme la fiche.
    setTimeout(() => {
      this.selected = id;
      this.map.select(id, { fly: true });
      this.renderCard();
    });
  },

  renderCard() {
    const item = this.selected && this.status.byId.get(this.selected);
    const card = $('card');
    card.hidden = !item;
    if (!item) return;
    card.replaceChildren(
      item.kind === 'lifts' ? icon('lift') : levelMark(item),
      h('span', { class: 'row__main' }, h('b', {}, item.name), h('small', {}, detailText(item)),
        item.message ? h('small', { class: 'row__msg' }, item.message) : null),
      pill(item),
      h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Fermer la fiche', onclick: () => this.pick(null) }, icon('close')),
    );
  },

  // ------------------------------------------------------------------ webcams

  openWebcam(cam) {
    $('viewer-title').textContent = `${cam.name} · ${cam.sector}`;
    $('viewer-out').href = cam.page;
    $('viewer-frame').replaceChildren(h('iframe', { src: cam.page, title: `Webcam ${cam.name}`, allow: 'fullscreen', allowfullscreen: true }));
    $('viewer').showModal();
    // Une entrée d'historique, pour que le bouton retour du téléphone ferme la webcam.
    history.pushState({ viewer: true }, '');
  },

  // ------------------------------------------------------------------ position

  locate() {
    if (this.geo.position && this.geo.status === 'active') {
      this.map.setFollowing(true);
      this.map.goTo(this.geo.position.lon, this.geo.position.lat);
      return;
    }
    this.centerOnFix = true;
    this.settings.update({ locate: true });
    if (this.geo.status === 'denied' || this.geo.status === 'error') this.geo.stop();
    this.geo.start();
  },

  onPosition(position) {
    this.map.setPosition(position);
    if (this.centerOnFix) {
      this.centerOnFix = false;
      this.map.setFollowing(true);
      this.map.goTo(position.lon, position.lat);
    }
    if (this.sharing) this.group.share(position, this.settings.get('memberName'));
    this.renderLive();
  },

  renderLocate() {
    const button = $('btn-locate');
    button.dataset.state = this.geo.status;
    button.setAttribute('aria-pressed', String(this.map?.following ?? false));
  },

  // ------------------------------------------------------------------ groupe

  joinGroup(input) {
    const name = $('member-name').value.trim();
    if (!name) { this.toast('Entrez votre prénom, pour que le groupe vous reconnaisse.'); $('member-name').focus(); return; }
    const code = input === null ? newCode() : parseCode(input);
    if (!code) { this.toast('Ce code n’est pas valable : 12 lettres et chiffres.'); return; }
    if (this.settings.get('groupCode')) this.group.leave();
    this.invite = null;
    // Nouvel identifiant à chaque groupe : rien ne relie deux groupes entre eux.
    this.settings.update({ groupCode: code, memberName: name, memberId: crypto.randomUUID(), sharingDay: null });
    this.group.join(code, this.settings.get('memberId'));
    document.activeElement?.blur();
    this.renderSheet({ keepScroll: false });
  },

  leaveGroup() {
    this.group.leave();
    this.settings.update({ groupCode: null, memberId: null, sharingDay: null });
    this.renderSheet({ keepScroll: false });
  },

  setSharing(on) {
    this.settings.update({ sharingDay: on ? today() : null });
    this.group.sharing = on;
    if (on) {
      this.geo.start();
      if (this.geo.position) this.group.share(this.geo.position, this.settings.get('memberName'));
    } else this.group.stopSharing();
    this.onGroup();
  },

  sharingText() {
    if (!this.sharing) return 'Coupé : le groupe ne vous voit pas';
    if (['denied', 'error', 'unsupported', 'imprecise'].includes(this.geo.status)) return this.geo.message;
    if (!this.geo.position) return 'Recherche du signal GPS…';
    return this.group.connected ? 'Le groupe vous voit' : 'En attente de réseau…';
  },

  async shareInvite() {
    const code = this.settings.get('groupCode');
    // Le code voyage après le « # » : il n'est jamais transmis au serveur qui héberge la page.
    const url = `${location.origin}${location.pathname}#/groupe/${code}`;
    const text = `Rejoins le groupe sur Ski7Laux (code ${formatCode(code)})`;
    try {
      if (navigator.share) await navigator.share({ title: 'Ski7Laux', text, url });
      else { await navigator.clipboard.writeText(url); this.toast('Lien d’invitation copié.'); }
    } catch (error) {
      if (error.name !== 'AbortError') this.toast(`Partage impossible. Donnez le code ${formatCode(code)}.`);
    }
  },

  memberText(m) {
    return [formatAge(ageMinutes(m.t)), m.alt == null ? null : `${m.alt} m`].filter(Boolean).join(' · ');
  },

  showMember(id) {
    const m = this.group.members.get(id);
    if (!m) return;
    this.toMap();
    this.map.setFollowing(false);
    this.map.goTo(m.lon, m.lat);
    this.toast(`${m.name} · ${this.memberText(m)}`);
  },

  onGroup() {
    this.map?.setMembers(this.group.members, (m) => ageMinutes(m.t) > MEMBER_OLD_MIN);
    this.renderLive();
    if (this.tab === 'groupe') this.renderSheet();
  },

  /** Le point vert dit « le groupe vous voit », pas « vous avez coché la case ». */
  renderLive() {
    $('live').hidden = !(this.sharing && this.geo.position && this.group.connected);
  },

  rename(value) {
    const name = value.trim();
    if (!name || !this.settings.get('groupCode')) return;
    this.settings.update({ memberName: name });
    this.group.last = null; // la prochaine position part tout de suite, avec le nouveau nom
    if (this.sharing && this.geo.position) this.group.share(this.geo.position, name);
  },

  toast(message) {
    const node = $('toast');
    node.textContent = message;
    node.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { node.hidden = true; }, 5000);
  },
};

async function boot() {
  const json = async (url) => {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${url} : HTTP ${res.status}`);
    return res.json();
  };
  app.config = await json('config/app.json');
  app.status = new StatusSource(app.config.status);
  app.group = new Group(app.config.group, distanceMeters);

  // Les listes et les webcams d'abord : elles doivent s'ouvrir même si la carte tarde.
  app.status.addEventListener('change', () => app.onStatus());
  window.addEventListener('hashchange', () => app.route());
  app.route();
  const firstStatus = app.status.start();

  $('age').addEventListener('click', () => { $('age').textContent = 'Actualisation…'; app.status.refresh(); });
  $('viewer-close').addEventListener('click', () => $('viewer').close());
  $('viewer').addEventListener('close', () => {
    $('viewer-frame').replaceChildren();
    if (history.state?.viewer) history.back();
  });
  window.addEventListener('popstate', () => { if (!history.state?.viewer) $('viewer').close(); });

  app.group.addEventListener('change', () => app.onGroup());
  app.geo.addEventListener('position', ({ detail }) => { if (app.map) app.onPosition(detail); });
  app.geo.addEventListener('status', ({ detail }) => {
    app.renderLocate();
    if (['denied', 'imprecise', 'unsupported', 'error'].includes(detail.status)) app.toast(detail.message);
    if (app.tab === 'groupe') app.renderSheet();
  });

  const code = app.settings.get('groupCode');
  if (code) {
    app.group.sharing = app.sharing;
    app.group.join(code, app.settings.get('memberId'));
  }

  // Les âges avancent tout seuls, et le partage s'éteint au changement de jour.
  setInterval(() => {
    if (document.hidden) return;
    app.renderStrip();
    if (app.group.sharing && !app.sharing) app.setSharing(false);
    app.onGroup();
  }, 20000);

  app.map = new SkiMap($('map'), {
    bounds: app.config.domain.bounds,
    basemap: app.settings.get('basemap'),
    domain: await json('data/domain.json'),
  });
  app.map.addEventListener('pick', ({ detail }) => app.pick(detail.id));
  app.map.addEventListener('member', ({ detail }) => app.showMember(detail.id));
  app.map.addEventListener('follow', () => app.renderLocate());

  const basemap = () => {
    const photo = app.settings.get('basemap') === 'photo';
    $('btn-basemap').setAttribute('aria-label', photo ? 'Passer en plan' : 'Passer en photo aérienne');
    $('btn-basemap').classList.toggle('is-on', photo);
  };
  basemap();
  $('btn-basemap').addEventListener('click', () => {
    app.settings.update({ basemap: app.settings.get('basemap') === 'photo' ? 'plan' : 'photo' });
    app.map.setBasemap(app.settings.get('basemap'));
    basemap();
  });
  $('btn-domain').addEventListener('click', () => app.map.showDomain());
  $('btn-locate').addEventListener('click', () => app.locate());

  if (app.settings.get('locate') || app.sharing) app.geo.start();
  await firstStatus;
  app.onStatus();
  app.onGroup();

  // Les trois panoramas sont prêts avant qu'on ne les demande.
  if (!navigator.connection?.saveData) {
    app.map.ready.then(() => (app.status.data?.webcams ?? []).forEach((w) => { new Image().src = w.image; }));
  }
}

console.info(`Ski7Laux ${VERSION}`);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
boot().catch((error) => {
  console.error(error);
  app.toast('L’application n’a pas pu démarrer. Vérifiez le réseau, puis rechargez.');
});
