  // The caller bounds total input/expanded bytes. Keep one logical CSV record
  // and exact deduplication keys, never a decoded copy of the entire stream.
  async function historySummaryStream(chunks, signal) {
    check(signal);
    const maxRows = 1000000, maxUnique = 250000, maxKeyUnits = 48 * MiB;
    const row = new Uint8Array(MiB);
    // Preserve U+FEFF on each row. csvRow handles the header marker, while a
    // marker on a data ID participates in the exact comparison.
    const decoder = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true});
    const seen = new Map();
    const history = {
      rows:0, unique:0, duplicates:0, notCompliant:0, ended:0, notStopped:0, tasks:{}, malformed:0
    };
    let header = false, stopped = false, records = 0, keyUnits = 0;
    let prefixedIds = 0, normalizedNotCompliant = 0;

    function accept(length) {
      if (!length) return;
      if (++records > maxRows) { stopped = true; return; }
      let text, fields;
      if (length <= row.length) {
        try { text = decoder.decode(row.subarray(0, length)); }
        catch { /* One invalid UTF-8 record does not invalidate following rows. */ }
        if (text !== undefined) fields = csvRow(text, 0).fields;
      }
      if (fields && fields.length === historyHeader.length && fields.every((v,i) => v === historyHeader[i])) {
        header = true;
        return;
      }
      if (!header) { stopped = true; return; }
      if (!fields || fields.length !== historyHeader.length || !fields[0]) {
        history.malformed++;
        return;
      }

      // A normalized, unambiguous serialization of ALL parsed fields, plus
      // one bit for each ID variant, represents both exact and normalized sets.
      if (text.charCodeAt(0) === 0xfeff) fields[0] = '\ufeff' + fields[0];
      const prefixed = fields[0].startsWith('\ufeff');
      if (prefixed) fields[0] = fields[0].slice(1);
      const key = JSON.stringify(fields);
      const variant = prefixed ? 2 : 1;
      const flags = seen.get(key) || 0;
      if (!(flags & variant) && (history.unique >= maxUnique || (!flags && keyUnits + key.length > maxKeyUnits))) {
        stopped = true;
        return;
      }
      history.rows++;
      if (prefixed) prefixedIds++;
      if (flags & variant) { history.duplicates++; return; }
      seen.set(key, flags | variant);
      if (!flags) {
        keyUnits += key.length;
        if (fields[14] === 'Not compliant') normalizedNotCompliant++;
      }
      history.unique++;
      if (fields[1] === 'END') history.ended++;
      if (fields[9] === 'NOT_STOPPED') history.notStopped++;
      if (fields[14] === 'Not compliant') history.notCompliant++;
      const task = tasks.has(fields[6]) ? fields[6] : 'Other';
      history.tasks[task] = (history.tasks[task] || 0) + 1;
    }

    // Frame rows on ASCII separators before decoding. Quotes, CRLF, BOMs
    // and multibyte characters can all cross chunk boundaries. Keep tracking
    // quotes on oversized rows so their continuation lines cannot become jobs.
    const start = 0, plain = 1, quoted = 2, closed = 3, invalid = 4;
    let state = start, length = 0, untilPause = MiB / 2;
    for await (const bytes of chunks) {
      check(signal);
      // Drain even when capped so upstream hashing and gzip checks can finish.
      if (stopped) continue;
      for (let i = 0; i < bytes.length; i++) {
        if (--untilPause === 0) {
          await pause(signal);
          untilPause = MiB / 2;
        }
        const b = bytes[i];
        if (state === quoted) {
          if (b === 34) state = closed;
        } else if (b === 10 || b === 13) {
          accept(length);
          length = 0;
          state = start;
          if (stopped) break;
          continue;
        } else if (state !== invalid) {
          if (b === 44) state = start;
          else if (b === 34 && (state === start || state === closed ||
            (length === 3 && row[0] === 0xef && row[1] === 0xbb && row[2] === 0xbf))) {
            state = quoted;
          } else state = state === closed ? invalid : plain;
        }
        if (length < row.length) row[length] = b;
        length++;
      }
    }
    check(signal);
    if (!stopped) accept(length);
    if (!header) return null;
    if (prefixedIds) {
      history.prefixedIds = prefixedIds;
      history.normalizedUnique = seen.size;
      history.normalizedNotCompliant = normalizedNotCompliant;
    }
    return {history, partial:stopped || history.malformed > 0};
  }
