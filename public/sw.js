/* VERSION: 0.1.0 */
importScripts('/scripts/router.js');
importScripts('/scripts/dot.js');
importScripts('/scripts/DOMParser.js');
importScripts('/scripts/platform/web.js');
importScripts('/scripts/platform/common.js');
importScripts('/scripts/routes/index.js');
importScripts('/scripts/routes/root.js');
importScripts('/scripts/routes/proxy.js');

const assetPath = '/assets/';
const dataPath = '/data/';

const assetsToCache = [
  `${assetPath}templates/head.html`,
  `${assetPath}templates/foot.html`,
  `${assetPath}templates/body.html`,
  `${assetPath}templates/item.html`,
  `${dataPath}columns.json`
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(ASSET_CACHE_NAME)
      .then((cache) => cache.addAll(assetsToCache))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== ASSET_CACHE_NAME && key !== DATA_CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

/*
  Router logic.
*/
router.get(`${self.location.origin}/proxy`, (event) => {
  event.respondWith(routes['proxy'](dataPath, assetPath, event.request));
}, { urlMatchProperty: 'href' });

router.get(`${self.location.origin}/$`, (event) => {
  event.respondWith(routes['root'](dataPath, assetPath));
}, { urlMatchProperty: 'href' });
