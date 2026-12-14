'use strict';

const { webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

function loadEngine(overrides = {}, internals = []) {
  const read = file => readFileSync(join(__dirname,'..','src',file),'utf8');
  const scope = {
    crypto: webcrypto, TextDecoder, TextEncoder, Uint8Array, Uint32Array, DataView,
    ArrayBuffer, Blob, File, DecompressionStream, DOMException, AbortController,
    ReadableStream, performance, setTimeout, clearTimeout, ...overrides
  };
  scope.window = scope;
  let source = read('engine.js');
  for (const [token, file] of [['/*FILE_IO*/','file-io.js'], ['/*LARGE_HISTORY*/','large-history.js']]) {
    source = source.replace(token, () => read(file));
  }
  if (internals.length) {
    source = source.replace(/\}\)\(\);\s*$/, 'window.internal = {' + internals.join(',') + '};})();');
  }
  runInNewContext(source, scope, {filename:'engine.js'});
  return Object.assign({},scope.ReviewEngine,scope.internal);
}
module.exports={loadEngine};
