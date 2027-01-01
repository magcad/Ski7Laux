// Fréquentation : combien d'appareils ouvrent l'application chaque jour, et rien d'autre.
//
// Pas de serveur ni d'outil de mesure : l'application télécharge un fichier vide « du jour »
// posé dans les « releases » du dépôt, dont GitHub compte les téléchargements. Aucun
// identifiant, aucune page vue, aucun cookie n'est envoyé. Le téléphone retient seulement la
// date de son dernier passage, pour ne pas être compté deux fois dans la journée.

import { today } from './settings.js';

const REPO = 'magcad/Ski7Laux';
const SITE = 'magcad.github.io';
const FORGET_MS = 395 * 864e5; // treize mois, la durée conseillée par la CNIL

export const releaseTag = (year) => `frequentation-${year}`;
export const dayFile = (day) => `jour-${day}.txt`;
export const newFile = (year) => `nouveaux-${year}.txt`;

/** Fichiers à demander maintenant : aucun, celui du jour, ou aussi celui des nouveaux appareils. */
export function visitFiles({ last, refused = false, now = new Date() }) {
  const day = today(now);
  if (refused || last === day) return [];
  const known = last && now - new Date(last) < FORGET_MS;
  return known ? [dayFile(day)] : [dayFile(day), newFile(now.getFullYear())];
}

/** Réglage du navigateur « ne pas me suivre » : il vaut refus. */
const refuses = (nav) => nav.globalPrivacyControl === true || nav.doNotTrack === '1';

let busy = false;

export async function countVisit(settings, { nav = navigator, host = location.hostname, now = new Date() } = {}) {
  if (busy || host !== SITE || nav.webdriver || /bot|crawl|spider|headless/i.test(nav.userAgent)) return;
  const files = visitFiles({ last: settings.get('lastVisit'), refused: refuses(nav), now });
  if (!files.length) return;
  busy = true;
  try {
    for (const file of files) {
      // GitHub ne compte qu'une fois la même adresse demandée depuis la même connexion, or en
      // station beaucoup de téléphones partagent celle de leur opérateur (essai du 1er janvier
      // 2027 : 1 compté sur 6 sans numéro, 6 sur 6 avec). Ce numéro au hasard change à chaque
      // demande et n'est gardé nulle part : il n'identifie personne.
      const once = Math.random().toString(36).slice(2, 10);
      // `no-cors` : la réponse est illisible, et il n'y a rien à y lire.
      await fetch(`https://github.com/${REPO}/releases/download/${releaseTag(now.getFullYear())}/${file}?n=${once}`,
        { mode: 'no-cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
      settings.update({ lastVisit: today(now) }); // dès le premier : plutôt oublier que compter deux fois
    }
  } catch { /* hors réseau : au prochain passage */ } finally { busy = false; }
}
