// Panorama en grand : on le déplace d'un doigt, on l'agrandit de deux, comme une photo.
//
// Tout se résume à une échelle et à un décalage, bornés pour que l'image ne quitte jamais
// l'écran. L'image légère, déjà chargée par la liste, s'affiche tout de suite ; la pleine
// définition la remplace dès qu'elle est là, sans bouger la vue.

const MAX_ZOOM = 6; // par rapport à « l'image remplit la hauteur »

/** Skaping range la pleine définition à côté de la version « large ». */
export const fullSize = (url) => url.replace('/large/', '/');

export class PanViewer {
  constructor(frame) {
    this.frame = frame;
    this.pointers = new Map();
    this.view = { scale: 1, x: 0, y: 0 };
    this.lastTap = null;

    frame.addEventListener('pointerdown', (e) => this.#down(e));
    frame.addEventListener('pointermove', (e) => this.#move(e));
    for (const type of ['pointerup', 'pointercancel']) frame.addEventListener(type, (e) => this.#up(e));
    frame.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom(Math.exp(-e.deltaY * 0.0016), e.clientX, e.clientY);
    }, { passive: false });
    frame.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[e.key];
      if (step) { this.view.x += step[0]; this.view.y += step[1]; this.#apply(); e.preventDefault(); }
      if (e.key === '+' || e.key === '=') this.zoom(1.5);
      if (e.key === '-') this.zoom(1 / 1.5);
    });
    new ResizeObserver(() => { if (this.image) this.reset(); }).observe(frame);
  }

  open(url, alt) {
    this.close();
    const image = Object.assign(new Image(), { alt, draggable: false });
    this.image = image;
    image.addEventListener('load', () => { if (this.image === image) this.reset(); }, { once: true });
    image.src = url;
    this.frame.replaceChildren(image);

    const sharp = new Image();
    sharp.src = fullSize(url);
    // Remplacée une fois décodée : pas de passage au blanc pendant qu'on regarde.
    sharp.decode().then(() => { if (this.image === image) image.src = sharp.src; }).catch(() => {});
  }

  close() {
    this.image = null;
    this.pointers.clear();
    this.frame.replaceChildren();
  }

  get #size() {
    const { clientWidth: w, clientHeight: h } = this.frame;
    const ratio = this.image?.naturalWidth ? this.image.naturalWidth / this.image.naturalHeight : 1;
    // À l'échelle 1, l'image remplit la hauteur, ou la largeur si l'écran est plus allongé.
    const height = Math.max(h, w / ratio);
    return { w, h, iw: height * ratio, ih: height };
  }

  /** Vue de départ : plein écran, au milieu du panorama. */
  reset() {
    const { w, h, iw, ih } = this.#size;
    Object.assign(this.image.style, { width: `${iw}px`, height: `${ih}px` });
    this.view = { scale: 1, x: (w - iw) / 2, y: (h - ih) / 2 };
    this.#apply();
  }

  /** Agrandit autour d'un point de l'écran, qui reste sous le doigt. */
  zoom(factor, cx, cy) {
    if (!this.image) return;
    const box = this.frame.getBoundingClientRect();
    const px = (cx ?? box.left + box.width / 2) - box.left;
    const py = (cy ?? box.top + box.height / 2) - box.top;
    const { w, iw } = this.#size;
    const v = this.view;
    // On peut reculer jusqu'à voir le panorama entier, d'un bord à l'autre.
    const scale = Math.min(MAX_ZOOM, Math.max(Math.min(1, w / iw), v.scale * factor));
    v.x = px - ((px - v.x) * scale) / v.scale;
    v.y = py - ((py - v.y) * scale) / v.scale;
    v.scale = scale;
    this.#apply();
  }

  #apply() {
    const { w, h, iw, ih } = this.#size;
    const v = this.view;
    const clamp = (pos, view, size) => (size <= view ? (view - size) / 2 : Math.min(0, Math.max(view - size, pos)));
    v.x = clamp(v.x, w, iw * v.scale);
    v.y = clamp(v.y, h, ih * v.scale);
    this.image.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.scale})`;
  }

  #down(e) {
    if (e.button > 0 || !this.image) return;
    this.frame.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.moved = this.pointers.size > 1;
  }

  #move(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p || !this.image) return;
    const others = [...this.pointers].filter(([id]) => id !== e.pointerId).map(([, q]) => q);
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 3) this.moved = true;
    if (!others.length) {
      this.view.x += e.clientX - p.x;
      this.view.y += e.clientY - p.y;
      this.#apply();
    } else {
      const q = others[0];
      const before = Math.hypot(p.x - q.x, p.y - q.y);
      const after = Math.hypot(e.clientX - q.x, e.clientY - q.y);
      this.view.x += (e.clientX - p.x) / 2;
      this.view.y += (e.clientY - p.y) / 2;
      if (before > 0) this.zoom(after / before, (e.clientX + q.x) / 2, (e.clientY + q.y) / 2);
    }
    p.x = e.clientX;
    p.y = e.clientY;
  }

  #up(e) {
    if (!this.pointers.delete(e.pointerId) || this.moved || e.type === 'pointercancel') return;
    const tap = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    const last = this.lastTap;
    this.lastTap = tap;
    if (last && tap.t - last.t < 350 && Math.hypot(tap.x - last.x, tap.y - last.y) < 40) {
      this.lastTap = null;
      if (this.view.scale > 1.2) this.reset();
      else this.zoom(2.5, e.clientX, e.clientY);
    }
  }
}
