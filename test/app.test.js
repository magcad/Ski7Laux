// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';

globalThis.crypto ??= webcrypto;
const root = new URL('../', import.meta.url);
const text = (path) => readFileSync(new URL(path, root), 'utf8');
const json = (path) => JSON.parse(text(path));

const mqtt = await import('../src/mqtt.js');
const group = await import('../src/group.js');
const status = await import('../src/status.js');
const { Settings, today } = await import('../src/settings.js');

test('mqtt : longueurs variables, aller-retour aux bornes', () => {
  for (const n of [0, 1, 127, 128, 16383, 16384, 2097151, 2097152]) {
    const bytes = mqtt.varint(n);
    assert.deepEqual(mqtt.readVarint(Uint8Array.from(bytes), 0), [n, bytes.length]);
  }
  assert.equal(mqtt.readVarint(Uint8Array.of(0x80), 0), null);
});

test('mqtt : publication relue, même reçue en morceaux', () => {
  const payload = Uint8Array.from({ length: 300 }, (_, i) => i % 256);
  const one = mqtt.publishPacket('s7l/é', payload, { retain: true, expiry: 10800 });
  assert.equal(one[0], 0x31);
  const both = Uint8Array.from([...one, ...one]);
  const first = mqtt.splitPackets(both.slice(0, one.length + 5));
  assert.equal(first.packets.length, 1);
  assert.equal(first.rest.length, 5);
  const { topic, payload: back } = mqtt.parsePublish(first.packets[0]);
  assert.equal(topic, 's7l/é');
  assert.deepEqual(back, payload);
  const second = mqtt.splitPackets(Uint8Array.from([...first.rest, ...both.slice(one.length + 5)]));
  assert.equal(second.packets.length, 1);
  assert.equal(second.rest.length, 0);
});

test('groupe : codes', () => {
  const code = group.newCode();
  assert.equal(group.parseCode(group.formatCode(code).toLowerCase()), code);
  assert.equal(group.parseCode('ABCD'), null);
  assert.equal(group.parseCode('OOOO-OOOO-OOOO'), null);
  assert.notEqual(group.newCode(), code);
});

test('groupe : seul le bon code, et le bon membre, déchiffre', async () => {
  const [a, same, other] = await Promise.all(['23456789ABCD', '23456789ABCD', '23456789ABCE'].map(group.deriveGroup));
  assert.equal(a.channel, same.channel);
  assert.notEqual(a.channel, other.channel);
  const sealed = await group.seal(a.key, 'moi', { name: 'Zoé', lat: 45.25 });
  assert.ok(!Buffer.from(sealed).toString('utf8').includes('Zoé'));
  assert.deepEqual(await group.unseal(same.key, 'moi', sealed), { name: 'Zoé', lat: 45.25 });
  await assert.rejects(group.unseal(other.key, 'moi', sealed));
  await assert.rejects(group.unseal(a.key, 'toi', sealed));
});

test('groupe : messages invalides écartés', () => {
  const ok = { name: '  Léa ', lat: 45, lon: 6, t: 5 };
  assert.equal(group.cleanMember('x', ok, 10).name, 'Léa');
  assert.equal(group.cleanMember('x', { ...ok, t: 99 }, 10).t, 10);
  for (const bad of [null, {}, { ...ok, lat: '45' }, { ...ok, lat: 95 }, { ...ok, name: 3 }, { ...ok, t: null }]) {
    assert.equal(group.cleanMember('x', bad, 10), null);
  }
  assert.equal(group.initials('Jean Paul'), 'JP');
  assert.equal(group.initials('léa'), 'LÉ');
});

test('réglages : persistance et partage limité au jour', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  new Settings(storage).update({ memberName: 'Léa' });
  assert.equal(new Settings(storage).get('memberName'), 'Léa');
  assert.equal(today(new Date(2026, 0, 5)), '2026-01-05');
});

test('états : compteurs, filtres, âges', () => {
  const data = json('data/status.json');
  for (const kind of ['lifts', 'trails']) {
    const all = status.groupBySector(data, kind).flatMap((s) => s.items);
    assert.ok(all.length >= status.summary(data, kind).total);
    assert.ok(all.every((i) => i.kind === kind && i.sector !== '202'));
  }
  const red = status.groupBySector(data, 'trails', { level: 'RED' }).flatMap((s) => s.items);
  assert.ok(red.length && red.every((i) => i.level === 'RED'));
  assert.equal(status.groupBySector(null, 'lifts').length, 0);
  assert.equal(status.summary(null, 'lifts'), null);
  assert.equal(status.stateOf({ status: 'NOUVEAU' }).tone, 'unknown');
  assert.equal(status.ageMinutes(60000, 180000), 2);
  assert.equal(status.ageMinutes('1970-01-01T00:01:00Z', 180000), 2);
  assert.equal(status.ageMinutes(undefined), Infinity);
  assert.equal(status.formatAge(0.5), "à l'instant");
  assert.equal(status.formatAge(61), 'il y a 1 h');
  assert.equal(status.formatAge(3000), 'il y a 2 jours');
  assert.equal(status.formatAge(Infinity), 'date inconnue');
});

test('domaine : chaque tracé correspond au bulletin, chaque remontée est tracée', () => {
  const items = new Map(json('data/status.json').items.map((i) => [i.id, i]));
  const { features } = json('data/domain.json');
  for (const { properties: p } of features) {
    if (p.id === null) continue;
    assert.equal(items.get(p.id)?.name, p.name);
    assert.equal(items.get(p.id).kind === 'lifts', p.kind === 'lift');
  }
  const drawn = new Set(features.map((f) => f.properties.id));
  for (const i of items.values()) if (i.kind === 'lifts') assert.ok(drawn.has(i.id), i.name);
});

test('version : la même dans version.js et sw.js, et tous les fichiers du cache existent', () => {
  const version = text('src/version.js').match(/VERSION = '([^']+)'/)[1];
  const sw = text('sw.js');
  assert.ok(sw.includes(`'ski7laux-${version}'`));
  const shell = sw.match(/SHELL = \[([\s\S]*?)\]/)[1].match(/'[^']+'/g).map((s) => s.slice(1, -1));
  for (const path of shell) assert.ok(existsSync(new URL(path, root)), path);
});

test('avis : pas de lien, pas de bouton ; sinon version et type d’appareil seulement', async () => {
  const { feedbackUrl } = await import('../src/feedback.js');
  assert.equal(feedbackUrl({ url: '' }), null);
  assert.equal(feedbackUrl(undefined), null);
  const agent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X)';
  const link = new URL(feedbackUrl({ url: 'https://exemple.test/f?a=1', context: 'app' }, agent));
  assert.equal(link.searchParams.get('a'), '1');
  assert.match(link.searchParams.get('app'), /^Ski7Laux [\d.-]+, iPhone$/);
});
