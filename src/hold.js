// Bouton à maintenir : dans une poche, un simple appui part tout seul.

import { h, icon } from './dom.js';

const HOLD_MS = 900; // même durée que l'animation, dans app.css

export function holdButton(name, label, action) {
  let timer;
  const stop = () => { clearTimeout(timer); button.classList.remove('is-held'); };
  const button = h('button', {
    class: 'btn hold', type: 'button', 'aria-label': `${label} (appui long)`,
    onpointerdown: () => { button.classList.add('is-held'); timer = setTimeout(() => { stop(); action(); }, HOLD_MS); },
    onpointerup: stop, onpointerleave: stop, onpointercancel: stop, oncontextmenu: (e) => e.preventDefault(),
    onkeydown: (e) => { if (e.key === 'Enter' && !e.repeat) action(); },
  }, icon(name), label);
  return button;
}
