// Contenu des feuilles : remontées, pistes, webcams, groupe. Chaque fonction reçoit
// l'application et renvoie des nœuds ; aucune ne garde d'état.

import { h, icon } from './dom.js';
import { distanceMeters, formatDistance } from './geo.js';
import { formatCode, initials, memberColor } from './group.js';
import {
  ageMinutes, formatAge, groomingLabel, groupBySector, hoursLabel, isGroomed, LEVELS, levelOf, liftType,
  shortName, stateLabel, stateOf,
} from './status.js';

const WEBCAM_STALE_MIN = 90;

export const pill = (item) => h('span', { class: 'pill', 'data-tone': stateOf(item).tone }, stateLabel(item));

export function levelMark(item) {
  const { label, color } = levelOf(item);
  return h('i', { class: 'level', style: { '--c': color }, role: 'img', 'aria-label': label ? `Piste ${label.toLowerCase()}` : 'Sans difficulté' });
}

/** Sous-titre d'un élément : ce qui aide à décider, rien d'autre. */
export function detailText(item) {
  const parts = item.kind === 'lifts'
    ? [liftType(item), hoursLabel(item)]
    : [levelOf(item).label, groomingLabel(item), hoursLabel(item)];
  return parts.filter(Boolean).join(' · ');
}

function row(app, item) {
  const lift = item.kind === 'lifts';
  const drawn = app.map?.hasTrace(item.id);
  return h('li', {}, h(drawn ? 'button' : 'div', {
    class: 'row', type: drawn ? 'button' : null, onclick: drawn ? () => app.showOnMap(item.id) : null,
  },
  lift ? null : levelMark(item),
  h('span', { class: 'row__main' },
    h('b', {}, lift ? shortName(item) : item.name),
    h('small', { class: isGroomed(item) ? 'is-groomed' : null }, detailText(item)),
    item.message ? h('small', { class: 'row__msg' }, item.message) : null),
  pill(item)));
}

export const chip = (label, pressed, onclick, color) => h('button', {
  class: 'chip', type: 'button', 'aria-pressed': String(pressed), onclick, style: color ? { '--c': color } : {},
}, color ? h('i', { class: 'level', 'aria-hidden': 'true' }) : null, label);

export function listPanel(app, kind) {
  const { data } = app.status;
  if (!data) return [h('p', { class: 'empty' }, app.status.failed ? 'Bulletin inaccessible. Vérifiez le réseau.' : 'Chargement du bulletin…')];
  const filter = app.filters[kind];
  const set = (partial) => { Object.assign(filter, partial); app.renderSheet(); };
  const sectors = groupBySector(data, kind, filter);
  const groomed = data.items.filter((i) => i.kind === 'trails' && isGroomed(i)).length;
  const none = filter.groomed && !groomed ? 'Le bulletin n’annonce aucune piste damée pour l’instant.'
    : `Aucune ${kind === 'lifts' ? 'remontée' : 'piste'} ne correspond en ce moment.`;
  return [
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Filtres' },
      chip('Ouvertes', filter.openOnly, () => set({ openOnly: !filter.openOnly })),
      kind === 'trails' ? chip(`Damées${groomed ? ` (${groomed})` : ''}`, filter.groomed, () => set({ groomed: !filter.groomed })) : null,
      kind === 'trails' ? Object.entries(LEVELS).map(([key, l]) => chip(
        `${l.label}s`, filter.level === key, () => set({ level: filter.level === key ? null : key }), l.color,
      )) : null),
    sectors.length ? null : h('p', { class: 'empty' }, none),
    sectors.map((s) => h('section', { class: 'sector' },
      h('h2', {}, s.name, h('small', {}, `${s.open}/${s.total}`)),
      h('ul', { class: 'rows' }, s.items.map((item) => row(app, item))))),
    h('a', { class: 'more', href: app.config.domain.official_page, target: '_blank', rel: 'noopener' }, 'Bulletin officiel de la station', icon('out')),
  ];
}

export function webcamsPanel(app) {
  const shots = new Map((app.status.data?.webcams ?? []).map((w) => [w.id, w]));
  return app.config.webcams.map((cam) => {
    const shot = shots.get(cam.id);
    const age = ageMinutes(shot?.taken_at);
    const open = () => app.openWebcam(cam, shot);
    const missing = () => h('span', { class: 'cam__missing' }, 'Image indisponible pour l’instant');
    const image = shot ? h('img', {
      src: shot.image, alt: `Panorama ${cam.name}`, decoding: 'async',
      onload: ({ target }) => { const pan = target.parentElement; pan.scrollLeft = (pan.scrollWidth - pan.clientWidth) / 2; },
      onerror: ({ target }) => target.replaceWith(missing()),
    }) : missing();
    return h('article', { class: 'cam' },
      h('div', {
        class: 'cam__pan', ...(shot ? {
          tabindex: '0', role: 'button', 'aria-label': `Voir ${cam.name} en grand`,
          onclick: open, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } },
        } : {}),
      }, image),
      h('footer', { class: 'cam__foot' },
        h('span', { class: 'row__main' },
          h('b', {}, cam.name),
          h('small', { class: age > WEBCAM_STALE_MIN ? 'is-stale' : null }, `${cam.sector} · ${shot ? formatAge(age) : 'pas d’image'}`)),
        shot ? icon('expand') : null));
  });
}

export function groupPanel(app) {
  const { settings, group } = app;
  const code = settings.get('groupCode');
  const nameField = h('label', { class: 'field' }, 'Votre prénom',
    h('input', { id: 'member-name', maxlength: 24, autocomplete: 'given-name', value: settings.get('memberName'), onchange: (e) => app.rename(e.target.value) }));
  const invited = app.invite && app.invite !== code ? app.invite : null;

  if (!code || invited) {
    return [
      h('p', { class: 'lead' }, invited
        ? `Vous êtes invité dans le groupe ${formatCode(invited)}.${code ? ' Vous quitterez votre groupe actuel.' : ''}`
        : 'Créez un groupe, envoyez le lien : chacun voit les autres sur la carte. Personne en dehors du groupe ne voit rien.'),
      nameField,
      invited
        ? h('button', { class: 'btn btn--main', type: 'button', onclick: () => app.joinGroup(invited) }, 'Rejoindre le groupe')
        : [
          h('button', { class: 'btn btn--main', type: 'button', onclick: () => app.joinGroup(null) }, 'Créer un groupe'),
          h('form', { class: 'join', onsubmit: (e) => { e.preventDefault(); app.joinGroup(e.target.elements.code.value); } },
            h('label', { class: 'field' }, 'Ou entrez un code reçu',
              h('input', { name: 'code', placeholder: 'XXXX-XXXX-XXXX', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' })),
            h('button', { class: 'btn', type: 'submit' }, 'Rejoindre')),
        ],
    ];
  }

  const members = [...group.members.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const here = app.geo.position;
  return [
    h('label', { class: 'switch' },
      h('span', { class: 'row__main' }, h('b', {}, 'Partager ma position'), h('small', {}, app.sharingText())),
      h('input', { type: 'checkbox', role: 'switch', id: 'share', checked: app.sharing, onchange: (e) => app.setSharing(e.target.checked) })),
    h('p', { class: 'hint' }, 'Téléphone verrouillé, rien ne part plus : le groupe garde votre dernière position et son âge. Pour rester visible en skiant, passez en mode poche avant de le ranger. Le partage s’arrête chaque soir.'),
    app.sharing ? h('button', { class: 'btn btn--pocket', type: 'button', onclick: () => app.pocket.start() }, icon('pocket'), 'Mode poche : rester visible') : null,
    h('section', { class: 'sector' },
      h('h2', {}, 'Sur la carte', h('small', {}, group.connected ? String(members.length) : 'connexion…')),
      members.length
        ? h('ul', { class: 'rows' }, members.map((m) => h('li', {}, h('button', { class: 'row', type: 'button', onclick: () => app.showMember(m.id) },
          h('i', { class: 'avatar', style: { '--c': memberColor(m.id) }, 'aria-hidden': 'true' }, initials(m.name)),
          h('span', { class: 'row__main' }, h('b', {}, m.name), h('small', {}, app.memberText(m))),
          here ? h('span', { class: 'row__end' }, formatDistance(distanceMeters(here.lon, here.lat, m.lon, m.lat))) : null))))
        : h('p', { class: 'empty' }, 'Personne d’autre ne partage sa position pour l’instant.')),
    h('section', { class: 'sector' },
      h('h2', {}, 'Le groupe'),
      h('p', { class: 'code' }, formatCode(code)),
      h('button', { class: 'btn btn--main', type: 'button', onclick: () => app.shareInvite() }, 'Envoyer l’invitation'),
      nameField,
      h('button', { class: 'btn btn--quiet', type: 'button', onclick: () => app.leaveGroup() }, 'Quitter le groupe')),
  ];
}
