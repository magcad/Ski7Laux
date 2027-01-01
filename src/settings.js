// Réglages persistants.
//
// Le nom et le code du groupe vivent ici, sur l'appareil : rien n'est écrit dans le dépôt.

const STORAGE_KEY = 'ski7laux.settings.v1';

export const DEFAULTS = {
  basemap: 'plan',
  locate: false,       // position affichée au dernier usage : on la relance à l'ouverture
  maxLevel: 'BLUE',    // piste la plus difficile que le guidage peut proposer
  trip: null,          // trajet en cours, { day, to, from } : il survit à un rechargement
  home: null,          // village où rentrer le soir
  journal: null,       // bilan du jour (voir journal.js) : remis à zéro le lendemain
  seenMeets: [],       // rendez-vous déjà montrés
  lastVisit: null,     // jour du dernier passage compté (voir visit.js)
  memberId: null,
  memberName: '',
  groupCode: null,
  // Jour (AAAA-MM-JJ) pour lequel le partage est actif. Ce n'est pas un booléen, exprès : un
  // partage oublié le soir s'éteint de lui-même le lendemain.
  sharingDay: null,
};

export class Settings {
  constructor(storage = globalThis.localStorage) {
    this.storage = storage;
    // `runs` : vitesses enregistrées par les versions d'avant 2027, qu'on ne garde pas.
    const { runs, ...saved } = this.#load();
    this.values = { ...DEFAULTS, ...saved };
    if (runs !== undefined) this.update({});
  }

  get(key) { return this.values[key]; }

  update(partial) {
    Object.assign(this.values, partial);
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify(this.values));
    } catch {
      // Navigation privée ou quota plein : l'application reste utilisable, sans mémoire.
    }
  }

  #load() {
    try { return JSON.parse(this.storage.getItem(STORAGE_KEY)) ?? {}; } catch { return {}; }
  }
}

/** Jour local, au format AAAA-MM-JJ. */
export function today(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
