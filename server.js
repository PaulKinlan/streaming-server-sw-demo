const express = require('express');
const path = require('node:path');
const common = require('./public/scripts/platform/common.js');
const node = require('./public/scripts/platform/node.js');
const routes = require('./public/scripts/routes/index.js');

function createApp(options = {}) {
  const app = express();
  const assetPath = options.assetPath || path.join(__dirname, 'public', 'assets') + path.sep;
  const dataPath = options.dataPath || path.join(__dirname, 'public', 'data') + path.sep;
  const publicDir = options.publicDir || path.join(__dirname, 'public');

  // Pre-warm templates asynchronously without crashing startup if files are customized later.
  common.getCompiledTemplate(`${assetPath}templates/head.html`).catch(() => {});
  common.getCompiledTemplate(`${assetPath}templates/body.html`).catch(() => {});

  app.use((req, res, next) => {
    const forwardedProto = req.get('X-Forwarded-Proto');
    const isLocalHost = req.hostname === 'localhost' || req.hostname === '127.0.0.1' || req.hostname === '::1';
    if (
      process.env.FORCE_HTTPS === 'true'
      && !isLocalHost
      && forwardedProto
      && !forwardedProto.split(',')[0].trim().startsWith('https')
    ) {
      res.redirect(301, `https://${req.hostname}${req.url}`);
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  app.get('/favicon.ico', (req, res) => {
    res.status(204).end();
  });

  app.get('/', (req, res, next) => {
    routes['root'](dataPath, assetPath)
      .then((response) => {
        res.status(Number(response.status) || 200);
        const contentType = response.headers.get('content-type') || 'text/html; charset=utf-8';
        res.setHeader('Content-Type', contentType);
        node.responseToExpressStream(res, response.body);
      })
      .catch(next);
  });

  app.get('/proxy', (req, res, next) => {
    routes['proxy'](dataPath, assetPath, req, options.proxyOptions)
      .then((response) => {
        res.status(Number(response.status) || 200);
        const contentType = response.headers.get('content-type') || 'text/plain; charset=utf-8';
        res.setHeader('Content-Type', contentType);
        node.responseToExpressStream(res, response.body);
      })
      .catch(next);
  });

  app.use(express.static(publicDir));

  app.use((err, req, res, _next) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    res.status(500).type('text/plain').send('Internal Server Error');
  });

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 8080;
  const host = process.env.HOST || '127.0.0.1';
  const app = createApp();
  app.listen(port, host, () => {
    console.log(`Feeddeck streaming server listening at http://${host}:${port}`);
  });
}

module.exports = { createApp };
