// Guidage : du point où l'on est au point où l'on veut aller, par les remontées et les pistes.
//
// La carte est plate, la montagne non. Tout se joue donc sur un réseau ORIENTÉ, construit
// avec les altitudes IGN (tools/build_network.py) : une remontée ne fait que monter, une
// piste que descendre. Un point à 200 m à vol d'oiseau mais plus haut ne se rejoint pas en
// ligne droite : il faut trouver la remontée qui passe au-dessus. C'est ce que fait la
// recherche du plus court chemin, sans règle particulière, parce que le réseau l'interdit.

const M_LAT = 111320;
const M_LON = M_LAT * Math.cos((45.257 * Math.PI) / 180);
const dist = (a, b) => Math.hypot((a[0] - b[0]) * M_LON, (a[1] - b[1]) * M_LAT);

export const LEVEL_ORDER = ['GREEN', 'BLUE', 'RED', 'BLACK'];

// Vitesses d'un skieur moyen, petits arrêts compris (m/s) : 13 à 18 km/h.
const SKI_SPEED = { GREEN: 4, BLUE: 5, RED: 4.5, BLACK: 3.5 };
// À durée comparable, on préfère la piste facile.
const DISLIKE = { GREEN: 1, BLUE: 1, RED: 1.25, BLACK: 1.7 };
const PUSH_SPEED = 1.1;       // à plat, en poussant
const CLIMB_S_PER_M = 12;     // chaque mètre remonté à pied
// Vitesse réelle le long du câble (m/s). Débrayables et téléskis : vitesse du constructeur
// moins 15 %, pour les ralentissements. Télésièges fixes : mesurée sur place à la Pincerie,
// 15 min pour 1 200 m, quand le constructeur en annonce 8 ; les deux autres sont supposés
// tourner pareil.
const LIFT_SPEED = {
  DETACHABLE_CHAIRLIFT: 3.8, COMBINED_CHAIR_GONDOLA_LIFT: 4.25, CHAIRLIFT: 1.34, SURFACE_LIFT: 2.4, MAGIC_CARPET: 0.6,
};
const LIFT_SPEED_OF = {
  1556: 4.25, // Chamois, 5 m/s
  1523: 4.45, // Oursière, 5,25 m/s
  1557: 4.5,  // Gypaète, 5,3 m/s
};
export const REGROUP_S = 300; // en haut de chaque remontée, le temps de retrouver les amis
const CHANGE_COST_S = 90;     // une remontée de plus se paie : trajet simple d'abord

export const REACH_M = 300;   // distance d'une piste au-delà de laquelle on n'y guide pas
export const FAR_M = 1000;    // au-delà, il n'y a plus rien à guider
const STROLL_M = 250;         // dans un village, on y va à pied plutôt qu'à ski
const STROLL_CLIMB_M = 15;
const MINOR_WALK_M = 160;     // plus court, un bout de chemin n'est pas une étape

/**
 * Quels éléments compter comme praticables.
 *   live     : le domaine tourne, seul ce qui est ouvert compte ;
 *   forecast : tout est fermé pour l'instant, on raisonne sur l'ouverture prévue ;
 *   theory   : rien n'est annoncé, trajet théorique.
 */
export function domainMode(byId) {
  let forecast = false;
  for (const item of byId.values()) {
    if (item.kind !== 'lifts') continue;
    if (item.status === 'OPEN') return 'live';
    if (item.status === 'FORECAST') forecast = true;
  }
  return forecast ? 'forecast' : 'theory';
}

const usable = (item, mode) => mode === 'theory' || item?.status === 'OPEN'
  || (mode === 'forecast' && item?.status === 'FORECAST');

/** Heure de fermeture du jour, en millisecondes ; Infinity si elle n'est pas connue. */
export function closingTime(item, now) {
  const end = item?.hours?.at(-1)?.end;
  if (!/^\d\d:\d\d$/.test(end ?? '')) return Infinity;
  const [h, m] = end.split(':').map(Number);
  return new Date(now).setHours(h, m, 0, 0);
}

/** Portion de ligne entre deux abscisses (en mètres), altitudes interpolées. */
function slice(line, from, to) {
  const out = [];
  let at = 0;
  for (let i = 0; i < line.length - 1; i += 1) {
    const [a, b] = [line[i], line[i + 1]];
    const d = dist(a, b);
    const mix = (k) => a.map((v, n) => v + k * (b[n] - v));
    if (at + d >= from && at <= to) {
      if (!out.length) out.push(d ? mix(Math.max(0, (from - at) / d)) : a);
      out.push(d && at + d > to ? mix((to - at) / d) : b);
    }
    at += d;
  }
  return out;
}

/** Longueur suivant la pente : c'est celle que parcourt un siège. */
const cableLength = (line) => line.slice(1).reduce((sum, p, i) => sum + Math.hypot(dist(line[i], p), p[2] - line[i][2]), 0);
const lineLength = (line) => line.slice(1).reduce((sum, p, i) => sum + dist(line[i], p), 0);
const climbOf = (line) => line.slice(1).reduce((sum, p, i) => sum + Math.max(0, p[2] - line[i][2]), 0);

export class Network {
  constructor({ nodes, edges, grid }, heights = null) {
    this.grid = grid;
    this.heights = heights; // Int16Array, ligne par ligne depuis le sud-ouest
    this.nodes = nodes;
    this.edges = edges;
    this.lifts = new Map(edges.filter((e) => e.k === 'lift').map((e) => [e.id, e]));
    this.out = nodes.map(() => []);
    for (const e of edges) {
      e.full = lineLength(e.line); // recalculée : la longueur du fichier est arrondie
      this.out[e.a].push({ edge: e, to: e.b, line: e.line });
      if (e.flat) this.out[e.b].push({ edge: e, to: e.a, line: [...e.line].reverse(), back: true });
    }
  }

  /** Projections d'un point sur chaque tronçon proche, de la plus proche à la plus lointaine. */
  snap(lon, lat, radius = REACH_M) {
    const p = [lon, lat];
    const hits = [];
    for (const edge of this.edges) {
      if (edge.k === 'walk') continue;
      let best = null;
      let at = 0;
      for (let i = 0; i < edge.line.length - 1; i += 1) {
        const [a, b] = [edge.line[i], edge.line[i + 1]];
        const [dx, dy] = [(b[0] - a[0]) * M_LON, (b[1] - a[1]) * M_LAT];
        const n = dx * dx + dy * dy;
        const t = n ? Math.min(1, Math.max(0, ((lon - a[0]) * M_LON * dx + (lat - a[1]) * M_LAT * dy) / n)) : 0;
        const foot = a.map((v, k) => v + t * (b[k] - v));
        const d = dist(foot, p);
        if (!best || d < best.d) best = { edge, d, at: at + t * Math.sqrt(n), point: foot };
        at += Math.sqrt(n);
      }
      if (best && best.d <= radius) hits.push(best);
    }
    return hits.sort((a, b) => a.d - b.d);
  }

  /** Lieu où se rendre pour prendre une remontée ou une piste ; `null` si on n'y guide pas. */
  entrance(id) {
    if (this.lifts.has(id)) {
      const [lon, lat] = this.lifts.get(id).line[0];
      return { lifts: [id], lon, lat };
    }
    const top = this.edges.filter((e) => e.id === id).map((e) => e.line[0]).sort((a, b) => b[2] - a[2])[0];
    return top ? { lon: top[0], lat: top[1] } : null;
  }

  /** Altitude du terrain, ou `null` hors de la grille. */
  altitudeAt(lon, lat) {
    if (!this.heights) return null;
    const { west, south, step, cols, rows } = this.grid;
    const [x, y] = [(lon - west) / step, (lat - south) / step];
    const [c, r] = [Math.floor(x), Math.floor(y)];
    if (c < 0 || r < 0 || c >= cols - 1 || r >= rows - 1) return null;
    const z = (i, j) => this.heights[(r + j) * cols + c + i];
    const [u, v] = [x - c, y - r];
    return (z(0, 0) * (1 - u) + z(1, 0) * u) * (1 - v) + (z(0, 1) * (1 - u) + z(1, 1) * u) * v;
  }

  /**
   * Pistes par où passer entre un lieu et le réseau, de la plus commode à la moins commode.
   * La plus proche n'est pas toujours la bonne : une piste 40 m plus haut se paie à la
   * montée, une piste un peu plus loin mais en contrebas se rejoint en glissant.
   */
  #access(place, leaving, spread, among = null) {
    const ground = this.altitudeAt(place.lon, place.lat);
    const hits = (among ?? this.snap(place.lon, place.lat, FAR_M)).filter((h) => h.edge.k !== 'lift').map((h) => {
      const rise = ground === null ? 0 : (h.point[2] - ground) * (leaving ? 1 : -1);
      // Cinq mètres de tolérance : le pas de la grille et l'imprécision du GPS.
      return { ...h, effort: h.d / PUSH_SPEED + Math.max(0, rise - 5) * CLIMB_S_PER_M };
    }).sort((a, b) => a.effort - b.effort);
    return hits.filter((h) => h.effort <= hits[0].effort + spread);
  }

  /** Distance au réseau skiable. */
  gap(lon, lat) { return this.snap(lon, lat, Infinity)[0]?.d ?? Infinity; }

  /**
   * Entrées dans le réseau depuis un lieu : { to: nœud, line, edge, cost }.
   * Un lieu est un point { lon, lat } ou des remontées { lifts: [ids] } (le pied, ou le
   * sommet si `top`).
   */
  #starts(place) {
    if (place.lifts) return place.lifts.map((id) => this.lifts.get(id)).filter(Boolean).map((e) => ({ to: place.top ? e.b : e.a, line: [], edge: null, extra: 0 }));
    const hits = this.snap(place.lon, place.lat, FAR_M);
    // En pleine remontée : on ne peut qu'aller jusqu'en haut. Mais seulement si aucune piste
    // n'est plus proche, car beaucoup de pistes passent sous les câbles.
    const near = hits[0];
    if (near?.edge.k === 'lift' && near.d < 25 && near.at > 60 && near.at < near.edge.full - 30) {
      return [{ to: near.edge.b, line: slice(near.edge.line, near.at, near.edge.full), edge: near.edge, extra: 0, riding: true }];
    }
    return this.#access(place, true, 60, hits).flatMap((h) => {
      const extra = h.effort * 2; // quitter la piste reste l'exception
      const list = [{ hit: h, to: h.edge.b, line: slice(h.edge.line, h.at, h.edge.full), edge: h.edge, extra }];
      if (h.edge.flat) list.push({ hit: h, to: h.edge.a, line: slice(h.edge.line, 0, h.at).reverse(), edge: h.edge, extra });
      return list;
    });
  }

  #ends(place) {
    if (place.lifts) return place.lifts.map((id) => this.lifts.get(id)).filter(Boolean).map((e) => ({ from: place.top ? e.b : e.a, line: [], edge: null }));
    return this.#access(place, false, 25).flatMap((h) => {
      const extra = h.effort * 2;
      const list = [{ hit: h, from: h.edge.a, line: slice(h.edge.line, 0, h.at), edge: h.edge, extra }];
      if (h.edge.flat) list.push({ hit: h, from: h.edge.b, line: slice(h.edge.line, h.at, h.edge.full).reverse(), edge: h.edge, extra });
      return list;
    });
  }

  /** Durée et coût d'un tronçon, ou `null` s'il est impraticable. */
  #weigh(edge, line, ctx, elapsed) {
    const weight = this.#measure(edge, line, ctx, elapsed);
    // Pour savoir s'il est encore temps, seule la durée compte, pas l'agrément.
    return weight && ctx.quick ? { time: weight.time, cost: weight.time } : weight;
  }

  #measure(edge, line, ctx, elapsed) {
    if (!edge || line.length < 2) return { time: 0, cost: 0 };
    const length = lineLength(line);
    const item = edge.id ? ctx.byId.get(edge.id) : null;
    if (edge.k === 'lift') {
      if (ctx.noLifts || !(ctx.riding === edge || usable(item, ctx.mode))) return null;
      // Arriver après la fermeture, c'est rester bloqué dans la mauvaise vallée.
      if ((ctx.mode === 'live' || ctx.quick) && ctx.riding !== edge && ctx.now + elapsed * 1000 > closingTime(item, ctx.now)) return null;
      // Sans horaire connu, on ne promet pas à quelqu'un qu'il pourra rentrer par là.
      if (ctx.quick && closingTime(item, ctx.now) === Infinity) return null;
      const time = cableLength(line) / (LIFT_SPEED_OF[edge.id] ?? LIFT_SPEED[item?.type] ?? 2.5);
      return { time, cost: time + CHANGE_COST_S };
    }
    const climb = climbOf(line);
    if (edge.k !== 'piste') {
      const time = length / PUSH_SPEED + climb * CLIMB_S_PER_M;
      return { time, cost: time };
    }
    if (!usable(item, ctx.mode)) return null;
    const level = item?.level ?? 'BLUE';
    if (LEVEL_ORDER.indexOf(level) > ctx.maxLevel) return null;
    const drop = line[0][2] - line.at(-1)[2];
    const time = drop < length * 0.01
      ? length / PUSH_SPEED + climb * CLIMB_S_PER_M
      : length / (SKI_SPEED[level] ?? 4) + climb * CLIMB_S_PER_M;
    return { time, cost: time * (DISLIKE[level] ?? 1) };
  }

  /**
   * Plus courts chemins depuis un lieu : pour chaque nœud, { cost, time, pause, prev, leg }.
   * `time` est l'heure d'arrivée au nœud ; `pause`, ce qu'on y attend avant de repartir, en
   * sortant d'une remontée. La pause est tout de suite dans le coût, pour choisir le chemin.
   */
  #explore(from, ctx) {
    const best = new Array(this.nodes.length).fill(null);
    const open = [];
    const relax = (node, label) => {
      label.pause = label.leg.edge?.k === 'lift' ? REGROUP_S : 0;
      label.cost += label.pause;
      if (best[node] && best[node].cost <= label.cost) return;
      best[node] = label;
      open.push([label.cost, node]);
    };
    for (const s of this.#starts(from)) {
      if (s.riding) ctx.riding = s.edge;
      const w = this.#weigh(s.edge, s.line, ctx, 0);
      // Sur une piste entre-temps fermée ou trop dure, il faut bien en sortir : on y est.
      const time = (w?.time ?? lineLength(s.line) / 3) + (s.hit?.effort ?? 0);
      relax(s.to, { cost: ctx.quick ? time : (w?.cost ?? time * 3) + s.extra, time, prev: null, leg: { edge: s.edge, line: s.line, time } });
    }
    while (open.length) {
      let min = 0;
      for (let i = 1; i < open.length; i += 1) if (open[i][0] < open[min][0]) min = i;
      const [cost, node] = open.splice(min, 1)[0];
      const here = best[node];
      if (cost > here.cost) continue;
      for (const { edge, to, line } of this.out[node]) {
        const w = this.#weigh(edge, line, ctx, here.time + here.pause);
        if (w) relax(to, { cost: here.cost + w.cost, time: here.time + here.pause + w.time, prev: node, leg: { edge, line, time: here.pause + w.time, pause: here.pause } });
      }
    }
    return best;
  }

  /** Du dernier nœud à l'arrivée, ou `null`. Arrivé au pied du but, on ne s'attend plus. */
  #finish(base, end, ctx) {
    if (!base) return null;
    const pause = lineLength(end.line) < MINOR_WALK_M ? 0 : base.pause;
    const w = this.#weigh(end.edge, end.line, ctx, base.time + pause);
    return w && { cost: base.cost + w.cost + (end.extra ?? 0), time: base.time + pause + w.time, leg: { edge: end.edge, line: end.line, time: pause + w.time, pause } };
  }

  #search(from, to, ctx) {
    const best = this.#explore(from, ctx);
    let win = null;
    for (const end of this.#ends(to)) {
      const done = this.#finish(best[end.from], end, ctx);
      if (done && done.cost < (win?.cost ?? Infinity)) win = { ...done, node: end.from };
    }
    // Départ et arrivée sur le même tronçon, l'arrivée en aval : tout droit.
    if (!from.lifts && !to.lifts) {
      for (const s of this.#starts(from)) {
        for (const e of this.#ends(to)) {
          if (!s.hit || !e.hit || s.edge !== e.edge || s.to !== s.edge.b || e.from !== e.edge.a || e.hit.at < s.hit.at) continue;
          const line = slice(s.edge.line, s.hit.at, e.hit.at);
          const w = this.#weigh(s.edge, line, ctx, 0);
          const cost = w ? w.cost + s.extra + e.extra : Infinity;
          if (cost < (win?.cost ?? Infinity)) win = { cost, time: w.time, node: null, leg: { edge: s.edge, line, time: w.time } };
        }
      }
    }
    if (!win) return null;
    const legs = [win.leg];
    for (let n = win.node; n !== null;) { legs.unshift(best[n].leg); n = best[n].prev; }
    return { time: win.time, legs: legs.filter((l) => l.edge && l.line.length > 1) };
  }

  /**
   * Trajet de `from` à `to`. Renvoie { mode, time, steps } ou { problem } :
   *   'far-start' | 'far-end'  trop loin des pistes ;
   *   'level'   il faut une piste plus difficile (`needs` : la difficulté) ;
   *   'closed'  le chemin existe mais passe par des éléments fermés (`blocked`) ;
   *   'late'    des remontées seront fermées avant qu'on y arrive ;
   *   'none'    aucun chemin.
   * `anyway` : ignorer les fermetures, pour préparer une journée.
   * Le résultat porte `faster` quand une piste plus difficile ferait gagner un quart d'heure.
   */
  plan({ from, to, byId, maxLevel = 'RED', now = Date.now(), anyway = false }) {
    if (!from.lifts && this.gap(from.lon, from.lat) > FAR_M) return { problem: 'far-start' };
    if (!to.lifts && this.gap(to.lon, to.lat) > REACH_M) return { problem: 'far-end' };
    const mode = anyway ? 'theory' : domainMode(byId);
    const stroll = to.near && this.#stroll(from, to);
    if (stroll) return { mode, time: stroll.time, steps: this.#steps([stroll], byId) };
    const level = LEVEL_ORDER.indexOf(maxLevel);
    const found = this.#search(from, to, { byId, mode, maxLevel: level, now });
    if (found) {
      const steps = this.#steps(found.legs, byId);
      const harder = LEVEL_ORDER[level + 1];
      const other = harder && this.#search(from, to, { byId, mode, maxLevel: level + 1, now });
      const faster = other && found.time - other.time > 900 ? { level: harder, time: other.time } : null;
      return { mode, time: found.time, steps, faster };
    }

    for (let l = level + 1; l < LEVEL_ORDER.length; l += 1) {
      if (this.#search(from, to, { byId, mode, maxLevel: l, now })) return { problem: 'level', needs: LEVEL_ORDER[l] };
    }
    const ideal = this.#search(from, to, { byId, mode: 'theory', maxLevel: 3, now });
    if (!ideal) return { problem: 'none' };
    const blocked = [...new Set(ideal.legs.map((l) => l.edge.id))]
      .map((id) => byId.get(id)).filter((i) => i && !usable(i, mode));
    return blocked.length ? { problem: 'closed', blocked } : { problem: 'late' };
  }

  /** Tout près et presque à plat : tout droit, à pied. Sinon `null`. */
  #stroll(from, to) {
    const a = from.lon == null ? this.lifts.get(from.lifts[0])?.line[0] : [from.lon, from.lat];
    if (!a) return null;
    const line = [a, [to.lon, to.lat]].map(([lon, lat]) => [lon, lat, this.altitudeAt(lon, lat) ?? 0]);
    const length = lineLength(line);
    if (length > STROLL_M || Math.abs(line[1][2] - line[0][2]) > STROLL_CLIMB_M) return null;
    return { edge: { k: 'walk' }, line, time: length / PUSH_SPEED + climbOf(line) * CLIMB_S_PER_M };
  }

  /** Durée du trajet vers chacun des lieux, dans l'ordre ; `null` pour ceux qu'on ne peut rejoindre. */
  times({ from, places, byId, maxLevel, now = Date.now() }) {
    if (!from.lifts && this.gap(from.lon, from.lat) > FAR_M) return places.map(() => null);
    const ctx = { byId, mode: domainMode(byId), maxLevel: LEVEL_ORDER.indexOf(maxLevel), now };
    const best = this.#explore(from, ctx);
    return places.map((to) => {
      const stroll = this.#stroll(from, to);
      if (stroll) return stroll.time;
      const all = this.#ends(to).map((end) => this.#finish(best[end.from], end, ctx)?.time ?? Infinity);
      const time = Math.min(...all);
      return time < Infinity ? time : null;
    });
  }

  /**
   * Jusqu'à quelle heure peut-on partir de `from` et rentrer à `to` ? Renvoie { kind, level } :
   *   'free'     on y descend sans remontée : aucune heure limite de ce côté ;
   *   'at'       il faut partir avant `limit` (ms) ;
   *   'late'     une remontée aura fermé avant qu'on y arrive ;
   *   'none'     aucun chemin ouvert, quelle que soit l'heure ;
   *   'unknown'  pas d'horaires ;  'far'  trop loin des pistes.
   * `level` : difficulté nécessaire, si elle dépasse celle qu'on accepte.
   */
  lastDeparture({ from, to, byId, maxLevel = 'BLUE', now = Date.now() }) {
    if (!from.lifts && this.gap(from.lon, from.lat) > FAR_M) return { kind: 'far' };
    const mode = domainMode(byId);
    const ends = [...this.lifts.keys()].map((id) => byId.get(id)).filter((i) => usable(i, mode))
      .map((i) => closingTime(i, now)).filter(Number.isFinite);
    if (mode === 'theory' || !ends.length) return { kind: 'unknown' };
    const wanted = LEVEL_ORDER.indexOf(maxLevel);
    const reach = (level, t, noLifts = false) => Boolean(this.#search(from, to, { byId, mode, maxLevel: level, now: t, quick: true, noLifts }));
    for (let l = wanted; l < LEVEL_ORDER.length; l += 1) {
      const level = l > wanted ? LEVEL_ORDER[l] : null;
      if (reach(l, now, true)) return { kind: 'free', level };
      if (!reach(l, now)) continue;
      // Partir plus tôt n'empêche jamais d'arriver : on coupe l'intervalle en deux.
      let [ok, ko] = [now, Math.max(...ends) + 60000];
      while (ko - ok > 60000) {
        const half = (ok + ko) / 2;
        if (reach(l, half)) ok = half; else ko = half;
      }
      return { kind: 'at', limit: ok, level };
    }
    const dawn = new Date(now).setHours(0, 0, 0, 0);
    return { kind: reach(LEVEL_ORDER.length - 1, dawn) ? 'late' : 'none', level: null };
  }

  /**
   * Rendez-vous : la remontée au pied de laquelle deux personnes sont réunies au plus tôt.
   * C'est l'arrivée de la DERNIÈRE qui compte ; à égalité, le moins de chemin au total.
   * Chacune garde sa propre limite de difficulté, sauf si l'autre est déjà quelque part d'où
   * l'on ne redescend que par plus dur : il lui faudra bien en partir.
   * Renvoie { lift, theirLevel } ou { problem } :
   *   'far-start' / 'far-them'  l'une des deux est loin des pistes ;
   *   'level'  il suffirait que `me` accepte une piste plus difficile (`needs`) ;
   *   'apart'  aucune remontée ouverte ne convient aux deux.
   */
  meet({ me, them, byId, maxLevel, theirLevel = maxLevel, now = Date.now() }) {
    if (!me.lifts && this.gap(me.lon, me.lat) > FAR_M) return { problem: 'far-start' };
    if (this.gap(them.lon, them.lat) > FAR_M) return { problem: 'far-them' };
    const mode = domainMode(byId);
    const reach = (from, level) => this.#explore(from, { byId, mode, maxLevel: level, now });
    let their = LEVEL_ORDER.indexOf(theirLevel);
    let theirs = reach(them, their);
    const stuck = () => ![...this.lifts].some(([id, e]) => theirs[e.a] && usable(byId.get(id), mode));
    while (stuck() && their < LEVEL_ORDER.length - 1) theirs = reach(them, their += 1);
    const mine = LEVEL_ORDER.indexOf(maxLevel);
    for (let level = mine; level < LEVEL_ORDER.length; level += 1) {
      const own = reach(me, level);
      let best = null;
      for (const [id, edge] of this.lifts) {
        const [a, b] = [own[edge.a]?.time, theirs[edge.a]?.time];
        const item = byId.get(id);
        if (a === undefined || b === undefined || !usable(item, mode)) continue;
        const last = Math.max(a, b);
        if (mode === 'live' && now + last * 1000 > closingTime(item, now)) continue;
        const score = last + 0.2 * (a + b);
        if (score < (best?.score ?? Infinity)) best = { score, id };
      }
      if (best) return level === mine ? { lift: best.id, theirLevel: LEVEL_ORDER[their] } : { problem: 'level', needs: LEVEL_ORDER[level] };
    }
    return { problem: 'apart' };
  }

  /** Tronçons → étapes qu'on peut dire à voix haute. */
  #steps(legs, byId) {
    const steps = [];
    for (const { edge, line, time, pause = 0 } of legs) {
      const last = steps.at(-1);
      const kind = edge.k === 'lift' || edge.k === 'piste' ? edge.k : 'walk';
      if (last && last.kind === kind && last.id === (edge.id ?? null)) {
        last.line = [...last.line, ...line.slice(1)];
        last.time += time;
        last.pause += pause;
      } else steps.push({ kind, id: edge.id ?? null, line: [...line], time, pause, join: 0 });
    }
    // Traverser une piste sur 40 m ou pousser jusqu'au portillon n'est pas une étape : on
    // rattache le bout de chemin à la voisine, sans perdre son tracé.
    const isMinor = (s) => s.kind !== 'lift' && lineLength(s.line) < (s.kind === 'walk' ? MINOR_WALK_M : 100);
    for (let i = 0; i < steps.length && steps.length > 1;) {
      if (!isMinor(steps[i])) { i += 1; continue; }
      const [minor] = steps.splice(i, 1);
      const next = steps[i];
      const previous = steps[i - 1];
      (next ?? previous).time += minor.time;
      if (next) {
        next.pause += minor.pause;
        if (next.kind === 'lift') next.join += minor.time - minor.pause; // pour rejoindre la gare
      }
      // Vers la suivante si c'est une descente, sinon à la fin de la précédente ; jamais
      // dans une remontée, dont le tracé doit rester celui du câble.
      if (next && next.kind !== 'lift') next.line = [...minor.line, ...next.line.slice(1)];
      else if (previous && previous.kind !== 'lift') previous.line = [...previous.line, ...minor.line.slice(1)];
      else if (next) next.approach = minor.line;
      else previous.tail = minor.line;
      if (previous && next && previous.kind === next.kind && previous.id === next.id && previous.kind !== 'lift') {
        previous.line = [...previous.line, ...next.line.slice(1)];
        previous.time += next.time;
        previous.pause += next.pause;
        steps.splice(i, 1);
        i -= 1;
      }
      i = Math.max(0, i);
    }
    return steps.map((s) => ({
      ...s,
      item: s.id ? byId.get(s.id) : null,
      length: lineLength(s.line),
      from: Math.round(s.line[0][2]),
      to: Math.round(s.line.at(-1)[2]),
    }));
  }

  /**
   * Remontées qu'on peut rejoindre d'ici SANS en prendre une autre, de la plus rapide à la
   * plus longue à atteindre. Une remontée toute proche mais plus haut n'y figure donc pas.
   */
  nearestLifts({ from, byId, maxLevel = 'RED', limit = 6 }) {
    const mode = domainMode(byId);
    const ctx = { byId, mode, maxLevel: LEVEL_ORDER.indexOf(maxLevel), now: Date.now(), noLifts: true };
    const best = this.#explore(from, ctx);
    return [...this.lifts.values()]
      .filter((e) => best[e.a])
      .map((e) => ({ item: byId.get(e.id), time: best[e.a].time, altitude: Math.round(e.line[0][2]) }))
      .filter((l) => l.item)
      // Les fermées après : elles n'avancent à rien, mais on veut savoir qu'elles le sont.
      .sort((a, b) => usable(b.item, mode) - usable(a.item, mode) || a.time - b.time)
      .slice(0, limit);
  }
}

/**
 * Où en est-on du trajet : étape en cours, écart au tracé et reste de l'étape, en mètres. On ne regarde que
 * l'étape en cours et la suivante, sinon croiser une piste de la fin du trajet ferait sauter
 * tout ce qui précède. Le reste n'est examiné que si l'on en est vraiment sorti.
 */
export function progress(steps, lon, lat, after = 0) {
  const near = scan(steps, lon, lat, after, after + 1);
  return near.gap <= 60 ? near : scan(steps, lon, lat, after, steps.length);
}

function scan(steps, lon, lat, after, until) {
  let best = { step: after, gap: Infinity, left: 0 };
  steps.forEach((s, i) => {
    if (i < after || i > until) return;
    let here = { gap: Infinity, at: 0 };
    let at = 0;
    for (const line of [s.approach, s.line, s.tail]) {
      if (!line) continue;
      for (let k = 0; k < line.length - 1; k += 1) {
        const [a, b] = [line[k], line[k + 1]];
        const [dx, dy] = [(b[0] - a[0]) * M_LON, (b[1] - a[1]) * M_LAT];
        const n = dx * dx + dy * dy;
        const t = n ? Math.min(1, Math.max(0, ((lon - a[0]) * M_LON * dx + (lat - a[1]) * M_LAT * dy) / n)) : 0;
        const gap = dist([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], [lon, lat]);
        if (gap < here.gap) here = { gap, at: at + t * Math.sqrt(n) };
        at += Math.sqrt(n);
      }
    }
    // Huit mètres d'avance pour changer d'étape : à la jonction, le GPS hésite.
    if (here.gap < best.gap - 8) best = { step: i, gap: here.gap, left: at - here.at };
  });
  return best;
}

/** Secondes restantes, `left` mètres avant la fin de l'étape `step`. */
export function timeLeft(steps, step, left) {
  const now = steps[step];
  const full = [now.approach, now.line, now.tail].reduce((sum, line) => sum + (line ? lineLength(line) : 0), 0);
  const share = full ? Math.min(1, left / full) : 0;
  // Dès qu'on est reparti, la pause du sommet est derrière soi.
  const pause = now.pause ?? 0;
  return (now.time - pause) * share + (full - left < 40 ? pause : 0) + steps.slice(step + 1).reduce((sum, s) => sum + s.time, 0);
}

export const formatDuration = (seconds) => {
  const min = Math.max(1, Math.round(seconds / 60));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
};
