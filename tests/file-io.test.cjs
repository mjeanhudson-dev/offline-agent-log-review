'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { loadEngine } = require('./load-engine.cjs');
const { fileChunks, sha256, read, fingerprint, compareFiles } =
  loadEngine({}, ['fileChunks', 'sha256', 'fingerprint', 'compareFiles']);
const MiB = 1024 * 1024;
const sha = data => createHash('sha256').update(data).digest('hex');

test('incremental SHA-256 handles unaligned views, splits, empty updates and padding', () => {
  const bytes = Buffer.alloc(1027);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i & 255;
  for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 1024]) {
    const data = bytes.subarray(3, 3 + length);
    for (const step of [1, 7, 61, 64, 65, 127, 193]) {
      const hash = sha256();
      for (let i = 0; i < data.length; i += step) {
        hash.update(data.subarray(i, i + step));
        hash.update(new Uint8Array());
      }
      assert.equal(hash.finish(), sha(data), 'Length ' + length + ', step ' + step);
    }
  }
});

test('chunks support small readers without slice and reject invalid sizes', async () => {
  const mock = { size: 5, arrayBuffer: async () => new Uint8Array([0, 1, 2, 3, 4]).buffer };
  const data = [];
  for await (const chunk of fileChunks(mock, null, 2)) data.push(Array.from(chunk));
  assert.deepEqual(data, [[0, 1], [2, 3], [4]]);
  for (const size of [NaN, -1, 0, 1.5, 33 * MiB]) {
    await assert.rejects(fileChunks(mock, null, size).next(), { name: 'RangeError' });
  }
  await assert.rejects(fingerprint({size: -1}), {name:'RangeError'});
  await assert.rejects(fingerprint({...mock, size: 4}), /size changed/);
  await assert.rejects(fingerprint({size: 2, slice: () => new Blob(['x'])}), /size changed/);
  await assert.rejects(read({size: 32 * MiB + 1}), {name:'RangeError'});
});

test('fingerprints files beyond the read cap one bounded chunk at a time', async () => {
  const bytes = new Uint8Array(MiB).fill(0xf3);
  const expected = createHash('sha256');
  const size = 32 * MiB + 123;
  let expectedStart = 0;
  const file = {
    size,
    slice(start, end) {
      assert.equal(start, expectedStart);
      assert.ok(end <= size && end - start <= MiB);
      expectedStart = end;
      const part = bytes.subarray(0, end - start);
      expected.update(part);
      return new Blob([part]);
    }
  };
  const progress = [];
  const result = await fingerprint(file, null, (...p) => progress.push(p));
  assert.equal(result.hash, expected.digest('hex'));
  assert.equal(expectedStart, size);
  assert.deepEqual(result.prefix, bytes.slice(0, 4096));
  assert.equal(result.prefix.buffer.byteLength, 4096);
  assert.deepEqual(progress.at(0), [0, size, 'Hashing']);
  assert.deepEqual(progress.at(-1), [size, size, 'Hashing']);
  assert.ok(progress.every(([done], i) => i === 0 || done > progress[i-1][0]));
});

test('empty and short files have exact hashes, prefixes and positional differences', async () => {
  for (const input of ['', 'a', 'abc']) {
    const {hash, prefix} = await fingerprint(new Blob([input]));
    assert.equal(hash, sha(input));
    assert.deepEqual(Buffer.from(prefix), Buffer.from(input));
  }
  for (const [a, b, first, changes] of [
    ['', '', -1, 0], ['', 'abc', 0, 3], ['abc', 'abc', -1, 0], ['abc', 'ab', 2, 1],
    ['aba', 'accde', 1, 4], ['xbcde', 'abcdy', 0, 2]
  ]) {
    for (const [x, y] of [[a, b], [b, a]]) {
      const progress = [];
      const result = await compareFiles(new Blob([x]), new Blob([y]), null, (...p) => progress.push(p));
      assert.deepEqual({...result}, {first, changes});
      const total = Math.max(a.length, b.length);
      assert.deepEqual(progress.at(-1), [total, total, 'Comparing']);
    }
  }
});

test('differences across slices and very long unmatched suffixes have 64-bit-safe offsets', async () => {
  const bytes = Buffer.alloc(2 * MiB + 1);
  const a = new Blob([bytes]);
  bytes[MiB] = bytes[2 * MiB] = 1;
  const result = await compareFiles(a, new Blob([bytes]));
  assert.deepEqual({...result}, {first: MiB, changes: 2});
  const huge = {size: 2 ** 32 + 17, slice(start, end) {
    assert.equal(start, 0, 'no reads of entirely unmatched chunks');
    return new Blob([new Uint8Array(end)]);
  }};
  const other = await compareFiles(new Blob([new Uint8Array(5)]), huge);
  assert.deepEqual({...other}, {first:5, changes:2 ** 32 + 12});
});

test('abort interrupts reads, fingerprinting and comparisons, including final callbacks', async () => {
  const bytes = new Blob([new Uint8Array(MiB + 7)]);
  for (const action of [fingerprint.bind(null,bytes),compareFiles.bind(null,bytes,bytes)]) {
    for (const stopAt of [0, MiB, bytes.size]) {
      const ctrl = new AbortController();
      await assert.rejects(action(ctrl.signal, done => {
        if (done === stopAt) ctrl.abort();
      }), {name:'AbortError'});
    }
  }
  let cancelled = false;
  class MockReader {
    readAsArrayBuffer() {}
    abort() { cancelled = true; this.onabort(); }
  }
  const ctrl = new AbortController();
  const task = loadEngine({FileReader:MockReader}).read(bytes,ctrl.signal);
  ctrl.abort();
  await assert.rejects(task,{name:'AbortError'});
  assert.equal(cancelled,true);
});
