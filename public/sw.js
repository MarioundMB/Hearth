/* Hearth – Service Worker

   Nur zwei Aufgaben: Push-Benachrichtigungen anzeigen und, wenn der Server
   nicht erreichbar ist, eine Offline-Seite statt der Fehlerseite des
   Browsers. Kein Caching von Daten: Seitenaufrufe gehen immer ans Netz,
   alles andere (Skripte, Daten) fasst der Service Worker gar nicht an. */
'use strict';
const CACHE = 'hearth-offline-v1';
const OFFLINE = '/offline.html';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll([OFFLINE, '/icons/icon-192.png'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Nur Seitenaufrufe; bei Netzfehler die Offline-Seite.
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => caches.match(OFFLINE)));
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: 'Hearth', body: e.data ? e.data.text() : '' }; }
  const url = typeof d.url === 'string' && d.url.charAt(0) === '/' && d.url.charAt(1) !== '/' ? d.url : '/admin';
  e.waitUntil(self.registration.showNotification(d.title || 'Hearth', {
    body: d.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    requireInteraction: d.level === 'critical',
    silent: d.level === 'quiet',
    timestamp: d.ts || Date.now(),
    data: { url },
  }));
});

// Tippen öffnet die betroffene Stelle: ein offenes Hearth-Fenster wird
// dorthin geführt, sonst ein neues geöffnet.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/admin', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin !== self.location.origin) continue;
      await w.focus();
      if ('navigate' in w) return w.navigate(url);
      return undefined;
    }
    return self.clients.openWindow(url);
  })());
});
