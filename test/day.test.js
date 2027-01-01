// node --test test/ — ma journée : heure du retour, météo, bilan, lieux pratiques.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { emptyDay, Journal } from '../src/journal.js';
import { Network } from '../src/route.js';
import { Settings } from '../src/settings.js';
import { groupBySector, isGroomed } from '../src/status.js';
import { advice, degrees, parseForecast, skiHours, skyOf } from '../src/weather.js';

const file = (path) => readFileSync(new URL(`../${path}`, import.meta.url));
const json = (path) => JSON.parse(file(path));
const net = new Network(json('data/network.json'), new Int16Array(new Uint8Array(file('data/altitudes.bin')).buffer));
const status = json('data/status.json');
const config = json('config/app.json');
const spots = json('data/places.json');
const hours = [{ start: '09:00', end: '16:30' }];
const bulletin = (change = () => ({})) => new Map(status.items.map((i) => [i.id, { ...i, hours, status: 'OPEN', ...change(i) }]));
const at = (h, m = 0) => new Date(2027, 0, 15, h, m).getTime();
const village = Object.fromEntries(config.villages.map((v) => [v.name, { lifts: v.lifts }]));
const id = (name) => status.items.find((i) => i.name === name).id;
const names = Object.keys(village);
const MIN = 60000;

test('retour : partir à l’heure limite suffit, dix minutes après non', () => {
  const byId = bulletin();
  for (const maxLevel of ['BLUE', 'RED']) {
    for (const a of names) {
      for (const b of names.filter((n) => n !== a)) {
        const ask = { from: village[a], to: village[b], byId, maxLevel };
        const r = net.lastDeparture({ ...ask, now: at(13) });
        assert.equal(r.kind, 'at', `${a} → ${b}`);
        assert.ok(r.limit > at(14) && r.limit < at(16, 31), new Date(r.limit).toString());
        // Avec la marge de l'application, le trajet affiché aboutit vraiment.
        assert.ok(net.plan({ ...ask, maxLevel: r.level ?? maxLevel, now: r.limit - 15 * MIN }).steps, `${a} → ${b}`);
        assert.notEqual(net.lastDeparture({ ...ask, now: r.limit + 10 * MIN }).limit, r.limit);
        assert.ok(net.plan({ ...ask, maxLevel: r.level ?? maxLevel, now: r.limit + 10 * MIN }).problem, `${a} → ${b}`);
      }
    }
  }
});

test('retour : sans remontée, trop tard, fermé, horaires inconnus, loin', () => {
  const top = { lifts: [id('TSDC Grand Cerf')], top: true };
  const ask = (from, change, now = at(13), maxLevel = 'BLACK') => net.lastDeparture({ from, to: village.Pipay, byId: bulletin(change), maxLevel, now }).kind;
  assert.equal(ask(top), 'free');
  assert.equal(ask(village.Prapoutel, undefined, at(17)), 'late');
  assert.equal(ask(village.Prapoutel, (i) => (i.kind === 'lifts' && i.id !== id('TK Marcassins') ? { status: 'CLOSED' } : {})), 'none');
  assert.equal(ask(village.Prapoutel, () => ({ hours: [] })), 'unknown');
  assert.equal(ask({ lon: 5.72, lat: 45.19 }), 'far');
  // Le matin, station pas encore ouverte : les horaires prévus comptent déjà.
  assert.equal(ask(village.Prapoutel, (i) => (i.kind === 'lifts' ? { status: 'FORECAST' } : { status: 'FORECAST' }), at(8)), 'at');
});

test('retour : une remontée qui ferme plus tôt avance l’heure', () => {
  const ask = (change) => net.lastDeparture({ from: village.Pipay, to: village['Le Pleynet'], byId: bulletin(change), maxLevel: 'RED', now: at(10) }).limit;
  assert.ok(ask((i) => (i.kind === 'lifts' ? { hours: [{ start: '09:00', end: '15:00' }] } : {})) <= at(15));
  assert.ok(ask() > at(15, 30));
});

const forecast = (over = {}) => {
  const start = at(0) / 1000;
  const time = Array.from({ length: 48 }, (_, i) => start + i * 3600);
  const fill = (v) => time.map((_, i) => (typeof v === 'function' ? v(i) : v));
  const base = { temperature_2m: -4, apparent_temperature: -9, snowfall: 0, precipitation: 0, wind_speed_10m: 10, wind_gusts_10m: 25, weather_code: 3, ...over };
  return { hourly: { time, ...Object.fromEntries(Object.entries(base).map(([k, v]) => [k, fill(v)])) } };
};
const points = config.weather.points;

test('météo : heures restantes, puis demain', () => {
  const [top] = parseForecast([forecast(), forecast()], points);
  assert.equal(top.name, 'Sommets');
  const left = (h, m) => { const s = skiHours(top.hours, at(h, m)); return [s.day, new Date(s.hours[0].t).getHours(), s.hours.length]; };
  assert.deepEqual(left(6), ['aujourd’hui', 8, 10]);
  assert.deepEqual(left(13, 40), ['aujourd’hui', 13, 5]);
  assert.deepEqual(left(17, 5), ['demain', 8, 10]);
  assert.throws(() => parseForecast([forecast()], points));
  assert.equal(degrees(-0.3), '0°');
  assert.equal(degrees(-8.4), '−8°');
  for (const code of [0, 2, 3, 45, 61, 75, 95, 1234]) assert.ok(skyOf(code).label);
});

test('météo : vent, froid, brouillard et neige sont signalés, le reste non', () => {
  const say = (top, low = {}) => advice(parseForecast([forecast(top), forecast(low)], points), at(9)).map(([, text]) => text).join(' | ');
  assert.equal(say({}), '');
  assert.match(say({ wind_gusts_10m: (i) => (i === 14 ? 82 : 30) }), /82 km\/h vers 14 h/);
  assert.match(say({ apparent_temperature: -21 }), /ressenti −21°/);
  assert.match(say({ weather_code: 45 }), /Brouillard/);
  assert.match(say({ snowfall: 0.5 }), /environ 5 cm en haut|environ 4 cm en haut/);
  assert.match(say({}, { weather_code: 61 }), /Pluie possible aux villages/);
});

/** Positions toutes les `every` secondes le long d'un trajet, avec l'erreur d'un GPS. */
function ski(journal, stops, { every = 10, noise = 6, start = at(10) } = {}) {
  let t = start;
  let seed = 7;
  const shake = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 2 * noise; };
  const taken = [];
  let drop = 0;
  for (let i = 1; i < stops.length; i += 1) {
    const { steps } = net.plan({ from: stops[i - 1], to: stops[i], byId: bulletin(), maxLevel: 'RED', now: at(11) });
    for (const s of steps) {
      if (s.kind === 'lift') taken.push(s.id); else drop += s.from - s.to;
      const line = s.line;
      const marks = [0];
      for (let k = 1; k < line.length; k += 1) marks.push(marks[k - 1] + Math.hypot((line[k][0] - line[k - 1][0]) * 78300, (line[k][1] - line[k - 1][1]) * 111320));
      const speed = s.kind === 'lift' ? 4 : 8;
      if (s.kind === 'lift') for (let w = 0; w < 240; w += every) { t += every * 1000; journal.push({ lon: line[0][0] + shake() / 78300, lat: line[0][1] + shake() / 111320, timestamp: t }, net); }
      for (let d = 0; d < marks.at(-1); d += speed * every) {
        const k = Math.max(1, marks.findIndex((m) => m > d));
        const u = (d - marks[k - 1]) / (marks[k] - marks[k - 1] || 1);
        t += every * 1000;
        journal.push({ lon: line[k - 1][0] + u * (line[k][0] - line[k - 1][0]) + shake() / 78300, lat: line[k - 1][1] + u * (line[k][1] - line[k - 1][1]) + shake() / 111320, timestamp: t }, net);
      }
    }
  }
  return { taken, drop };
}

test('bilan : remontées et dénivelé d’une vraie journée, positions espacées et bruitées', () => {
  const tour = [village.Prapoutel, village['Le Pleynet'], village.Pipay, village.Prapoutel, village.Pipay];
  for (const every of [2, 10, 20]) {
    const journal = new Journal(emptyDay('x'));
    const { taken, drop } = ski(journal, tour, { every });
    assert.deepEqual(journal.taken, taken, `toutes les ${every} s`);
    assert.ok(Math.abs(journal.drop - drop) < drop * 0.08, `${every} s : ${Math.round(journal.drop)} m au lieu de ${Math.round(drop)}`);
    assert.ok(journal.runs >= 4 && journal.runs <= taken.length, `${journal.runs} descentes`);
  }
});

test('bilan : reprend après une fermeture, ne compte ni l’attente, ni la route', () => {
  const journal = new Journal(emptyDay('x'));
  const { taken } = ski(journal, [village.Prapoutel, village.Pipay]);
  const again = new Journal(JSON.parse(JSON.stringify(journal.state)));
  assert.equal(again.rides, taken.length);
  const before = [again.drop, again.runs, again.rides];
  let t = again.state.last.t;
  const { lon, lat } = again.state.last;
  // Une demi-heure en terrasse, GPS à ±10 m.
  for (let i = 0; i < 180; i += 1) again.push({ lon: lon + ((i * 7) % 21 - 10) / 78300, lat: lat + ((i * 11) % 21 - 10) / 111320, timestamp: t += 10000 }, net);
  assert.ok(again.drop - before[0] < 12, `${again.drop - before[0]} m`);
  assert.deepEqual([again.runs, again.rides], before.slice(1));
  // Retour en vallée : la grille ou les pistes s'arrêtent, le compte aussi.
  const kept = again.drop;
  for (let i = 0; i < 60; i += 1) again.push({ lon: 5.96 - i * 0.001, lat: 45.27, timestamp: t += 10000 }, net);
  assert.ok(again.drop - kept < 1);
});

test('pistes damées : seulement celles du jour', () => {
  assert.deepEqual(['GROOMED', 'MORNING_GROOMED', 'H48_GROOMED', 'GROOMING_FORECAST', 'NOT_GROOMED', undefined].map((grooming) => isGroomed({ grooming })), [true, true, false, false, false, false]);
  const trail = status.items.find((i) => i.kind === 'trails' && i.level === 'BLUE');
  const data = { ...status, items: status.items.map((i) => ({ ...i, grooming: i.id === trail.id ? 'GROOMED' : 'NOT_GROOMED' })) };
  assert.deepEqual(groupBySector(data, 'trails', { groomed: true }).flatMap((s) => s.items.map((i) => i.id)), [trail.id]);
  assert.equal(groupBySector(data, 'trails', { groomed: true, level: 'RED' }).length, 0);
});

test('lieux pratiques : tous accessibles, et à pied quand ils sont à côté', () => {
  assert.ok(['food', 'wc', 'parking', 'rescue'].every((k) => spots.some((s) => s.kind === k)));
  assert.equal(new Set(spots.map((s) => s.id)).size, spots.length);
  const byId = bulletin();
  for (const s of spots) {
    const reached = names.some((n) => net.plan({ from: village[n], to: { lon: s.lon, lat: s.lat, near: true }, byId, maxLevel: 'RED', now: at(11) }).steps);
    assert.ok(reached, s.id);
  }
  const pipay = config.villages[1];
  const wc = spots.find((s) => s.kind === 'wc' && Math.abs(s.lon - pipay.lon) < 0.002);
  const from = { lon: pipay.lon, lat: pipay.lat };
  const plan = net.plan({ from, to: { ...wc, near: true }, byId, maxLevel: 'BLUE', now: at(11) });
  assert.deepEqual(plan.steps.map((s) => s.kind), ['walk']);
  assert.ok(plan.time < 300);
  assert.ok(net.times({ from, places: [wc], byId, maxLevel: 'BLUE', now: at(11) })[0] < 300);
});

test('réglages : les vitesses enregistrées par une ancienne version sont effacées du téléphone', () => {
  const store = { 'ski7laux.settings.v1': JSON.stringify({ memberName: 'Léa', runs: { day: '2027-01-01', list: [{ max: 20 }] } }) };
  const settings = new Settings({ getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } });
  assert.equal(settings.get('memberName'), 'Léa');
  assert.ok(!store['ski7laux.settings.v1'].includes('runs'));
});
