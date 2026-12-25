// Prévisions en haut et en bas du domaine, par Open-Meteo (gratuit, sans clé, CORS ouvert).
//
// On demande toujours les mêmes deux points, écrits dans config/app.json : la position du
// skieur n'est jamais envoyée. Rien n'est téléchargé tant qu'on n'ouvre pas « Ma journée ».

const KEY = 'ski7laux.weather.v1';
const FIELDS = ['temperature_2m', 'apparent_temperature', 'snowfall', 'precipitation', 'wind_speed_10m', 'wind_gusts_10m', 'weather_code'];
const FRESH_MS = 30 * 60000;
const RETRY_MS = 60000;
const KEEP_MS = 12 * 3600000; // au-delà, des prévisions gardées trompent plus qu'elles n'aident
const HOUR = 3600000;
const [FIRST_H, LAST_H] = [8, 18]; // une journée de ski

export const GUST_KMH = 60;     // de quoi faire arrêter des télésièges
const COLD_C = -15;

/** Codes OMM → un dessin et un mot. */
const SKY = [
  [[0], 'sun', 'Grand soleil'], [[1, 2], 'suncloud', 'Éclaircies'], [[3], 'cloud', 'Couvert'],
  [[45, 48], 'fog', 'Brouillard'], [[51, 53, 55, 61, 63, 65, 80, 81, 82], 'rain', 'Pluie'],
  [[56, 57, 66, 67], 'rain', 'Pluie verglaçante'], [[71, 73, 75, 77, 85, 86], 'snow', 'Neige'],
  [[95, 96, 99], 'storm', 'Orage'],
];
export function skyOf(code) {
  const [, icon, label] = SKY.find(([codes]) => codes.includes(code)) ?? [null, 'cloud', 'Ciel variable'];
  return { icon, label };
}

/** Réponse d'Open-Meteo → [{ name, altitude, hours: [{ t, temp, feels, snow, rain, wind, gust, code }] }]. */
export function parseForecast(payload, points) {
  const list = Array.isArray(payload) ? payload : [payload];
  if (list.length !== points.length) throw new Error('réponse météo incomplète');
  return points.map(({ name, altitude }, i) => {
    const { time, ...h } = list[i].hourly;
    return {
      name, altitude,
      hours: time.map((t, k) => ({
        t: t * 1000, temp: h.temperature_2m[k], feels: h.apparent_temperature[k], snow: h.snowfall[k],
        rain: h.precipitation[k], wind: h.wind_speed_10m[k], gust: h.wind_gusts_10m[k], code: h.weather_code[k],
      })).filter((x) => Number.isFinite(x.temp)),
    };
  });
}

/** Les heures de ski qui restent aujourd'hui, ou celles de demain une fois la journée finie. */
export function skiHours(hours, now = Date.now()) {
  const day = (offset) => {
    const d = new Date(now);
    d.setDate(d.getDate() + offset);
    return hours.filter(({ t }) => {
      const at = new Date(t);
      return at.toDateString() === d.toDateString() && at.getHours() >= FIRST_H && at.getHours() < LAST_H && t + HOUR > now;
    });
  };
  const rest = day(0);
  // La dernière heure n'est plus une journée de ski : on regarde déjà demain.
  return rest.length > 1 ? { day: 'aujourd’hui', hours: rest } : { day: 'demain', hours: day(1) };
}

const clock = (t) => `${new Date(t).getHours()} h`;
const peak = (hours, key, sign = 1) => hours.reduce((a, b) => ((b[key] - a[key]) * sign > 0 ? b : a));

/** Ce qu'il faut retenir, en phrases ; `true` en tête : à prendre au sérieux. */
export function advice(points, now = Date.now()) {
  const out = [];
  const [top] = points;
  const { hours } = skiHours(top.hours, now);
  if (!hours.length) return out;
  const gust = peak(hours, 'gust');
  if (gust.gust >= GUST_KMH) out.push([true, `Vent fort en haut : rafales à ${Math.round(gust.gust)} km/h vers ${clock(gust.t)}. Des remontées peuvent s’arrêter.`]);
  const cold = peak(hours, 'feels', -1);
  if (cold.feels <= COLD_C) out.push([true, `Froid vif en haut : ressenti ${degrees(cold.feels)} vers ${clock(cold.t)}.`]);
  const fog = hours.filter((x) => [45, 48].includes(x.code));
  if (fog.length) out.push([true, `Brouillard possible en haut vers ${clock(fog[0].t)} : on y voit mal le relief.`]);
  for (const p of points) {
    const s = skiHours(p.hours, now).hours;
    const snow = s.reduce((sum, x) => sum + (x.snow ?? 0), 0);
    if (snow >= 1) { out.push([false, `Neige : environ ${Math.round(snow)} cm ${p === top ? 'en haut' : 'aux villages'} dans la journée.`]); break; }
  }
  const low = points.at(-1);
  if (low !== top && skiHours(low.hours, now).hours.some((x) => skyOf(x.code).icon === 'rain')) out.push([false, 'Pluie possible aux villages.']);
  return out;
}

export const degrees = (c) => `${String(Math.round(c) || 0).replace('-', '−')}°`;

export class Weather extends EventTarget {
  constructor({ url, points }, storage = globalThis.localStorage) {
    super();
    this.points = points;
    this.storage = storage;
    const query = new URLSearchParams({
      latitude: points.map((p) => p.lat).join(), longitude: points.map((p) => p.lon).join(), elevation: points.map((p) => p.altitude).join(),
      hourly: FIELDS.join(), timezone: 'Europe/Paris', timeformat: 'unixtime', forecast_days: '2',
    });
    this.url = `${url}?${query}`;
    this.data = null; // { at, points }
    this.failed = false;
    this.triedAt = 0;
    try {
      const kept = JSON.parse(storage?.getItem(KEY));
      if (kept?.points?.length === points.length) this.data = kept;
    } catch { /* rien de gardé */ }
  }

  /** Prévisions encore bonnes à montrer. */
  get usable() { return this.data && Date.now() - this.data.at < KEEP_MS ? this.data : null; }

  async refresh() {
    const now = Date.now();
    if (this.busy || (this.data && now - this.data.at < FRESH_MS) || now - this.triedAt < RETRY_MS) return;
    this.triedAt = now;
    this.busy = true;
    try {
      const res = await fetch(this.url, { referrerPolicy: 'no-referrer' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.data = { at: now, points: parseForecast(await res.json(), this.points) };
      this.failed = false;
      try { this.storage?.setItem(KEY, JSON.stringify(this.data)); } catch { /* quota plein */ }
    } catch {
      this.failed = true;
    }
    this.busy = false;
    this.dispatchEvent(new Event('change'));
  }
}
