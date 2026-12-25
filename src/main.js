// Assemblage : données, carte, feuilles, groupe.

import { advised, dayPanel, formatClock, returnText } from './dayview.js';
import { $, h, icon } from './dom.js';
import { distanceMeters, Geolocator } from './geo.js';
import { formatCode, Group, memberColor, newCode, parseCode } from './group.js';
import { goPanel, nowView, remaining, tripView } from './guide.js';
import { emptyDay, Journal } from './journal.js';
import { SkiMap } from './map.js';
import { gpsPace } from './pace.js';
import { Pocket } from './pocket.js';
import { detailText, groupPanel, levelMark, listPanel, pill, webcamsPanel } from './panels.js';
import { closingTime, domainMode, FAR_M, Network, progress, REACH_M, timeLeft } from './route.js';
import { Settings, today } from './settings.js';
import { SpeedScreen } from './speed.js';
import { ageMinutes, avalanche, formatAge, shortName, StatusSource, summary } from './status.js';
import { VERSION } from './version.js';
import { feedbackUrl } from './feedback.js';
import { PanViewer } from './viewer.js';
import { Weather } from './weather.js';

const MEMBER_OLD_MIN = 10;
const OFF_ROUTE_M = 90;      // écart au tracé qui compte comme une sortie
const OFF_ROUTE_FIXES = 4;   // … s'il dure : une position isolée peut être fausse
const ARRIVED_M = 35;
const AWAY_KM = 12;
const IN_VILLAGE_M = 150;
const RETURN_FRESH_MS = 30000;      // calcul du retour : inutile de le refaire à chaque position
const POSITION_OLD_MS = 20 * 60000; // on a pu changer de versant depuis
const RETURN_STAGES = [45, 15, 0];  // minutes avant l'heure conseillée où l'on prévient
const MEET_VALID_MIN = 45;   // une proposition plus ancienne n'a plus de sens

const TABS = {
  remontees: { title: 'Remontées', render: () => listPanel(app, 'lifts') },
  pistes: { title: 'Pistes', render: () => listPanel(app, 'trails') },
  webcams: { title: 'Webcams', render: () => webcamsPanel(app) },
  groupe: { title: 'Groupe', render: () => groupPanel(app) },
  aller: { title: 'Où aller ?', render: () => goPanel(app) },
  journee: { title: 'Ma journée', render: () => dayPanel(app) },
};

const app = {
  config: null, settings: new Settings(), status: null, map: null, geo: new Geolocator(), group: null,
  filters: { lifts: { openOnly: false }, trails: { openOnly: false, level: null, groomed: false } },
  tab: 'carte', invite: null, selected: null, toastTimer: null,
  network: null, viewer: null, speed: null, pocket: null, measure() {},
  weather: null, spots: [], spotKind: null,
  told: null,     // dernier rendez-vous envoyé
  from: null,     // départ choisi à la main ; `null` : le GPS
  // { to, plan, step, open, anyway, off, meet } ; puis, une fois lancé par « Go » :
  // started, tracked (le GPS le suit vraiment), left (m) et seconds (s) restants
  trip: null,
  picking: false, // le prochain appui sur la carte désigne le départ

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
    this.tune();
    document.querySelectorAll('.tabs a').forEach((a) => {
      if (a.dataset.tab === this.tab) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    if (!open) return;
    this.select(null);
    $('sheet-title').textContent = TABS[this.tab].title;
    $('sheet').dataset.tab = this.tab;
    if (this.tab === 'journee') { this.weather.refresh(); this.back = null; }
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
    this.back = null;
    if (['aller', 'journee'].includes(this.tab)) this.renderSheet();
    this.checkReturn();
    this.checkTripStatus();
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

  /** Lieux où l'on peut se rendre. Tous ont un `label` et de quoi être trouvés sur le réseau. */
  itemPlace(item) {
    const at = this.network?.entrance(item.id);
    return at && { ...at, id: item.id, label: shortName(item) };
  },
  villagePlace(v) { return { label: v.name, lifts: v.lifts, lon: v.lon, lat: v.lat, village: true }; },
  spotPlace(s) { return { label: s.name ?? s.type, lon: s.lon, lat: s.lat, spot: s.id, near: true }; },
  memberPlace(m) { return { label: m.name, lon: m.lon, lat: m.lat, member: m.id }; },

  /** Appui sur la carte : une piste, une remontée, ou un endroit quelconque. */
  pick({ id, lon, lat, spot }) {
    const found = spot && !this.picking && this.spots.find((s) => s.id === spot);
    if (found) { this.select(this.spotPlace(found)); return; }
    if (this.picking) {
      this.picking = false;
      const at = lon == null ? this.itemPlace(this.status.byId.get(id)) : { lon, lat };
      if (at) this.setStart({ ...at, label: 'le point choisi' });
      return;
    }
    const item = id && this.status.byId.get(id);
    if (item) {
      // Sur une piste, on va là où l'on a touché, pas forcément en haut.
      const place = this.itemPlace(item);
      this.select(place && lon != null && item.kind === 'trails' ? { ...place, lon, lat } : place ?? { id, label: shortName(item) });
    } else if (lon == null || this.selected || this.trip || !this.network) this.select(null);
    else this.select({ lon, lat, label: 'ce point' });
  },

  select(place) {
    this.selected = place;
    this.map?.select(place?.id ?? null);
    this.pinGoal(place ?? this.trip?.to);
    this.renderCard();
  },

  /** Épingle d'arrivée ; inutile là où un village, une remontée ou un visage la marque déjà. */
  pinGoal(place) {
    const marked = !place || place.lon == null || (place.lifts && !this.trip?.meet) || place.member;
    this.map?.setPin('to', marked ? null : place);
  },

  showOnMap(id) {
    this.toMap();
    // Après le changement d'onglet, qui referme la fiche.
    setTimeout(() => {
      const item = this.status.byId.get(id);
      this.select(this.itemPlace(item) ?? { id, label: shortName(item) });
      this.map.select(id, { fly: true });
    });
  },

  renderCard() {
    const place = this.selected;
    const card = $('card');
    card.hidden = !place;
    this.renderTrip();
    if (!place) return;
    const item = place.id && this.status.byId.get(place.id);
    const close = h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Fermer la fiche', onclick: () => this.select(null) }, icon('close'));
    const main = (title, ...details) => h('span', { class: 'row__main' }, h('b', {}, title), details.filter(Boolean).map((d) => h('small', {}, d)));
    let reachable = place.lon != null && Boolean(this.network);
    let head;
    if (item) {
      head = [
        item.kind === 'lifts' ? icon('lift') : levelMark(item), main(item.name, detailText(item)), pill(item)];
      if (item.message) head[1].append(h('small', { class: 'row__msg' }, item.message));
    } else if (place.invite) {
      const lift = this.status.byId.get(place.invite);
      head = [icon('group'), main(`${place.label} propose un rendez-vous`, lift ? `Au pied de ${shortName(lift)}` : null)];
    } else if (place.village) head = [icon('home'), main(place.label, `Village · ${this.config.villages.find((v) => v.name === place.label).altitude} m`)];
    else if (place.spot) {
      const spot = this.spots.find((s) => s.id === place.spot);
      head = [h('i', { class: 'spotmark', 'data-kind': spot.kind, 'aria-hidden': 'true' }), main(place.label, this.spotText(spot))];
    } else if (place.member) {
      const m = this.group.members.get(place.member);
      head = [main(place.label, m && this.memberText(m))];
    } else {
      const near = this.network.snap(place.lon, place.lat, REACH_M).find((s) => s.edge.k === 'piste');
      const altitude = this.network.altitudeAt(place.lon, place.lat);
      reachable = Boolean(near);
      head = [main(near ? `Près de ${this.status.byId.get(near.edge.id)?.name ?? 'la piste'}` : 'Hors des pistes',
        altitude === null ? null : `${Math.round(altitude)} m d’altitude`)];
    }
    card.replaceChildren(h('div', { class: 'card__row' }, ...head, close),
      ...this.cardActions(place, reachable));
  },

  cardActions(place, reachable) {
    const button = (label, onclick, main = true) => h('button', { class: `btn btn--go${main ? ' btn--main' : ''}`, type: 'button', onclick }, main ? icon(place.member ? 'group' : 'go') : null, label);
    if (place.invite) return [button('Accepter', () => this.meetWith(place.member, place.invite))];
    if (!reachable) return [];
    if (!place.member) return [button('Y aller', () => this.goTo(place))];
    return [
      button('Se retrouver à une remontée', () => this.meetWith(place.member)),
      button('Aller jusqu’à sa position', () => this.goTo(place), false),
    ];
  },

  // ------------------------------------------------------------------ guidage

  get locating() { return !this.from && this.geo.status === 'locating'; },

  /** D'où l'on part : le lieu choisi, sinon le GPS, sinon rien. */
  origin() {
    if (this.from) return this.from;
    const p = this.geo.position;
    return p && this.geo.status === 'active' ? { lon: p.lon, lat: p.lat, label: 'votre position' } : null;
  },

  goTo(to, meet = null) {
    if (!to || !this.network) { this.toast('Le guidage n’est pas encore chargé.'); return; }
    this.trip = { to, plan: null, step: 0, open: false, anyway: false, off: 0, meet };
    if (!meet) this.forgetMeet();
    this.selected = null;
    this.map.select(null);
    this.toMap();
    if (!this.origin()) this.locate({ quiet: true });
    this.replan({ fit: true });
  },

  // ------------------------------------------------------------------ rendez-vous

  /** Se retrouver avec un membre du groupe. `lift` : remontée déjà convenue. */
  meetWith(id, lift = null) {
    const m = this.group.members.get(id);
    if (!m || !this.network) { this.toast('Cette personne ne partage plus sa position.'); return; }
    this.goTo({ label: m.name, member: id }, { id, name: m.name, lift, agreed: Boolean(lift), told: false, plan: null, at: m.t });
    if (lift) this.tellMeet();
  },

  planMeet(from) {
    const { trip } = this;
    const { meet } = trip;
    const m = this.group.members.get(meet.id);
    const maxLevel = this.settings.get('maxLevel');
    const { byId } = this.status;
    if (!m) { trip.plan = { problem: 'gone' }; return; }
    if (!meet.lift) {
      const found = this.network.meet({ me: from, them: m, byId, maxLevel, theirLevel: m.level ?? maxLevel });
      if (found.problem) { trip.plan = found; meet.plan = null; return; }
      meet.lift = found.lift;
    }
    // Une fois choisi, le lieu ne bouge plus : on ne déplace pas un rendez-vous donné.
    trip.to = this.itemPlace(byId.get(meet.lift));
    trip.plan = this.network.plan({ from, to: trip.to, byId, maxLevel, anyway: trip.anyway });
    this.planOther(m);
  },

  planOther(m) {
    const { trip } = this;
    trip.meet.at = m.t;
    const plan = (maxLevel) => this.network.plan({ from: { lon: m.lon, lat: m.lat }, to: trip.to, byId: this.status.byId, maxLevel });
    const usual = plan(m.level ?? this.settings.get('maxLevel'));
    // Son téléphone lui demandera s'il accepte ce niveau ; ici on montre le chemin possible.
    trip.meet.plan = usual.needs ? plan(usual.needs) : usual;
  },

  /** Envoie le rendez-vous avec la position : il n'existe pas d'autre canal vers le groupe. */
  tellMeet() {
    const { meet } = this.trip;
    if (!meet.lift) return;
    meet.told = true;
    this.group.announce({ meet: { to: meet.id, lift: meet.lift, t: Date.now() } });
    if (this.sharing) { if (this.geo.position) this.group.share(this.geo.position, this.settings.get('memberName')); } else this.setSharing(true);
    this.renderTrip();
  },

  /** Propositions reçues, et nouvelles de la personne qu'on rejoint. */
  followMeet() {
    const { trip } = this;
    const mine = this.settings.get('memberId');
    for (const m of this.group.members.values()) {
      if (m.meet?.to !== mine || ageMinutes(m.meet.t) > MEET_VALID_MIN || !this.status.byId.has(m.meet.lift)) continue;
      const key = `${m.id}:${m.meet.t}`;
      const seen = this.settings.get('seenMeets');
      if (seen.includes(key)) continue;
      this.settings.update({ seenMeets: [...seen.slice(-9), key] });
      const name = shortName(this.status.byId.get(m.meet.lift));
      if (trip?.meet?.id === m.id && trip.meet.lift === m.meet.lift) {
        this.toast(`${m.name} est d’accord : rendez-vous au pied de ${name}.`);
      } else {
        this.toast(`${m.name} vous propose un rendez-vous au pied de ${name}.`);
        this.toMap();
        setTimeout(() => this.select({ label: m.name, member: m.id, invite: m.meet.lift }));
      }
    }
    const m = trip?.meet && this.group.members.get(trip.meet.id);
    if (m && trip.meet.lift && m.t !== trip.meet.at) { this.planOther(m); this.drawOther(); this.renderTrip(); }
  },

  drawOther() {
    const meet = this.trip?.meet;
    this.map.setOther(meet?.plan?.steps ?? [], meet ? memberColor(meet.id) : '');
  },

  saveTrip() {
    const { lon, lat, lifts, label, village, near } = this.trip?.to ?? {};
    // La position d'un membre du groupe n'est pas gardée : elle ne vaut que sur le moment.
    const keep = this.trip && !this.trip.to.member;
    this.settings.update({ trip: keep ? { day: today(), to: { lon, lat, lifts, label, village, near }, from: this.from, started: Boolean(this.trip.started) } : null });
  },

  replan({ fit = false } = {}) {
    const { trip } = this;
    if (trip) {
      const from = this.origin();
      trip.step = 0;
      trip.off = 0;
      trip.left = null;
      trip.apart = null;
      if (from && trip.meet) this.planMeet(from);
      else trip.plan = from && this.network.plan({ from, to: trip.to, byId: this.status.byId, maxLevel: this.settings.get('maxLevel'), anyway: trip.anyway });
    }
    this.drawOther();
    this.saveTrip();
    this.pinGoal(trip?.to);
    this.map.setPin('from', trip && this.from && !this.from.lifts ? this.from : null);
    this.renderCard();
    // Après le rendu : la vue se cadre au-dessus du panneau, dont la hauteur vient de changer.
    requestAnimationFrame(() => this.drawTrip({ fit }));
  },

  /** Le groupe n'a pas à garder un rendez-vous abandonné ou terminé. */
  forgetMeet() {
    if (!this.group.note.meet) return;
    this.group.announce({ meet: null });
    if (this.sharing && this.geo.position) this.group.share(this.geo.position, this.settings.get('memberName'));
  },

  /** « Go » : à partir d'ici, le trajet suit la personne jusqu'à l'arrivée ou l'arrêt. */
  startTrip() {
    const { trip } = this;
    Object.assign(trip, { started: true, tracked: false, open: false, off: 0, left: null });
    this.settings.update({ locate: true });
    this.startGps();
    this.saveTrip();
    this.renderTrip();
    if (this.geo.position && this.geo.status === 'active') this.followTrip(this.geo.position);
    // Pas encore suivi : le panneau vient de rétrécir, le trajet se recadre dans la place gagnée.
    if (!trip.tracked && trip.plan?.steps) requestAnimationFrame(() => this.drawTrip({ fit: true }));
  },

  drawTrip({ fit = false } = {}) {
    this.measure();
    this.map.setRoute(this.trip?.plan?.steps ?? [], { fit, also: (this.trip?.meet?.plan?.steps ?? []).flatMap((s) => s.line) });
  },

  /** Pourquoi le trajet lancé n'avance pas encore, ou `null` s'il est suivi. */
  tripWait() {
    if (['denied', 'error', 'unsupported', 'imprecise'].includes(this.geo.status)) return { title: 'Sans GPS', short: 'pas de suivi', detail: this.geo.message };
    if (!this.geo.position) return { title: 'GPS…', short: 'recherche', detail: 'Recherche de votre position…' };
    return this.trip.tracked ? null : {
      title: 'En attente', short: 'loin des pistes', detail: 'Vous n’êtes pas encore sur les pistes : le suivi commencera tout seul en y arrivant.',
    };
  },

  /** Rien d'autre n'a besoin de l'écran : un trajet se rattrape dès qu'on le rallume. */
  get awake() { return this.speed.measuring || this.pocket.open; },

  /** Garde l'écran allumé : verrouillé, le téléphone ne donne plus sa position. */
  async keepAwake() {
    if (!this.awake) { this.wake?.release(); return; }
    if (this.wake || document.hidden || !navigator.wakeLock) return;
    try {
      const lock = this.wake = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { if (this.wake === lock) this.wake = null; });
      if (!this.awake) lock.release(); // arrêtée pendant la demande
    } catch { this.wake = null; } // refusé, batterie faible : on mesure tant que l'écran tient
  },

  /** Règle le GPS sur ce qui sert en ce moment. */
  tune() {
    if (!this.map) return;
    const { position } = this.geo;
    const { trip } = this;
    this.geo.setPace(gpsPace({
      hidden: document.hidden,
      measuring: this.speed.measuring,
      pocket: this.pocket.open,
      trip: trip?.started ? {
        tracked: trip.tracked, off: trip.off, left: trip.left, speed: position?.speed,
        lift: trip.plan?.steps?.[trip.step]?.kind === 'lift',
      } : null,
      mapVisible: ['carte', 'aller', 'journee'].includes(this.tab) || window.innerWidth >= 900,
      sharing: this.sharing,
      far: position ? this.kmAway(position) > AWAY_KM : false,
      still: this.geo.still,
    }));
  },

  // ------------------------------------------------------------------ lieux pratiques

  /** « Restaurant · Pipay · 1 560 m ». */
  spotText(s) {
    const [near] = this.config.villages.map((v) => ({ v, d: distanceMeters(s.lon, s.lat, v.lon, v.lat) })).sort((a, b) => a.d - b.d);
    const z = this.network?.altitudeAt(s.lon, s.lat);
    return [s.name ? s.type : null, s.kind === 'food' && near.d > 700 ? 'sur les pistes' : near.v.name,
      z == null ? null : `${Math.round(z).toLocaleString('fr-FR')} m`].filter(Boolean).join(' · ');
  },

  setSpotKind(kind) { this.spotKind = kind; this.renderSheet(); },

  showSpot(s) {
    this.toMap();
    this.map.setFollowing(false);
    this.map.goTo(s.lon, s.lat, 15.5);
    setTimeout(() => this.select(this.spotPlace(s))); // après le changement d'onglet
  },

  // ------------------------------------------------------------------ ma journée

  /** Heure du retour : { home, here, others, downhill, over, planned }, ou `null` sans village choisi. */
  returnInfo() {
    const home = this.config.villages.find((v) => v.name === this.settings.get('home'));
    if (!home || !this.network || !this.status.data) return null;
    const now = Date.now();
    const p = this.geo.position;
    const placed = Boolean(p) && now - p.timestamp < POSITION_OLD_MS;
    if (this.back && this.back.home === home && Boolean(this.back.here) === placed && now - this.back.at < RETURN_FRESH_MS) return this.back;
    const { byId } = this.status;
    const maxLevel = this.settings.get('maxLevel');
    const ask = (from, to) => this.network.lastDeparture({ from, to: this.villagePlace(to), byId, maxLevel, now });
    const lifts = [...this.network.lifts.keys()].map((id) => closingTime(byId.get(id), now)).filter(Number.isFinite);
    const mode = domainMode(byId);
    const over = mode !== 'live' && lifts.length > 0 && now > Math.max(...lifts);
    let here = null;
    if (placed) {
      const at = { lon: p.lon, lat: p.lat };
      here = distanceMeters(p.lon, p.lat, home.lon, home.lat) < IN_VILLAGE_M ? { kind: 'there' } : ask(at, home);
    }
    this.back = {
      at: now, home, here, over, planned: mode === 'forecast',
      others: this.config.villages.filter((v) => v !== home).map((v) => ({ name: v.name, result: ask({ lifts: v.lifts }, home) })),
      downhill: here?.kind === 'late' ? this.config.villages.filter((v) => v !== home && ask({ lon: p.lon, lat: p.lat }, v).kind === 'free').map((v) => v.name) : [],
    };
    return this.back;
  },

  setHome(name) {
    this.settings.update({ home: name });
    this.back = null;
    this.warned = null;
    this.renderSheet();
    this.checkReturn();
  },

  goHome(name) { this.goTo(this.villagePlace(this.config.villages.find((v) => v.name === name))); },

  /** Une ligne pour le bouton de la carte et le mode poche, ou `null` s'il n'y a pas d'urgence. */
  returnShort(info = this.returnInfo()) {
    if (!info || info.over || !info.here) return null;
    if (info.here.kind === 'late') return `${info.home.name} : trop tard`;
    if (info.here.kind !== 'at') return null;
    const time = advised(info.here.limit);
    return time <= Date.now() ? `${info.home.name} : rentrez maintenant` : `${info.home.name} avant ${formatClock(time)}`;
  },

  /** Met à jour le bouton, et prévient quand l'heure approche. */
  checkReturn() {
    const info = this.returnInfo();
    const short = this.returnShort(info);
    const text = info && returnText(info);
    $('day-label').textContent = short ?? 'Ma journée';
    $('btn-day').dataset.tone = short ? text.tone : '';
    // Station fermée, il n'y a plus rien à attraper.
    if (!short || info.planned) return;
    const minutes = info.here.kind === 'late' ? -1 : (advised(info.here.limit) - Date.now()) / 60000;
    const stage = info.here.kind === 'late' ? 4 : RETURN_STAGES.filter((m) => minutes <= m).length;
    // Mesure de vitesse ou webcam en grand : le message serait caché, il attendra la fermeture.
    if (this.speed.open || $('viewer').open) return;
    if (stage > (this.warned ?? 0)) {
      this.toast(`${text.title}. ${text.detail ?? ''}`, 15000);
      navigator.vibrate?.([300, 150, 300]);
      if (this.pocket.open) this.pocket.alert();
    }
    // Redescendre d'un cran ne compte que si l'on a vraiment gagné du temps.
    if (stage > (this.warned ?? 0) || minutes > 60 || this.warned === 4) this.warned = stage;
  },

  get journal() {
    const day = today();
    if (this.log?.state.day !== day) {
      const kept = this.settings.get('journal');
      this.log = new Journal(kept?.day === day ? kept : emptyDay(day));
    }
    return this.log;
  },

  noteJournal(position) {
    if (!this.network) return;
    const { journal } = this;
    const before = journal.rides + journal.runs;
    journal.push(position, this.network);
    if (journal.rides + journal.runs !== before || Date.now() - (this.savedAt ?? 0) > 20000) this.saveJournal();
  },

  saveJournal() {
    if (!this.log?.state.last && !this.log?.state.from) return;
    this.savedAt = Date.now();
    this.settings.update({ journal: this.log.state });
  },

  kmAway({ lon, lat }) {
    return Math.min(...this.config.villages.map((v) => distanceMeters(lon, lat, v.lon, v.lat))) / 1000;
  },

  todayRuns() {
    const runs = this.settings.get('runs');
    return runs?.day === today() ? runs.list : [];
  },

  /** Les descentes du jour restent sur le téléphone, et ne sont envoyées à personne. */
  addRun(run) { this.settings.update({ runs: { day: today(), list: [...this.todayRuns(), run].slice(-40) } }); },

  endTrip() {
    this.trip = null;
    this.forgetMeet();
    this.from = null;
    this.picking = false;
    this.replan();
  },

  setStart(place) {
    this.from = place;
    this.picking = false;
    this.freeMeet();
    if (this.trip) { this.toMap(); this.replan({ fit: true }); }
    if (this.tab === 'aller') this.renderSheet();
  },

  startFromGps() {
    this.from = null;
    if (!this.origin()) this.locate({ quiet: true });
    this.setStart(null);
  },

  pickStartOnMap() {
    this.picking = true;
    this.toMap();
    this.toast('Touchez votre point de départ sur la carte.');
  },

  setLevel(level) {
    this.settings.update({ maxLevel: level });
    this.group.announce({ level });
    this.freeMeet();
    if (this.trip) this.replan({ fit: true });
    if (this.tab === 'aller') this.renderSheet();
  },

  /** Rouvre le choix du lieu, tant que l'autre n'en a pas été averti. */
  freeMeet() {
    const meet = this.trip?.meet;
    if (meet && !meet.told && !meet.agreed) meet.lift = null;
  },

  planAnyway() { this.trip.anyway = true; this.replan({ fit: true }); },
  toggleTrip() { this.trip.open = !this.trip.open; this.renderTrip(); },

  renderTrip() {
    const node = $('trip');
    this.tune();
    const started = Boolean(this.trip?.started);
    $('live-trip').hidden = !started;
    document.body.classList.toggle('is-running', started);
    const now = started && nowView(this);
    $('nowbar').hidden = !now;
    if (now) $('nowbar').replaceChildren(...now);
    // Lancé, il reste affiché quoi qu'on touche sur la carte.
    node.hidden = !this.trip || (Boolean(this.selected) && !this.trip.started);
    if (node.hidden) return;
    // Un doigt est posé sur un bouton : le remplacer maintenant ferait perdre l'appui.
    if (node.querySelector('button:active')) { clearTimeout(this.tripTimer); this.tripTimer = setTimeout(() => this.renderTrip(), 250); return; }
    const { scrollTop } = node;
    node.replaceChildren(...tripView(this).flat(3).filter(Boolean));
    node.scrollTop = scrollTop;
  },

  /** Suit le skieur, une fois le trajet lancé : étape en cours, sortie du tracé, arrivée. */
  followTrip(position) {
    const { trip } = this;
    if (!trip || !this.network) return;
    const { lon, lat } = position;
    const near = this.network.gap(lon, lat) <= FAR_M;
    const undone = !trip.plan || trip.plan.problem === 'far-start';
    if (!this.from && undone && (near || !trip.plan)) this.replan({ fit: !trip.started });
    if (!trip.started) return;
    if (!near) {
      if (trip.tracked) { trip.tracked = false; this.renderTrip(); }
      return;
    }

    if (!trip.tracked) {
      trip.tracked = true;
      // Le GPS prend le relais du départ choisi à la main.
      this.from = null;
      this.map.setPin('from', null);
      const { steps } = trip.plan ?? {};
      if (!steps?.length || progress(steps, lon, lat).gap > OFF_ROUTE_M) this.replan();
      else this.saveTrip();
      this.renderTrip();
      this.measure();
      this.map.setFollowing(true);
      this.map.goTo(lon, lat);
    }

    const steps = trip.plan?.steps;
    if (!steps) return;
    const end = steps.at(-1)?.line.at(-1);
    const { step, gap, left } = end ? progress(steps, lon, lat, trip.step) : { step: 0, gap: 0, left: 0 };
    // Un village, c'est un lieu et non un portillon : par quelque côté qu'on y entre, on y est.
    const inVillage = trip.to.village && distanceMeters(lon, lat, trip.to.lon, trip.to.lat) < IN_VILLAGE_M;
    if (!end || inVillage || (step >= steps.length - 1 && distanceMeters(lon, lat, end[0], end[1]) < ARRIVED_M)) {
      this.toast(trip.meet ? `Vous êtes au rendez-vous avec ${trip.meet.name}, au pied de ${trip.to.label}.` : `Vous êtes arrivé : ${trip.to.label}.`);
      this.endTrip();
      return;
    }
    // Parti de hors piste, on est loin du tracé dès le début : seul s'en éloigner compte.
    trip.apart = Math.min(trip.apart ?? gap, gap);
    trip.off = gap > Math.max(OFF_ROUTE_M, (position.accuracy ?? 0) * 2, trip.apart + 60) ? trip.off + 1 : 0;
    if (trip.off >= OFF_ROUTE_FIXES) {
      this.replan();
      this.toast(this.trip.plan?.steps ? 'Vous avez quitté le trajet : le voici recalculé.' : 'Vous avez quitté le trajet.');
      return;
    }
    if (trip.off) return; // peut-être une position fausse : on n'en tire rien
    trip.left = left;
    trip.seconds = timeLeft(steps, step, left);
    if (step !== trip.step) {
      trip.step = step;
      this.map.setStep(step);
      this.renderTrip();
    } else {
      // Les deux textes seulement : redessiner à chaque seconde ferait perdre un appui.
      const text = remaining(trip);
      if ($('trip-left')) $('trip-left').textContent = text.step;
      if ($('trip-time')) { $('trip-time').textContent = text.time; $('trip-at').textContent = text.at; }
    }
  },

  /** Une remontée ou une piste du trajet a fermé entre-temps. */
  checkTripStatus() {
    const { trip } = this;
    if (!trip?.plan || trip.anyway || !this.status.data) return;
    const spot = trip.meet?.lift && this.status.byId.get(trip.meet.lift)?.status;
    if (['CLOSED', 'STOPPED', 'DELAYED'].includes(spot) && domainMode(this.status.byId) === 'live') {
      this.toast(`${trip.to.label} n’est plus ouvert : nouveau lieu de rendez-vous.`);
      Object.assign(trip.meet, { lift: null, told: false, agreed: false });
      this.replan({ fit: true });
      return;
    }
    if (trip.plan.problem) { this.replan(); return; }
    const ahead = trip.plan.steps.slice(trip.step);
    const changed = ahead.find((s) => s.id && this.status.byId.get(s.id)?.status !== s.item.status);
    if (!changed) return;
    const shut = ['CLOSED', 'STOPPED', 'DELAYED'].includes(this.status.byId.get(changed.id)?.status);
    this.replan();
    if (shut) this.toast(`${shortName(changed.item)} n’est plus ouvert : trajet recalculé.`);
  },

  // ------------------------------------------------------------------ webcams

  openWebcam(cam, shot) {
    if (!shot) return;
    $('viewer-title').textContent = cam.name;
    $('viewer').showModal();
    this.viewer.open(shot.image, `Panorama ${cam.name}`);
    $('viewer-frame').focus();
    // Une entrée d'historique, pour que le bouton retour du téléphone ferme la webcam.
    history.pushState({ viewer: true }, '');
  },

  // ------------------------------------------------------------------ position

  /** `quiet` : on a besoin de la position, sans recentrer la carte dessus. */
  locate({ quiet = false } = {}) {
    if (this.geo.position && this.geo.status === 'active') {
      if (!quiet) this.centerOn(this.geo.position);
      this.geo.refresh();
      return;
    }
    this.centerOnFix = !quiet;
    this.settings.update({ locate: true });
    this.startGps();
  },

  /** Relance aussi un GPS refusé ou en panne : la personne vient peut-être de l'autoriser. */
  startGps() {
    if (['denied', 'error'].includes(this.geo.status)) this.geo.stop();
    this.geo.start();
  },

  centerOn({ lon, lat }) {
    const km = this.kmAway({ lon, lat });
    // De chez soi, centrer la carte n'afficherait que du vide.
    if (km > AWAY_KM) { this.toast(`Vous êtes à ${Math.round(km)} km de la station.`); return; }
    this.map.setFollowing(true);
    this.map.goTo(lon, lat);
  },

  onPosition(position) {
    this.noteJournal(position);
    this.checkReturn();
    if (this.awake) {
      this.speed.push(position);
      if (this.sharing) this.group.share(position, this.settings.get('memberName'));
      this.pocket.render();
      this.tune();
      if (this.awake) return; // la carte est cachée : inutile de la redessiner
    }
    this.map.setPosition(position);
    if (this.centerOnFix) {
      this.centerOnFix = false;
      this.centerOn(position);
    }
    this.followTrip(position);
    // La liste des remontées proches suit le skieur, sans se redessiner à chaque seconde.
    if (['aller', 'journee'].includes(this.tab) && Date.now() - (this.goAt ?? 0) > 10000) { this.goAt = Date.now(); this.renderSheet(); }
    if (this.sharing) this.group.share(position, this.settings.get('memberName'));
    this.renderLive();
    this.tune();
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
    this.renderLive();
    this.tune();
    this.renderSheet({ keepScroll: false });
  },

  setSharing(on) {
    this.settings.update({ sharingDay: on ? today() : null });
    this.group.sharing = on;
    if (on) {
      this.startGps();
      if (this.geo.position) this.group.share(this.geo.position, this.settings.get('memberName'));
    } else this.group.stopSharing();
    this.tune();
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
    setTimeout(() => this.select(this.memberPlace(m))); // après le changement d'onglet
  },

  onGroup() {
    if (this.map && this.network) this.followMeet();
    this.map?.setMembers(this.group.members, (m) => ageMinutes(m.t) > MEMBER_OLD_MIN);
    this.renderLive();
    if (this.tab === 'groupe') this.renderSheet();
  },

  /** Le point vert dit « le groupe vous voit », pas « vous avez coché la case ». */
  renderLive() {
    $('live').hidden = !(this.sharing && this.geo.position && this.group.connected);
    $('btn-pocket').hidden = !this.sharing;
  },

  rename(value) {
    const name = value.trim();
    if (!name || !this.settings.get('groupCode')) return;
    this.settings.update({ memberName: name });
    this.group.last = null; // la prochaine position part tout de suite, avec le nouveau nom
    if (this.sharing && this.geo.position) this.group.share(this.geo.position, name);
  },

  toast(message, ms = 5000) {
    const node = $('toast');
    node.textContent = message;
    node.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { node.hidden = true; }, ms);
  },
};

async function boot() {
  const json = async (url) => {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${url} : HTTP ${res.status}`);
    return res.json();
  };
  app.config = await json('config/app.json');
  const feedback = feedbackUrl(app.config.feedback, navigator.userAgent);
  if (feedback) { $('feedback').href = feedback; $('feedback').hidden = false; }
  app.status = new StatusSource(app.config.status);
  app.group = new Group(app.config.group, distanceMeters);
  app.group.announce({ level: app.settings.get('maxLevel') });

  app.weather = new Weather(app.config.weather);
  app.weather.addEventListener('change', () => { if (app.tab === 'journee') app.renderSheet(); });

  // Les listes et les webcams d'abord : elles doivent s'ouvrir même si la carte tarde.
  app.status.addEventListener('change', () => app.onStatus());
  window.addEventListener('hashchange', () => app.route());
  app.route();
  const firstStatus = app.status.start();

  $('age').addEventListener('click', () => { $('age').textContent = 'Actualisation…'; app.status.refresh(); });
  app.speed = new SpeedScreen(app);
  app.pocket = new Pocket(app);
  $('btn-pocket').addEventListener('click', () => app.pocket.start());
  $('btn-speed').addEventListener('click', () => app.speed.start());
  app.viewer = new PanViewer($('viewer-frame'));
  $('viewer-plus').addEventListener('click', () => app.viewer.zoom(1.6));
  $('viewer-minus').addEventListener('click', () => app.viewer.zoom(1 / 1.6));
  $('viewer-close').addEventListener('click', () => $('viewer').close());
  $('viewer').addEventListener('close', () => {
    app.viewer.close();
    if (history.state?.viewer) history.back();
  });
  window.addEventListener('popstate', () => { if (!history.state?.viewer) $('viewer').close(); });

  // Écran éteint : GPS coupé. Rallumé : une position tout de suite.
  document.addEventListener('visibilitychange', () => {
    app.tune();
    app.keepAwake();
    if (document.hidden) app.saveJournal();
    else if (app.tab === 'journee') app.weather.refresh();
    // Avant que le téléphone ne se taise, le groupe reçoit la position la plus fraîche.
    if (document.hidden && app.sharing && app.geo.position) {
      app.group.last = null;
      app.group.share(app.geo.position, app.settings.get('memberName'));
    }
  });
  app.group.addEventListener('change', () => app.onGroup());
  app.geo.addEventListener('position', ({ detail }) => { if (app.map) app.onPosition(detail); });
  app.geo.addEventListener('status', ({ detail }) => {
    app.renderLocate();
    // Refusée une fois, on ne la redemande pas à chaque ouverture : seulement sur un appui.
    if (detail.status === 'denied') app.settings.update({ locate: false });
    if (['denied', 'imprecise', 'unsupported', 'error'].includes(detail.status)) app.toast(detail.message);
    if (['groupe', 'aller', 'journee'].includes(app.tab)) app.renderSheet();
    if (app.trip && (!app.trip.plan || app.trip.started)) app.renderTrip();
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
    app.checkReturn();
    if (app.group.sharing && !app.sharing) app.setSharing(false);
    app.onGroup();
  }, 20000);

  app.spots = await json('data/places.json').catch(() => []); // sans eux, la carte marche quand même
  app.map = new SkiMap($('map'), {
    bounds: app.config.domain.bounds,
    basemap: app.settings.get('basemap'),
    domain: await json('data/domain.json'),
    villages: app.config.villages,
    spots: app.spots,
  });
  // Place prise par les panneaux, pour que rien d'utile ne se glisse dessous.
  const inset = { top: 60, bottom: 80, left: 0, tools: 250 };
  app.measure = () => {
    const panel = $('dock-panel').offsetHeight;
    const wide = window.innerWidth >= 900;
    const launch = document.querySelector('.launch');
    Object.assign(inset, {
      top: document.querySelector('.strip').offsetHeight,
      bottom: document.querySelector('.tabs').offsetHeight + (wide ? 0 : panel) + 12,
      tools: document.querySelector('.tabs').offsetHeight + document.querySelector('.dock').offsetHeight + 12,
      launch: { width: launch.offsetWidth + 10, top: document.querySelector('.tabs').offsetHeight + (wide ? 0 : panel) + launch.offsetHeight + 20 },
      left: wide && !$('sheet').hidden ? $('sheet').offsetWidth : 0,
    });
    app.map.layoutVillages();
  };
  app.map.inset = () => inset;
  const watcher = new ResizeObserver(app.measure);
  for (const node of [$('dock-panel'), $('sheet'), $('map'), document.querySelector('.launch')]) watcher.observe(node);
  app.measure();

  app.map.addEventListener('pick', ({ detail }) => app.pick(detail));
  app.map.addEventListener('village', ({ detail }) => {
    const place = app.villagePlace(detail);
    if (app.picking) app.setStart(place); else app.select(place);
  });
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
  // En route, « tout voir » veut dire tout le trajet.
  $('btn-domain').addEventListener('click', () => { if (app.trip?.plan?.steps?.length) app.map.frameRoute(); else app.map.showDomain(); });
  $('nowbar').addEventListener('click', () => app.toggleTrip());
  $('btn-locate').addEventListener('click', () => app.locate());

  app.tune();
  if (app.settings.get('locate') || app.sharing) app.geo.start();
  const network = Promise.all([json('data/network.json'), fetch('data/altitudes.bin').then((r) => (r.ok ? r.arrayBuffer() : null))]);
  await firstStatus;
  app.onStatus();
  app.onGroup();

  const [graph, heights] = await network;
  app.network = new Network(graph, heights && new Int16Array(heights));
  app.onGroup(); // une proposition a pu arriver avant le réseau
  const trip = app.settings.get('trip');
  if (trip?.day === today()) { app.from = trip.from; app.goTo(trip.to); if (trip.started) app.startTrip(); }
  if (['aller', 'journee'].includes(app.tab)) app.renderSheet();
  app.checkReturn();

  // Les trois panoramas d'avance (300 Ko), mais seulement sur un réseau qu'on sait bon.
  const { type, effectiveType, saveData } = navigator.connection ?? {};
  if (!saveData && (type === 'wifi' || (!type && effectiveType === '4g'))) {
    app.map.ready.then(() => (app.status.data?.webcams ?? []).forEach((w) => { new Image().src = w.image; }));
  }
}

console.info(`Ski7Laux ${VERSION}`);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
boot().catch((error) => {
  console.error(error);
  app.toast('L’application n’a pas pu démarrer. Vérifiez le réseau, puis rechargez.');
});
