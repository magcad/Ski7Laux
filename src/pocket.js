// « Mode poche » : écran noir mais allumé, tactile neutralisé. Un téléphone verrouillé coupe
// le GPS et le réseau d'une page web ; c'est la seule façon de rester visible du groupe.

import { $, h } from './dom.js';
import { holdButton } from './hold.js';

export class Pocket {
  constructor(app) {
    this.app = app;
    this.node = $('pocket');
    this.node.addEventListener('cancel', (e) => e.preventDefault());
    this.node.addEventListener('close', () => this.#leave());
  }

  get open() { return this.node.open; }

  async start() {
    const { app } = this;
    this.node.replaceChildren(
      h('div', { class: 'pocket__text' },
        h('b', {}, 'Mode poche'),
        h('p', { id: 'pocket-state', role: 'status' }),
        h('p', {}, 'Ne verrouillez pas le téléphone : l’écran est noir et ne réagit plus, vous pouvez le ranger tel quel.'),
        h('p', { id: 'pocket-warn', hidden: true }, 'Ce téléphone refuse de rester allumé : il va se verrouiller, et le groupe ne verra plus que votre dernière position.')),
      holdButton('close', 'Maintenez pour revenir', () => this.node.close()));
    this.node.showModal();
    this.node.classList.remove('is-dim');
    this.dimming = setTimeout(() => this.node.classList.add('is-dim'), 6000);
    this.render();
    this.ticker = setInterval(() => this.render(), 10000);
    app.tune();
    await app.keepAwake();
    if (this.open) $('pocket-warn').hidden = Boolean(app.wake);
  }

  render() { if (this.open) $('pocket-state').textContent = this.app.sharingText(); }

  #leave() {
    clearInterval(this.ticker);
    clearTimeout(this.dimming);
    const { app } = this;
    app.keepAwake();
    app.tune();
    if (app.geo.position) app.onPosition(app.geo.position); // la carte n'a pas suivi entre-temps
  }
}
