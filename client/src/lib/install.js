// Installing Project Tracker as an app (Android, iPhone / iPad, desktop Chrome / Edge).
let deferred = null;
const listeners = new Set();
const notify = () => listeners.forEach(fn => fn());

export const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isAndroid = () => /android/i.test(navigator.userAgent);
export const canPrompt = () => !!deferred;
export const onInstallChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

// Ask the browser to install the app; false when the browser has no install prompt to offer (iPhone: Share → Add to Home Screen).
export async function promptInstall() {
  if (!deferred) return false;
  const e = deferred; deferred = null; notify();
  e.prompt();
  const choice = await e.userChoice.catch(() => null);
  return choice?.outcome === 'accepted';
}

export function setupInstall() {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; notify(); });
  window.addEventListener('appinstalled', () => { deferred = null; notify(); });
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {}); });
  }
}

// Clean start for a stuck app: forget the offline copy and the service worker, then load fresh from the server.
export async function resetApp() {
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
    for (const r of regs) { r.active?.postMessage('reset'); await r.unregister(); }
    if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
  } catch { /* nothing more to clear */ }
  location.replace('/?fresh=' + Date.now());
}
