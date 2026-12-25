// État du domaine : lecture de data/status.json, vocabulaire et regroupements.
//
// Le fichier est relevé côté serveur (tools/fetch_status.py), donc toujours un peu en
// retard. L'application n'essaie pas de le cacher : l'âge du relevé est affiché partout, et
// passe à l'orange au-delà de `stale_after_min`.

/**
 * Les sept états de la station, ramenés à cinq allures. « À l'arrêt » et « Retardé » ne sont
 * pas « Fermé » : la remontée doit tourner aujourd'hui, ce n'est pas le même choix au pied
 * des pistes.
 */
export const STATES = {
  OPEN: { tone: 'open', label: 'Ouvert', feminine: 'Ouverte' },
  FORECAST: { tone: 'planned', label: 'Prévu', feminine: 'Prévue' },
  DELAYED: { tone: 'held', label: 'Retardé', feminine: 'Retardée' },
  STOPPED: { tone: 'held', label: "À l'arrêt", feminine: "À l'arrêt" },
  CLOSED: { tone: 'closed', label: 'Fermé', feminine: 'Fermée' },
  OUT_OF_PERIOD: { tone: 'unknown', label: 'Hors saison', feminine: 'Hors saison' },
};
const UNKNOWN = { tone: 'unknown', label: 'Inconnu', feminine: 'Inconnu' };

export const stateOf = (item) => STATES[item?.status] ?? UNKNOWN;
/** « Piste » et « remontée » sont féminines. */
export const stateLabel = (item) => stateOf(item).feminine;

export const LEVELS = {
  GREEN: { label: 'Verte', color: '#1f9d55' },
  BLUE: { label: 'Bleue', color: '#1d6fe0' },
  RED: { label: 'Rouge', color: '#dc2f3c' },
  BLACK: { label: 'Noire', color: '#15191e' },
};
export const NO_LEVEL = { label: '', color: '#7a5cc4' };
export const levelOf = (item) => LEVELS[item?.level] ?? NO_LEVEL;

const LIFT_TYPES = {
  SURFACE_LIFT: 'Téléski',
  MAGIC_CARPET: 'Tapis',
  CHAIRLIFT: 'Télésiège',
  DETACHABLE_CHAIRLIFT: 'Télésiège débrayable',
  COMBINED_CHAIR_GONDOLA_LIFT: 'Télémix',
};
export const liftType = (item) => LIFT_TYPES[item?.type] ?? 'Remontée';

const GROOMING = {
  GROOMED: 'Damée',
  PARTIALLY_GROOMED: 'Partiellement damée',
  MORNING_GROOMED: 'Damée du matin',
  EVENING_GROOMED: 'Damée du soir',
  H48_GROOMED: 'Damée il y a 48 h',
  GROOMING_FORECAST: 'Damage prévu',
  NOT_GROOMED: 'Non damée',
};
// « Non damée » est aussi la valeur par défaut du bulletin : elle n'apprend quelque chose
// que sur une piste ouverte.
export const groomingLabel = (item) => (item?.grooming === 'NOT_GROOMED' && item.status !== 'OPEN'
  ? '' : GROOMING[item?.grooming] ?? '');

/** Travaillée depuis la veille au soir. Damée il y a 48 h, elle a eu le temps de se défaire. */
const FRESH_GROOMING = ['GROOMED', 'PARTIALLY_GROOMED', 'MORNING_GROOMED', 'EVENING_GROOMED'];
export const isGroomed = (item) => FRESH_GROOMING.includes(item?.grooming);

/** « TSD Bouquetins » → « Bouquetins » : le sigle est redit par le type. */
export const shortName = (item) => item.name.replace(/^(TSDC|TSD|TSF|TK)\s+/, '');

export const hoursLabel = (item) => (item?.hours ?? [])
  .filter((h) => h.start && h.end)
  .map((h) => `${h.start} – ${h.end}`)
  .join(', ');

const ACTIVITIES = '202'; // piscine, VTT, luge : ni une piste ni une remontée
const SECTOR_ORDER = ['210', '208', '209', '204', '205', '206', '203', '207'];
const LEVEL_ORDER = ['GREEN', 'BLUE', 'RED', 'BLACK'];
const TONE_ORDER = ['open', 'planned', 'held', 'closed', 'unknown'];

const rank = (list, value) => { const i = list.indexOf(value); return i < 0 ? list.length : i; };

/**
 * Éléments groupés par secteur, filtrés. `kind` : 'lifts' ou 'trails'.
 * Les remontées sont triées par état ; les pistes par difficulté, puis par état.
 */
export function groupBySector(status, kind, { openOnly = false, level = null, groomed = false } = {}) {
  const items = (status?.items ?? []).filter((i) => i.kind === kind && i.sector !== ACTIVITIES);
  const sectors = [...new Set(items.map((i) => i.sector))]
    .sort((a, b) => rank(SECTOR_ORDER, a) - rank(SECTOR_ORDER, b));
  const byTone = (a, b) => rank(TONE_ORDER, stateOf(a).tone) - rank(TONE_ORDER, stateOf(b).tone);
  const byLevel = (a, b) => rank(LEVEL_ORDER, a.level) - rank(LEVEL_ORDER, b.level);
  const byName = (a, b) => shortName(a).localeCompare(shortName(b), 'fr');
  return sectors.map((id) => {
    const all = items.filter((i) => i.sector === id);
    return {
      id,
      name: status.sectors?.[id] ?? '',
      open: all.filter((i) => i.status === 'OPEN').length,
      total: all.length,
      items: all
        .filter((i) => (!openOnly || i.status === 'OPEN') && (!level || i.level === level) && (!groomed || isGroomed(i)))
        .sort((a, b) => (kind === 'trails' && byLevel(a, b)) || byTone(a, b) || byName(a, b)),
    };
  }).filter((sector) => sector.items.length);
}

/**
 * Compteur d'une famille. Les totaux officiels priment ; `planned` ne sert que lorsque rien
 * n'est ouvert, le matin tôt et le soir, où « 0/22 » seul ferait croire à une station fermée.
 */
export function summary(status, kind) {
  const counts = status?.counts?.[kind];
  if (!counts) return null;
  const sectors = new Set(['208', '209', '210']);
  const planned = status.items.filter((i) => i.kind === kind && i.status === 'FORECAST'
    && sectors.has(i.sector)).length;
  return { open: counts.open, total: counts.total, planned };
}

/** Risque d'avalanche le plus élevé annoncé. */
export function avalanche(status) {
  return (status?.avalanche ?? [])
    .filter((a) => Number(a.level) > 0)
    .sort((a, b) => Number(b.level) - Number(a.level))[0] ?? null;
}

/** Minutes écoulées depuis une date ISO ou un horodatage en millisecondes. */
export function ageMinutes(when, now = Date.now()) {
  const t = typeof when === 'number' ? when : Date.parse(when ?? '');
  return Number.isFinite(t) ? Math.max(0, (now - t) / 60000) : Infinity;
}

/** Durée écoulée, en clair. */
export function formatAge(minutes) {
  if (!Number.isFinite(minutes)) return 'date inconnue';
  if (minutes < 1) return "à l'instant";
  if (minutes < 60) return `il y a ${Math.floor(minutes)} min`;
  if (minutes < 24 * 60) return `il y a ${Math.floor(minutes / 60)} h`;
  const days = Math.floor(minutes / 1440);
  return `il y a ${days} jour${days > 1 ? 's' : ''}`;
}

export class StatusSource extends EventTarget {
  constructor({ url, refresh_s, stale_after_min }) {
    super();
    this.url = url;
    this.staleAfter = stale_after_min;
    this.period = refresh_s * 1000;
    this.data = null;
    this.byId = new Map();
    this.failed = false;
    this.lastTry = 0;
  }

  start() {
    setInterval(() => { if (!document.hidden) this.refresh(); }, this.period);
    // Le téléphone sort de la poche : c'est à cet instant que l'état doit être frais.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - this.lastTry > 15000) this.refresh();
    });
    return this.refresh();
  }

  async refresh() {
    this.lastTry = Date.now();
    try {
      const res = await fetch(this.url, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.data = await res.json();
      this.byId = new Map(this.data.items.map((i) => [i.id, i]));
      this.failed = false;
    } catch {
      this.failed = true;
    }
    this.dispatchEvent(new Event('change'));
  }

  get age() { return ageMinutes(this.data?.collected_at); }
  get stale() { return this.age > this.staleAfter; }
}
