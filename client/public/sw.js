// Project Tracker service worker: makes the app installable and keeps the app shell available.
// - API calls (/api/...) always go to the network and are never stored.
// - Built files (/assets/..., hashed names) are kept after the first load.
// - Pages: network first, but never wait more than 8 seconds when a saved copy exists (a slow or stuck
//   mobile connection must not leave the installed app on its splash screen); offline, the saved copy opens.
const SHELL = 'pt-shell-v3';
const ASSETS = 'pt-assets-v3';
const NAV_WAIT_MS = 8000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(['/', '/manifest.webmanifest', '/icon-192.png'])).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (![SHELL, ASSETS].includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

// A page served after a redirect cannot be handed to a navigation as is (Safari and Chrome refuse it and the
// app stays blank): copy it into a fresh response.
const clean = (res) => (res.redirected ? res.blob().then(body => new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })) : res);

// Built files are scripts, styles, fonts and images; an HTML answer for one is the app page served by mistake.
const isPage = (res) => /text\/html/i.test(res.headers.get('content-type') || '');

async function page(req) {
  const saved = await caches.match('/');
  const net = fetch(req).then(async (res) => {
    if (res.ok && res.type === 'basic' && isPage(res)) { const copy = res.clone(); caches.open(SHELL).then(c => c.put('/', copy)).catch(() => {}); }
    return clean(res);
  });
  if (!saved) return net.catch(() => Response.error());
  const late = new Promise(resolve => setTimeout(() => resolve(saved), NAV_WAIT_MS));
  return Promise.race([net.catch(() => saved), late]);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;
  if (req.mode === 'navigate') { e.respondWith(page(req)); return; }
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(caches.open(ASSETS).then(async c => {
      const hit = await c.match(req);
      if (hit && !isPage(hit)) return hit;
      if (hit) c.delete(req).catch(() => {}); // a page saved in place of a file: drop it
      const res = await fetch(req);
      if (res.ok && !isPage(res)) c.put(req, res.clone()).catch(() => {}); // keep only real files, never a page
      return res;
    }));
  }
});

// The page can ask for a clean start ("Reset app" on a stuck loading screen).
self.addEventListener('message', (e) => {
  if (e.data === 'reset') e.waitUntil((async () => { for (const k of await caches.keys()) await caches.delete(k); await self.registration.unregister(); })());
});
