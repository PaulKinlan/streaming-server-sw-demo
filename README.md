# Feeddeck (Streaming Server & Service Worker Demo)

A streaming feed reader PWA that shares templates, routing, and feed rendering logic between a Node.js Express server and a browser Service Worker using WhatWG Streams.

## Requirements

- Node.js `>=20.0.0` (uses native `fetch`, `Request`/`Response`, `TextEncoder`/`TextDecoder`, and WhatWG `ReadableStream`/`WritableStream`)

## Setup & Usage

```bash
# Install dependencies
npm ci

# Start the server (defaults to http://127.0.0.1:8080)
npm start

# Run automated tests (SSR streaming, /proxy SSRF/XSS checks, router, SW VM execution)
npm test

# Run syntax check
npm run check
```

Open `http://127.0.0.1:8080/` in a modern browser. On first visit, Express streams the HTML shell (`head.html` + `body.html` + `foot.html`), the client fetches configured RSS/Atom feeds via `/proxy`, and the Service Worker caches templates and feed responses so subsequent visits render streamed cached items directly from the Service Worker.

## Architecture

- `server.js` — Express 5 server exporting `createApp()` and streaming `/` and `/proxy`.
- `public/sw.js` — Service Worker pre-caching templates and intercepting `/` and `/proxy`.
- `public/scripts/platform/` — Shared `ConcatStream` / `streamToString` (`common.js`), Node stream bridges (`node.js`), and Service Worker Cache API adapters (`web.js`).
- `public/scripts/routes/` — Isomorphic `root` and `proxy` handlers shared between Express and the Service Worker.
- `public/scripts/DOMParser.js` — Service Worker XML `DOMParser` bundle built from `@xmldom/xmldom`.
- `public/assets/templates/` — Streaming `doT` templates (`head.html`, `body.html`, `foot.html`, `item.html`).
