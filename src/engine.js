// In-memory review of user-selected copies. All output strings are fixed labels or digests.
(() => {
  'use strict';
  const MiB = 1024 * 1024;
  const maxFile = 32 * MiB, maxRecord = 2 * MiB, maxRecords = 100000, maxLines = 200000;
  const labels = Object.freeze([
    'MCP tool calls', 'MCP resource reads', 'MCP prompt requests', 'MCP sampling or elicitation',
    'MCP discovery', 'A2A message requests', 'A2A task operations', 'Session or ping',
    'Other methods', 'Result records', 'Error records', 'Other JSON', 'Unreadable or oversized lines'
  ]);
  const methods = new Map();
  [
    ['tools/call'],
    ['resources/read'],
    ['prompts/get'],
    ['sampling/createMessage', 'elicitation/create'],
    ['tools/list', 'prompts/list', 'resources/list', 'resources/templates/list', 'roots/list'],
    ['message/send', 'message/stream', 'SendMessage', 'SendStreamingMessage', 'tasks/send', 'tasks/sendSubscribe'],
    ['tasks/get', 'tasks/cancel', 'tasks/list', 'tasks/resubscribe', 'tasks/pushNotificationConfig/set',
      'tasks/pushNotificationConfig/get', 'GetTask', 'CancelTask', 'ListTasks', 'SubscribeToTask'],
    ['initialize', 'notifications/initialized', 'ping']
  ].forEach((group, category) => group.forEach(method => methods.set(method, category)));

  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  function classify(record) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return 11;
    for (const key of ['', 'request', 'response', 'message', 'payload', 'data']) {
      if (key && !own(record, key)) continue;
      const obj = key ? record[key] : record;
      if (!obj || typeof obj !== 'object' || !own(obj, 'jsonrpc') || obj.jsonrpc !== '2.0') continue;
      if (own(obj, 'method') && typeof obj.method === 'string') {
        return methods.has(obj.method) ? obj.method : 8;
      }
      if (own(obj, 'id') && own(obj, 'error')) return 10;
      if (own(obj, 'id') && own(obj, 'result')) return 9;
    }
    return 11;
  }

  function check(signal) {
    if (signal && signal.aborted) throw new DOMException('Review interrupted.', 'AbortError');
  }
  async function pause(signal) {
    await new Promise(resolve => setTimeout(resolve, 0));
    check(signal);
  }

  async function read(file, signal) {
    check(signal);
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > maxFile) {
      throw new RangeError('Select a file of up to 32 MiB.');
    }
    // Prefer FileReader for its active abort support on Android.
    let data;
    if (typeof FileReader !== 'undefined') {
      const reader = new FileReader();
      const stop = () => reader.abort();
      try {
        if (signal) signal.addEventListener('abort', stop, {once: true});
        data = await new Promise((resolve, reject) => {
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('File read failed.'));
          reader.onabort = () => reject(new DOMException('Review interrupted.', 'AbortError'));
          reader.readAsArrayBuffer(file);
        });
      } finally {
        if (signal) signal.removeEventListener('abort', stop);
      }
    } else {
      data = await file.arrayBuffer();
    }
    check(signal);
    if (data.byteLength !== file.size) throw new Error('The file size changed.');
    return new Uint8Array(data);
  }

  // FIPS 180-4 SHA-256 for file viewers where Web Crypto is unavailable.
  // Process full blocks in place. Only the padded tail needs a copy.
  const K = new Uint32Array([
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  ]);
  const rot = (x, n) => (x >>> n) | (x << (32 - n));
  async function localDigest(bytes, signal) {
    const hash = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
      0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
    const words = new Uint32Array(64);
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const end = bytes.length - bytes.length % 64;
    const tail = new Uint8Array(bytes.length % 64 < 56 ? 64 : 128);
    tail.set(bytes.subarray(end));
    tail[bytes.length - end] = 128;
    const padding = new DataView(tail.buffer);
    padding.setUint32(tail.length - 8, Math.floor(bytes.length / 0x20000000));
    padding.setUint32(tail.length - 4, bytes.length * 8);
    for (let offset = 0; offset < end + tail.length; offset += 64) {
      if (offset && offset % (MiB / 2) === 0) await pause(signal);
      const block = offset < end ? data : padding;
      const start = offset < end ? offset : offset - end;
      let a=hash[0], b=hash[1], c=hash[2], d=hash[3], e=hash[4], f=hash[5], g=hash[6], h=hash[7];
      for (let i = 0; i < 64; i++) {
        if (i < 16) words[i] = block.getUint32(start + 4*i);
        else {
          const u = words[i-15], v = words[i-2];
          words[i] = words[i-16] + (rot(u,7)^rot(u,18)^(u>>>3)) + words[i-7] + (rot(v,17)^rot(v,19)^(v>>>10));
        }
        const t = h + (rot(e,6)^rot(e,11)^rot(e,25)) + ((e&f)^(~e&g)) + K[i] + words[i];
        const q = (rot(a,2)^rot(a,13)^rot(a,22)) + ((a&b)^(a&c)^(b&c));
        h=g; g=f; f=e; e=(d+t)|0; d=c; c=b; b=a; a=(t+q)|0;
      }
      hash[0]+=a; hash[1]+=b; hash[2]+=c; hash[3]+=d;
      hash[4]+=e; hash[5]+=f; hash[6]+=g; hash[7]+=h;
    }
    return Array.from(hash, x => x.toString(16).padStart(8, '0')).join('');
  }
  async function digest(bytes, signal) {
    check(signal);
    let result;
    try {
      const buffer = await crypto.subtle.digest('SHA-256', bytes);
      result = Array.from(new Uint8Array(buffer), n => n.toString(16).padStart(2, '0')).join('');
    } catch {
      check(signal);
      result = await localDigest(bytes, signal);
    }
    check(signal);
    return result;
  }

  // Short input chunks limit how much output a decompressor can queue in one step.
  async function expand(bytes, signal) {
    let offset = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (offset === bytes.length) return controller.close();
        const next = Math.min(offset + 8192, bytes.length);
        controller.enqueue(bytes.subarray(offset, next));
        offset = next;
      }
    });
    const reader = stream.pipeThrough(new DecompressionStream('gzip')).getReader();
    let data = new Uint8Array(65536), size = 0, lastYield = 0;
    try {
      while (true) {
        check(signal);
        const {value, done} = await reader.read();
        if (done) break;
        const next = size + value.length;
        if (next > maxFile) throw new RangeError();
        if (next > data.length) {
          const larger = new Uint8Array(Math.min(maxFile, Math.max(2 * data.length, next)));
          larger.set(data);
          data = larger;
        }
        data.set(value, size);
        size = next;
        if (size - lastYield >= MiB) {
          await pause(signal);
          lastYield = size;
        }
      }
      return data.subarray(0, size);
    } finally {
      try { await reader.cancel(); } catch { /* A damaged stream can already be closed. */ }
    }
  }

  async function parse(bytes, result, signal, onRecord) {
    const decoder = new TextDecoder('utf-8', {fatal:true});
    const {counts, pos} = result;
    function mark(category, position) {
      const method = typeof category === 'string' ? category : '';
      const index = method ? methods.get(method) : category;
      counts[index]++;
      if (pos[index].length < 4) pos[index].push(position);
      if (onRecord) {
        onRecord(position, index, method);
        check(signal);
      }
    }
    let stopped = false, whole;
    // A single valid JSON value can never be undefined.
    if (bytes.length <= maxRecord) {
      try { whole = JSON.parse(decoder.decode(bytes)); } catch { /* Try separate lines. */ }
    }
    if (whole !== undefined) {
      const items = Array.isArray(whole) ? whole : [whole];
      result.kind = 'item';
      stopped = items.length > maxRecords;
      for (let i = 0; i < Math.min(items.length, maxRecords); i++) {
        if (i && i % 2000 === 0) await pause(signal);
        mark(classify(items[i]), i+1);
      }
    } else {
      // Only decode one bounded line at a time, including for non-ASCII logs.
      result.kind = 'line';
      let line = 0, records = 0, lastYield = 0;
      for (let start = 0; start < bytes.length;) {
        if (line === maxLines) { stopped = true; break; }
        if ((line && line % 1000 === 0) || start - lastYield > MiB) {
          await pause(signal);
          lastYield = start;
        }
        let end = bytes.indexOf(10, start);
        if (end < 0) end = bytes.length;
        const chunk = bytes.subarray(start, end);
        start = end + 1;
        line++;
        let text;
        if (chunk.length <= maxRecord) {
          try { text = decoder.decode(chunk); } catch { /* Record a malformed line below. */ }
          if (text !== undefined && !text.trim()) continue;
        }
        if (records === maxRecords) { stopped = true; break; }
        records++;
        if (text === undefined) { mark(12, line); continue; }
        let value;
        try { value = JSON.parse(text); }
        catch { mark(12, line); continue; }
        mark(classify(value), line);
      }
    }
    const hasRecords = counts.slice(0, 12).some(Boolean);
    if (!hasRecords && whole === undefined) {
      result.status = 'skipped';
      result.note = stopped ? 'No readable records before the scan limit.' : 'No readable JSON records within limits.';
    } else if (stopped || counts[12]) {
      result.status = 'partial';
      result.note = stopped ? 'Reached the record or line limit.' : 'Some lines exceeded 2 MiB or could not be decoded as JSON.';
    } else {
      result.status = 'parsed';
      if (!hasRecords) result.note = 'Empty JSON array.';
    }
    return whole === undefined ? 'JSONL' : 'JSON';
  }

  const historyHeader = [
    'ID','State','StartTime','EndTime','StopTime','duration','workTag','Tags','runAttemptCount',
    'stopReason','Pid/Tid','Temp(℃)','totalPSS(MB)','CPU(%)','msg'
  ];
  const tasks = new Set([
    'DATA_OBSERVER','TASK_RECOVERY','REALTIME_DATA_COLLECTOR','BATCH_DATA_COLLECTOR',
    'BATCH_ANALYSIS','REALTIME_ANALYSIS','Unknown','PDE_MAINTENANCE','SEARCH_INDEXING','RELATION_ANALYSIS'
  ]);

  // Read one CSV row without splitting quoted fields across line breaks. Retain
  // at most the expected columns, even for malformed comma-heavy input.
  function csvRow(text, offset) {
    let cursor = offset, malformed = false;
    const fields = [];
    if (text.charCodeAt(cursor) === 0xfeff) cursor++;
    while (true) {
      let start = cursor, value;
      if (text[cursor] === '"') {
        start = ++cursor;
        while (cursor < text.length) {
          if (text[cursor] !== '"') cursor++;
          else if (text[cursor+1] === '"') cursor += 2;
          else break;
        }
        if (cursor === text.length) return {next: cursor, fields: null};
        value = text.slice(start, cursor++).replace(/""/g, '"');
        if (cursor < text.length && !',\n\r'.includes(text[cursor])) malformed = true;
      } else {
        while (cursor < text.length && !',\n\r'.includes(text[cursor])) {
          if (text[cursor] === '"') malformed = true;
          cursor++;
        }
        value = text.slice(start, cursor);
      }
      if (fields.length < historyHeader.length) fields.push(value);
      else malformed = true;
      if (text[cursor] !== ',') break;
      cursor++;
    }
    // Recover at the next physical line if a field had text after the closing quote.
    while (cursor < text.length && text[cursor] !== '\n' && text[cursor] !== '\r') cursor++;
    const blank = cursor === offset;
    if (text[cursor] === '\r') cursor++;
    if (text[cursor] === '\n') cursor++;
    return {next: cursor, fields: malformed ? null : fields, blank};
  }

  async function historySummary(text, signal) {
    const seen = new Set(), normalized = new Set();
    const summary = {
      rows:0, unique:0, duplicates:0, notCompliant:0, ended:0, notStopped:0, tasks:{}, malformed:0
    };
    let header = false, row = 0, prefixedIds = 0, normalizedNotCompliant = 0;
    for (let start = 0; start < text.length;) {
      if (++row % 2000 === 0) await pause(signal);
      const startOfRow = start;
      const {next, fields, blank} = csvRow(text, start);
      start = next;
      if (blank) continue;
      if (fields && fields.length === historyHeader.length && fields.every((v,i) => v === historyHeader[i])) {
        header = true;
        continue;
      }
      if (!header) return null;
      if (!fields || fields.length !== historyHeader.length || !fields[0]) {
        summary.malformed++;
        continue;
      }
      summary.rows++;
      // Canonical parse avoids collisions between commas inside and outside quotes.
      // Keep the original ID for exact comparisons, including embedded CSV export marks.
      if (text.charCodeAt(startOfRow) === 0xfeff) fields[0] = '\ufeff' + fields[0];
      if (fields[0].startsWith('\ufeff')) prefixedIds++;
      const key = JSON.stringify(fields);
      if (seen.has(key)) { summary.duplicates++; continue; }
      seen.add(key);
      const cleanKey=fields[0].startsWith('\ufeff') ? JSON.stringify([fields[0].slice(1),...fields.slice(1)]) : key;
      if (!normalized.has(cleanKey)) {
        normalized.add(cleanKey);
        if (fields[14] === 'Not compliant') normalizedNotCompliant++;
      }
      summary.unique++;
      if (fields[1] === 'END') summary.ended++;
      if (fields[9] === 'NOT_STOPPED') summary.notStopped++;
      if (fields[14] === 'Not compliant') summary.notCompliant++;
      const task = tasks.has(fields[6]) ? fields[6] : 'Other';
      summary.tasks[task] = (summary.tasks[task] || 0) + 1;
    }
    if (prefixedIds) {
      summary.prefixedIds = prefixedIds;
      summary.normalizedUnique = normalized.size;
      summary.normalizedNotCompliant = normalizedNotCompliant;
    }
    return header ? summary : null;
  }

  function scriptLabel(name) {
    if (/\.(?:sh|bash|zsh|ksh|fish)$/.test(name)) return 'Shell script';
    if (/\.pyw?$/.test(name)) return 'Python script';
    if (/\.(?:mjs|js|cjs)$/.test(name)) return 'JavaScript';
    if (/\.(?:bat|ps1|cmd|vbs|php|rb|pl|lua|ts)$/.test(name)) return 'Script';
    return '';
  }
  const compressed = bytes => bytes[0] === 31 && bytes[1] === 139;
  async function scan(file, signal, onRecord) {
    check(signal);
    const name = String(file.name || '').toLowerCase();
    const base = name.replace(/(?:\.(?:bak|gz|old|orig|[0-9]+))+$/, '');
    const script = scriptLabel(base);
    const backup = /\.(?:bak|old|orig)(?:\.|$)/.test(name);
    const declared = /\.(?:json|jsonl|ndjson|jsongz|jsonlgz|log)$/.test(base);
    const result = {
      status:'skipped', format:'Unknown', hash:'', gzip:false, script:Boolean(script),
      counts:labels.map(() => 0), pos:labels.map(() => []), kind:'item', note:''
    };
    function finish(status, format, note) {
      check(signal);
      result.status = status;
      result.format = result.gzip && format !== 'Gzip' ? 'Gzip · ' + format : format;
      result.note = note;
      return result;
    }
    if (file.size > maxFile) return finish('skipped', script || 'Large file', 'File exceeds 32 MiB.');
    let bytes;
    try {
      bytes = await read(file, signal);
      result.hash = await digest(bytes, signal);
    } catch {
      return finish('skipped', script || 'Unknown', 'Read failed. Try a local copy.');
    }
    result.gzip = compressed(bytes);
    if (script) return finish('inventory', script, 'Script extension. Inventory only.');
    if (result.gzip) {
      if (typeof DecompressionStream === 'undefined' || typeof ReadableStream === 'undefined') {
        return finish('skipped', 'Gzip', 'Gzip support unavailable in this browser.');
      }
      try { bytes = await expand(bytes, signal); }
      catch (err) {
        return finish('skipped', 'Gzip', err instanceof RangeError ? 'Expanded data exceeds 32 MiB.' : 'Damaged or unsupported gzip stream.');
      }
      if (compressed(bytes)) return finish('skipped', 'Gzip', 'Nested compression. Only one layer is supported.');
    }
    if (!bytes.length) return finish('inventory', 'Empty', 'No records to inspect.');
    const prefix = new TextDecoder().decode(bytes.subarray(0,4096));
    if (prefix.startsWith('SQLite format 3\x00')) {
      return finish('inventory', 'SQLite', 'SQLite header. No database queries performed.');
    }
    if (prefix.startsWith('PK\x03\x04') || prefix.startsWith('PK\x05\x06')) {
      return finish('inventory', 'ZIP', 'ZIP header. Archive contents were not read.');
    }
    if (prefix.startsWith('#!')) {
      result.script = true;
      return finish('inventory', 'Script', 'Interpreter line detected. Inventory only.');
    }
    if (base.endsWith('.csv') || /^"?ID"?,"?State"?,"?StartTime"?,/.test(prefix.trimStart())) {
      if (bytes.length > 4 * MiB) return finish('skipped', 'CSV', 'CSV exceeds the 4 MiB history limit.');
      let text;
      try { text = new TextDecoder('utf-8', {fatal:true}).decode(bytes); }
      catch { return finish('inventory', 'CSV', 'Unsupported encoding. History CSV requires UTF-8.'); }
      const history = await historySummary(text, signal);
      if (!history) return finish('inventory', 'CSV', 'No recognized work history header.');
      result.history = history;
      return finish(history.malformed ? 'partial' : 'parsed', 'Work history CSV',
        history.malformed ? 'Malformed rows excluded. Counts use unique records.' : 'Counts use unique records.');
    }
    if (!declared && !/^[{\[]/.test(prefix.trimStart())) {
      if (!result.gzip && /\.(?:gz|jsongz|jsonlgz)$/.test(name)) {
        return finish('skipped', 'Unknown', 'No gzip header or JSON prefix.');
      }
      return finish('inventory', backup ? 'Backup' : 'Other', 'No JSON prefix detected.');
    }
    const format = await parse(bytes, result, signal, onRecord);
    return finish(result.status, format, result.note);
  }
  window.ReviewEngine = Object.freeze({scan, digest, read, labels});
})();
