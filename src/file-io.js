  async function read(file, signal) {
    check(signal);
    const size = file.size;
    if (!Number.isSafeInteger(size) || size < 0 || size > maxFile) {
      throw new RangeError('Select a file of up to 32 MiB.');
    }
    // Prefer FileReader for its active abort support on Android.
    let data;
    if (typeof FileReader !== 'undefined' && file instanceof Blob) {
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
    if (data.byteLength !== size || size !== file.size) throw new Error('The file size changed.');
    return new Uint8Array(data);
  }

  function fileSize(file) {
    const size = file.size;
    if (!Number.isSafeInteger(size) || size < 0) throw new RangeError('Invalid file size.');
    return size;
  }

  // Real files are read a bounded slice at a time. An in-memory mock without
  // slice() may use read() only if the entire input fits its existing limit.
  async function* fileChunks(file, signal, chunkSize = MiB) {
    check(signal);
    const size = fileSize(file);
    if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0 || chunkSize > maxFile) {
      throw new RangeError('Invalid read size.');
    }
    const whole = size && typeof file.slice !== 'function' ? await read(file, signal) : null;
    let lastYield = Date.now();
    for (let offset = 0; offset < size;) {
      check(signal);
      const end = Math.min(size, offset + chunkSize);
      const bytes = whole ? whole.subarray(offset, end) : await read(file.slice(offset, end), signal);
      if (bytes.length !== end - offset || size !== file.size) throw new Error('The file size changed.');
      yield bytes;
      check(signal);
      offset = end;
      // FileReader already releases the main thread. Also yield periodically
      // when a memory-backed Blob resolves every read in a microtask.
      if (offset < size && Date.now() - lastYield >= 32) {
        await pause(signal);
        lastYield = Date.now();
      }
    }
  }

  // Incremental FIPS 180-4 SHA-256. Only incomplete blocks are copied.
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
  function compressBlock(hash, words, block, start) {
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

  function sha256() {
    const hash = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
      0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
    const words = new Uint32Array(64);
    const tail = new Uint8Array(128), padding = new DataView(tail.buffer);
    let size = 0;

    function update(bytes) {
      const pending = size % 64;
      size += bytes.length;
      let start = 0;
      if (pending) {
        start = Math.min(64 - pending, bytes.length);
        tail.set(bytes.subarray(0, start), pending);
        if (pending + start < 64) return;
        compressBlock(hash, words, padding, 0);
      }
      const block = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (; start + 64 <= bytes.length; start += 64) {
        compressBlock(hash, words, block, start);
      }
      tail.set(bytes.subarray(start));
    }

    function finish() {
      const pending = size % 64, length = pending < 56 ? 64 : 128;
      tail[pending] = 128;
      tail.fill(0, pending + 1);
      // SHA-256 stores the bit count as two big-endian words. Use division,
      // not a JS shift of the full byte count, for files larger than 4 GiB.
      padding.setUint32(length - 8, Math.floor(size / 0x20000000));
      padding.setUint32(length - 4, (size % 0x20000000) * 8);
      compressBlock(hash, words, padding, 0);
      if (length === 128) compressBlock(hash, words, padding, 64);
      return Array.from(hash, x => x.toString(16).padStart(8, '0')).join('');
    }
    return {update, finish};
  }

  async function localDigest(bytes, signal) {
    const hash = sha256();
    for (let offset = 0; offset < bytes.length; offset += MiB / 2) {
      if (offset) await pause(signal);
      hash.update(bytes.subarray(offset, offset + MiB / 2));
    }
    return hash.finish();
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

  async function fingerprint(file, signal, onProgress) {
    check(signal);
    const total = fileSize(file);
    const prefix = new Uint8Array(Math.min(4096, total));
    const hash = sha256();
    let done = 0;
    if (onProgress) onProgress(0, total, 'Hashing');
    for await (const chunk of fileChunks(file, signal)) {
      if (done < prefix.length) prefix.set(chunk.subarray(0, prefix.length - done), done);
      hash.update(chunk);
      done += chunk.length;
      if (onProgress) onProgress(done, total, 'Hashing');
    }
    check(signal);
    if (done !== total || total !== file.size) throw new Error('The file size changed.');
    return {hash: hash.finish(), prefix};
  }

  // A missing suffix differs at every byte position. Skip chunks that lie
  // entirely beyond the overlap and add the size difference once.
  async function compareFiles(a, b, signal, onProgress) {
    check(signal);
    const leftSize = fileSize(a), rightSize = fileSize(b);
    const common = Math.min(leftSize, rightSize), total = Math.max(leftSize, rightSize);
    const left = fileChunks(a, signal), right = fileChunks(b, signal);
    let first = -1, changes = total - common, offset = 0;
    if (onProgress) onProgress(0, total, 'Comparing');
    while (offset < common) {
      const [x, y] = await Promise.all([left.next(), right.next()]);
      check(signal);
      if (x.done || y.done) throw new Error('The file size changed.');
      const aBytes = x.value, bBytes = y.value;
      const n = Math.min(aBytes.length, bBytes.length);
      for (let i = 0; i < n; i++) {
        if (aBytes[i] === bBytes[i]) continue;
        if (first < 0) first = offset + i;
        changes++;
      }
      offset += n;
      if (onProgress) onProgress(offset, total, 'Comparing');
    }
    check(signal);
    if (total > common) {
      if (first < 0) first = common;
      if (onProgress) onProgress(total, total, 'Comparing');
    }
    check(signal);
    if (a.size !== leftSize || b.size !== rightSize) throw new Error('The file size changed.');
    return {first, changes};
  }
