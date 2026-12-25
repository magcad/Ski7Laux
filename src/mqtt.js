// Client MQTT 5 minimal sur WebSocket : publier et s'abonner, en QoS 0.
//
// La bibliothèque de référence pèse 350 ko pour vingt fonctions dont une seule sert ici. Le
// protocole tient en six paquets. MQTT 5 et non 3.1.1, pour une raison précise : lui seul
// permet de donner une date de péremption à un message conservé par le serveur
// (`expiry`), donc de ne pas y laisser traîner la position de quelqu'un.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function varint(n) {
  const out = [];
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 128;
    out.push(byte);
  } while (n > 0);
  return out;
}

/** Entier de longueur variable à `at` : [valeur, octets lus], ou `null` s'il est incomplet. */
export function readVarint(bytes, at) {
  let value = 0;
  for (let i = 0; i < 4; i += 1) {
    if (at + i >= bytes.length) return null;
    value += (bytes[at + i] & 127) * 128 ** i;
    if (!(bytes[at + i] & 128)) return [value, i + 1];
  }
  throw new Error('longueur MQTT invalide');
}

const text = (value) => {
  const bytes = encoder.encode(value);
  return [bytes.length >> 8, bytes.length & 255, ...bytes];
};

const packet = (header, body) => Uint8Array.from([header, ...varint(body.length), ...body]);

export const connectPacket = (clientId, keepAlive) => packet(0x10, [
  ...text('MQTT'), 5, 0x02 /* session neuve */, keepAlive >> 8, keepAlive & 255, 0, ...text(clientId),
]);

export const subscribePacket = (topic) => packet(0x82, [0, 1, 0, ...text(topic), 0]);

export function publishPacket(topic, payload, { retain = false, expiry = 0 } = {}) {
  const props = expiry
    ? [2, (expiry >>> 24) & 255, (expiry >>> 16) & 255, (expiry >>> 8) & 255, expiry & 255]
    : [];
  return packet(0x30 | (retain ? 1 : 0), [...text(topic), ...varint(props.length), ...props, ...payload]);
}

/** Découpe le tampon en paquets complets ; renvoie aussi le reste non consommé. */
export function splitPackets(buffer) {
  const packets = [];
  let at = 0;
  while (at + 1 < buffer.length) {
    const size = readVarint(buffer, at + 1);
    if (!size) break;
    const start = at + 1 + size[1];
    if (start + size[0] > buffer.length) break;
    packets.push({ type: buffer[at] >> 4, flags: buffer[at] & 15, body: buffer.subarray(start, start + size[0]) });
    at = start + size[0];
  }
  return { packets, rest: buffer.slice(at) };
}

export function parsePublish({ flags, body }) {
  const size = (body[0] << 8) | body[1];
  const topic = decoder.decode(body.subarray(2, 2 + size));
  let at = 2 + size + ((flags >> 1) & 3 ? 2 : 0);
  const props = readVarint(body, at);
  at += props[0] + props[1];
  return { topic, payload: body.slice(at) };
}

const KEEP_ALIVE_S = 60;

export class MqttLink extends EventTarget {
  constructor(url, topic) {
    super();
    this.url = url;
    this.topic = topic;
    this.connected = false;
    this.closed = false;
    this.attempts = 0;
    this.socket = null;
    this.#open();
  }

  #open() {
    clearTimeout(this.retry);
    if (this.closed) return;
    const socket = new WebSocket(this.url, 'mqtt');
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    let buffer = new Uint8Array(0);
    // Un serveur qui accepte la connexion mais ne répond jamais bloquerait tout.
    const deadline = setTimeout(() => socket.close(), 15000);

    socket.onopen = () => socket.send(connectPacket(`s7l${crypto.randomUUID().replaceAll('-', '').slice(0, 18)}`, KEEP_ALIVE_S));
    socket.onmessage = ({ data }) => {
      const chunk = new Uint8Array(data);
      const joined = new Uint8Array(buffer.length + chunk.length);
      joined.set(buffer);
      joined.set(chunk, buffer.length);
      let packets;
      try {
        ({ packets, rest: buffer } = splitPackets(joined));
      } catch { socket.close(); return; }
      for (const p of packets) {
        if (p.type === 2) {
          if (p.body[1] !== 0) { socket.close(); return; }
          clearTimeout(deadline);
          this.attempts = 0;
          socket.send(subscribePacket(this.topic));
          this.ping = setInterval(() => {
            if (socket.readyState === WebSocket.OPEN) socket.send(Uint8Array.of(0xc0, 0));
          }, KEEP_ALIVE_S * 750);
          this.#setConnected(true);
        } else if (p.type === 3) {
          this.dispatchEvent(new CustomEvent('message', { detail: parsePublish(p) }));
        } else if (p.type === 14) {
          socket.close();
        }
      }
    };
    socket.onclose = () => {
      clearTimeout(deadline);
      if (socket !== this.socket) return;
      clearInterval(this.ping);
      this.#setConnected(false);
      if (this.closed) return;
      this.attempts += 1;
      this.retry = setTimeout(() => this.#open(), Math.min(60000, 1500 * 2 ** this.attempts));
    };
  }

  #setConnected(value) {
    if (this.connected === value) return;
    this.connected = value;
    this.dispatchEvent(new Event('state'));
  }

  /** À appeler au retour au premier plan : inutile d'attendre la fin du délai de reprise. */
  wake() {
    if (!this.closed && this.socket?.readyState === WebSocket.CLOSED) { this.attempts = 0; this.#open(); }
  }

  publish(topic, payload, options) {
    if (!this.connected || this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(publishPacket(topic, payload, options));
    return true;
  }

  close() {
    this.closed = true;
    clearTimeout(this.retry);
    clearInterval(this.ping);
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(Uint8Array.of(0xe0, 0));
    this.socket?.close();
    this.#setConnected(false);
  }
}
