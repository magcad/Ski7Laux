// Rythme du GPS et mesure de descente. node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gpsPace } from '../src/pace.js';
import { Descent, kmh } from '../src/descent.js';
import { Geolocator } from '../src/geo.js';
import { Network } from '../src/route.js';
import { readFileSync } from 'node:fs';

// Absent de Node 18.
globalThis.CustomEvent ??= class extends Event { constructor(type, { detail } = {}) { super(type); this.detail = detail; } };

const M_LAT = 111320;

/** GPS simulé : 2 s pour accrocher, puis une position par seconde. Compte ses secondes de marche. */
function fakeGps(where = (t) => [6, 45.25 + t * 0]) {
  const gps = { on: 0, watching: null, fixes: 0, t: 0 };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { geolocation: {
    watchPosition(ok) { gps.watching = { ok, age: 0 }; return 1; },
    clearWatch() { gps.watching = null; },
  } } });
  gps.second = () => {
    gps.t += 1;
    const w = gps.watching;
    if (!w) return;
    gps.on += 1;
    w.age += 1;
    if (w.age < 2) return;
    gps.fixes += 1;
    const [longitude, latitude] = where(gps.t);
    w.ok({ coords: { longitude, latitude, accuracy: 8, altitude: null, speed: null, heading: null }, timestamp: Date.now() });
  };
  return gps;
}

/** Horloge simulée, rendue à la fin du test. */
function fakeClock(t) {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, now: Date.now };
  let now = 1.8e12;
  let id = 0;
  const queue = new Map();
  globalThis.setTimeout = (fn, ms = 0) => { id += 1; queue.set(id, { fn, at: now + ms }); return id; };
  globalThis.clearTimeout = (key) => queue.delete(key);
  Date.now = () => now;
  t.after(() => { Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout }); Date.now = real.now; });
  return (ms) => {
    now += ms;
    for (const [key, { fn, at }] of [...queue].sort((a, b) => a[1].at - b[1].at)) if (at <= now && queue.delete(key)) fn();
  };
}

const run = (tick, gps, seconds) => { for (let i = 0; i < seconds; i += 1) { tick(1000); gps.second(); } };

test('GPS : dix minutes de carte, réveils espacés au lieu du continu', (t) => {
  const tick = fakeClock(t);
  const measure = (pace) => {
    const gps = fakeGps();
    const geo = new Geolocator();
    geo.setPace(pace);
    geo.start();
    run(tick, gps, 600);
    geo.stop();
    return gps;
  };
  const always = measure(0);
  assert.ok(always.on >= 598);
  const shares = Object.fromEntries([10, 15, 30].map((p) => [p, Math.round(measure(p).on / 6)]));
  t.diagnostic(`GPS allumé : continu 100 %, ${Object.entries(shares).map(([p, v]) => `toutes les ${p} s ${v} %`).join(', ')}`);
  assert.ok(shares[10] <= 25 && shares[15] <= 18 && shares[30] <= 10, JSON.stringify(shares));
});

test('GPS : pause, reprise immédiate, passage en continu', (t) => {
  const tick = fakeClock(t);
  const gps = fakeGps();
  const geo = new Geolocator();
  geo.setPace(15);
  geo.start();
  run(tick, gps, 10);
  geo.setPace(null);
  const { fixes, on } = gps;
  run(tick, gps, 120);
  assert.equal(gps.on, on, 'éteint pendant la pause');
  geo.setPace(15);
  run(tick, gps, 3);
  assert.ok(gps.fixes > fixes, 'une position dès la reprise');
  geo.setPace(0);
  const start = gps.on;
  run(tick, gps, 30);
  assert.ok(gps.on - start >= 29, 'continu');
  geo.stop();
  const end = gps.on;
  run(tick, gps, 60);
  assert.equal(gps.on, end, 'arrêté');
});

test('GPS : sans signal, on n’insiste pas en continu', (t) => {
  const tick = fakeClock(t);
  const gps = fakeGps();
  const geo = new Geolocator();
  geo.setPace(15);
  geo.start();
  for (let i = 0; i < 900; i += 1) { tick(1000); if (gps.watching) gps.on += 1; }
  assert.ok(gps.on < 480, `${gps.on} s sur 900`);
  assert.ok(gps.on > 60);
  geo.stop();
});

test('mode poche : une position envoyable toutes les 10 secondes', (t) => {
  const tick = fakeClock(t);
  const gps = fakeGps();
  const geo = new Geolocator();
  geo.setPace(gpsPace({ pocket: true, sharing: true }));
  const sent = [];
  // Même règle que Group.share : rien en deçà de 8 s.
  geo.addEventListener('position', () => { if (!sent.length || Date.now() - sent.at(-1) >= 8000) sent.push(Date.now()); });
  geo.start();
  run(tick, gps, 600);
  geo.stop();
  const gaps = sent.slice(1).map((s, i) => (s - sent[i]) / 1000);
  t.diagnostic(`mode poche : ${sent.length} positions en 10 min, écart ${Math.min(...gaps)} à ${Math.max(...gaps)} s, GPS allumé ${Math.round(gps.on / 6)} %`);
  assert.ok(Math.max(...gaps) <= 11 && Math.min(...gaps) >= 8);
});

test('rythme : selon ce qui sert', () => {
  const base = { mapVisible: true };
  const trip = { tracked: true, off: 0, lift: false, left: 900, speed: 8 };
  assert.equal(gpsPace({ ...base, hidden: true }), null);
  assert.equal(gpsPace({ ...base, hidden: true, measuring: true }), 0);
  assert.equal(gpsPace({ ...base, hidden: true, sharing: true }), 30);
  assert.equal(gpsPace({ ...base, pocket: true, sharing: true }), 9);
  assert.equal(gpsPace({ ...base, pocket: true, still: true }), 9);
  assert.equal(gpsPace(base), 15);
  assert.equal(gpsPace({ ...base, still: true }), 30);
  assert.equal(gpsPace({ mapVisible: false }), null);
  assert.equal(gpsPace({ mapVisible: false, sharing: true }), 30);
  assert.equal(gpsPace({ ...base, far: true }), 120);
  assert.equal(gpsPace({ ...base, trip }), 10);
  assert.equal(gpsPace({ ...base, trip: { ...trip, lift: true } }), 20);
  assert.equal(gpsPace({ ...base, trip: { ...trip, left: 100 } }), 0);
  assert.equal(gpsPace({ ...base, trip: { ...trip, off: 1 } }), 0);
});

/** Descente plein nord : `speeds` en m/s, une par seconde. */
function ski(descent, speeds, { measured = true, slope = 0.25, t = 0, y = 0, z = 2000 } = {}) {
  let state;
  for (const v of speeds) {
    t += 1; y += Math.abs(v); z -= v * slope;
    descent.z = z;
    state = descent.push({ lon: 6, lat: 45.25 + y / M_LAT, timestamp: t * 1000, measured: measured ? Math.abs(v) : null });
    if (state === 'done') break;
  }
  return { state, t, y, z };
}
const fill = (n, v) => Array(n).fill(v);
const make = () => { const d = new Descent(() => d.z ?? null); return d; };

test('vitesse : maximum, moyenne, dénivelé, et arrêt sur la remontée', () => {
  for (const measured of [true, false]) {
    const d = make();
    let s = ski(d, fill(20, 0), { measured });
    assert.equal(d.state, 'ready', 'immobile : rien ne part');
    s = ski(d, [...fill(60, 10), ...fill(20, 20), ...fill(30, 0), ...fill(40, 10)], { ...s, measured });
    assert.equal(d.state, 'running');
    // Télésiège : 5 m/s, on remonte.
    s = ski(d, fill(120, -5), { ...s, measured });
    assert.equal(d.state, 'done', 'la remontée termine la descente');
    const r = d.result();
    assert.ok(Math.abs(kmh(r.max) - 72) <= 1, `max ${kmh(r.max)}`);
    // 1 400 m en 120 s, arrêt de 30 s non compté : 42 km/h.
    assert.ok(Math.abs(kmh(r.average) - 42) <= 2, `moyenne ${kmh(r.average)}`);
    assert.ok(Math.abs(r.distance - 1400) < 60, `distance ${r.distance}`);
    assert.ok(Math.abs(r.drop - 350) < 15, `dénivelé ${r.drop}`);
    assert.ok(Math.abs(r.seconds - 150) < 6, `durée ${r.seconds}`);
  }
});

test('vitesse : une valeur aberrante ne fait pas un record', () => {
  const d = make();
  ski(d, [...fill(30, 10), 35, ...fill(30, 10), 300, ...fill(10, 10)]);
  assert.equal(kmh(d.run.max), 36);
});

test('vitesse : signal perdu signalé, longue pause terminée, faux départ ignoré', () => {
  const d = make();
  let s = ski(d, fill(30, 10));
  s = ski(d, fill(5, 10), { ...s, t: s.t + 25, y: s.y + 250 });
  assert.equal(d.result().lost, 26);
  assert.ok(Math.abs(kmh(d.average) - 36) <= 1);
  s = ski(d, fill(200, 0), s);
  assert.equal(d.state, 'done');
  const short = make();
  ski(short, fill(5, 3));
  short.finish();
  assert.equal(short.result(), null);
});

test('vitesse : sur les vraies pistes, GPS bruité, seule la remontée arrête la mesure', (t0) => {
  const file = (path) => readFileSync(new URL(`../data/${path}`, import.meta.url));
  const bin = file('altitudes.bin');
  const net = new Network(JSON.parse(file('network.json')), new Int16Array(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length)));
  const { items } = JSON.parse(file('status.json'));
  const byId = new Map(items.map((i) => [i.id, { ...i, status: 'OPEN' }]));
  const { villages } = JSON.parse(readFileSync(new URL('../config/app.json', import.meta.url)));
  let seed = 1;
  const noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 24; }; // ±12 m
  const M_LON = M_LAT * Math.cos(45.26 * Math.PI / 180);
  let runs = 0;
  const starts = [...villages, ...[...net.lifts.keys()].map((id) => ({ ...net.entrance(id), name: id }))];
  for (const from of starts) for (const to of villages) {
    if (from === to) continue;
    const { steps = [] } = net.plan({ from, to, byId, maxLevel: 'BLACK', now: new Date().setHours(11, 0, 0, 0) });
    // Descentes d'un seul tenant, chacune suivie de sa remontée.
    let descent = null;
    let t = 0;
    let true_ = 0;
    for (const step of steps) {
      const lift = step.kind === 'lift';
      if (step.kind === 'piste' && !descent) { descent = new Descent((lon, lat) => net.altitudeAt(lon, lat)); true_ = 0; }
      if (!descent) continue;
      const v = lift ? 5 : 12;
      let left = 0;
      let state;
      for (let i = 0; i < step.line.length - 1 && state !== 'done'; i += 1) {
        const [a, b] = [step.line[i], step.line[i + 1]];
        const d = Math.hypot((b[0] - a[0]) * M_LON, (b[1] - a[1]) * M_LAT);
        for (; left < d && state !== 'done'; left += v) {
          t += 1;
          if (!lift) true_ += v;
          state = descent.push({
            lon: a[0] + (b[0] - a[0]) * left / d + noise() / M_LON, lat: a[1] + (b[1] - a[1]) * left / d + noise() / M_LAT,
            timestamp: t * 1000, measured: v,
          });
        }
        left -= d;
      }
      if (!lift) { assert.equal(state === 'done', false, `${from.name} → ${to.name} : coupée sur ${step.id}`); continue; }
      assert.equal(state, 'done', `${from.name} → ${to.name} : la remontée ${step.id} n'arrête rien`);
      const r = descent.result();
      if (true_ > 200) {
        assert.ok(Math.abs(r.distance - true_) < Math.max(60, true_ * 0.15), `${from.name} → ${to.name} : ${Math.round(r.distance)} m pour ${true_}`);
        runs += 1;
      }
      descent = null;
    }
  }
  t0.diagnostic(`${runs} descentes mesurées`);
  assert.ok(runs >= 15, `${runs} descentes`);
});
