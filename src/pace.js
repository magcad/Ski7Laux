// Rythme du GPS. En continu, il vide une batterie que le froid a déjà entamée : on ne le
// laisse tourner que lorsqu'une seconde compte, et on le réveille de temps en temps sinon.

const NEAR_M = 150;

/**
 * Secondes entre deux positions ; 0 : en continu ; null : GPS éteint.
 * `pocket` : écran noir, position envoyée au groupe. `trip` : { tracked, off, lift, left, speed } du trajet lancé, ou null.
 */
export function gpsPace({ hidden, measuring, pocket, trip, mapVisible, sharing, far, still }) {
  if (measuring) return 0;
  // Le groupe suit en direct : 10 s, dont une que le GPS met à se réveiller.
  if (pocket) return far ? 120 : 9;
  // Écran éteint : les navigateurs coupent en général le GPS. Si l'un en laisse passer, on envoie.
  if (hidden) return sharing ? 30 : null;
  if (trip?.tracked) {
    if (trip.off) return 0; // sorti du tracé, ou position fausse : il faut trancher vite
    // Avant un changement d'étape, avec de quoi couvrir le chemin fait entre deux positions.
    if (trip.left != null && trip.left < NEAR_M + (trip.speed ?? 0) * 10) return trip.lift ? 5 : 0;
    return trip.lift || still ? 20 : 10;
  }
  if (far) return 120; // chez soi, sur la route : rien à suivre
  if (trip) return 30;
  if (mapVisible) return still ? 30 : 15;
  return sharing ? 30 : null; // dans une liste, seule la position partagée sert encore
}
