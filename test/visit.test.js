import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { summarize } from '../src/frequentation.js';
import { countVisit, visitFiles } from '../src/visit.js';

const now = new Date(2027, 0, 15, 10);
const settings = (values = {}) => { const all = { lastVisit: null, ...values }; return { all, get: (k) => all[k], update: (p) => Object.assign(all, p) }; };
const phone = { userAgent: 'Mozilla/5.0 (iPhone)' };
const host = 'magcad.github.io';

test('passage : une fois par jour, et rien si le navigateur refuse le suivi', () => {
  assert.deepEqual(visitFiles({ last: null, now }), ['jour-2027-01-15.txt', 'nouveaux-2027.txt']);
  assert.deepEqual(visitFiles({ last: '2027-01-14', now }), ['jour-2027-01-15.txt']);
  assert.deepEqual(visitFiles({ last: '2027-01-15', now }), []);
  assert.equal(visitFiles({ last: '2025-11-01', now }).length, 2, 'oublié après treize mois');
  assert.deepEqual(visitFiles({ last: null, refused: true, now }), []);
});

test('passage : la demande ne porte rien de personnel, et seul le vrai site compte', async () => {
  const asked = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, options) => { asked.push([url, options]); };
  try {
    for (const nav of [{ ...phone, webdriver: true }, { userAgent: 'Googlebot' }, { ...phone, doNotTrack: '1' }, { ...phone, globalPrivacyControl: true }]) await countVisit(settings(), { nav, host, now });
    await countVisit(settings(), { nav: phone, host: 'localhost', now });
    assert.equal(asked.length, 0);
    const s = settings();
    await countVisit(s, { nav: phone, host, now });
    await countVisit(s, { nav: phone, host, now });
    assert.equal(asked.length, 2);
    assert.notEqual(asked[0][0].split('?')[1], asked[1][0].split('?')[1], 'numéro neuf à chaque demande');
    for (const [url, o] of asked) {
      assert.match(url, /^https:\/\/github\.com\/magcad\/Ski7Laux\/releases\/download\/frequentation-2027\/[a-z]+-[\d-]+\.txt\?n=[a-z0-9]+$/);
      assert.equal(o.credentials, 'omit'); assert.equal(o.referrerPolicy, 'no-referrer'); assert.equal(o.body, undefined);
    }
    globalThis.fetch = async () => { throw new Error('hors réseau'); };
    const off = settings();
    await countVisit(off, { nav: phone, host, now });
    assert.equal(off.all.lastVisit, null, 'réessayé plus tard');
  } finally { globalThis.fetch = real; }
});

test('page : jours sans visite gardés, jours à venir ignorés, années additionnées', () => {
  const asset = (name, download_count) => ({ name, download_count });
  const { days, devices } = summarize([{ assets: [asset('jour-2027-01-12.txt', 0), asset('jour-2027-01-13.txt', 4), asset('jour-2027-01-15.txt', 9), asset('jour-2027-01-16.txt', 1), asset('nouveaux-2027.txt', 7)] }, {}, { assets: [asset('nouveaux-2028.txt', 3)] }], now);
  assert.deepEqual(days, [{ day: '2027-01-13', count: 4 }, { day: '2027-01-14', count: 0 }, { day: '2027-01-15', count: 9 }]);
  assert.equal(devices, 10);
  assert.deepEqual(summarize([{}], now), { days: [], devices: 0 });
});

test('page : trop peu de texte pour que le mode Lecteur de Safari masque les chiffres', async () => {
  const html = await readFile(new URL('../frequentation.html', import.meta.url), 'utf8');
  const text = html.replace(/<!--.*?-->/gs, '').match(/<main>(.*)<\/main>/s)[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.ok(text.length < 200, `${text.length} caractères`);
});
