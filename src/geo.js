// Géolocalisation : réveils espacés ou suivi continu, filtrage, cap et vitesse.
//
// Le GPS d'un téléphone bruite fortement à basse vitesse : le cap renvoyé par
// l'appareil est souvent nul ou absent skieur à l'arrêt. On le recalcule alors depuis le
// déplacement, mais seulement au-delà d'un seuil de vitesse — sinon la flèche
// tournoie sur place, ce qui est pire que pas de cap du tout.

const MAX_ACCURACY_M = 50;
// Au-delà, une position ne vient plus du GPS mais du réseau (antennes/Wi-Fi) : c'est la
// signature d'une « localisation approximative » (permission Android non « précise », ou GPS
// coupé). On le dit clairement plutôt que de rester sur un « signal imprécis » qui laisse
// croire à un GPS qui cherche encore.
const COARSE_ACCURACY_M = 300;
const HEADING_MIN_SPEED_MS = 0.7; // ~2,5 km/h
const SMOOTHING = 0.35;

const GOOD_ACCURACY_M = 20;       // assez bon pour rendormir le GPS sans attendre mieux
const SETTLE_MS = 6000;           // … ou ce qu'on laisse au signal pour s'affiner
const STALL_MS = 20000;
const STILL_MS = 60000;

export class Geolocator extends EventTarget {
  constructor() {
    super();
    this.wanted = false;    // l'application a besoin de positions
    this.pace = 15;         // secondes entre deux positions ; 0 : en continu ; null : éteint
    this.watchId = null;
    this.position = null;   // { lon, lat, accuracy, speed, measured, heading, timestamp }
    this.status = 'idle';   // idle | locating | imprecise | active | denied | error | unsupported
    this.message = '';
    this.previous = null;
    this.anchor = null;     // dernier endroit quitté : dit si l'on est immobile
    this.lastFixAt = 0;
    this.fails = 0;
  }

  get available() {
    return 'geolocation' in navigator;
  }

  get still() { return Boolean(this.anchor) && Date.now() - this.anchor.at > STILL_MS; }

  start() {
    if (!this.available) {
      this.#setStatus('unsupported', "Ce navigateur ne fournit pas la géolocalisation.");
      return;
    }
    if (this.wanted) { this.refresh(); return; }
    this.wanted = true;
    this.fails = 0;
    this.#setStatus('locating', 'Recherche du signal GPS…');
    if (this.pace !== null) this.#watch();
  }

  /** Change de rythme (voir pace.js) ; sortir de pause redemande une position aussitôt. */
  setPace(pace) {
    if (pace === this.pace) return;
    const paused = this.pace === null;
    this.pace = pace;
    if (!this.wanted) return;
    if (pace === null) this.#sleep();
    else if (paused) this.#watch();
    else if (pace === 0) { if (this.watchId == null) this.#watch(); }
    else if (this.status === 'active') this.#rest();
  }

  /** Une position tout de suite, sans attendre la prochaine. */
  refresh() {
    if (this.wanted && this.pace !== null && this.watchId == null) this.#watch();
  }

  stop() {
    this.wanted = false;
    this.#sleep();
    this.#setStatus('idle', '');
  }

  #watch() {
    this.#sleep();
    this.burst = { count: 0, since: 0 };
    this.watchId = navigator.geolocation.watchPosition(
      (pos) => this.#onPosition(pos),
      (err) => this.#onError(err),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 },
    );
    this.#guard();
  }

  /** Éteint le GPS jusqu'à la prochaine position. */
  #rest() {
    this.#sleep();
    const since = Date.now() - Math.max(this.lastFixAt, this.triedAt ?? 0);
    this.timer = setTimeout(() => this.#watch(), Math.max(1000, this.pace * 1000 - since));
  }

  #sleep() {
    if (this.watchId != null) navigator.geolocation.clearWatch(this.watchId);
    clearTimeout(this.timer);
    clearTimeout(this.stall);
    this.watchId = null;
  }

  // iOS en mode « app plein écran » (icône écran d'accueil) laisse parfois la veille de
  // position se figer sans erreur : plus aucune mise à jour n'arrive. On la relance.
  #guard() {
    clearTimeout(this.stall);
    this.stall = setTimeout(() => this.#missed(), STALL_MS);
  }

  /** Rien d'utilisable cette fois. On insiste un peu, puis on espace : sous un toit, chercher
   *  sans fin coûte plus cher que tout le reste. */
  #missed() {
    this.fails += 1;
    this.triedAt = Date.now();
    if (this.pace === 0 || this.fails < 3) this.#watch();
    else { this.#sleep(); this.timer = setTimeout(() => this.#watch(), Math.max(30, this.pace) * 1000); }
  }

  #setStatus(status, message) {
    // Rien de neuf : on ne re-notifie pas. Sans ça, une position grossière qui se répète à
    // l'identique redéclencherait le bandeau et le toast en boucle.
    if (status === this.status && message === this.message) return;
    this.status = status;
    this.message = message;
    this.dispatchEvent(new CustomEvent('status', { detail: { status, message } }));
  }

  #onPosition(pos) {
    const { longitude, latitude, accuracy, altitude, speed, heading } = pos.coords;
    // Une position à ±200 m ferait sauter le skieur d'une combe à l'autre.
    if (accuracy != null && accuracy > MAX_ACCURACY_M) {
      if (this.status !== 'active') {
        const coarse = accuracy > COARSE_ACCURACY_M;
        this.#setStatus(
          coarse ? 'imprecise' : 'locating',
          coarse
            ? `Localisation approximative (±${Math.round(accuracy)} m) — activez la localisation précise du navigateur dans les réglages Android.`
            : `Signal imprécis (±${Math.round(accuracy)} m)…`,
        );
      }
      return;
    }

    const speedMs = Number.isFinite(speed) && speed >= 0 ? speed : this.#speedFrom(longitude, latitude, pos.timestamp);
    let course = Number.isFinite(heading) ? heading : this.#courseFrom(longitude, latitude);
    if (speedMs != null && speedMs < HEADING_MIN_SPEED_MS) course = this.position?.heading ?? course;

    const now = Date.now();
    this.lastFixAt = now;
    this.fails = 0;
    if (!this.anchor || distanceMeters(this.anchor.lon, this.anchor.lat, longitude, latitude) > Math.max(20, accuracy ?? 0)) {
      this.anchor = { lon: longitude, lat: latitude, at: now };
    }
    this.previous = { lon: longitude, lat: latitude, timestamp: pos.timestamp };
    this.position = {
      lon: longitude,
      lat: latitude,
      accuracy: accuracy ?? null,
      altitude: Number.isFinite(altitude) ? altitude : null,
      speed: speedMs,
      measured: Number.isFinite(speed) && speed >= 0 ? speed : null, // par le GPS lui-même, sans lissage
      heading: course,
      timestamp: pos.timestamp,
    };

    if (this.status !== 'active') this.#setStatus('active', '');
    this.burst.count += 1;
    this.burst.since ||= now;
    if (this.pace && (accuracy <= GOOD_ACCURACY_M || this.burst.count >= 5 || now - this.burst.since >= SETTLE_MS)) this.#rest();
    else this.#guard();
    this.dispatchEvent(new CustomEvent('position', { detail: this.position }));
  }

  #onError(err) {
    const messages = {
      1: "Autorisation refusée. Activez la localisation pour cette page dans les réglages du navigateur.",
      2: 'Position indisponible. Essayez à ciel ouvert.',
      3: 'Délai dépassé en cherchant le signal GPS.',
    };
    if (err.code === 1) this.#sleep();
    // Un raté sous les sapins n'est pas une panne : la dernière position vaut encore.
    else if (this.status === 'active' && Date.now() - this.lastFixAt < 120000) { this.#missed(); return; }
    else this.#missed();
    this.#setStatus(err.code === 1 ? 'denied' : 'error', messages[err.code] ?? err.message);
  }

  #speedFrom(lon, lat, timestamp) {
    if (!this.previous) return null;
    const seconds = (timestamp - this.previous.timestamp) / 1000;
    if (seconds <= 0 || seconds > 30) return null;
    const raw = distanceMeters(this.previous.lon, this.previous.lat, lon, lat) / seconds;
    const before = this.position?.speed;
    return Number.isFinite(before) ? before + SMOOTHING * (raw - before) : raw;
  }

  #courseFrom(lon, lat) {
    if (!this.previous) return null;
    const d = distanceMeters(this.previous.lon, this.previous.lat, lon, lat);
    if (d < 3) return this.position?.heading ?? null;
    return bearing(this.previous.lon, this.previous.lat, lon, lat);
  }
}

export function distanceMeters(lon1, lat1, lon2, lat2) {
  const mPerDegLat = 111320;
  const mPerDegLon = mPerDegLat * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  const dx = (lon2 - lon1) * mPerDegLon;
  const dy = (lat2 - lat1) * mPerDegLat;
  return Math.hypot(dx, dy);
}

export function bearing(lon1, lat1, lon2, lat2) {
  const toRad = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * toRad) * Math.cos(lat2 * toRad);
  const x = Math.cos(lat1 * toRad) * Math.sin(lat2 * toRad)
    - Math.sin(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.cos((lon2 - lon1) * toRad);
  return (Math.atan2(y, x) * (180 / Math.PI) + 360) % 360;
}

export function formatDistance(meters) {
  if (!Number.isFinite(meters)) return '—';
  return meters < 1000
    ? `${Math.round(meters / 10) * 10} m`
    : `${(meters / 1000).toFixed(1).replace('.', ',')} km`;
}
