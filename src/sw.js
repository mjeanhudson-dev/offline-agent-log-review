// Keeps a copy of File Review on the device so the installed app opens with no internet.
// Same-site files only. Nothing you choose to review passes through here or is stored.
const CACHE = 'file-review-CACHE_VERSION';
const FILES = CACHE_FILES;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key.startsWith('file-review-') && key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then(hit => hit || fetch(request).catch(() =>
      request.mode === 'navigate' ? caches.match('./index.html') : Response.error())));
});
