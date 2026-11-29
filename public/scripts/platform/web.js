/*
  The web (Service Worker) versions of loading templates and data.
*/

var ASSET_CACHE_NAME = 'asset-cache';
var DATA_CACHE_NAME = 'data';

var loadTemplate = (path) => {
  return caches.open(ASSET_CACHE_NAME).then((cache) => {
    return cache.match(path).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse.body;
      }
      return fetch(path).then((networkResponse) => {
        if (!networkResponse.ok) {
          throw new Error(`Failed to load template ${path}: HTTP ${networkResponse.status}`);
        }
        return cache.put(path, networkResponse.clone()).then(() => networkResponse.body);
      });
    });
  });
};

var loadData = (path) => {
  return caches.open(DATA_CACHE_NAME).then((cache) => {
    return cache.match(path).then((cachedResponse) => {
      const networkFetch = fetch(path).then((networkResponse) => {
        if (networkResponse.ok) {
          return cache.put(path, networkResponse.clone()).then(() => networkResponse);
        }
        return networkResponse;
      });

      if (cachedResponse) {
        networkFetch.catch(() => {});
        return cachedResponse;
      }

      return networkFetch;
    });
  });
};

function compileTemplate(path) {
  return loadTemplate(path)
    .then((stream) => streamToString(stream))
    .then((template) => doT.compile(template, { node: false, evaluate: /\$\$(([^\$]+|\\.)+)\$\$/g }));
}
