// « Donner mon avis » : ouvre le formulaire indiqué dans config/app.json. Sans lien, pas de bouton.

import { VERSION } from './version.js';

/** Famille d'appareil, et rien de plus : de quoi comprendre un bug sans identifier personne. */
export function deviceName(agent = '') {
  if (/iPhone/.test(agent)) return 'iPhone';
  if (/iPad/.test(agent)) return 'iPad';
  return /Android/.test(agent) ? 'Android' : 'Ordinateur';
}

/** Adresse du formulaire ; `context` est le champ à préremplir avec la version et l'appareil. */
export function feedbackUrl({ url, context } = {}, agent = '') {
  if (!url) return null;
  const link = new URL(url);
  if (context) link.searchParams.set(context, `Ski7Laux ${VERSION}, ${deviceName(agent)}`);
  return link.href;
}
