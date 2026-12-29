const CACHE = 'fhrcar-service-offline-v3';
const OFFLINE = '/offline.html';
const DEFAULT_ICON = '/icons/icon-192x192.png';
const DEFAULT_BADGE = '/icons/icon-96x96.png';

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll([OFFLINE, DEFAULT_ICON, DEFAULT_BADGE, '/fhrcar-service-logo.svg']);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (
        key !== CACHE && (
          key.startsWith('fhrcar-cache-') ||
          key.startsWith('dody-crm-offline-') ||
          key.startsWith('fhrcar-service-offline-')
        )
      ) {
        await caches.delete(key);
      }
    }
    await self.clients.claim();
  })());
});

// Never store authenticated responses, API requests or CRM pages.
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || request.method !== 'GET') return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () =>
      (await caches.match(OFFLINE, { cacheName: CACHE })) ||
      new Response('FHRCAR Service memerlukan koneksi internet.', { status: 503 })
    ));
  } else if (url.pathname === DEFAULT_ICON || url.pathname === DEFAULT_BADGE) {
    event.respondWith(caches.match(url.pathname, { cacheName: CACHE }).then(hit => hit || fetch(request)));
  }
});

// Handle Web Push messages even when the browser or PWA is completely closed.
self.addEventListener('push', event => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { body: event.data.text() };
    }
  }

  const title = payload.title || 'FHRCAR Service CRM';
  const targetUrl = typeof payload.url === 'string' && payload.url.startsWith('/')
    ? payload.url
    : '/crm';
  const options = {
    body: payload.body || 'Ada pembaruan baru di CRM FHRCAR Service.',
    icon: payload.icon || DEFAULT_ICON,
    badge: payload.badge || DEFAULT_BADGE,
    tag: payload.tag || 'fhrcar-crm-notif',
    renotify: Boolean(payload.renotify ?? true),
    requireInteraction: Boolean(payload.requireInteraction),
    vibrate: payload.requireInteraction ? [250, 120, 250, 120, 250] : [180, 100, 180],
    data: {
      url: targetUrl,
      page: payload.page || null,
      id: payload.id || null,
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

// Focus an open CRM window or open a new one when a notification is clicked.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data || {};
  const targetUrl = typeof data.url === 'string' && data.url.startsWith('/')
    ? data.url
    : '/crm';
  const fullTargetUrl = new URL(targetUrl, self.location.origin).href;

  event.waitUntil((async () => {
    const windowClients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });

    for (const client of windowClients) {
      if (client.url.startsWith(self.location.origin) && 'focus' in client) {
        await client.focus();
        client.postMessage({
          type: 'FHRCAR_NOTIFICATION_CLICK',
          url: targetUrl,
          page: data.page || null,
        });
        return;
      }
    }

    if (self.clients.openWindow) {
      await self.clients.openWindow(fullTargetUrl);
    }
  })());
});

// Notify open clients if the browser rotates the push subscription endpoint.
self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => {
    const windowClients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });
    for (const client of windowClients) {
      client.postMessage({ type: 'FHRCAR_PUSH_SUBSCRIPTION_CHANGED' });
    }
  })());
});

