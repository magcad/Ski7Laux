// Écrans du guidage : « Où aller ? » et le trajet en cours. Comme panels.js, ces fonctions
// reçoivent l'application et renvoient des nœuds, sans rien retenir.

import { h, icon } from './dom.js';
import { initials, memberColor } from './group.js';
import { chip, levelMark, pill } from './panels.js';
import { formatDistance } from './geo.js';
import { formatDuration, LEVEL_ORDER } from './route.js';
import { LEVELS, levelOf, liftType, shortName } from './status.js';

const meters = (n) => `${Math.round(n).toLocaleString('fr-FR')} m`;

/** Choix du départ, quand le GPS ne peut pas répondre. */
function startChoice(app) {
  return h('div', { class: 'chips' },
    h('button', { class: 'chip', type: 'button', onclick: () => app.startFromGps() }, icon('locate'), 'Ma position'),
    app.config.villages.map((v) => chip(v.name, app.from?.label === v.name, () => app.setStart(app.villagePlace(v)))),
    h('button', { class: 'chip', type: 'button', onclick: () => app.pickStartOnMap() }, 'Sur la carte'));
}

export function levelChoice(app) {
  const max = LEVEL_ORDER.indexOf(app.settings.get('maxLevel'));
  return h('div', { class: 'chips', role: 'group', 'aria-label': 'Pistes acceptées' },
    LEVEL_ORDER.map((key, i) => chip(LEVELS[key].label, i <= max, () => app.setLevel(key), LEVELS[key].color)));
}

const SPOT_KINDS = [['food', 'Manger'], ['wc', 'Toilettes'], ['parking', 'Parkings'], ['rescue', 'Secours']];

/** Lieux d'une sorte, les plus rapides à rejoindre d'abord : à vol d'oiseau, la montagne ment. */
function spotSection(app, origin) {
  const kind = app.spotKind;
  const places = app.spots.filter((s) => s.kind === kind);
  const times = kind && origin && app.network
    ? app.network.times({ from: origin, places, byId: app.status.byId, maxLevel: app.settings.get('maxLevel') }) : places.map(() => null);
  const list = places.map((s, i) => ({ s, time: times[i] })).sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity) || a.s.type.localeCompare(b.s.type));
  return h('section', { class: 'sector' },
    h('h2', {}, 'Lieux pratiques'),
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Sorte de lieu' }, SPOT_KINDS.map(([key, label]) => chip(label, kind === key, () => app.setSpotKind(kind === key ? null : key)))),
    kind === 'rescue' ? h('p', { class: 'notice notice--warn' }, 'En cas d’accident, appelez le 112.') : null,
    kind ? [
      h('ul', { class: 'rows' }, list.slice(0, kind === 'food' ? 20 : 6).map(({ s, time }) => h('li', {},
        h('button', { class: 'row', type: 'button', onclick: () => app.showSpot(s) },
          h('span', { class: 'row__main' }, h('b', {}, s.name ?? s.type), h('small', {}, app.spotText(s))),
          time === null ? null : h('span', { class: 'row__end' }, formatDuration(time)))))),
      h('p', { class: 'hint' }, 'D’après OpenStreetMap : la liste peut être incomplète, et les horaires ne sont pas connus.'),
    ] : null);
}

export function goPanel(app) {
  const origin = app.origin();
  const near = origin && app.network ? app.network.nearestLifts({ from: origin, byId: app.status.byId, maxLevel: app.settings.get('maxLevel') }) : [];
  const members = [...app.group.members.values()];
  return [
    h('p', { class: 'lead' }, 'Choisissez une arrivée ici, ou touchez directement un endroit de la carte.'),
    h('section', { class: 'sector' },
      h('h2', {}, 'Rejoindre un village'),
      h('div', { class: 'trio' }, app.config.villages.map((v) => h('button', { class: 'btn', type: 'button', onclick: () => app.goTo(app.villagePlace(v)) }, v.name)))),
    h('section', { class: 'sector' },
      h('h2', {}, 'Remontées proches', origin ? h('small', {}, `depuis ${origin.label}`) : null),
      near.length
        ? h('ul', { class: 'rows' }, near.map(({ item, time, altitude }) => h('li', {},
          h('button', { class: 'row', type: 'button', onclick: () => app.goTo(app.itemPlace(item)) },
            h('span', { class: 'row__main' },
              h('b', {}, shortName(item)),
              h('small', {}, `à ${formatDuration(time)} · départ à ${meters(altitude)}`)),
            pill(item)))))
        : h('p', { class: 'empty' }, !origin ? 'Où êtes-vous ?' : 'Aucune remontée accessible à ski d’ici avec les pistes choisies.'),
      origin && near.length ? h('p', { class: 'hint' }, 'Changer de départ') : null,
      startChoice(app)),
    spotSection(app, origin),
    members.length ? h('section', { class: 'sector' },
      h('h2', {}, 'Se retrouver avec'),
      h('ul', { class: 'rows' }, members.map((m) => h('li', {}, h('button', { class: 'row', type: 'button', onclick: () => app.meetWith(m.id) },
        h('i', { class: 'avatar', style: { '--c': memberColor(m.id) }, 'aria-hidden': 'true' }, initials(m.name)),
        h('span', { class: 'row__main' }, h('b', {}, m.name), h('small', {}, app.memberText(m)))))))) : null,
    h('section', { class: 'sector' },
      h('h2', {}, 'Pistes que vous acceptez'),
      levelChoice(app)),
  ];
}

const WALK = 'À pied ou en poussant';

/** Une étape, en deux lignes : quoi faire, puis jusqu'où. */
export function stepText(step) {
  const { kind, item, from, to, length } = step;
  if (kind === 'walk' || !item) return { title: WALK, detail: `${meters(length)}${to > from + 3 ? `, ${to - from} m à monter` : ''}` };
  if (kind === 'lift') return { title: `Montez avec ${shortName(item)}`, detail: `${liftType(item)} · ${meters(from)} → ${meters(to)}${step.join >= 60 ? ` · après ${formatDuration(step.join)} à pied` : ''}` };
  const flat = from - to < length * 0.01;
  return {
    title: `${flat ? 'Suivez' : 'Descendez'} ${item.name}`,
    detail: `${levelOf(item).label} · ${meters(length)}${flat ? ', presque plat' : ` · jusqu’à ${meters(to)}`}`,
  };
}

/** Chaque étape avec sa durée ; entre une remontée et la suite, le temps de se retrouver. */
function stepRow(step, i, current) {
  const row = stepLine(step, i, current);
  if (!step.pause || i < current) return [row];
  return [h('li', { class: 'step step--pause' }, icon('group'), h('span', { class: 'row__main' }, 'Se retrouver en haut'), h('span', { class: 'row__end' }, formatDuration(step.pause))), row];
}

function stepLine(step, i, current) {
  const { title, detail } = stepText(step);
  const mark = step.kind === 'lift' ? icon('lift') : step.kind === 'piste' ? levelMark(step.item) : icon('walk');
  return h('li', { class: `step${i < current ? ' is-done' : ''}`, 'aria-current': i === current ? 'step' : null },
    h('span', { class: 'step__n' }, String(i + 1)), h('span', { class: 'step__mark' }, mark),
    h('span', { class: 'row__main' }, h('b', {}, title), h('small', {}, detail)),
    h('span', { class: 'row__end' }, formatDuration(step.time - step.pause - step.join)));
}

/** Rendez-vous : combien de temps pour chacun, et l'envoi de la proposition. */
function meetView(app) {
  const { plan, meet } = app.trip;
  const eta = (color, name, p) => h('span', { class: 'eta' }, h('i', { style: { '--c': color } }), h('span', {}, name),
    h('b', {}, !p || p.problem ? '—' : p.steps.length ? formatDuration(p.time) : 'sur place'));
  return h('div', { class: 'trip__body' },
    h('div', { class: 'etas' }, eta('#ff6a00', 'Vous', plan), eta(memberColor(meet.id), meet.name, meet.plan)),
    meet.told ? h('p', { class: 'hint' }, app.sharing && app.geo.position ? `Rendez-vous transmis à ${meet.name}.` : 'Le rendez-vous partira dès que votre position sera connue.')
      : h('button', { class: 'btn', type: 'button', onclick: () => app.tellMeet() },
        app.sharing ? `Prévenir ${meet.name}` : `Partager ma position et prévenir ${meet.name}`));
}

function problemView(app, plan) {
  const level = plan.needs && LEVELS[plan.needs].label.toLowerCase();
  const anyway = h('button', { class: 'btn', type: 'button', onclick: () => app.planAnyway() }, 'Voir le trajet quand même');
  switch (plan.problem) {
    case 'far-start': return [h('p', {}, 'Vous êtes trop loin des pistes. D’où partirez-vous ?'), startChoice(app)];
    case 'far-end': return [h('p', {}, 'Aucune piste ne passe à moins de 300 m de cet endroit.')];
    case 'level': return [
      h('p', {}, `Impossible sans passer par une piste ${level}.`),
      h('button', { class: 'btn btn--main', type: 'button', onclick: () => app.setLevel(plan.needs) }, `Accepter les pistes ${level}s`)];
    case 'closed': return [h('p', {}, `Fermé en ce moment : ${plan.blocked.map(shortName).join(', ')}.`), anyway];
    case 'late': return [h('p', {}, 'Trop tard : une remontée du trajet aura fermé avant votre arrivée.'), anyway];
    case 'far-them': return [h('p', {}, `${app.trip.meet.name} est trop loin des pistes pour un rendez-vous.`)];
    case 'gone': return [h('p', {}, `${app.trip.meet.name} ne partage plus sa position.`)];
    case 'apart': return [h('p', {}, `Aucune remontée ouverte n’est accessible à la fois pour vous et pour ${app.trip.meet.name}.`)];
    default: return [h('p', {}, 'Aucune piste balisée n’y mène.')];
  }
}

const NOTES = {
  forecast: 'La station est fermée pour l’instant : trajet d’après les ouvertures prévues.',
  theory: 'Trajet indicatif : il ne tient pas compte des fermetures.',
};

/** Reste à parcourir : l'étape en mètres, tout le trajet en minutes et en heure d'arrivée. */
export function remaining({ left, seconds }) {
  if (left == null) return { step: '', time: '', at: '' };
  const at = new Date(Date.now() + seconds * 1000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  return { step: `Encore ${formatDistance(left)}`, time: formatDuration(seconds), at: `arrivée ${at}` };
}

/** Bandeau du haut, trajet lancé : quoi faire, sur combien, et ce qui vient après. */
export function nowView(app) {
  const { plan, step, meet } = app.trip;
  const now = plan?.steps?.[step];
  if (!now) return null;
  const next = plan.steps[step + 1];
  const after = next ? (next.item ? shortName(next.item) : 'à pied') : meet ? `rendez-vous avec ${meet.name}` : 'arrivée';
  return [
    h('span', { class: 'nowbar__mark' }, now.kind === 'lift' ? icon('lift') : now.kind === 'piste' ? levelMark(now.item) : icon('walk')),
    h('span', { class: 'row__main' },
      h('b', {}, stepText(now).title),
      h('small', {}, h('strong', { id: 'trip-left' }, app.tripWait() ? '' : remaining(app.trip).step), `puis ${after}`)),
  ];
}

/** Barre du bas, trajet lancé. Elle reste mince : en route, c'est la carte qu'on regarde. */
function runningView(app, goal) {
  const { to, plan, step, open, meet } = app.trip;
  const steps = plan?.steps ?? [];
  const wait = app.tripWait();
  const text = remaining(app.trip);
  return [
    open ? [
      h('header', { class: 'trip__head' }, h('span', { class: 'row__main' }, h('b', {}, goal), meet ? h('small', {}, `Au pied de ${to.label}`) : null)),
      wait ? h('p', { class: 'trip__wait' }, wait.detail) : null,
      h('ol', { class: 'steps' }, steps.flatMap((s, i) => stepRow(s, i, step))),
      meet?.plan?.steps?.length ? [
        h('h3', { class: 'trip__title' }, `Trajet de ${meet.name}`),
        h('ol', { class: 'steps' }, meet.plan.steps.flatMap((s, i) => stepRow(s, i, -1)))] : null,
    ] : null,
    plan?.problem ? h('div', { class: 'trip__body' }, problemView(app, plan)) : null,
    h('footer', { class: 'trip__foot trip__foot--thin' },
      h('span', { class: `row__main trip__eta${wait ? ' is-waiting' : ''}` },
        h('b', { id: 'trip-time' }, wait ? wait.title : text.time), h('small', { id: 'trip-at' }, wait ? wait.short : text.at)),
      steps.length ? h('button', { class: 'btn', type: 'button', 'aria-expanded': String(open), onclick: () => app.toggleTrip() }, open ? 'Réduire' : 'Étapes') : null,
      h('button', { class: 'btn btn--stop', type: 'button', 'aria-label': 'Arrêter le trajet', onclick: () => app.endTrip() }, icon('stop'), 'Arrêter')),
  ];
}

export function tripView(app) {
  const { to, plan, step, open, meet } = app.trip;
  const origin = app.origin();
  const head = (title, detail) => h('header', { class: 'trip__head' },
    h('span', { class: 'row__main' }, h('b', {}, title), h('small', {}, detail)),
    h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Annuler ce trajet', onclick: () => app.endTrip() }, icon('close')));

  const goal = meet ? `Rendez-vous avec ${meet.name}` : `Vers ${to.label}`;
  if (app.trip.started) return runningView(app, goal);
  if (!plan) {
    return [head(goal, app.locating ? 'Recherche de votre position…' : 'D’où partez-vous ?'), h('div', { class: 'trip__body' }, startChoice(app))];
  }
  if (plan.problem) return [head(goal, meet?.lift ? `Au pied de ${to.label}` : origin ? `Depuis ${origin.label}` : ''), h('div', { class: 'trip__body' }, problemView(app, plan))];
  if (!plan.steps.length && !meet) return [head(goal, 'Vous y êtes déjà.')];

  const lifts = plan.steps.filter((s) => s.kind === 'lift').length;
  const count = `${lifts} remontée${lifts > 1 ? 's' : ''}`;
  const rows = (open ? plan.steps : plan.steps.slice(0, 2)).flatMap((s, i) => stepRow(s, i, step));
  const advice = [
    NOTES[plan.mode] ? h('p', { class: 'hint' }, NOTES[plan.mode]) : null,
    plan.faster ? h('button', { class: 'btn', type: 'button', onclick: () => app.setLevel(plan.faster.level) },
      `${formatDuration(plan.faster.time)} avec une piste ${LEVELS[plan.faster.level].label.toLowerCase()}`) : null,
  ].filter(Boolean);
  return [
    meet ? head(goal, `Au pied de ${to.label}`)
      : head(`${goal} · ${formatDuration(plan.time)}`, `Depuis ${origin?.label ?? 'le départ'} · ${lifts ? count : 'sans remontée'}`),
    meet ? meetView(app) : null,
    h('ol', { class: 'steps' }, rows),
    open && meet?.plan?.steps?.length ? [
      h('h3', { class: 'trip__title' }, `Trajet de ${meet.name}`),
      h('ol', { class: 'steps' }, meet.plan.steps.flatMap((s, i) => stepRow(s, i, -1))),
    ] : null,
    advice?.length ? h('div', { class: 'trip__body' }, advice) : null,
    open ? h('div', { class: 'trip__body' },
      h('p', { class: 'hint' }, 'Pistes acceptées'), levelChoice(app),
      h('p', { class: 'hint' }, 'Départ'), startChoice(app)) : null,
    h('footer', { class: 'trip__foot' },
      h('button', { class: 'btn', type: 'button', 'aria-expanded': String(open), onclick: () => app.toggleTrip() },
        open ? 'Réduire' : plan.steps.length > 2 ? `Les ${plan.steps.length} étapes` : 'Options'),
      plan.steps.length ? h('button', { class: 'btn btn--main btn--start', type: 'button', onclick: () => app.startTrip() }, icon('go'), 'Go') : null),
  ];
}
