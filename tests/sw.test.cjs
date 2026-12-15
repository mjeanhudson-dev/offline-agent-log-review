// Runs the built sw.js against a fake browser: install caches every listed file,
// cached pages load with the network off, other sites and non-GET requests are left alone.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert'), path = require('node:path');
const root = path.resolve(__dirname, '..'), origin = 'https://example.github.io', base = origin + '/offline-agent-log-review/';
const code = fs.readFileSync(root + '/sw.js', 'utf8');
const store = new Map(); let online = true; const listeners = {};
const caches = {
  open: async name => ({ addAll: async list => { for (const u of list) { const url = new URL(u, base).href; const path = url.slice(base.length) || 'index.html'; if (!fs.existsSync(root + '/' + path)) throw new Error('missing ' + path); store.set(name + '|' + url, path); } } }),
  keys: async () => [...new Set([...store.keys()].map(k => k.split('|')[0]))].concat(['file-review-old', 'other-app']),
  delete: async k => { for (const key of [...store.keys()]) if (key.startsWith(k + '|')) store.delete(key); return true; },
  match: async (req, opts) => { const url = new URL(typeof req === 'string' ? req : req.url, base); if (opts && opts.ignoreSearch) url.search = ''; for (const [k, v] of store) if (k.endsWith('|' + url.href)) return { body: v }; return undefined; },
};
const ctx = { self: { location: new URL(base + 'sw.js'), addEventListener: (t, f) => listeners[t] = f, skipWaiting: async () => {}, clients: { claim: async () => {} } },
  caches, URL, Promise, JSON, console, Response: { error: () => ({ error: true }) },
  fetch: async r => { if (!online) throw new TypeError('offline'); return { body: 'network ' + r.url }; } };
ctx.self.caches = caches; vm.createContext(ctx); vm.runInContext(code, ctx);
(async () => {
  let wait; await listeners.install({ waitUntil: p => wait = p }); await wait;
  const list = JSON.parse(code.match(/const FILES = (\[.*\]);/)[1]);
  assert.equal(store.size, list.length, 'every listed file cached');
  await listeners.activate({ waitUntil: p => wait = p }); await wait;
  online = false;
  const go = async (url, init = {}) => { let out = 'not handled'; listeners.fetch({ request: { url, method: init.method || 'GET', mode: init.mode || 'no-cors' }, respondWith: p => out = p }); return await out; };
  for (const p of ['', 'index.html', 'compare.html', 'private-folder-review.html', 'index.html?x=1', 'manifest.webmanifest', 'icons/icon-512.png'])
    assert.ok((await go(base + p)).body, 'offline: ' + (p || './'));
  assert.equal((await go(base + 'missing.html', { mode: 'navigate' })).body, 'index.html', 'unknown page falls back to index offline');
  assert.equal(await go('https://other.example/x.js'), 'not handled', 'other sites untouched');
  assert.equal(await go(base + 'index.html', { method: 'POST' }), 'not handled', 'POST untouched');
  console.log('service worker: all offline checks passed (' + list.length + ' files)');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
