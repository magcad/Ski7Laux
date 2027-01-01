// Rythme du GPS. node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gpsPace } from '../src/pace.js';
import { Geolocator } from '../src/geo.js';

// Absent de Node 18.
globalThis.CustomEvent ??= class extends Event { constructor(type, { detail } = {}) { super(type); this.detail = detail; } };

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
