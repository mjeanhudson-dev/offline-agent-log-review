'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { loadEngine } = require('./load-engine.cjs');

const { scan } = loadEngine();
const MiB = 1024 * 1024;
const sha = data => createHash('sha256').update(data).digest('hex');
const file = (data, name = 'events.jsonl') => new File([data], name);
const request = '{"jsonrpc":"2.0","id":1,"method":"tools/call"}';
const large = {limitMiB:64};

test('invalid limits and over-budget inputs never reach the file reader', async () => {
  let reads = 0;
  const input = {name:'large.gz', size:MiB + 1, slice(){ reads++; throw Error('read'); }};
  for (const limitMiB of [1, -1, 0, 1.5, 1048577, '64', NaN, null]) {
    const r = await scan(input, null, null, {limitMiB});
    assert.equal(r.status, 'skipped');
    assert.ok(r.note);
  }
  assert.equal(reads, 0);
  const high = await scan(file(request), null, null, {limitMiB:1048576});
  assert.equal(high.counts[0], 1);
});

test('raw logs above 32 MiB use only bounded reads and include the final record', async () => {
  // Model a File backed by repeated blocks without allocating the full input.
  const pad = Buffer.from('{"x":"' + 'a'.repeat(65536 - 9) + '"}\n');
  assert.equal(pad.length,65536);
  const block = Buffer.concat(Array(16).fill(pad));
  const tail = Buffer.from(request);
  const size = 32 * MiB + tail.length;
  const hasher = createHash('sha256');
  for (let i=0; i<32; i++) hasher.update(block);
  const expected = hasher.update(tail).digest('hex');
  let reads = 0;
  const input = { name:'events.jsonl', size, slice(start, end) {
    assert.ok(end - start <= MiB);
    reads++;
    const part = start >= 32*MiB ? tail : block.subarray(start%MiB, start%MiB + end-start);
    return new Blob([part]);
  }};
  assert.equal((await scan(input)).status, 'skipped');
  assert.equal(reads,0);
  const phases = new Map();
  const result = await scan(input, null, null, {limitMiB:33, onProgress(done,total,phase){
    assert.equal(total,size);
    assert.ok(done >= (phases.get(phase) || 0) && done <= total);
    phases.set(phase,done);
  }});
  assert.equal(result.status,'parsed');
  assert.equal(result.hash,expected);
  assert.equal(result.counts[11],512);
  assert.deepEqual(Array.from(result.pos[0]),[513]);
  assert.equal(phases.get('Hashing'),size);
  assert.equal(phases.get('Parsing'),size);
});

test('line boundaries, CRLF, multilingual bytes and large single-line overflow', async () => {
  // The middle of a four-byte character falls at the 3 MiB boundary.
  const prefix = '{}\r\n'.repeat(256);
  const part = 'x'.repeat(MiB - 4);
  const before = prefix + ('"' + part + '"\r\n').repeat(2);
  const left = 'a'.repeat(3 * MiB - Buffer.byteLength(before) - 3);
  const buffer = Buffer.from(before + '"' + left + '🌎"\n' + 'x'.repeat(2*MiB+1) + '\n' + request);
  for (const data of [buffer, gzipSync(buffer)]) {
    const seen = [];
    const r = await scan(file(data), null, (n,i,m)=>seen.push([n,i,m]), large);
    assert.equal(r.status,'partial');
    assert.equal(r.hash,sha(data));
    assert.equal(r.counts[11],259);
    assert.equal(r.counts[12],1);
    assert.equal(r.counts[0],1);
    assert.deepEqual(seen.slice(-2),[[260,12,''],[261,0,'tools/call']]);
  }
});

test('gzip expands above the default without counting oversized or corrupt streams', async () => {
  const data = Buffer.from(('"'+'z'.repeat(65533)+'"\n').repeat(512) + request);
  const compressed = gzipSync(data);
  const input = file(compressed, 'log.jsongz');
  const small = await scan(input);
  assert.equal(small.status,'skipped');
  assert.equal(small.hash,sha(compressed));
  assert.equal(small.counts.reduce((a,b)=>a+b),0);
  const progress = [];
  const ok = await scan(input,null,null,{limitMiB:33,onProgress:(n,t,p)=>progress.push([n,t,p])});
  assert.equal(ok.status,'parsed');
  assert.equal(ok.counts[0],1);
  assert.equal(ok.counts[11],512);
  assert.equal(ok.hash,sha(compressed));
  assert.deepEqual(progress.at(-1),[compressed.length,compressed.length,'Inflating']);
  compressed[compressed.length-8] ^= 1;
  const bad = await scan(file(compressed),null,null,large);
  assert.equal(bad.status,'skipped');
  assert.equal(bad.counts.reduce((a,b)=>a+b),0);
});

test('extended budgets remove line and record limits and retain positions', async () => {
  const data = Buffer.from('\n'.repeat(200001)+'{}\n'.repeat(100002)+request);
  const result = await scan(file(data),null,null,large);
  assert.equal(result.status,'parsed');
  assert.equal(result.counts[11],100002);
  assert.equal(result.pos[0][0],300004);
});

test('abort signals are honored during the second pass for plain and gzip data', async () => {
  const data = Buffer.from('{}\n'.repeat(30000));
  for (const bytes of [data,gzipSync(data)]) {
    const controller = new AbortController();
    await assert.rejects(scan(file(bytes),controller.signal,null,{
      onProgress(done,total,phase) { if (phase!=='Hashing' && done) controller.abort(); }
    }), {name:'AbortError'});
  }
});

test('CSV larger than 4 MiB uses bounded history aggregation under extended limits', async () => {
  const header='ID,State,StartTime,EndTime,StopTime,duration,workTag,Tags,runAttemptCount,stopReason,Pid/Tid,Temp(℃),totalPSS(MB),CPU(%),msg';
  const row='a,END,x,y,,1,TASK_RECOVERY,"'+ 't'.repeat(65536) +'",0,NOT_STOPPED,1/1,0,0,0,Not compliant';
  const input=file(gzipSync([header,...Array(68).fill(row)].join('\r\n')), 'work.csv.gz');
  assert.equal((await scan(input)).status, 'skipped');
  const result = await scan(input,null,null,large);
  assert.equal(result.status,'parsed');
  assert.equal(result.history.rows,68);
  assert.equal(result.history.notCompliant,1);
  assert.equal(result.history.duplicates,67);
});
