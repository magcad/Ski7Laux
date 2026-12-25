// Groupe : se voir les uns les autres sur la carte.
//
// Le site est statique, il n'a pas de serveur à lui. Les positions transitent donc par des
// relais MQTT publics — que n'importe qui peut écouter. D'où la règle de ce module : rien
// n'en sort en clair. Le code du groupe donne deux choses, et ne part jamais sur le réseau :
//   • la clé AES-GCM qui chiffre chaque position ;
//   • le nom du canal, une empreinte dont on ne peut pas remonter au code.
// Qui n'a pas le code ne voit que des octets, sans nom ni lieu.
//
// Le dernier message de chacun est conservé par le relais (`retain`) avec une date de
// péremption. C'est ce qui rend la fonction utile à ski : un téléphone verrouillé dans une
// poche n'émet plus, mais sa dernière position reste visible, avec son âge.

import { MqttLink } from './mqtt.js';

// Sans 0/O, 1/I/L : un code se dicte sur un télésiège.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 12; // 31^12 ≈ 2^59 : indevinable, contrairement à un mot choisi

export function newCode() {
  const out = [];
  while (out.length < CODE_LENGTH) {
    // Tirage par rejet : 256 n'est pas un multiple de 31.
    for (const byte of crypto.getRandomValues(new Uint8Array(CODE_LENGTH * 2))) {
      if (byte < 248 && out.length < CODE_LENGTH) out.push(ALPHABET[byte % 31]);
    }
  }
  return out.join('');
}

/** Code normalisé, ou `null` s'il n'est pas valable. Tolère tirets, espaces et minuscules. */
export function parseCode(text) {
  const code = String(text ?? '').toUpperCase().replace(/[\s-]/g, '');
  return code.length === CODE_LENGTH && [...code].every((c) => ALPHABET.includes(c)) ? code : null;
}

export const formatCode = (code) => code.match(/.{4}/g).join('-');

const utf8 = (value) => new TextEncoder().encode(value);
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export async function deriveGroup(code) {
  const base = await crypto.subtle.importKey('raw', utf8(code), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: utf8('ski7laux/groupe/1'), iterations: 200000 }, base, 512,
  ));
  return {
    key: await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']),
    channel: `s7l/1/${hex(bits.slice(32, 48))}`,
  };
}

/** L'identifiant du membre est authentifié avec le message : on ne peut pas rejouer la
 *  position de l'un sous le nom de l'autre. */
export async function seal(key, memberId, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8(memberId) }, key, utf8(JSON.stringify(value)),
  ));
  const out = new Uint8Array(12 + data.length);
  out.set(iv);
  out.set(data, 12);
  return out;
}

export async function unseal(key, memberId, bytes) {
  const clear = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: utf8(memberId) }, key, bytes.slice(12),
  );
  return JSON.parse(new TextDecoder().decode(clear));
}

const COLORS = ['#e8590c', '#c2255c', '#7048e8', '#0b7285', '#2b8a3e', '#a61e4d', '#5f3dc4', '#8a5a00'];

export function memberColor(id) {
  let sum = 0;
  for (const c of id) sum = (sum * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[sum % COLORS.length];
}

export const initials = (name) => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[1]].map((w) => [...w][0]) : [...(words[0] ?? '?')].slice(0, 2);
  return letters.join('').toUpperCase();
};

/** Un message n'est retenu que complet et plausible : il vient du réseau. */
export function cleanMember(id, raw, now = Date.now()) {
  if (!raw || typeof raw.name !== 'string') return null;
  if (!Number.isFinite(raw.lat) || !Number.isFinite(raw.lon) || !Number.isFinite(raw.t)) return null;
  if (Math.abs(raw.lat) > 90 || Math.abs(raw.lon) > 180) return null;
  return {
    id,
    name: raw.name.trim().slice(0, 24) || 'Anonyme',
    lat: raw.lat,
    lon: raw.lon,
    alt: Number.isFinite(raw.alt) ? raw.alt : null,
    acc: Number.isFinite(raw.acc) ? raw.acc : null,
    t: Math.min(raw.t, now), // une horloge en avance ne doit pas figer la position
    // Date d'envoi : un rendez-vous peut partir alors que la position n'a pas changé.
    n: Math.min(Number.isFinite(raw.n) ? raw.n : raw.t, now),
    level: ['GREEN', 'BLUE', 'RED', 'BLACK'].includes(raw.level) ? raw.level : null,
    meet: cleanMeet(raw.meet, now),
  };
}

/** Rendez-vous proposé : à qui, au pied de quelle remontée, quand. */
function cleanMeet(raw, now) {
  if (!raw || typeof raw.to !== 'string' || typeof raw.lift !== 'string' || !Number.isFinite(raw.t)) return null;
  return { to: raw.to.slice(0, 64), lift: raw.lift.slice(0, 16), t: Math.min(raw.t, now) };
}

const MIN_GAP_MS = 8000;     // sous les 10 s du mode poche, pour n'en sauter aucune
const HEARTBEAT_MS = 60000;  // et au moins un par minute, même immobile
const MIN_MOVE_M = 10;

export class Group extends EventTarget {
  constructor({ brokers, expiry_s }, distance) {
    super();
    this.brokers = brokers;
    this.expiry = expiry_s;
    this.distance = distance;
    this.members = new Map();
    this.links = [];
    this.session = 0;
    this.last = null;
    this.sharing = false;
    this.note = {}; // joint à la position : { level, meet }
    this.gone = new Map(); // membre parti → horodatage de sa dernière position connue
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.links.forEach((l) => l.wake());
    });
    setInterval(() => this.#expire(), 30000);
  }

  get connected() { return this.links.some((l) => l.connected); }
  get active() { return this.links.length > 0; }

  async join(code, memberId) {
    this.leave();
    const session = this.session;
    const { key, channel } = await deriveGroup(code);
    if (session !== this.session) return; // quitté ou changé pendant le calcul de la clé
    Object.assign(this, { key, channel, memberId });
    // Deux relais à la fois, sans bascule : si l'un tombe, personne n'a à deviner lequel les
    // autres ont choisi. Les doublons sont écartés par leur horodatage.
    this.links = this.brokers.map((url) => {
      const link = new MqttLink(url, `${channel}/+`);
      link.addEventListener('state', () => {
        // Partage coupé alors que ce relais était injoignable : l'effacement part maintenant.
        if (link.connected && !this.sharing) this.#erase(link);
        else if (link.connected && this.last) this.#send(link, this.last.bytes);
        this.#changed();
      });
      link.addEventListener('message', ({ detail }) => this.#receive(detail, session));
      return link;
    });
    this.#changed();
  }

  leave() {
    // `active` : au démarrage, `join` passe par ici sans rien quitter. Couper le partage à ce
    // moment-là l'éteindrait à chaque réouverture, sans que l'écran le dise.
    if (this.active && this.sharing) this.stopSharing();
    this.session += 1;
    this.links.forEach((l) => l.close());
    this.links = [];
    this.members.clear();
    this.gone.clear();
    this.last = null;
    this.#changed();
  }

  /** Change ce qui accompagne la position ; le prochain envoi part sans attendre. */
  announce(note) {
    Object.assign(this.note, note);
    this.last = null;
  }

  /** Diffuse la position si elle a assez bougé, ou si la précédente date. */
  async share(position, name, now = Date.now()) {
    if (!this.active || !this.sharing) return;
    if (this.last) {
      const elapsed = now - this.last.at;
      const moved = this.distance(this.last.lon, this.last.lat, position.lon, position.lat);
      if (elapsed < MIN_GAP_MS || (moved < MIN_MOVE_M && elapsed < HEARTBEAT_MS)) return;
    }
    const { session } = this;
    const mark = { at: now, lon: position.lon, lat: position.lat, bytes: null };
    this.last = mark;
    const bytes = await seal(this.key, this.memberId, {
      name,
      lat: Number(position.lat.toFixed(5)),
      lon: Number(position.lon.toFixed(5)),
      alt: position.altitude == null ? null : Math.round(position.altitude),
      acc: position.accuracy == null ? null : Math.round(position.accuracy),
      t: position.timestamp,
      n: now,
      ...this.note,
    });
    // Partage coupé pendant le chiffrement : ne surtout pas republier derrière l'effacement.
    if (session !== this.session || this.last !== mark) return;
    mark.bytes = bytes;
    this.links.forEach((l) => this.#send(l, bytes));
  }

  /** Coupe le partage : un message vide efface la position conservée par les relais. */
  stopSharing() {
    this.sharing = false;
    this.last = null;
    this.links.forEach((l) => this.#erase(l));
  }

  #erase(link) { link.publish(`${this.channel}/${this.memberId}`, [], { retain: true }); }

  #send(link, bytes) {
    if (bytes) link.publish(`${this.channel}/${this.memberId}`, bytes, { retain: true, expiry: this.expiry });
  }

  async #receive({ topic, payload }, session) {
    const id = topic.slice(this.channel.length + 1);
    if (id === this.memberId || session !== this.session) return;
    if (!payload.length) {
      // Retenir la date de départ : le second relais peut encore servir l'ancienne position.
      const known = this.members.get(id);
      if (known) { this.gone.set(id, known.n); this.members.delete(id); this.#changed(); }
      return;
    }
    let member;
    try {
      member = cleanMember(id, await unseal(this.key, id, payload));
    } catch { return; } // pas de notre groupe, ou altéré
    if (!member || session !== this.session) return;
    if ((this.members.get(id)?.n ?? this.gone.get(id) ?? 0) >= member.n) return;
    if (Date.now() - member.t > this.expiry * 1000) return;
    this.members.set(id, member);
    this.#changed();
  }

  #expire() {
    const limit = Date.now() - this.expiry * 1000;
    let changed = false;
    for (const [id, m] of this.members) if (m.t < limit) { this.members.delete(id); changed = true; }
    if (changed) this.#changed();
  }

  #changed() { this.dispatchEvent(new Event('change')); }
}
