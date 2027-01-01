// node --test test/ — guidage : l'altitude commande, les fermetures aussi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { closingTime, domainMode, Network, progress, REGROUP_S, timeLeft } from '../src/route.js';

const file = (path) => readFileSync(new URL(`../${path}`, import.meta.url));
const json = (path) => JSON.parse(file(path));
const heights = new Int16Array(new Uint8Array(file('data/altitudes.bin')).buffer);
const net = new Network(json('data/network.json'), heights);
const items = json('data/status.json').items;
const hours = [{ start: '09:00', end: '16:45' }];
/** Bulletin où tout est ouvert, sauf les identifiants donnés. */
const bulletin = (closed = []) => new Map(items.map((i) => [i.id, { ...i, hours, status: closed.includes(i.id) ? 'CLOSED' : 'OPEN' }]));
const at = (h, m = 0) => new Date(2027, 0, 15, h, m).getTime();
const village = Object.fromEntries(json('config/app.json').villages.map((v) => [v.name, { lifts: v.lifts }]));
const go = (from, to, options = {}) => net.plan({ from, to, byId: bulletin(), maxLevel: 'RED', now: at(11), ...options });
const id = (name) => items.find((i) => i.name === name).id;

test('altitudes : la grille colle au réseau', () => {
  assert.equal(heights.length, net.grid.cols * net.grid.rows);
  for (const [lift, top] of [['TSD Gypaète', 2372], ['TSDC Grand Cerf', 2113]]) {
    const end = net.lifts.get(id(lift)).line.at(-1);
    assert.ok(Math.abs(end[2] - top) < 15, lift);
    assert.ok(Math.abs(net.altitudeAt(end[0], end[1]) - end[2]) < 15, lift);
  }
  assert.equal(net.altitudeAt(5, 45), null);
});

test('on ne monte jamais sans remontée, et les remontées montent', () => {
  const points = net.nodes.filter((_, i) => i % 14 === 0).map(([lon, lat]) => ({ lon, lat }));
  let trips = 0;
  for (const from of points) {
    for (const to of points) {
      if (from === to) continue;
      const { steps, problem } = go(from, to, { maxLevel: 'BLACK' });
      assert.equal(problem, undefined);
      trips += 1;
      steps.forEach((s, i) => {
        if (s.kind === 'lift') assert.ok(s.to > s.from + 10, s.item.name);
        else assert.ok(s.to <= s.from + 6, `${s.item?.name ?? s.kind} remonte de ${s.from} à ${s.to} m`);
        // Pas de saut : chaque étape commence là où finit la précédente.
        const line = (step) => [...(step.approach ?? []), ...step.line, ...(step.tail ?? [])];
        if (i) {
          const [a, b] = [line(steps[i - 1]).at(-1), line(s)[0]];
          assert.ok(Math.hypot((a[0] - b[0]) * 78000, (a[1] - b[1]) * 111000) < 5);
        }
      });
    }
  }
  assert.ok(trips > 300);
});

test('les trois villages sont reliés deux à deux', () => {
  for (const a of Object.keys(village)) {
    for (const b of Object.keys(village)) {
      if (a !== b) assert.ok(go(village[a], village[b]).steps.some((s) => s.kind === 'lift'), `${a} → ${b}`);
    }
  }
});

test('la difficulté choisie est respectée, et le gain de temps signalé', () => {
  const blue = go(village.Prapoutel, village.Pipay, { maxLevel: 'BLUE' });
  assert.ok(blue.steps.every((s) => s.kind !== 'piste' || ['GREEN', 'BLUE'].includes(s.item.level)));
  assert.equal(blue.faster.level, 'RED');
  assert.ok(blue.faster.time < blue.time);
  const gypaete = { lifts: [id('TSD Gypaète')], top: true };
  const down = go(gypaete, village.Prapoutel, { maxLevel: 'BLUE' });
  assert.deepEqual([down.problem, down.needs], ['level', 'RED']); // du sommet, tout est rouge ou noir
});

test('une remontée fermée est contournée, ou nommée si on ne peut pas', () => {
  const usual = go(village.Prapoutel, village['Le Pleynet']);
  const chamois = id('TSD Chamois');
  assert.ok(usual.steps.some((s) => s.id === chamois));
  const other = go(village.Prapoutel, village['Le Pleynet'], { byId: bulletin([chamois]) });
  assert.ok(!other.problem && other.steps.every((s) => s.id !== chamois));
  const lifts = items.filter((i) => i.kind === 'lifts' && i.name !== 'TK Lac').map((i) => i.id);
  const stuck = go(village.Prapoutel, village['Le Pleynet'], { byId: bulletin(lifts) });
  assert.equal(stuck.problem, 'closed');
  assert.ok(stuck.blocked.length);
  assert.ok(go(village.Prapoutel, village['Le Pleynet'], { byId: bulletin(lifts), anyway: true }).steps.length);
});

test('pas de trajet qui arriverait après la fermeture', () => {
  assert.equal(go(village.Prapoutel, village['Le Pleynet'], { now: at(16, 40) }).problem, 'late');
  assert.equal(closingTime({ hours }, at(11)), at(16, 45));
  assert.equal(closingTime({}, at(11)), Infinity);
});

test('lieux trop loin, modes du domaine', () => {
  assert.equal(go({ lon: 5.72, lat: 45.19 }, village.Pipay).problem, 'far-start');
  assert.equal(go(village.Pipay, { lon: 5.95, lat: 45.3 }).problem, 'far-end');
  assert.equal(domainMode(bulletin()), 'live');
  assert.equal(domainMode(bulletin(items.map((i) => i.id))), 'theory');
});

test('remontées proches : celles qu’on rejoint sans remonter', () => {
  const near = (from) => net.nearestLifts({ from, byId: bulletin(), maxLevel: 'RED' }).map((l) => l.item.name);
  assert.deepEqual(near(village['Le Pleynet']).slice(0, 2).sort(), ['TSD Aigle', 'TSF Pincerie']);
  // Au pied, Eterlou est tout en haut : invisible tant qu'on n'est pas monté.
  assert.ok(!near(village.Prapoutel).includes('TSF Eterlou'));
});

test('suivi : le reste diminue jusqu’à zéro', () => {
  for (const [a, b] of [['Prapoutel', 'Le Pleynet'], ['Le Pleynet', 'Pipay'], ['Pipay', 'Prapoutel']]) {
    const { steps, time } = go(village[a], village[b]);
    // La somme des étapes fait bien la durée annoncée.
    assert.ok(Math.abs(steps.reduce((sum, s) => sum + s.time, 0) - time) < 1, `${a} → ${b}`);
    let step = 0;
    let before = Infinity;
    for (const s of steps) {
      for (const p of s.line) {
        const here = progress(steps, p[0], p[1], step);
        step = here.step;
        const rest = timeLeft(steps, step, here.left);
        assert.ok(rest <= before + 45, `${a} → ${b} : ${Math.round(before)} puis ${Math.round(rest)} s`);
        before = rest;
      }
    }
    assert.ok(before < 30);
  }
});

test('suivi : les étapes avancent, une sortie se voit', () => {
  const { steps } = go(village.Prapoutel, village['Le Pleynet']);
  let step = 0;
  for (const [i, s] of steps.entries()) {
    const p = s.line[Math.floor(s.line.length / 2)];
    const mid = s.line.length > 2 ? p : [(s.line[0][0] + s.line[1][0]) / 2, (s.line[0][1] + s.line[1][1]) / 2];
    ({ step } = progress(steps, mid[0], mid[1], step));
    assert.equal(step, i);
  }
  assert.ok(progress(steps, 6.0324, 45.2446, 0).gap > 300);
});

test('rendez-vous : la remontée qui réunit les deux au plus tôt', () => {
  const byId = bulletin();
  const top = (name) => { const [lon, lat] = net.lifts.get(id(name)).line.at(-1); return { lon, lat }; };
  const pairs = [['TSD Bouquetins', 'TSD Aigle'], ['TSD Gypaète', 'TSF Pincerie'], ['TSDC Grand Cerf', 'TSD Chamois']];
  for (const [a, b] of pairs) {
    const [me, them] = [top(a), top(b)];
    const { lift } = net.meet({ me, them, byId, maxLevel: 'RED', now: at(11) });
    const time = (from, to) => { const p = go(from, { lifts: [to] }); return p.problem ? Infinity : p.time; };
    const both = (to) => Math.max(time(me, to), time(them, to));
    assert.ok(Number.isFinite(both(lift)), `${a} / ${b}`);
    // Aucune autre remontée ne les réunirait nettement plus tôt.
    for (const other of net.lifts.keys()) assert.ok(both(other) > both(lift) - 300, `${a} / ${b} : ${byId.get(other).name}`);
    // Et le même lieu, quel que soit celui des deux qui demande.
    assert.equal(net.meet({ me: them, them: me, byId, maxLevel: 'RED', now: at(11) }).lift, lift);
  }
});

test('rendez-vous : quelqu’un en haut d’un secteur rouge peut en redescendre', () => {
  const [lon, lat] = net.lifts.get(id('TSD Gypaète')).line.at(-1);
  const foot = { lon: 5.9962, lat: 45.2563 };
  const byId = bulletin();
  const found = net.meet({ me: foot, them: { lon, lat }, byId, maxLevel: 'BLUE', now: at(11) });
  assert.ok(found.lift);
  assert.equal(found.theirLevel, 'RED');
  // Pour soi, en revanche, on demande avant de dépasser la limite choisie.
  assert.deepEqual(net.meet({ me: { lon, lat }, them: foot, byId, maxLevel: 'BLUE', now: at(11) }), { problem: 'level', needs: 'RED' });
});

test('rendez-vous : fermetures, niveaux de chacun, personne au loin', () => {
  const place = (name) => { const [lon, lat] = json('config/app.json').villages.filter((v) => v.name === name).map((v) => [v.lon, v.lat])[0]; return { lon, lat }; };
  const [me, them] = [place('Prapoutel'), place('Prapoutel')];
  const near = net.meet({ me, them, byId: bulletin(), maxLevel: 'BLUE', now: at(11) }).lift;
  const other = net.meet({ me, them, byId: bulletin([near]), maxLevel: 'BLUE', now: at(11) }).lift;
  assert.notEqual(other, near);
  assert.equal(net.meet({ me, them: { lon: 5.72, lat: 45.19 }, byId: bulletin(), maxLevel: 'RED' }).problem, 'far-them');
  const lifts = items.filter((i) => i.kind === 'lifts').map((i) => i.id);
  const shut = net.meet({ me, them: place('Le Pleynet'), byId: bulletin(lifts.slice(1)), maxLevel: 'RED', now: at(11) });
  assert.ok(shut.problem === 'apart' || shut.lift === lifts[0]);
});

test('durées : la vitesse du siège, cinq minutes pour se retrouver, puis la descente', () => {
  const pincerie = { lifts: [id('TSF Pincerie')] };
  const up = go(pincerie, { ...pincerie, top: true });
  assert.deepEqual(up.steps.map((s) => s.kind), ['lift']);
  assert.ok(Math.abs(up.time - 15 * 60) < 30, `Pincerie : ${Math.round(up.time)} s`);

  // La pause compte une fois par remontée, avant de repartir, et le total reste juste.
  const trip = go(village['Le Pleynet'], village.Pipay);
  const lifts = trip.steps.filter((s) => s.kind === 'lift').length;
  assert.ok(lifts > 0);
  assert.equal(trip.steps.reduce((sum, s) => sum + s.pause, 0), lifts * REGROUP_S);
  assert.ok(Math.abs(trip.steps.reduce((sum, s) => sum + s.time, 0) - trip.time) < 1);

  // Au pied de l'étape, tout reste à faire ; une fois reparti du sommet, la pause est passée.
  const after = trip.steps.findIndex((s) => s.pause);
  const rest = trip.steps.slice(after).reduce((sum, s) => sum + s.time, 0);
  const long = [trip.steps[after].approach, trip.steps[after].line, trip.steps[after].tail].filter(Boolean)
    .flatMap((l) => l.slice(1).map((p, i) => Math.hypot((p[0] - l[i][0]) * 111320 * Math.cos((45.257 * Math.PI) / 180), (p[1] - l[i][1]) * 111320)))
    .reduce((sum, d) => sum + d, 0);
  assert.ok(Math.abs(timeLeft(trip.steps, after, long) - rest) < 1);
  assert.ok(timeLeft(trip.steps, after, long - 60) < rest - REGROUP_S);
});
