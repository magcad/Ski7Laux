// Page de fréquentation : lit les compteurs tenus par GitHub (voir visit.js) et les affiche.

import { h } from './dom.js';
import { today } from './settings.js';
import { releaseTag } from './visit.js';

const FIRST_YEAR = 2027;
const SHOWN = 30;

/** Releases GitHub → { days: [{ day, count }] du premier jour compté à aujourd'hui, devices }. */
export function summarize(releases, now = new Date()) {
  const counts = new Map();
  let devices = 0;
  for (const asset of releases.flatMap((r) => r.assets ?? [])) {
    const day = asset.name.match(/^jour-(\d{4}-\d\d-\d\d)\.txt$/)?.[1];
    if (day) counts.set(day, asset.download_count);
    else if (asset.name.startsWith('nouveaux-')) devices += asset.download_count;
  }
  const end = today(now);
  const first = [...counts].filter(([day, n]) => n && day <= end).map(([day]) => day).sort()[0];
  const days = [];
  if (first) {
    const at = new Date(`${first}T12:00`);
    for (let day = first; day <= end; at.setDate(at.getDate() + 1), day = today(at)) days.push({ day, count: counts.get(day) ?? 0 });
  }
  return { days, devices };
}

const number = (n) => n.toLocaleString('fr-FR');
const label = (day, options = { weekday: 'long', day: 'numeric', month: 'long' }) => new Date(`${day}T12:00`).toLocaleDateString('fr-FR', options).replace(/\b1 (?=[a-zé])/, '1ᵉʳ ');
const people = (n) => `${number(n)} appareil${n > 1 ? 's' : ''}`;
const tile = (value, text) => h('div', { class: 'tile' }, h('b', {}, value), h('small', {}, text));

/** Graduation ronde au-dessus du maximum. */
function ceiling(max) {
  const step = 10 ** Math.floor(Math.log10(Math.max(1, max)));
  return [1, 2, 5, 10].map((k) => k * step).find((v) => v >= max);
}

function chart(days, now) {
  const shown = days.slice(-SHOWN);
  const top = ceiling(Math.max(...shown.map((d) => d.count), 2));
  const tip = h('p', { class: 'tip' });
  const say = ({ day, count }) => tip.replaceChildren(h('b', {}, people(count)), ` · ${label(day)}${day === today(now) ? ' (en cours)' : ''}`);
  say(shown.at(-1));
  return h('section', {},
    h('h2', {}, shown.length < 2 ? 'Aujourd’hui' : `Les ${shown.length} derniers jours`),
    h('div', { class: 'plot' }, tip,
      h('div', { class: 'bars' },
        [top, top / 2].map((v) => h('div', { class: 'grid', style: { bottom: `${(v / top) * 100}%` } }, h('span', {}, number(v)))),
        shown.map((d) => h('button', {
          class: `bar${d.day === today(now) ? ' is-today' : ''}`, type: 'button', 'aria-label': `${label(d.day)} : ${people(d.count)}`,
          onpointerenter: () => say(d), onfocus: () => say(d), onclick: () => say(d),
        }, h('i', { style: { height: `${(d.count / top) * 100}%` } })))),
      shown.length > 1 ? h('div', { class: 'axis' }, [shown[0], shown.at(-1)].map((d) => h('span', {}, label(d.day, { day: 'numeric', month: 'short' })))) : null),
    h('details', {}, h('summary', {}, 'Voir tous les jours en tableau'),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Jour'), h('th', {}, 'Appareils'))),
        h('tbody', {}, [...days].reverse().map((d) => h('tr', {}, h('td', {}, label(d.day)), h('td', {}, number(d.count))))))));
}

export function view({ days, devices }, now = new Date()) {
  if (!days.length) return [h('p', { class: 'sub' }, 'Aucun passage compté pour l’instant. Les premiers chiffres arrivent avec un peu de retard.')];
  const full = days.filter((d) => d.day !== today(now)).slice(-7);
  const best = days.reduce((a, b) => (b.count > a.count ? b : a));
  return [
    h('div', { class: 'tiles' },
      tile(number(days.at(-1).count), 'aujourd’hui, en cours'),
      full.length ? tile(number(Math.round(full.reduce((sum, d) => sum + d.count, 0) / full.length)), full.length > 1 ? `par jour, sur les ${full.length} derniers jours complets` : 'hier') : null,
      tile(number(best.count), `meilleur jour, le ${label(best.day, { day: 'numeric', month: 'long' })}`),
      tile(number(devices), 'appareils différents en tout')),
    chart(days, now),
  ];
}

async function load() {
  const years = Array.from({ length: new Date().getFullYear() - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
  return Promise.all(years.map(async (year) => {
    const res = await fetch(`https://api.github.com/repos/magcad/Ski7Laux/releases/tags/${releaseTag(year)}`, { cache: 'no-cache' });
    if (res.status === 404) return {};
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }));
}

const box = globalThis.document?.getElementById('stats');
if (box) {
  load().then((releases) => box.replaceChildren(...view(summarize(releases))))
    .catch(() => box.replaceChildren(h('p', { class: 'sub' }, 'Chiffres inaccessibles pour le moment. Réessayez dans quelques minutes.')));
}
