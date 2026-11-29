const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Readable } = require('node:stream');

const { createApp } = require('../server.js');
const { FetchRouter } = require('../public/scripts/router.js');
const { convertFeedItemsToJSON, sanitize, safeUrl } = require('../public/scripts/routes/root.js');
const { validateTargetUrl, isBlockedIp, safeProxyContentType } = require('../public/scripts/routes/proxy.js');
const { ConcatStream, streamToString } = require('../public/scripts/platform/common.js');
const { FromWhatWGReadableStream, nodeReadStreamToWhatWGReadableStream } = require('../public/scripts/platform/node.js');

const ROOT_DIR = path.resolve(__dirname, '..');

async function startTestServer(options = {}) {
  const app = createApp(options);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test('SSR root route streams valid HTML and all static/SW assets return 200', async () => {
  const srv = await startTestServer();
  try {
    const rootRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.headers.get('content-type') || '', /^text\/html/);
    assert.equal(rootRes.headers.get('x-content-type-options'), 'nosniff');

    const html = await rootRes.text();
    assert.ok(html.startsWith('<!DOCTYPE html>'));
    assert.ok(html.includes('<html lang="en">'));
    assert.ok(html.includes('<h1>A Feed Reader</h1>'));
    assert.ok(html.includes('<main id="content"'));
    assert.ok(html.includes('Chrome Releases'));
    assert.ok(html.includes('id="itemTemplate"'));
    assert.ok(html.trimEnd().endsWith('</html>'));

    const staticPaths = [
      '/sw.js',
      '/manifest.json',
      '/data/columns.json',
      '/scripts/router.js',
      '/scripts/dot.js',
      '/scripts/DOMParser.js',
      '/scripts/platform/common.js',
      '/scripts/platform/web.js',
      '/scripts/routes/index.js',
      '/scripts/routes/root.js',
      '/scripts/routes/proxy.js',
      '/assets/templates/head.html',
      '/assets/templates/body.html',
      '/assets/templates/foot.html',
      '/assets/templates/item.html',
      '/assets/icon-192.png',
      '/assets/icon-512.png'
    ];

    for (const p of staticPaths) {
      const res = await fetch(`${srv.baseUrl}${p}`);
      assert.equal(res.status, 200, `Expected 200 for ${p}`);
      await res.arrayBuffer();
    }

    const favRes = await fetch(`${srv.baseUrl}/favicon.ico`);
    assert.equal(favRes.status, 204);
  } finally {
    await srv.close();
  }
});

test('/proxy rejects missing, malformed, disallowed-scheme, and SSRF targets', async () => {
  const srv = await startTestServer();
  try {
    const missing = await fetch(`${srv.baseUrl}/proxy`);
    assert.equal(missing.status, 400);

    const invalid = await fetch(`${srv.baseUrl}/proxy?url=not-a-url`);
    assert.equal(invalid.status, 400);

    for (const blockedUrl of [
      'file:///etc/passwd',
      'ftp://example.com/feed.xml',
      'http://127.0.0.1:8080/data/columns.json',
      'http://localhost/secret',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/internal',
      'http://192.168.1.1/admin',
      'http://172.16.0.5/status',
      'http://[::1]/local',
      'http://[::ffff:127.0.0.1]/local'
    ]) {
      const res = await fetch(`${srv.baseUrl}/proxy?url=${encodeURIComponent(blockedUrl)}`);
      assert.equal(res.status, 403, `Expected 403 for ${blockedUrl}, got ${res.status}`);
    }
  } finally {
    await srv.close();
  }
});

test('/proxy streams XML safely, strips text/html XSS content-type, and blocks redirect SSRF', async () => {
  assert.equal(isBlockedIp('127.0.0.1'), true);
  assert.equal(isBlockedIp('169.254.169.254'), true);
  assert.equal(isBlockedIp('10.20.30.40'), true);
  assert.equal(isBlockedIp('::ffff:127.0.0.1'), true);
  assert.equal(isBlockedIp('::ffff:7f00:1'), true);
  assert.equal(isBlockedIp('93.184.216.34'), false);

  assert.equal(safeProxyContentType('text/html'), 'text/plain; charset=utf-8');
  assert.equal(safeProxyContentType('application/javascript'), 'text/plain; charset=utf-8');
  assert.equal(safeProxyContentType('application/rss+xml; charset=utf-8'), 'application/rss+xml; charset=utf-8');

  const srvIp = await startTestServer({
    proxyOptions: {
      fetchImpl: async (url) => {
        if (url === 'https://93.184.216.34/rss') {
          return new Response('<rss><channel><item><title>OK</title></item></channel></rss>', {
            status: 200,
            headers: { 'content-type': 'application/rss+xml' }
          });
        }
        if (url === 'https://93.184.216.34/xss') {
          return new Response('<script>alert(1)</script>', {
            status: 200,
            headers: { 'content-type': 'text/html' }
          });
        }
        if (url === 'https://93.184.216.34/redir') {
          return new Response(null, {
            status: 302,
            headers: { location: 'http://127.0.0.1/admin' }
          });
        }
        return new Response('missing', { status: 404 });
      }
    }
  });

  try {
    const okRes = await fetch(`${srvIp.baseUrl}/proxy?url=${encodeURIComponent('https://93.184.216.34/rss')}`);
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get('content-type'), 'application/rss+xml; charset=utf-8');
    assert.equal(okRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((await okRes.text()).includes('<title>OK</title>'));

    const xssRes = await fetch(`${srvIp.baseUrl}/proxy?url=${encodeURIComponent('https://93.184.216.34/xss')}`);
    assert.equal(xssRes.status, 200);
    assert.equal(xssRes.headers.get('content-type'), 'text/plain; charset=utf-8');
    await xssRes.text();

    const redirRes = await fetch(`${srvIp.baseUrl}/proxy?url=${encodeURIComponent('https://93.184.216.34/redir')}`);
    assert.equal(redirRes.status, 403);
    await redirRes.text();

    const badCheck = await validateTargetUrl('http://0.0.0.0/');
    assert.equal(badCheck.ok, false);
    assert.equal(badCheck.status, 403);
  } finally {
    await srvIp.close();
  }
});

test('/proxy caches successful responses on the server across repeat requests', async () => {
  let fetchCalls = 0;
  const srv = await startTestServer({
    proxyOptions: {
      enableCache: true,
      fetchImpl: async () => {
        fetchCalls++;
        return new Response('<rss><channel><item><title>Cached</title></item></channel></rss>', {
          status: 200,
          headers: { 'content-type': 'application/rss+xml' }
        });
      }
    }
  });

  try {
    const target = encodeURIComponent('https://93.184.216.34/cached-feed');
    const r1 = await fetch(`${srv.baseUrl}/proxy?url=${target}`);
    assert.equal(r1.status, 200);
    assert.ok((await r1.text()).includes('Cached'));

    const r2 = await fetch(`${srv.baseUrl}/proxy?url=${target}`);
    assert.equal(r2.status, 200);
    assert.ok((await r2.text()).includes('Cached'));
    assert.equal(fetchCalls, 1);
  } finally {
    await srv.close();
  }
});

test('feed parser parses RSS & Atom safely and neutralizes XSS payloads', () => {
  const rss = `<?xml version="1.0"?>
    <rss version="2.0"><channel>
      <item>
        <title>&lt;script&gt;alert(1)&lt;/script&gt;</title>
        <link>javascript:alert(1)</link>
        <guid>id-"1"</guid>
        <pubDate>2026-01-01</pubDate>
      </item>
    </channel></rss>`;

  const rssItems = convertFeedItemsToJSON(rss);
  assert.equal(rssItems.length, 1);
  assert.equal(rssItems[0].title, '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(rssItems[0].link, '#');
  assert.equal(rssItems[0].guid, 'id-&quot;1&quot;');

  const atom = `<?xml version="1.0"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title>Atom Post</title>
        <id>urn:uuid:123</id>
        <updated>2026-01-02</updated>
        <link rel="replies" href="https://example.com/replies" />
        <link rel="alternate" href="https://example.com/post" />
      </entry>
    </feed>`;

  const atomItems = convertFeedItemsToJSON(atom);
  assert.equal(atomItems.length, 1);
  assert.equal(atomItems[0].title, 'Atom Post');
  assert.equal(atomItems[0].link, 'https://example.com/post');

  assert.deepEqual(convertFeedItemsToJSON('<html><body>Not a feed</body></html>'), []);
  assert.deepEqual(convertFeedItemsToJSON(''), []);
  assert.equal(safeUrl('javascript:alert(1)'), '#');
  assert.equal(safeUrl('https://example.com/a?x=1&y=2'), 'https://example.com/a?x=1&y=2');
  assert.equal(sanitize('<"test">'), '&lt;&quot;test&quot;&gt;');
});

test('FetchRouter registers GET and POST independently and extracts params without mutating routes', () => {
  const router = new FetchRouter();
  router.get('/items/:id', () => 'get-item');
  router.post('/items/:id', () => 'post-item');

  const getMatch = router.findRoute(new URL('http://localhost/items/42'), 'GET');
  const postMatch = router.findRoute(new URL('http://localhost/items/99'), 'POST');
  assert.equal(getMatch.callback(), 'get-item');
  assert.deepEqual(getMatch.params, { id: '42' });
  assert.equal(postMatch.callback(), 'post-item');
  assert.deepEqual(postMatch.params, { id: '99' });

  // Re-matching GET retains its own params cleanly.
  const getMatch2 = router.findRoute(new URL('http://localhost/items/7'), 'GET');
  assert.deepEqual(getMatch2.params, { id: '7' });
  assert.deepEqual(getMatch.params, { id: '42' });
});

test('stream adapters handle multi-byte UTF-8 and stream errors cleanly', async () => {
  const concat = new ConcatStream();
  const encoder = new TextEncoder();
  const emojiBytes = encoder.encode('Hello 💯 Feeddeck');
  const part1 = emojiBytes.slice(0, 7); // Splits inside 4-byte 💯 UTF-8 sequence
  const part2 = emojiBytes.slice(7);

  const s1 = new ReadableStream({
    start(c) {
      c.enqueue(part1);
      c.close();
    }
  });
  const s2 = new ReadableStream({
    start(c) {
      c.enqueue(part2);
      c.close();
    }
  });

  s1.pipeTo(concat.writable, { preventClose: true })
    .then(() => s2.pipeTo(concat.writable));

  const nodeStream = new FromWhatWGReadableStream({}, concat.readable);
  const chunks = [];
  for await (const chunk of nodeStream) {
    chunks.push(chunk);
  }
  assert.equal(Buffer.concat(chunks).toString('utf8'), 'Hello 💯 Feeddeck');

  const text = await streamToString(new ReadableStream({
    start(c) {
      c.enqueue('Stream ');
      c.enqueue(encoder.encode('works'));
      c.close();
    }
  }));
  assert.equal(text, 'Stream works');

  // Verify nodeReadStreamToWhatWGReadableStream propagates stream errors via controller.error
  const failingNodeStream = new Readable({
    read() {
      this.destroy(new Error('boom'));
    }
  });
  const webStream = nodeReadStreamToWhatWGReadableStream(failingNodeStream);
  await assert.rejects(() => webStream.getReader().read(), /boom/);
});

test('Service Worker executes in isolated VM, caches assets, streams / with cached feeds, and caches /proxy', async () => {
  const cacheStore = new Map();
  const makeCache = (name) => {
    if (!cacheStore.has(name)) cacheStore.set(name, new Map());
    const store = cacheStore.get(name);
    return {
      async match(req) {
        const key = typeof req === 'string' ? req : req.url;
        const found = store.get(key);
        return found ? found.clone() : undefined;
      },
      async put(req, res) {
        const key = typeof req === 'string' ? req : req.url;
        store.set(key, res.clone());
      },
      async addAll(urls) {
        for (const u of urls) {
          const r = await mockFetch(u);
          store.set(new URL(u, 'https://feeddeck.test').href, r.clone());
        }
      }
    };
  };

  const mockFetch = async (input) => {
    const urlStr = typeof input === 'string' ? new URL(input, 'https://feeddeck.test').href : input.url;
    const parsed = new URL(urlStr);
    if (parsed.pathname.startsWith('/assets/') || parsed.pathname.startsWith('/data/')) {
      const diskPath = path.join(ROOT_DIR, 'public', parsed.pathname);
      const body = fs.readFileSync(diskPath);
      return new Response(body, { status: 200 });
    }
    if (parsed.pathname === '/proxy') {
      const xml = `<rss version="2.0"><channel><item><title>SW Cached Item</title><link>https://example.com/sw-item</link><guid>sw-1</guid><pubDate>2026-05-01</pubDate></item></channel></rss>`;
      return new Response(xml, { status: 200, headers: { 'Content-Type': 'application/rss+xml' } });
    }
    return new Response('Not found', { status: 404 });
  };

  const listeners = new Map();
  const context = {
    location: new URL('https://feeddeck.test/sw.js'),
    console,
    URL,
    Request: class SwRequest extends Request {
      constructor(input, init) {
        super(typeof input === 'string' && input.startsWith('/') ? `https://feeddeck.test${input}` : input, init);
      }
    },
    Response,
    ReadableStream,
    WritableStream,
    TransformStream,
    TextEncoder,
    TextDecoder,
    fetch: mockFetch,
    caches: {
      open: async (name) => makeCache(name),
      keys: async () => [...cacheStore.keys()],
      delete: async (k) => cacheStore.delete(k)
    },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    importScripts(...scripts) {
      for (const s of scripts) {
        const clean = s.split('?')[0].replace(/^\//, '');
        const code = fs.readFileSync(path.join(ROOT_DIR, 'public', clean), 'utf8');
        vm.runInContext(code, context, { filename: clean });
      }
    }
  };
  context.self = context;
  context.globalThis = context;
  vm.createContext(context);

  const swCode = fs.readFileSync(path.join(ROOT_DIR, 'public/sw.js'), 'utf8');
  vm.runInContext(swCode, context, { filename: 'sw.js' });

  // Run install lifecycle
  let installPromise;
  for (const fn of listeners.get('install') || []) {
    fn({ waitUntil(p) { installPromise = p; } });
  }
  await installPromise;

  // Dispatch /proxy fetch so SW caches a feed under its request URL
  const cols = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public/data/columns.json'), 'utf8'));
  const sampleProxyUrl = `https://feeddeck.test/proxy?url=${encodeURIComponent(cols[0].feedUrl)}`;
  let proxyResponsePromise;
  for (const fn of listeners.get('fetch') || []) {
    fn({
      request: new context.Request(sampleProxyUrl),
      respondWith(p) { proxyResponsePromise = p; }
    });
  }
  const proxyResp = await proxyResponsePromise;
  assert.equal(proxyResp.status, 200);
  assert.ok((await proxyResp.text()).includes('SW Cached Item'));

  // Dispatch / fetch and verify SW renders streamed HTML with the cached feed item!
  let rootResponsePromise;
  for (const fn of listeners.get('fetch') || []) {
    fn({
      request: new context.Request('https://feeddeck.test/'),
      respondWith(p) { rootResponsePromise = p; }
    });
  }
  const rootResp = await rootResponsePromise;
  assert.equal(rootResp.status, 200);
  assert.match(rootResp.headers.get('content-type') || '', /^text\/html/);
  const renderedHtml = await rootResp.text();
  assert.ok(renderedHtml.includes('SW Cached Item'));
  assert.ok(renderedHtml.includes('https://example.com/sw-item'));
  assert.ok(renderedHtml.includes('</html>'));
});
