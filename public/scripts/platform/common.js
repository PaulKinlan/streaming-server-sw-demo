if (typeof module !== 'undefined' && module.exports) {
  var doT = require('../dot.js');
  var nodePlatform = require('./node.js');
  var loadTemplate = nodePlatform.loadTemplate;
  var compileTemplate = nodePlatform.compileTemplate;
}

var templates = {};

function getCompiledTemplate(template) {
  if (template in templates) {
    return templates[template];
  }
  const compiledPromise = compileTemplate(template).catch((err) => {
    delete templates[template];
    throw err;
  });
  templates[template] = compiledPromise;
  return compiledPromise;
}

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

var ConcatStream = function() {
  let readableController;
  const writable = new WritableStream({
    write(chunk) {
      readableController.enqueue(chunk);
    },
    close() {
      readableController.close();
    },
    abort(reason) {
      readableController.error(
        reason instanceof Error ? reason : new Error(String(reason))
      );
    }
  });

  this.writable = writable;
  this.readable = new ReadableStream({
    start(controller) {
      readableController = controller;
    },
    abort(reason) {
      return writable.abort(reason);
    }
  });
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ConcatStream: ConcatStream,
    getCompiledTemplate: getCompiledTemplate,
    compileTemplate: compileTemplate,
    streamToString: streamToString
  };
}
