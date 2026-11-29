(function() {
  const isNode = typeof module !== 'undefined' && module.exports;

  let dnsLookup;
  let net;

  if (isNode) {
    dnsLookup = require('node:dns/promises').lookup;
    net = require('node:net');
  }

  function isPrivateIpv4(ip) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 127) return true; // Loopback 127.0.0.0/8
    if (a === 169 && b === 254) return true; // Link-local / Metadata 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  function extractMappedIpv4(ip) {
    const lower = ip.toLowerCase();
    if (!lower.startsWith('::ffff:')) return null;
    const suffix = lower.slice('::ffff:'.length);
    if (net && net.isIPv4(suffix)) {
      return suffix;
    }
    const hexParts = suffix.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      }
    }
    return null;
  }

  function isBlockedIp(ip) {
    const clean = ip.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
    if (net && net.isIPv4(clean)) {
      return isPrivateIpv4(clean);
    }
    if (clean === '::' || clean === '::1' || clean === '0:0:0:0:0:0:0:1' || clean === '0:0:0:0:0:0:0:0') {
      return true;
    }
    const mapped = extractMappedIpv4(clean);
    if (mapped) {
      return isPrivateIpv4(mapped);
    }
    // ULA fc00::/7, link-local fe80::/10, multicast ff00::/8
    if (/^(fc|fd|fe[89ab]|ff)/.test(clean)) {
      return true;
    }
    return false;
  }

  function isBlockedHostname(hostname) {
    const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!lower) return true;
    if (
      lower === 'localhost'
      || lower.endsWith('.localhost')
      || lower.endsWith('.local')
      || lower.endsWith('.internal')
      || lower === 'metadata'
    ) {
      return true;
    }
    if (net && net.isIP(lower)) {
      return isBlockedIp(lower);
    }
    return false;
  }

  async function validateTargetUrl(rawUrl, options = {}) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return { ok: false, status: 400, error: 'Missing required "url" query parameter' };
    }

    let parsed;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      return { ok: false, status: 400, error: 'Invalid target URL' };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, status: 403, error: 'Only http and https protocols are allowed' };
    }

    if (!options.allowPrivateTargets) {
      if (isBlockedHostname(parsed.hostname)) {
        return { ok: false, status: 403, error: 'Target host is not permitted' };
      }

      if (dnsLookup && !(net && net.isIP(parsed.hostname.replace(/^\[|\]$/g, '')))) {
        try {
          const addresses = await dnsLookup(parsed.hostname, { all: true });
          if (!addresses.length || addresses.some((entry) => isBlockedIp(entry.address))) {
            return { ok: false, status: 403, error: 'Target IP address is not permitted' };
          }
        } catch {
          return { ok: false, status: 502, error: 'Could not resolve target hostname' };
        }
      }
    }

    return { ok: true, url: parsed.href };
  }

  function safeProxyContentType(upstreamType) {
    const lower = String(upstreamType || '').toLowerCase();
    if (lower.includes('xml')) {
      if (lower.includes('application/rss+xml')) return 'application/rss+xml; charset=utf-8';
      if (lower.includes('application/atom+xml')) return 'application/atom+xml; charset=utf-8';
      return 'application/xml; charset=utf-8';
    }
    return 'text/plain; charset=utf-8';
  }

  const CACHE_TTL_MS = 5 * 60 * 1000;
  const MAX_CACHE_ENTRIES = 100;
  const serverCache = new Map();

  function getCachedServerResponse(url) {
    const entry = serverCache.get(url);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      serverCache.delete(url);
      return null;
    }
    return new Response(entry.body, {
      status: entry.status,
      headers: entry.headers
    });
  }

  function setCachedServerResponse(url, status, headers, bodyBuffer) {
    if (serverCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = serverCache.keys().next().value;
      serverCache.delete(oldestKey);
    }
    serverCache.set(url, {
      status,
      headers,
      body: bodyBuffer,
      expiresAt: Date.now() + CACHE_TTL_MS
    });
  }

  async function fetchWithSafeRedirects(targetUrl, options = {}) {
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const useCache = options.enableCache === true || (!options.disableCache && !options.fetchImpl);
    let currentUrl = targetUrl;
    let initialUrl = null;
    const maxRedirects = 5;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const check = await validateTargetUrl(currentUrl, options);
      if (!check.ok) {
        return new Response(check.error, {
          status: check.status,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' }
        });
      }

      if (hop === 0) {
        initialUrl = check.url;
        if (useCache) {
          const cached = getCachedServerResponse(initialUrl);
          if (cached) return cached;
        }
      }

      const upstream = await fetchImpl(check.url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(options.timeoutMs || 10000),
        headers: {
          Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1',
          'User-Agent': 'Feeddeck/1.0'
        }
      });

      if (upstream.status >= 300 && upstream.status < 400) {
        const location = upstream.headers.get('location');
        if (!location) {
          return new Response('Upstream redirect missing Location header', {
            status: 502,
            headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' }
          });
        }
        currentUrl = new URL(location, check.url).href;
        continue;
      }

      const contentType = safeProxyContentType(upstream.headers.get('content-type'));
      const headers = {
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff',
        'Date': new Date().toUTCString()
      };

      if (useCache && upstream.ok) {
        const bodyBuffer = await upstream.arrayBuffer();
        setCachedServerResponse(initialUrl, upstream.status, headers, bodyBuffer);
        return new Response(bodyBuffer, { status: upstream.status, headers });
      }

      return new Response(upstream.body, {
        status: upstream.status,
        headers
      });
    }

    return new Response('Too many redirects', {
      status: 502,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' }
    });
  }

  const proxyHandlerNode = async (dataPath, assetPath, request, options = {}) => {
    const rawUrl = request && request.query ? request.query.url : undefined;
    try {
      return await fetchWithSafeRedirects(rawUrl, options);
    } catch {
      return new Response('Upstream feed unavailable', {
        status: 502,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff'
        }
      });
    }
  };

  const proxyHandlerSw = (dataPath, assetPath, request) => {
    const requestUrl = request.url;

    const fetchAndCache = () => fetch(requestUrl)
      .then((networkResponse) => {
        if (networkResponse.ok) {
          return caches.open('data')
            .then((cache) => (cache ? cache.put(request, networkResponse.clone()) : undefined))
            .then(() => networkResponse);
        }
        return networkResponse;
      });

    return caches.open('data').then((cache) => {
      if (!cache) {
        return fetchAndCache();
      }
      return cache.match(request).then((cachedResponse) => {
        if (cachedResponse) {
          const cachedDate = Date.parse(cachedResponse.headers.get('date') || '');
          const isStale = Number.isNaN(cachedDate) || (Date.now() - cachedDate > 60000);
          if (isStale) {
            fetchAndCache().catch(() => {});
          }
          return cachedResponse;
        }
        return fetchAndCache().catch(() => new Response('Feed unavailable offline', {
          status: 502,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        }));
      });
    });
  };

  if (isNode) {
    module.exports = {
      handler: proxyHandlerNode,
      validateTargetUrl: validateTargetUrl,
      isBlockedIp: isBlockedIp,
      safeProxyContentType: safeProxyContentType
    };
  } else {
    routes['proxy'] = proxyHandlerSw;
  }
})();
