// Mesure d'une descente : vitesse du moment, maximum, moyenne. Aucun affichage ici.
//
// La vitesse vient d'abord du GPS lui-même (effet Doppler), bien plus juste que l'écart entre
// deux positions. C'est une vitesse au sol, à plat : sur une pente de 30 %, la vitesse le long
// de la neige est 4 % plus haute.

import { distanceMeters } from './geo.js';

const START_MS = 1.8;        // 6,5 km/h : au-delà, on glisse
const STOP_MS = 0.8;
const ABSURD_MS = 55;        // 198 km/h : une erreur de GPS, pas un skieur
const GAP_S = 5;             // sans position plus longtemps : signal perdu
const PAUSE_S = 180;         // immobile aussi longtemps : la descente est finie
const FLAT_M = 6;            // un plat ou une bosse en fin de piste compte encore
const CLIMB_M = 25;          // remonté d'autant : on est sur une remontée mécanique

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) / 2)];

export class Descent {
  /** `altitudeAt(lon, lat)` : altitude du terrain, ou null. Celle du GPS est trop bruitée. */
  constructor(altitudeAt = () => null) {
    this.altitudeAt = altitudeAt;
    this.state = 'ready'; // ready | running | done
    this.speed = 0;
    this.window = [];
    this.last = null;
    this.run = { max: 0, distance: 0, moving: 0, lost: 0, start: null, end: null, top: null, low: null };
  }

  get average() { return this.run.moving ? this.run.distance / this.run.moving : 0; }
  get drop() { return this.run.top == null ? null : Math.max(0, this.run.top - this.run.low); }

  /** Ajoute une position de Geolocator ; renvoie l'état. */
  push({ lon, lat, timestamp, measured }) {
    if (this.state === 'done') return this.state;
    const { last } = this;
    const dt = last ? (timestamp - last.timestamp) / 1000 : 0;
    if (last && dt < 0.2) return this.state;
    const moved = last ? distanceMeters(last.lon, last.lat, lon, lat) : 0;
    const gap = dt > GAP_S;
    let speed = measured ?? (last && !gap ? moved / dt : null);
    if (speed > ABSURD_MS) speed = null;
    this.last = { lon, lat, timestamp };
    if (gap) this.window = [];
    if (speed != null) this.window = [...this.window, speed].slice(-3);
    // Médiane de trois mesures : un seul point aberrant ne fait pas un record.
    this.speed = this.window.length ? median(this.window) : 0;

    if (this.state === 'ready') this.#wait(lon, lat, timestamp);
    else this.#track({ lon, lat, timestamp, dt, moved, gap, speed });
    return this.state;
  }

  #wait(lon, lat, timestamp) {
    if (!this.anchor || this.speed < STOP_MS) this.anchor = { lon, lat };
    // Les deux à la fois : à l'arrêt, le GPS invente l'un ou l'autre, rarement les deux.
    if (this.window.length < 3 || this.speed < START_MS || distanceMeters(this.anchor.lon, this.anchor.lat, lon, lat) < 8) return;
    this.state = 'running';
    const top = this.altitudeAt(lon, lat);
    Object.assign(this.run, { start: timestamp, end: timestamp, max: this.speed, top, low: top });
    this.mark = { ...this.run };
  }

  #track({ lon, lat, timestamp, dt, moved, gap, speed }) {
    const { run } = this;
    if (gap) run.lost += dt;
    if (gap ? moved > 20 : this.speed > STOP_MS) {
      run.distance += gap || speed == null ? moved : speed * dt;
      run.moving += dt;
      run.end = timestamp;
    }
    if (this.window.length === 3) run.max = Math.max(run.max, this.speed);

    const z = this.altitudeAt(lon, lat);
    if (z != null) {
      run.top ??= z;
      run.low ??= z;
      if (z <= run.low + FLAT_M) {
        run.low = Math.min(run.low, z);
        this.mark = { ...run };
      } else if (z - run.low > CLIMB_M) {
        this.run = this.mark; // la montée ne compte pas dans la descente
        this.state = 'done';
        return;
      }
    }
    if (timestamp - run.end > PAUSE_S * 1000) this.state = 'done';
  }

  finish() { this.state = 'done'; }

  /** Ce qu'on garde, ou null si rien n'a vraiment été descendu. */
  result() {
    const { run } = this;
    if (!run.start || run.distance < 30) return null;
    return {
      at: run.start, max: run.max, average: this.average, distance: run.distance, drop: this.drop,
      seconds: (run.end - run.start) / 1000, lost: Math.round(run.lost),
    };
  }
}

export const kmh = (ms) => Math.round(ms * 3.6);
