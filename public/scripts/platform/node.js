const doT = require('../dot.js');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { Readable } = require('node:stream');

/*
  Node >=20 stream and template adapters using native WhatWG Streams & TextDecoder.
*/
function streamToString(stream) {
  const reader = stream.getReader();
  const encoder = new TextEncoder();
  const chunks = [];
  let totalLength = 0;

  function pull() {
    return reader.read().then(({ value, done }) => {
      if (done) {
        const merged = new Uint8Array(totalLength);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return new TextDecoder().decode(merged);
      }

      const bytes = typeof value === 'string'
        ? encoder.encode(value)
        : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      chunks.push(bytes);
      totalLength += bytes.byteLength;
      return pull();
    });
  }

  return pull();
}

const sendStream = (stream, last, res) => {
  stream.on('data', (data) => {
    res.write(data);
  });

  return new Promise((resolve, reject) => {
    stream.on('end', () => {
      if (last) {
        res.end();
      }
      resolve();
    });

    stream.on('error', (err) => {
      res.end();
      reject(err);
    });
  });
};

const nodeReadStreamToWhatWGReadableStream = (stream) => {
  let settled = false;

  return new ReadableStream({
    start(controller) {
      stream.on('data', (data) => {
        if (!settled) {
          controller.enqueue(data);
        }
      });
      stream.on('error', (error) => {
        if (!settled) {
          settled = true;
          controller.error(error);
        }
      });
      stream.on('end', () => {
        if (!settled) {
          settled = true;
          controller.close();
        }
      });
    },
    cancel() {
      settled = true;
      stream.destroy();
    }
  });
};

class FromWhatWGReadableStream extends Readable {
  constructor(options, whatwgStream) {
    super(options);
    this._reader = whatwgStream.getReader();
    this._reading = false;
  }

  _read() {
    if (this._reading) return;
    this._reading = true;

    const pump = async () => {
      try {
        while (true) {
          const { value, done } = await this._reader.read();
          if (done) {
            this.push(null);
            return;
          }
          const chunk = typeof value === 'string'
            ? Buffer.from(value, 'utf8')
            : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          if (!this.push(chunk)) {
            this._reading = false;
            return;
          }
        }
      } catch (err) {
        this._reading = false;
        this.destroy(err);
      }
    };

    pump();
  }

  _destroy(err, callback) {
    this._reader.cancel(err).catch(() => {}).finally(() => callback(err));
  }
}

const loadTemplate = (templatePath) => {
  return Promise.resolve(nodeReadStreamToWhatWGReadableStream(fs.createReadStream(templatePath)));
};

const loadData = async (dataPath) => {
  const bytes = await fsp.readFile(dataPath);
  return new Response(bytes, {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
};

function compileTemplate(templatePath) {
  return loadTemplate(templatePath)
    .then((stream) => streamToString(stream))
    .then((template) => {
      const f = doT.compile(template, { node: true, evaluate: /\$\$(([^\$]+|\\.)+)\$\$/g });
      return (data) => nodeReadStreamToWhatWGReadableStream(f(data));
    });
}

const responseToExpressStream = (expressResponse, fetchResponseStream) => {
  if (!fetchResponseStream) {
    expressResponse.end();
    return;
  }

  const stream = new FromWhatWGReadableStream({}, fetchResponseStream);
  stream.on('error', () => {
    if (!expressResponse.headersSent) {
      expressResponse.status(502);
    }
    expressResponse.end();
  });
  stream.pipe(expressResponse, { end: true });
};

module.exports = {
  compileTemplate: compileTemplate,
  FromWhatWGReadableStream: FromWhatWGReadableStream,
  loadTemplate: loadTemplate,
  loadData: loadData,
  nodeReadStreamToWhatWGReadableStream: nodeReadStreamToWhatWGReadableStream,
  responseToExpressStream: responseToExpressStream,
  streamToString: streamToString,
  sendStream: sendStream
};
