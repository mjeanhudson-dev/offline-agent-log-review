'use strict';

// Run with Node 20+ from the project root: node --test tests/engine.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { gzipSync } = require('node:zlib');

const root = join(__dirname, '..');
const source = readFileSync(join(root, 'src', 'engine.js'), 'utf8');
const fixture = readFileSync(join(root, 'example.jsonl'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const rpc = method => ({ jsonrpc: '2.0', id: 1, method });
const file = (data, name = 'log.jsonl') => new File([data], name);

// No DOM, network, plugin registry or module loader is needed by the scanner.
function loadEngine(overrides = {}) {
  const scope = {
    crypto: webcrypto, TextDecoder, TextEncoder, Uint8Array, Uint32Array, DataView,
    ArrayBuffer, Blob, File, DecompressionStream, DOMException, AbortController,
    ReadableStream, performance, setTimeout, clearTimeout, ...overrides
  };
  scope.window = scope;
  runInNewContext(source, scope, { filename: 'engine.js' });
  return scope.ReviewEngine;
}
const engine = loadEngine();

test('native and offline SHA-256 match Node at padding and chunk boundaries', async () => {
  const offline = loadEngine({ crypto: undefined });
  for (const n of [0, 1, 55, 56, 63, 64, 65, 544, 65536, 1048577]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => i & 255);
    const expected = sha(bytes);
    assert.equal(await engine.digest(bytes), expected, 'native length ' + n);
    assert.equal(await offline.digest(bytes), expected, 'offline length ' + n);
  }
});

test('file reads preserve binary bytes including invalid UTF-8', async () => {
  const bytes = Buffer.from([0, 0x80, 0xff, 0x41, 0]);
  assert.deepEqual(Buffer.from(await engine.read(file(bytes, 'sample.bin'))), bytes);
});

test('fixture counts are stable across renamed, rotated and compressed logs', async () => {
  for (const name of ['events.jsonl', 'events.old', 'events.jsonl.1', 'events.gz', 'events.jsongz']) {
    const gz = name.endsWith('gz');
    const data = gz ? gzipSync(fixture) : fixture;
    const result = await engine.scan(file(data, name));
    assert.equal(result.status, 'parsed', name);
    assert.equal(result.gzip, gz);
    assert.equal(result.hash, sha(data), 'fingerprint uses original bytes');
    assert.equal(result.kind, 'line');
    assert.equal(engine.labels.length, 13);
    assert.deepEqual(Array.from(result.counts), [1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0]);
    assert.deepEqual(Array.from(result.pos[5]), [3]);
  }
});

test('one wrapper and one match per JSON array item, with no raw fields in results', async () => {
  const privateMarker = 'DO_NOT_INCLUDE_IN_SUMMARY';
  const data = [
    { request: rpc('resources/read'), response: rpc('tools/call') },
    { message: rpc('tasks/get') },
    { payload: rpc('ping') },
    { data: rpc(privateMarker) },
    { response: { jsonrpc: '2.0', id: 3, result: privateMarker } },
    { note: JSON.stringify(rpc('tools/call')) },
    { message: { data: rpc('tools/call') } },
    { ...rpc('tools/call'), params: { arguments: '<b>' + privateMarker + '</b>' } }
  ];
  const result = await engine.scan(file(JSON.stringify(data), privateMarker + '.json'));
  assert.equal(result.kind, 'item');
  assert.deepEqual(Array.from(result.counts), [1, 1, 0, 0, 0, 0, 1, 1, 1, 1, 0, 2, 0]);
  assert.deepEqual(Array.from(result.pos[0]), [8]);
  assert.ok(!JSON.stringify(result).includes(privateMarker));
});

test('malformed JSONL is partial and preserves physical line numbers', async () => {
  const lines = ['\uFEFF' + JSON.stringify(rpc('tools/call')), '', '{bad json',
    ...Array(5).fill(JSON.stringify(rpc('tools/call')))];
  const result = await engine.scan(file(lines.join('\r\n')));
  assert.equal(result.status, 'partial');
  assert.equal(result.counts[0], 6);
  assert.deepEqual(Array.from(result.pos[0]), [1, 4, 5, 6]);
  assert.deepEqual(Array.from(result.pos[12]), [3]);
});

test('scripts remain inventory only even with JSON content and rotation suffixes', async () => {
  for (const name of ['run.sh', 'job.PY', 'task.py.old', 'task.sh.gz']) {
    const result = await engine.scan(file(name.endsWith('.gz') ? gzipSync(fixture) : fixture, name));
    assert.equal(result.status, 'inventory', name);
    assert.equal(result.script, true);
    assert.equal(result.counts.reduce((n, c) => n + c, 0), 0);
  }
});

test('truncated, nested or unsupported gzip never produces a clean scan', async () => {
  const gz = gzipSync(fixture);
  for (const data of [gz.subarray(0, -6), gzipSync(gz)]) {
    const result = await engine.scan(file(data, 'log.gz'));
    assert.equal(result.gzip, true);
    assert.equal(result.status, 'skipped');
    assert.ok(result.note.length);
  }
  const limited = loadEngine({ DecompressionStream: undefined });
  assert.equal((await limited.scan(file(gz, 'log.gz'))).status, 'skipped');
});

test('raw size is checked before reading and expanded gzip is bounded', async () => {
  const aboveLimit = 32 * 1024 * 1024 + 1;
  let touched = false;
  const raw = { size: aboveLimit, name: 'large.jsonl', arrayBuffer() { touched = true; } };
  assert.equal((await engine.scan(raw)).status, 'skipped');
  assert.equal(touched, false);
  const compressed = gzipSync(Buffer.alloc(aboveLimit));
  assert.equal((await engine.scan(file(compressed, 'large.gz'))).status, 'skipped');
});

test('record cap reports partial results', async () => {
  const result = await engine.scan(file('{}\n'.repeat(100001)));
  assert.equal(result.status, 'partial');
  assert.equal(result.counts[11], 100000);
  assert.ok(result.note.length);
});

test('pre-cancelled reads and scans reject with AbortError', async () => {
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(engine.read(file(fixture), ctl.signal), { name: 'AbortError' });
  await assert.rejects(engine.scan(file(fixture), ctl.signal), { name: 'AbortError' });
});

test('binary signatures override a misleading log filename', async () => {
  const sqlite = await engine.scan(file('SQLite format 3\x00SENSITIVE'));
  assert.equal(sqlite.format, 'SQLite');
  assert.equal(sqlite.status, 'inventory');
  assert.equal((await engine.scan(file('PK\x03\x04'))).format, 'ZIP');
  const script = await engine.scan(file('#!/bin/sh\n' + fixture));
  assert.equal(script.script, true);
  assert.equal(script.status, 'inventory');
});

test('labels malformed UTF-8 and oversized records without losing later lines', async () => {
  const bytes = Buffer.concat([Buffer.from([0xff,10]), Buffer.alloc(2097153, 97),
    Buffer.from('\n' + JSON.stringify(rpc('tools/call')))]);
  const result = await engine.scan(file(bytes));
  assert.equal(result.status, 'partial');
  assert.deepEqual(Array.from(result.pos[12]), [1,2]);
  assert.deepEqual(Array.from(result.pos[0]), [3]);
  const empty = await engine.scan(file('[]'));
  assert.equal(empty.status, 'parsed');
  assert.equal(empty.counts.reduce((x,y) => x+y), 0);
});

test('mid-scan cancellation stops line parsing and offline hashing', async () => {
  const ctl = new AbortController();
  const engineWithCancel = loadEngine({
    setTimeout(fn) { ctl.abort(); fn(); }
  });
  const results = engineWithCancel.scan(file('{}\n'.repeat(20000)), ctl.signal);
  await assert.rejects(results, {name:'AbortError'});
  const ctl2 = new AbortController();
  const offline = loadEngine({ crypto: undefined, setTimeout(fn) { ctl2.abort(); fn(); } });
  await assert.rejects(offline.digest(new Uint8Array(1048576),ctl2.signal),{name:'AbortError'});
});

test('rotated gzip keeps a fingerprint of its compressed bytes, even without Web Crypto', async () => {
  const bytes = gzipSync(fixture);
  const result = await loadEngine({crypto:undefined}).scan(file(bytes,'backup.old'));
  assert.equal(result.hash,sha(bytes));
  assert.equal(result.status,'parsed');
  assert.equal(result.format,'Gzip · JSONL');
});

test('read failures never echo private messages', async () => {
  const bad = {name:'A_PRIVATE_FILE',size: 10,arrayBuffer() { throw Error('PRIVATE_ERROR'); }};
  const result = await engine.scan(bad);
  assert.equal(result.status,'skipped');
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});

test('onRecord returns every position, with only allowlisted method names', async () => {
  const lines = Array(6).fill(rpc('tools/call')).concat([
    { payload: rpc('tasks/get') }, rpc('PRIVATE_METHOD'), { text: 'PRIVATE_MESSAGE' },
    { jsonrpc: '2.0', id: 3, error: { message: 'PRIVATE_ERROR' } }
  ]).map(v => JSON.stringify(v)).concat(['', '{']);
  const events = [];
  const result = await engine.scan(file(lines.join('\n')), null, (...args) => events.push(args));
  assert.deepEqual(events.slice(0,6), Array.from({length:6},(_,i)=>[i+1,0,'tools/call']));
  assert.deepEqual(events.slice(6), [[7,6,'tasks/get'],[8,8,''],[9,11,''],[10,10,''],[12,12,'']]);
  assert.equal(result.status,'partial');
  assert.deepEqual(Array.from(result.pos[0]), [1,2,3,4]);
  assert.equal(result.counts.reduce((a,b)=>a+b,0), events.length);
  assert.ok(!JSON.stringify(events).includes('PRIVATE'));
});

test('onRecord also supports arrays and cancellation inside a callback', async () => {
  const events = [];
  const ctl = new AbortController();
  const records = JSON.stringify([rpc('initialize'),rpc('message/send')]);
  await assert.rejects(engine.scan(file(records), ctl.signal, (...args) => {
    events.push(args);
    ctl.abort();
  }), {name:'AbortError'});
  assert.deepEqual(events, [[1,7,'initialize']]);
});

const csvHeader='ID,State,StartTime,EndTime,StopTime,duration,workTag,Tags,runAttemptCount,stopReason,Pid/Tid,Temp(℃),totalPSS(MB),CPU(%),msg';
function csvRow(id='A',task='TASK_RECOVERY',msg='Not compliant') {
  return [id,'END','x','y','','1',task,'"CALL,TEST"', '0','NOT_STOPPED','0/1','20','10','2',msg].join(',');
}
test('CSV history keeps only aggregate output and deduplicates full parsed rows', async () => {
  const rows = [
    csvHeader, csvRow(), csvRow('A','TASK_RECOVERY','"Not compliant"'),
    csvRow('A','__proto__','"PRIVATE,""quoted""\r\nfield"'),
    '\uFEFF'+csvHeader, csvRow(), csvRow('C','PRIVATE_TASK','Not compliant '),
    csvRow('D','Unknown','').replace(',END,',',READY,').replace('NOT_STOPPED','STOPPED')
  ];
  const csv = '\uFEFF' + rows.join('\r\n');
  for (const [data,name] of [[csv,'example.csv'],[gzipSync(csv),'example.csv.gz'],[csv,'example.old']]) {
    const result = await engine.scan(file(data,name),null,()=>assert.fail('CSV cannot call onRecord'));
    assert.equal(result.status, 'parsed');
    assert.deepEqual(JSON.parse(JSON.stringify(result.history)),{
      rows:6, unique:4, duplicates:2, notCompliant:1, ended:3, notStopped:3,
      tasks:{TASK_RECOVERY:1,Other:2,Unknown:1},malformed:0
    });
    assert.ok(!JSON.stringify(result).includes('PRIVATE'));
    assert.equal(result.counts.reduce((a,b)=>a+b,0),0);
  }
});

test('CSV reports malformed rows without counting them in job totals', async () => {
  const csv = [csvHeader,'trailing line',csvRow(),csvRow()+',extra',csvRow('B','EXAMPLE','"unclosed')].join('\n');
  const result = await engine.scan(file(csv,'work.csv'));
  assert.equal(result.status,'partial');
  assert.equal(result.history.rows,1);
  assert.equal(result.history.malformed,3);
});

test('unsupported CSV is inventory only, oversize CSV is skipped', async () => {
  const result = await engine.scan(file(csvHeader.replace('msg','other')+'\n'+csvRow(),'work.csv'));
  assert.equal(result.status,'inventory');
  assert.equal(result.history,undefined);
  const large = await engine.scan(file(csvHeader+'\n'+'x'.repeat(4194304),'work.csv'));
  assert.equal(large.status,'skipped');
  assert.equal(large.history,undefined);
});

test('CSV retains exact ID markers and reports marker-insensitive comparison separately',async ()=>{
  const input = [csvHeader,csvRow(), '\uFEFF'+csvRow(), '\uFEFF'+csvHeader, csvRow(),csvRow('Z')].join('\n');
  const {history:h}=await engine.scan(file(input,'marker.csv'));
  assert.equal(h.rows,4);
  assert.equal(h.unique,3);
  assert.equal(h.duplicates,1);
  assert.equal(h.prefixedIds,1);
  assert.equal(h.normalizedUnique,2);
  assert.equal(h.normalizedNotCompliant,2);
});
