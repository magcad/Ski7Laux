// Le groupe de bout en bout, contre un relais MQTT factice qui conserve les messages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

globalThis.crypto ??= webcrypto;
globalThis.document = new EventTarget();
globalThis.CustomEvent ??= class extends Event {
  constructor(type, { detail } = {}) { super(type); this.detail = detail; }
};
const realInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => { const t = realInterval(...args); t.unref(); return t; };

const { parsePublish, splitPackets } = await import('../src/mqtt.js');
const { Group, newCode } = await import('../src/group.js');

const retained = new Map(); // « relais sujet » → paquet
const sockets = new Set();
const down = new Set();

globalThis.WebSocket = class {
  static OPEN = 1;
  static CLOSED = 3;
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    setTimeout(() => {
      if (down.has(url)) { this.close(); return; }
      this.readyState = 1; sockets.add(this); this.onopen();
    });
  }
  emit(bytes) { setTimeout(() => this.readyState === 1 && this.onmessage({ data: Uint8Array.from(bytes).buffer })); }
  send(bytes) {
    for (const p of splitPackets(bytes).packets) {
      if (p.type === 1) this.emit([0x20, 3, 0, 0, 0]);
      if (p.type === 8) {
        this.subscribed = true;
        for (const [key, packet] of retained) if (key.startsWith(this.url)) this.emit(packet);
      }
      if (p.type === 3) {
        const { topic, payload } = parsePublish(p);
        if (payload.length) retained.set(`${this.url} ${topic}`, bytes);
        else retained.delete(`${this.url} ${topic}`);
        for (const s of sockets) if (s.url === this.url && s.subscribed) s.emit(bytes);
      }
    }
  }
  close() { this.readyState = 3; sockets.delete(this); setTimeout(() => this.onclose?.()); }
};

const config = { brokers: ['wss://a', 'wss://b'], expiry_s: 10800 };
const flat = (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1) * 1e5;
const settle = () => new Promise((r) => { setTimeout(r, 120); });
const at = (lon, t = Date.now()) => ({ lon, lat: 45.25, altitude: 2100, accuracy: 5, timestamp: t });
const make = async (code, id, sharing) => {
  const g = new Group(config, flat);
  g.sharing = sharing;
  await g.join(code, id);
  await settle();
  return g;
};

test('partager, arriver en retard, rouvrir, couper', async () => {
  const code = newCode();
  const lea = await make(code, 'lea', true);
  await lea.share(at(6.01), 'Léa');
  await settle();

  const tom = await make(code, 'tom', false);
  assert.equal(tom.members.get('lea')?.name, 'Léa', 'l’arrivant tardif voit la dernière position');
  await tom.share(at(6.02), 'Tom');
  await settle();
  assert.equal(lea.members.size, 0, 'qui ne partage pas n’est pas vu');

  const stranger = await make(newCode(), 'x', false);
  assert.equal(stranger.members.size, 0);

  // Réouverture de l'application : le partage reprend, la position n'est pas effacée.
  lea.links.forEach((l) => l.close());
  const again = await make(code, 'lea', true);
  assert.equal(again.sharing, true);
  assert.equal(tom.members.size, 1);
  await again.share(at(6.05), 'Léa');
  await settle();
  assert.equal(tom.members.get('lea').lon, 6.05);

  again.stopSharing();
  await settle();
  assert.equal(tom.members.size, 0);
  assert.equal(retained.size, 0, 'rien ne reste sur les relais');
  [again, tom, stranger].forEach((g) => g.leave());
});

test('un relais en panne ne gêne pas, et l’effacement le rattrape', async () => {
  const code = newCode();
  const lea = await make(code, 'lea', true);
  await lea.share(at(6.01), 'Léa');
  await settle();
  // Le relais B tombe, Léa coupe le partage, B revient avec sa vieille position.
  const b = lea.links[1];
  down.add('wss://b');
  b.socket.close();
  await settle();
  assert.equal(lea.connected, true);
  lea.stopSharing();
  await settle();
  assert.equal(retained.size, 1);
  down.delete('wss://b');
  b.wake();
  await settle();
  assert.equal(retained.size, 0);
  lea.leave();
});

test('rendez-vous : proposé sans avoir bougé, reçu, puis retiré', async () => {
  const code = newCode();
  const [lea, tom] = [await make(code, 'lea', true), await make(code, 'tom', true)];
  const here = at(6.01);
  lea.announce({ level: 'RED' });
  await lea.share(here, 'Léa');
  await settle();
  assert.equal(tom.members.get('lea').level, 'RED');
  assert.equal(tom.members.get('lea').meet, null);
  lea.announce({ meet: { to: 'tom', lift: '1556', t: Date.now() } });
  await lea.share(here, 'Léa'); // même position, même horodatage
  await settle();
  assert.deepEqual([tom.members.get('lea').meet.to, tom.members.get('lea').meet.lift], ['tom', '1556']);
  lea.announce({ meet: null });
  await lea.share(here, 'Léa');
  await settle();
  assert.equal(tom.members.get('lea').meet, null);
  [lea, tom].forEach((g) => g.leave());
});
