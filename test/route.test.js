// node --test test/ — guidage : l'altitude commande, les fermetures aussi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { closingTime, domainMode, Network, progress } from '../src/route.js';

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
