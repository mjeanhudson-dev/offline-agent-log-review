// Bounded local review of user-selected copies. All output strings are fixed labels or digests.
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

  /*FILE_IO*/

  const chunkSize = MiB / 2;
  class ExpandedLimit extends Error {}

  async function* sourceBytes(file, gzip, budget, signal, progress) {
    if (!gzip) {
      let done = 0;
      progress(done, file.size, 'Parsing');
      for await (const block of fileChunks(file, signal, chunkSize)) {
        check(signal);
        yield block;
        done += block.length;
        progress(done, file.size, 'Parsing');
      }
      return;
    }
    // Feed small slices to limit how much a highly compressible input can queue
    // in a single native decompression call. Keep the underlying file I/O batched.
    const input = fileChunks(file, signal, chunkSize);
    let current, offset = 0, done = 0;
    progress(0, file.size, 'Inflating');
    const stream = new ReadableStream({
      async pull(controller) {
        check(signal);
        if (!current || offset === current.length) {
          const next = await input.next();
          if (next.done) return controller.close();
          current = next.value;
          offset = 0;
        }
        const part = current.subarray(offset, offset + 8192);
        offset += part.length;
        done += part.length;
        if (offset === current.length) progress(done, file.size, 'Inflating');
        check(signal);
        controller.enqueue(part);
      }
    });
    const reader = stream.pipeThrough(new DecompressionStream('gzip')).getReader();
    let expanded = 0, lastYield = 0;
    try {
      while (true) {
        check(signal);
        const next = await reader.read();
        if (next.done) break;
        expanded += next.value.length;
        if (expanded > budget) throw new ExpandedLimit();
        yield next.value;
        if (expanded - lastYield >= 4 * MiB) {
          await pause(signal);
          lastYield = expanded;
        }
      }
    } finally {
      try { await reader.cancel(); } catch { /* The stream may already have failed. */ }
      await input.return();
    }
  }

  // Keep at most a bounded prefix plus one input chunk. For small files, parsing
  // the whole JSON document also supports pretty-printed arrays and objects.
  async function readAhead(stream, limit) {
    const parts = [];
    let size = 0, complete = false;
    while (size <= limit) {
      const next = await stream.next();
      if (next.done) { complete = true; break; }
      size += next.value.length;
      parts.push(next.value);
    }
    if (parts.length === 1) return {bytes:parts[0], complete};
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.length;
    }
    return {bytes, complete};
  }
  // The caller owns stream cleanup, including draining gzip to verify its trailer.
  async function* replay(bytes, stream) {
    if (bytes.length) yield bytes;
    while (true) {
      const next = await stream.next();
      if (next.done) return;
      yield next.value;
    }
  }

  async function parse(head, stream, result, signal, onRecord, large) {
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
    function lineRecord(bytes, line) {
      if (!bytes) { mark(12, line); return true; }
      let obj;
      try {
        const text = decoder.decode(bytes);
        if (!text.trim()) return false;
        obj = JSON.parse(text);
      } catch {
        mark(12, line);
        return true;
      }
      mark(classify(obj), line);
      return true;
    }
    let stopped = false, whole;
    if (head.complete) {
      try { whole = JSON.parse(decoder.decode(head.bytes)); } catch { /* Try separate lines. */ }
    }
    if (whole !== undefined) {
      const items = Array.isArray(whole) ? whole : [whole];
      result.kind = 'item';
      stopped = !large && items.length > maxRecords;
      for (let i = 0; i < (stopped ? maxRecords : items.length); i++) {
        if (i && i % 2000 === 0) await pause(signal);
        mark(classify(items[i]), i+1);
      }
    } else {
      result.kind = 'line';
      // Split bytes before decoding so a UTF-8 codepoint can cross any input
      // boundary. Oversized lines are discarded up to their next LF.
      let line = 0, records = 0, pending, length = 0, lastYield = performance.now();
      outer: for await (const block of replay(head.bytes, stream)) {
        check(signal);
        for (let start = 0; start < block.length;) {
          if (!large && (line >= maxLines || records >= maxRecords)) { stopped = true; break outer; }
          if (line && line % 1000 === 0 && (line === 1000 || performance.now() - lastYield > 16)) {
            await pause(signal);
            lastYield = performance.now();
          }
          const end = block.indexOf(10, start);
          const span = block.subarray(start, end < 0 ? block.length : end);
          let bytes = span;
          if (length + span.length > maxRecord) bytes = null;
          else if (length || end < 0) {
            if (!pending) pending = new Uint8Array(maxRecord);
            pending.set(span, length);
            bytes = pending.subarray(0, length + span.length);
          }
          if (end < 0) { length += span.length; break; }
          length = 0;
          if (lineRecord(bytes, ++line)) records++;
          start = end + 1;
        }
      }
      if (!stopped && length) lineRecord(length > maxRecord ? null : pending.subarray(0, length), ++line);
    }
    const hasRecords = counts.slice(0, 12).some(Boolean);
    if (!hasRecords && whole === undefined) {
      result.status = 'skipped';
      result.note = stopped ? 'No readable records before the scan limit. Choose a limit above 32 MiB and retry.' : 'No readable JSON records within limits.';
    } else if (stopped || counts[12]) {
      result.status = 'partial';
      result.note = stopped ? 'Reached the record or line limit. Choose a limit above 32 MiB and retry.' : 'Some lines exceeded 2 MiB or could not be decoded as JSON.';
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

  /*LARGE_HISTORY*/

  function scriptLabel(name) {
    if (/\.(?:sh|bash|zsh|ksh|fish)$/.test(name)) return 'Shell script';
    if (/\.pyw?$/.test(name)) return 'Python script';
    if (/\.(?:mjs|js|cjs)$/.test(name)) return 'JavaScript';
    if (/\.(?:bat|ps1|cmd|vbs|php|rb|pl|lua|ts)$/.test(name)) return 'Script';
    return '';
  }
  const compressed = bytes => bytes[0] === 31 && bytes[1] === 139;
  async function scan(file, signal, onRecord, options = {}) {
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
    const {limitMiB = 32, onProgress} = options;
    if (!Number.isInteger(limitMiB) || limitMiB < 1 || limitMiB > 1048576) {
      return finish('skipped', 'Unknown', 'Choose a whole number from 1 to 1,048,576 MiB.');
    }
    const budget = limitMiB * MiB, large = budget > maxFile;
    if (file.size > budget) return finish('skipped', script || 'Large file', 'File exceeds the selected limit.');
    const progress = (done, total, phase) => {
      if (onProgress) onProgress(done, total, phase);
      check(signal);
    };
    let raw;
    try {
      raw = await fingerprint(file, signal, progress);
      result.hash = raw.hash;
    } catch {
      return finish('skipped', script || 'Unknown', 'Read failed. Try a local copy.');
    }
    result.gzip = compressed(raw.prefix);
    if (script) return finish('inventory', script, 'Script extension. Inventory only.');
    if (result.gzip && (typeof DecompressionStream === 'undefined' || typeof ReadableStream === 'undefined')) {
      return finish('skipped', 'Gzip', 'Gzip support unavailable in this browser.');
    }

    const stream = sourceBytes(file, result.gzip, budget, signal, progress);
    async function inspect() {
      // Raw files can reuse the fingerprint prefix for format detection.
      // Inspect only a bounded prefix of the decompressed bytes for gzip.
      const first = result.gzip ? (await readAhead(stream, 4095)).bytes : raw.prefix;
      if (!first.length) return finish('inventory', 'Empty', 'No records to inspect.');
      if (result.gzip && compressed(first)) return finish('skipped', 'Gzip', 'Nested compression. Only one layer is supported.');
      const prefix = new TextDecoder().decode(first.subarray(0,4096));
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
      const chunks = result.gzip ? replay(first, stream) : stream;
      if (base.endsWith('.csv') || /^"?ID"?,"?State"?,"?StartTime"?,/.test(prefix.trimStart())) {
        const head = await readAhead(chunks, 4 * MiB);
        let history, partial = false;
        if (!head.complete) {
          if (!large) return finish('skipped', 'CSV', 'This CSV exceeds 4 MiB. Choose a limit above 32 MiB to read larger work histories.');
          const report = await historySummaryStream(replay(head.bytes, chunks), signal);
          if (report) ({history, partial} = report);
        } else {
          let text;
          try { text = new TextDecoder('utf-8', {fatal:true}).decode(head.bytes); }
          catch { return finish('inventory', 'CSV', 'Unsupported encoding. History CSV requires UTF-8.'); }
          history = await historySummary(text, signal);
        }
        if (!history) return finish('inventory', 'CSV', 'No recognized work history header.');
        result.history = history;
        return finish(partial || history.malformed ? 'partial' : 'parsed', 'Work history CSV',
          partial ? 'Partial history. Some records were excluded.' :
          history.malformed ? 'Malformed rows excluded. Counts use unique records.' : 'Counts use unique records.');
      }
      if (!declared && !/^[{\[]/.test(prefix.trimStart())) {
        if (!result.gzip && /\.(?:gz|jsongz|jsonlgz)$/.test(name)) {
          return finish('skipped', 'Unknown', 'No gzip header or JSON prefix.');
        }
        return finish('inventory', backup ? 'Backup' : 'Other', 'No JSON prefix detected.');
      }
      const head = await readAhead(chunks, maxRecord);
      const format = await parse(head, chunks, result, signal, onRecord, large);
      return finish(result.status, format, result.note);
    }
    try {
      const output = await inspect();
      if (result.gzip && output.status !== 'skipped') {
        // Even an inventory-only signature must pass the expanded cap and gzip CRC.
        for await (const unused of stream) check(signal);
      }
      return output;
    } catch (err) {
      // Outcomes observed before a late read or Gzip trailer failure are provisional.
      // Record consumers should discard their temporary index on a skipped scan.
      check(signal);
      result.counts.fill(0);
      result.pos = labels.map(() => []);
      delete result.history;
      if (err instanceof ExpandedLimit) return finish('skipped', 'Gzip', 'Expanded data exceeds the selected limit.');
      return result.gzip ? finish('skipped', 'Gzip', 'Damaged or unsupported gzip stream.') :
        finish('skipped', 'Unknown', 'Read failed. Try a local copy.');
    } finally {
      await stream.return();
    }
  }
  window.ReviewEngine = Object.freeze({scan, digest, read, labels, fingerprint, compareFiles});
})();
