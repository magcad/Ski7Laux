// « Mode poche » : écran noir mais allumé, tactile neutralisé. Un téléphone verrouillé coupe
// le GPS et le réseau d'une page web ; c'est la seule façon de rester visible du groupe.

import { $, h } from './dom.js';
import { holdButton } from './hold.js';

/** Trois notes. Le son doit être préparé pendant un appui, sinon le téléphone le refuse. */
class Chime {
  constructor() {
    const Audio = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    try { this.context = Audio && new Audio(); this.context?.suspend(); } catch { this.context = null; }
  }

  async play() {
    const { context } = this;
    if (!context) return;
    try {
      await context.resume();
      [880, 1175, 880].forEach((pitch, i) => {
        const [tone, volume, at] = [context.createOscillator(), context.createGain(), context.currentTime + i * 0.35];
        tone.frequency.value = pitch;
        volume.gain.setValueAtTime(0.5, at);
        volume.gain.exponentialRampToValueAtTime(0.001, at + 0.32);
        tone.connect(volume).connect(context.destination);
        tone.start(at);
        tone.stop(at + 0.34);
      });
      this.rest = setTimeout(() => context.suspend(), 1500);
    } catch { /* silencieux : le texte reste à l'écran */ }
  }

  close() { clearTimeout(this.rest); this.context?.close().catch(() => {}); this.context = null; }
}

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
        h('p', { id: 'pocket-home', role: 'status', hidden: true }),
        h('p', {}, 'Ne verrouillez pas le téléphone : l’écran est noir et ne réagit plus, vous pouvez le ranger tel quel.'),
        h('p', { id: 'pocket-warn', hidden: true }, 'Ce téléphone refuse de rester allumé : il va se verrouiller, et le groupe ne verra plus que votre dernière position.')),
      holdButton('close', 'Maintenez pour revenir', () => this.node.close()));
    this.node.showModal();
    this.#light(6000);
    this.chime = new Chime();
    this.render();
    this.ticker = setInterval(() => this.render(), 10000);
    app.tune();
    await app.keepAwake();
    if (this.open) $('pocket-warn').hidden = Boolean(app.wake);
  }

  render() {
    if (!this.open) return;
    $('pocket-state').textContent = this.app.sharingText();
    const text = this.app.returnShort();
    $('pocket-home').hidden = !text;
    $('pocket-home').textContent = text ?? '';
  }

  #light(ms) {
    clearTimeout(this.dimming);
    this.node.classList.remove('is-dim');
    this.dimming = setTimeout(() => this.node.classList.add('is-dim'), ms);
  }

  /** Se faire remarquer depuis une poche : l'iPhone ne vibre pas pour un site, d'où le son. */
  alert() {
    this.render();
    this.#light(60000);
    this.chime?.play();
  }

  #leave() {
    clearInterval(this.ticker);
    clearTimeout(this.dimming);
    this.chime?.close();
    const { app } = this;
    app.keepAwake();
    app.tune();
    if (app.geo.position) app.onPosition(app.geo.position); // la carte n'a pas suivi entre-temps
  }
}
