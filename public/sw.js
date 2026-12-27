self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => e.waitUntil((async () => {
  let body = 'Tap to open your board.';
  try { const r = await (await caches.open('board')).match('/mine'); if (r) body = await r.text(); } catch {}
  await self.registration.showNotification("Today's puzzles are out", { body, icon: '/icon-192.png', badge: '/icon-192.png', tag: 'daily' });
})()));
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    for (const c of await self.clients.matchAll({ type: 'window' })) if (new URL(c.url).pathname === '/') return c.focus();
    return self.clients.openWindow('/');
  })());
});
