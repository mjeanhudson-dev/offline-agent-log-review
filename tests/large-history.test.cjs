'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {loadEngine} = require('./load-engine.cjs');
const {historySummaryStream: stream, historySummary} = loadEngine({}, ['historySummaryStream','historySummary']);

const header = 'ID,State,StartTime,EndTime,StopTime,duration,workTag,Tags,runAttemptCount,stopReason,Pid/Tid,Temp(℃),totalPSS(MB),CPU(%),msg';
function job(id, message='Not compliant', task='TASK_RECOVERY') {
  return [id,'END','x','y','','1',task,'"CALL,TEST"','0','NOT_STOPPED','0/1','20','10','2',message].join(',');
}
async function* chunks(bytes, size) {
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}

test('streaming CSV matches complete field dedup across byte, quote and BOM boundaries', async () => {
  const text = [
    '\ufeff'+header, job('A'), job('"A"','"Not compliant"'), '\ufeff'+job('"A"'),
    job('"\ufeffA"'), '\ufeff'+header.replace('ID','"ID"'), job('A','Not compliant '),
    job('"ID,📁"','"PRIVATE ""multi""\r\nline"','PRIVATE_TASK'), '',
    job('"ID,📁"','"PRIVATE ""multi""\r\nline"','PRIVATE_TASK'),
    job('A').replace('"CALL,TEST"', '"CALL,OTHER"')
  ].join('\r\n');
  const expected = await historySummary(text);
  for (const size of [1, 2, 7, 100, 65536]) {
    const result = await stream(chunks(Buffer.from(text), size));
    assert.equal(result.partial, false);
    assert.deepEqual(result.history, expected);
    assert.equal(result.history.unique, 5);
    assert.equal(result.history.prefixedIds, 2);
    assert.equal(result.history.normalizedUnique, 4);
    assert.equal(result.history.normalizedNotCompliant, 2);
    assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  }
});

test('unsupported CSV is not reported as a work history', async () => {
  for (const input of ['', '\n\r\n', 'Other,Header\n'+header, header.replace('msg','body')]) {
    assert.equal(await stream(chunks(Buffer.from(input), 3)), null);
  }
});

test('reports invalid UTF-8 and broken records, keeping subsequent complete jobs', async () => {
  const data = Buffer.concat([
    Buffer.from(header+'\r'+job('A')+'\r'+job('B','bad')),
    Buffer.from([0xff]),
    Buffer.from('\r'+job('C','"text"bad')+'\n'+job('D')+'\r\n'+job('E','"unclosed'))
  ]);
  const {history, partial} = await stream(chunks(data, 1));
  assert.equal(partial, true);
  assert.equal(history.rows, 2);
  assert.equal(history.malformed, 3);
});

test('oversized quoted records never count their continuation lines as separate jobs', async () => {
  const text = header+'\n'+job('A','"'+'x'.repeat(1024*1024)+'\n'+job('B').replaceAll('"','""')+'\n"')+'\n'+job('C');
  const {history,partial} = await stream(chunks(Buffer.from(text), 65535));
  assert.equal(partial, true);
  assert.equal(history.malformed, 1);
  assert.equal(history.unique, 1);
});

test('over 32 MiB of history are processed without retaining duplicate records', async () => {
  const row = Buffer.from(job('A','x'.repeat(128*1024))+'\n');
  async function* large() {
    yield Buffer.from(header+'\n');
    for (let i=0; i<256; i++) yield row;
    yield Buffer.from(job('B'));
  }
  const {history,partial} = await stream(large());
  assert.equal(partial, false);
  assert.equal(history.rows, 257);
  assert.equal(history.unique, 2);
  assert.equal(history.duplicates, 255);
});

test('retained-key limit returns an explicitly partial prefix and still drains input', async () => {
  // JSON escapes expand each of these characters into six code units.
  const text = '\u0001'.repeat(900000);
  let drained = false;
  async function* large() {
    yield Buffer.from(header+'\n');
    for (let i=0; i<12; i++) yield Buffer.from(job('row'+i,text)+'\n');
    drained = true;
  }
  const {history,partial} = await stream(large());
  assert.equal(drained, true);
  assert.equal(partial, true);
  assert.equal(history.malformed, 0);
  assert.equal(history.rows, 9);
  assert.equal(history.unique, 9);
});

test('interrupts a running scan and propagates upstream errors even after unsupported headers', async () => {
  const ctl = new AbortController();
  async function* cancelled() {
    yield Buffer.from(header+'\n');
    ctl.abort();
    yield Buffer.from(job('B'));
  }
  await assert.rejects(stream(cancelled(),ctl.signal), {name:'AbortError'});
  async function* invalid() {
    yield Buffer.from('unknown\n');
    throw Error('damaged stream');
  }
  await assert.rejects(stream(invalid()), /damaged stream/);
});

test('opt-in scanner streams both raw and gzip work histories over 4 MiB', async () => {
  const {gzipSync} = require('node:zlib');
  const {scan} = loadEngine();
  const rows = (job('A','x'.repeat(128*1024))+'\n').repeat(33);
  const bytes = Buffer.from(header+'\n'+rows+'\ufeff'+header+'\n'+job('B'));
  for (const [data, name] of [[bytes,'history.csv'], [gzipSync(bytes),'history.csv.gz']]) {
    const report = await scan(new File([data],name), null, null, {limitMiB:64});
    assert.equal(report.status, 'parsed');
    assert.equal(report.history.rows, 34);
    assert.equal(report.history.unique, 2);
    assert.equal(report.history.duplicates, 32);
  }
  const bad = new File([bytes,'\nmalformed row'], 'history.csv');
  const result = await scan(bad, null, null, {limitMiB:64});
  assert.equal(result.status, 'partial');
  assert.equal(result.history.malformed, 1);
  assert.ok(result.note.length);
});
