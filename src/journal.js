// Bilan de la journée : dénivelé descendu, descentes, remontées prises. Aucun affichage ici.
//
// Il n'allume jamais le GPS : il lit les positions que l'application reçoit déjà, une toutes
// les 10 à 30 secondes. Téléphone verrouillé, rien n'arrive : le bilan est donc un minimum.
//
// L'altitude vient de la grille du terrain, pas du GPS, qui se trompe de 20 m sans bouger.

const TURN_M = 25;        // changement de sens confirmé : en deçà, c'est une bosse
const RUN_M = 60;         // une descente plus courte n'en est pas une
const RIDE_M = 80;        // avancé d'autant le long d'un câble, en montant : on est dessus
const CABLE_M = 35;
const DOMAIN_M = 250;     // plus loin des pistes, c'est la route ou la forêt
const JUMP_MS = 90;       // aucun skieur ne va si vite : position fausse

export const emptyDay = (day) => ({ day, drop: 0, runs: 0, rides: [], top: null, from: null, to: null, leg: null, ride: null, last: null });

/** Tronçon entre deux changements de sens. */
const legAt = (z) => ({ way: null, high: z, low: z });

export class Journal {
  constructor(state) { this.state = state; }

  /** Dénivelé, descente en cours comprise. */
  get drop() {
    const { drop, leg } = this.state;
    return drop + (leg?.way === 'down' ? leg.high - leg.low : 0);
  }

  get runs() {
    const { runs, leg } = this.state;
    return runs + (leg?.way === 'down' && leg.high - leg.low >= RUN_M ? 1 : 0);
  }

  /**
   * Remontées prises, dans l'ordre. Deux câbles voisins montent souvent ensemble : pour un même
   * moment, on garde celui qu'on a suivi de bout en bout, et le plus long des deux sinon.
   */
  get taken() {
    const score = (r) => Math.round(r.share * 5) + r.gain / 10000;
    const kept = [];
    for (const r of [...this.state.rides].sort((a, b) => score(b) - score(a))) {
      const clash = kept.some((k) => Math.min(k.t1, r.t1) - Math.max(k.t0, r.t0) > 0.3 * Math.min(k.t1 - k.t0, r.t1 - r.t0));
      if (!clash) kept.push(r);
    }
    return kept.sort((a, b) => a.t0 - b.t0).map((r) => r.id);
  }

  get rides() { return this.taken.length; }

  /** [[id de la remontée, nombre de fois]], les plus prises d'abord. */
  get favourites() {
    const count = new Map();
    for (const id of this.taken) count.set(id, (count.get(id) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1]);
  }

  /** `network` : pour l'altitude, les câbles et les limites du domaine. */
  push({ lon, lat, timestamp }, network) {
    const s = this.state;
    const dt = s.last ? (timestamp - s.last.t) / 1000 : Infinity;
    if (dt < 2) return;
    const z = network.altitudeAt(lon, lat);
    const near = network.snap(lon, lat, DOMAIN_M);
    if (z === null || !near.length) { this.#close(); s.last = null; s.ride = null; return; }
    if (s.last && Math.hypot((lon - s.last.lon) * 78300, (lat - s.last.lat) * 111320) / dt > JUMP_MS) return;
    s.last = { lon, lat, t: timestamp };
    s.from ??= timestamp;
    s.to = timestamp;
    s.top = Math.max(s.top ?? z, z);
    this.#climb(near.filter((h) => h.edge.k === 'lift' && h.d < CABLE_M), z);
    this.#level(z);
  }

  /** Suit la progression le long de chaque câble proche : une piste passe souvent dessous. */
  #climb(hits, z) {
    const s = this.state;
    const seen = {};
    const now = s.last.t;
    for (const { edge, at } of hits) {
      const before = s.ride?.[edge.id];
      // Reparti d'en bas, ou redescendu : on recommence à compter d'ici.
      const same = before && at >= before.at - 15;
      const here = same ? { ...before, from: Math.min(before.from, at), at } : { from: at, at, z, t0: now, t1: now };
      if (same && at - here.from <= 15) here.t0 = now; // encore dans la file
      if (same && at > before.at + 5) here.t1 = now;
      seen[edge.id] = here;
      const gain = at - here.from;
      if (gain < RIDE_M || z < here.z + 10) continue;
      let ride = s.rides.find((x) => x.id === edge.id && x.t0 === here.t0);
      if (!ride) s.rides.push(ride = { id: edge.id, t0: here.t0 });
      Object.assign(ride, { t1: here.t1, gain: Math.round(gain), share: Math.round((gain / edge.full) * 100) / 100 });
    }
    // Une position perdue sous un pylône ne coupe pas la montée ; deux, oui.
    for (const [id, r] of Object.entries(s.ride ?? {})) if (!seen[id] && !r.missed) seen[id] = { ...r, missed: true };
    for (const { edge } of hits) delete seen[edge.id].missed;
    s.ride = seen;
  }

  #level(z) {
    const s = this.state;
    const leg = s.leg ??= legAt(z);
    if (leg.way === 'down') {
      leg.low = Math.min(leg.low, z);
      if (z > leg.low + TURN_M) { this.#close(); s.leg = { way: 'up', high: z, low: z }; }
    } else {
      leg.high = Math.max(leg.high, z);
      if (z < leg.high - TURN_M) s.leg = { way: 'down', high: leg.high, low: z };
    }
  }

  #close() {
    const s = this.state;
    s.drop = this.drop;
    s.runs = this.runs;
    s.leg = null;
  }
}
