// Service worker « réseau d'abord » : toujours la dernière version quand il y a du réseau,
// et le dernier état connu quand il n'y en a pas — fréquent dans les combes.
//
// Seule exception, les tuiles IGN : elles ne changent pas d'une journée à l'autre, on les
// sert depuis la réserve. Une carte déjà vue reste donc visible hors réseau.

const CACHE = 'ski7laux-2026-12-25.8';
const TILES = 'ski7laux-tuiles-1';
const MAX_TILES = 1500;

const SHELL = [
  './', 'index.html', 'app.css', 'manifest.webmanifest', 'icon.svg',
  'src/main.js', 'src/dom.js', 'src/geo.js', 'src/group.js', 'src/guide.js', 'src/map.js', 'src/mqtt.js',
  'src/dayview.js', 'src/descent.js', 'src/feedback.js', 'src/hold.js', 'src/journal.js', 'src/pace.js', 'src/pocket.js', 'src/speed.js', 'src/panels.js', 'src/route.js', 'src/settings.js', 'src/status.js', 'src/version.js', 'src/viewer.js', 'src/weather.js',
  'vendor/maplibre-gl.css', 'vendor/maplibre-gl.js', 'vendor/maplibre-gl-shared.js', 'vendor/maplibre-gl-worker.js',
  'config/app.json', 'data/domain.json', 'data/status.json',
  'data/network.json', 'data/altitudes.bin', 'data/decor.json', 'data/places.json', 'data/relief.webp', 'data/alentours.webp',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'no-cache' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // Seulement nos réserves : tous les sites d'un même compte GitHub Pages partagent la
    // même origine, donc les mêmes caches. Effacer « tout ce qui n'est pas moi » viderait
    // ceux de ReliefLac.
    const old = (await caches.keys()).filter((k) => k.startsWith('ski7laux-') && k !== CACHE && k !== TILES);
    await Promise.all(old.map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.hostname === 'data.geopf.fr') event.respondWith(tile(event));
  else if (url.origin === self.location.origin) event.respondWith(networkFirst(event));
});

async function networkFirst(event) {
  const cache = await caches.open(CACHE);
  try {
    const fresh = await fetch(event.request, { cache: 'no-cache' });
    if (fresh.ok) event.waitUntil(cache.put(event.request, fresh.clone()));
    return fresh;
  } catch (error) {
    const cached = await cache.match(event.request);
    if (cached) return cached;
    throw error;
  }
}

async function tile(event) {
  const cache = await caches.open(TILES);
  const cached = await cache.match(event.request);
  if (cached) return cached;
  const fresh = await fetch(event.request);
  if (fresh.ok) event.waitUntil(cache.put(event.request, fresh.clone()).then(() => trim(cache)));
  return fresh;
}

let added = 0;
async function trim(cache) {
  added += 1;
  if (added % 50) return; // lister la réserve coûte cher : pas à chaque tuile
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_TILES)).map((k) => cache.delete(k)));
}
