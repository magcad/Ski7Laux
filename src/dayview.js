// Écran « Ma journée » : l'heure pour rentrer, la météo, le bilan. Comme panels.js, ces
// fonctions reçoivent l'application et renvoient des nœuds, sans rien retenir.

import { h, icon } from './dom.js';
import { kmh } from './descent.js';
import { chip } from './panels.js';
import { runsList } from './speed.js';
import { ageMinutes, formatAge, LEVELS, shortName } from './status.js';
import { advice, degrees, skiHours, skyOf } from './weather.js';

const MARGIN_MS = 15 * 60000;  // une file, une chute, une remontée qui ralentit
const ROUND_MS = 5 * 60000;

export const formatClock = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: 'numeric', minute: '2-digit' }).replace(':', '\u00a0h\u00a0');
/** L'heure conseillée : la limite, moins la marge, arrondie vers le bas. */
export const advised = (limit) => Math.floor((limit - MARGIN_MS) / ROUND_MS) * ROUND_MS;

/** « à Pipay », mais « au Pleynet ». */
export const toVillage = (name) => (name.startsWith('Le ') ? `au ${name.slice(3)}` : `à ${name}`);

const byLevel = (result) => (result.level ? ` par une piste ${LEVELS[result.level].label.toLowerCase()}` : '');

/** Ce qu'il faut dire du retour : { title, detail, tone } ; tone : ok, warn ou late. */
export function returnText(info, now = Date.now()) {
  const { home, here, over } = info;
  if (over) return { title: 'Remontées fermées pour aujourd’hui', detail: here?.kind === 'free' ? `D’ici, ${home.name} se rejoint sans remontée.` : null, tone: 'ok' };
  if (!here || here.kind === 'far') return { title: null, detail: null, tone: 'ok' };
  switch (here.kind) {
    case 'there': return { title: `Vous êtes ${toVillage(home.name)}`, detail: null, tone: 'ok' };
    case 'free': return { title: `${home.name} : pas de remontée à prendre`, detail: `D’ici, vous y descendez à ski${byLevel(here)} tant que les pistes sont ouvertes.`, tone: 'ok' };
    case 'at': {
      const time = advised(here.limit);
      const last = `dernière limite ${formatClock(here.limit)}, sans aucune marge`;
      if (time <= now) return { title: 'Rentrez maintenant', detail: `Vers ${home.name}${byLevel(here)} : ${last}.`, tone: 'late' };
      return { title: `Partez avant ${formatClock(time)}`, detail: `D’ici vers ${home.name}${byLevel(here)} ; ${last}.`, tone: time - now < 45 * 60000 ? 'warn' : 'ok' };
    }
    case 'late': return {
      title: `Trop tard pour rejoindre ${home.name} à ski`,
      detail: info.downhill.length ? `D’ici, vous pouvez encore descendre ${info.downhill.map(toVillage).join(' ou ')}, puis rentrer par la route.` : 'Une remontée aura fermé avant votre arrivée.',
      tone: 'late',
    };
    case 'none': return { title: `Pas de chemin ouvert vers ${home.name}`, detail: 'Des remontées ou des pistes sont fermées sur tout le parcours.', tone: 'warn' };
    default: return { title: 'Heure du retour inconnue', detail: 'Le bulletin ne donne pas d’horaires pour l’instant.', tone: 'ok' };
  }
}

const otherText = (r) => (r.kind === 'at' ? `avant ${formatClock(advised(r.limit))}`
  : { free: 'sans remontée', late: 'trop tard', none: 'fermé' }[r.kind] ?? 'inconnu');

function returnSection(app) {
  const info = app.returnInfo();
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Village du retour' }, app.config.villages.map((v) => chip(
    v.name, info?.home.name === v.name, () => app.setHome(info?.home.name === v.name ? null : v.name))));
  if (!info) {
    return h('section', { class: 'sector' }, h('h2', {}, 'Rentrer à temps'),
      h('p', { class: 'hint' }, 'Où devez-vous rentrer ce soir ? L’application calcule l’heure à laquelle repartir et vous prévient.'), chips);
  }
  const text = returnText(info);
  const live = !info.over && info.others.length;
  // Trop tard pour rentrer : autant proposer le village qu'on peut encore atteindre.
  const goal = !live ? null : ['at', 'free'].includes(info.here?.kind) ? info.home.name : info.downhill[0];
  return h('section', { class: 'sector' }, h('h2', {}, 'Rentrer à temps'), chips,
    text.title ? h('div', { class: 'back', 'data-tone': text.tone }, h('b', {}, text.title), text.detail ? h('p', {}, text.detail) : null) : null,
    live ? h('ul', { class: 'rows' }, info.others.map(({ name, result }) => h('li', { class: 'row' },
      h('span', { class: 'row__main' }, h('b', {}, `Depuis ${name}`), result.level ? h('small', {}, byLevel(result).trim()) : null),
      h('span', { class: 'row__end' }, otherText(result))))) : null,
    live ? h('p', { class: 'hint' }, [
      'Avec 15 minutes de marge, d’après les horaires du bulletin et les pistes que vous acceptez.',
      info.planned ? 'La station n’a pas encore ouvert : ce sont les horaires prévus.' : null,
      app.status.stale ? 'Attention, le bulletin n’a pas été relevé récemment.' : null,
      'L’alerte s’affiche si l’application est ouverte ou en mode poche.'].filter(Boolean).join(' ')) : null,
    goal ? h('button', { class: 'btn btn--main btn--go', type: 'button', onclick: () => app.goHome(goal) }, icon('go'),
      `${goal === info.home.name ? 'Rentrer' : 'Descendre'} ${toVillage(goal)}`) : null);
}

function weatherSection(app) {
  const { weather } = app;
  const data = weather.usable;
  const title = (small) => h('h2', {}, 'Météo', small ? h('small', {}, small) : null);
  if (!data) return h('section', { class: 'sector' }, title(), h('p', { class: 'empty' }, weather.failed ? 'Météo inaccessible. Vérifiez le réseau.' : 'Chargement de la météo…'));
  const first = skiHours(data.points[0].hours);
  if (!first.hours.length) return h('section', { class: 'sector' }, title(), h('p', { class: 'empty' }, 'Prévisions trop anciennes.'));
  return h('section', { class: 'sector' }, title(first.day),
    advice(data.points).map(([serious, text]) => h('p', { class: `notice${serious ? ' notice--warn' : ''}` }, text)),
    data.points.map((p) => h('div', { class: 'sky' },
      h('h3', {}, p.name, h('small', {}, `${p.altitude.toLocaleString('fr-FR')} m`)),
      h('ol', { class: 'sky__hours', tabindex: '0', 'aria-label': `${p.name}, heure par heure` }, skiHours(p.hours).hours.map((x) => {
        const sky = skyOf(x.code);
        const drawing = icon(sky.icon);
        return h('li', {},
          h('small', {}, `${new Date(x.t).getHours()} h`), h('span', { class: 'sky__icon', 'data-sky': sky.icon, role: 'img', 'aria-label': sky.label }, drawing),
          h('b', {}, degrees(x.temp)), h('small', {}, `ress. ${degrees(x.feels)}`),
          h('small', { class: x.gust >= 60 ? 'is-stale' : null }, `${Math.round(x.gust)} km/h`),
          h('small', { class: 'sky__snow' }, x.snow >= 0.1 ? `${x.snow.toFixed(1).replace('.', ',')} cm` : ' '));
      })))),
    h('p', { class: 'hint' }, 'Vent : rafales prévues. Prévisions ', h('a', { href: 'https://open-meteo.com/', target: '_blank', rel: 'noopener noreferrer' }, 'Open-Meteo'), `, ${formatAge(ageMinutes(data.at))}.`));
}

function journalSection(app) {
  const { journal } = app;
  const runs = app.todayRuns();
  const figure = (value, label) => h('div', { class: 'fig' }, h('b', {}, value), h('small', {}, label));
  const waiting = !app.geo.wanted;
  const started = journal.state.from !== null;
  const fastest = runs.length ? Math.max(...runs.map((r) => r.max)) : null;
  return h('section', { class: 'sector' },
    h('h2', {}, 'Mon bilan du jour', started ? h('small', {}, `${formatClock(journal.state.from)} – ${formatClock(journal.state.to)}`) : null),
    started ? [
      h('div', { class: 'figs' },
        figure(`${Math.round(journal.drop).toLocaleString('fr-FR')} m`, 'descendus'),
        figure(String(journal.runs), journal.runs > 1 ? 'descentes' : 'descente'),
        figure(String(journal.rides), journal.rides > 1 ? 'remontées' : 'remontée')),
      h('div', { class: 'figs figs--pair' },
        figure(`${Math.round(journal.state.top).toLocaleString('fr-FR')} m`, 'point le plus haut'),
        fastest === null ? null : figure(`${kmh(fastest)} km/h`, 'vitesse max mesurée')),
      journal.rides ? h('p', {}, journal.favourites.map(([id, n]) => {
        const item = app.status.byId.get(id);
        return `${item ? shortName(item) : 'Remontée'}${n > 1 ? ` × ${n}` : ''}`;
      }).join(', ')) : null,
    ] : h('p', { class: 'empty' }, waiting ? 'Autorisez la position pour compter vos descentes.' : 'Le compte commence dès que vous êtes sur les pistes.'),
    waiting ? h('button', { class: 'btn', type: 'button', onclick: () => app.locate({ quiet: true }) }, 'Activer ma position') : null,
    h('p', { class: 'hint' }, 'Compté quand la carte est affichée ou en mode poche. Téléphone verrouillé, rien n’est compté : votre vraie journée peut donc être plus grande. Ces chiffres restent sur votre téléphone et s’effacent le lendemain.'),
    runsList(runs));
}

export const dayPanel = (app) => [returnSection(app), weatherSection(app), journalSection(app)];
