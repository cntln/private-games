'use strict';
// Private games: a small poker ledger site for a home game.
// No dependencies: run it with `node server.js`. Data lives in ./data/db.json.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawn, exec } = require('node:child_process');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const FILE = path.join(DATA, 'db.json');
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '127.0.0.1';
const ARGS = new Set(process.argv.slice(2));
const SHARE = ARGS.has('--share') || process.env.SHARE === '1';

const newKey = () => crypto.randomBytes(18).toString('base64url');
const uid = () => Date.now().toString(36) + crypto.randomBytes(3).toString('hex');

/* ---------------- storage ---------------- */
let db;
let publicUrl = process.env.PUBLIC_URL || '';

function fresh() {
  return {
    v: 1, rev: 0, adminKey: newKey(),
    config: { name: 'Private games', buyIn: 20, rate: 1, mode: 'min', banker: '' },
    players: [], nights: {},
  };
}

function load() {
  fs.mkdirSync(DATA, { recursive: true });
  if (fs.existsSync(FILE)) {
    db = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } else {
    db = fresh();
    const seed = path.join(DATA, 'import.json');
    if (fs.existsSync(seed)) {
      try { importSeed(JSON.parse(fs.readFileSync(seed, 'utf8'))); console.log('Imported players and games from data/import.json'); }
      catch (e) { console.log('Could not read data/import.json: ' + e.message); }
    }
  }
  db.players ||= []; db.nights ||= {}; db.config ||= fresh().config; db.rev ||= 0;
  if (!db.adminKey || ARGS.has('--reset-admin')) db.adminKey = newKey();
  writeNow();
}

// Import from the Claude page export: {config:{roster:[...],...}, nights:[...]}
function importSeed(s) {
  const c = s.config || {};
  for (const k of ['name', 'buyIn', 'rate', 'mode']) if (c[k] != null) db.config[k] = c[k];
  for (const name of c.roster || []) addRosterPlayer(name);
  for (const n of s.nights || []) {
    if (!n || !Array.isArray(n.players)) continue;
    const night = {
      id: n.id || 'n' + uid(), date: n.date, status: n.status === 'live' ? 'live' : 'done',
      rate: n.rate || 1, buyIn: n.buyIn || 20, mode: n.mode || 'min', banker: n.banker || '',
      created: n.created || Date.now(), closed: n.closed, log: [],
      players: n.players.map(p => {
        const r = addRosterPlayer(p.name);
        return { id: p.id || uid(), pid: r.id, name: r.name, buys: (p.buys || []).map(Number), out: p.out == null ? null : Number(p.out) };
      }),
    };
    if (Array.isArray(n.payments)) night.payments = n.payments;
    if (night.status === 'live' && liveNight()) night.status = 'done';
    db.nights[night.id] = night;
  }
}

let writeTimer = null;
function writeNow() {
  clearTimeout(writeTimer); writeTimer = null;
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
  fs.renameSync(tmp, FILE);
  backup();
}
function backup() {
  try {
    const dir = path.join(DATA, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'db-' + new Date().toISOString().slice(0, 10) + '.json');
    if (!fs.existsSync(f)) {
      fs.copyFileSync(FILE, f);
      const old = fs.readdirSync(dir).filter(x => x.startsWith('db-')).sort();
      for (const x of old.slice(0, Math.max(0, old.length - 60))) fs.unlinkSync(path.join(dir, x));
    }
  } catch { /* backups are best effort */ }
}
function changed() {
  db.rev++;
  clearTimeout(writeTimer);
  writeTimer = setTimeout(writeNow, 200);
  broadcast();
}
function shutdown() {
  if (writeTimer) writeNow();
  if (tunnel) try { tunnel.kill(); } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

/* ---------------- helpers ---------------- */
const liveNight = () => Object.values(db.nights).find(n => n.status === 'live');
const num = v => typeof v === 'number' && isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && isFinite(+v) ? +v : null);
const money = v => { const x = num(v); return x == null ? null : Math.round(x * 100) / 100; };
const cleanName = v => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30);
const chips = x => '$' + (Math.round(x * 100) % 100 ? (+x).toFixed(2) : Math.round(x));
const cents = x => Math.round((x || 0) * 100);
const totIn = e => e.buys.reduce((a, b) => a + b, 0);
const pen = (x, rate) => Math.round((x || 0) * (rate || 1) * 100);

function fail(status, message) { const e = new Error(message); e.status = status; throw e; }

function addRosterPlayer(name) {
  const nm = cleanName(name);
  let p = db.players.find(x => x.name.toLowerCase() === nm.toLowerCase());
  if (!p) { p = { id: 'p' + uid(), name: nm, key: newKey() }; db.players.push(p); }
  return p;
}
function log(n, text) {
  n.log ||= [];
  n.log.push({ t: Date.now(), text });
  if (n.log.length > 300) n.log.splice(0, n.log.length - 300);
}
function results(n) {
  return n.players.map(e => {
    const inP = pen(totIn(e), n.rate), outP = pen(e.out || 0, n.rate);
    return { name: e.name, p: outP - inP };
  }).sort((a, b) => b.p - a.p);
}
function chipDiff(n) { return n.players.reduce((a, e) => a + cents(e.out || 0) - cents(totIn(e)), 0); }
function settle(rs, mode, banker) {
  const out = [];
  if (mode === 'bank' && rs.some(r => r.name === banker)) {
    for (const r of rs) { if (r.name === banker || !r.p) continue; out.push(r.p < 0 ? { from: r.name, to: banker, amt: -r.p } : { from: banker, to: r.name, amt: r.p }); }
  } else {
    const cr = rs.filter(r => r.p > 0).map(r => ({ n: r.name, a: r.p }));
    const dr = rs.filter(r => r.p < 0).map(r => ({ n: r.name, a: -r.p }));
    for (const d of dr) { const c = cr.find(c => c.a > 0 && c.a === d.a); if (c) { out.push({ from: d.n, to: c.n, amt: d.a }); c.a = 0; d.a = 0; } }
    const D = dr.filter(x => x.a).sort((a, b) => b.a - a.a), C = cr.filter(x => x.a).sort((a, b) => b.a - a.a);
    let i = 0, j = 0;
    while (i < D.length && j < C.length) {
      const a = Math.min(D[i].a, C[j].a);
      out.push({ from: D[i].n, to: C[j].n, amt: a });
      D[i].a -= a; C[j].a -= a; if (!D[i].a) i++; if (!C[j].a) j++;
    }
  }
  return out.map(x => ({ ...x, paid: false }));
}

/* ---------------- who is asking ---------------- */
function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function same(a, b) {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}
function identify(key) {
  if (!key) return null;
  if (same(key, db.adminKey)) return { role: 'admin' };
  const p = db.players.find(p => p.key && same(key, p.key));
  return p ? { role: 'player', pid: p.id } : null;
}
const who = req => identify(cookies(req).pg);

function view(me) {
  const admin = me.role === 'admin';
  const p = admin ? null : db.players.find(x => x.id === me.pid);
  return {
    rev: db.rev,
    me: admin ? { role: 'admin' } : { role: 'player', pid: me.pid, name: p ? p.name : '' },
    config: db.config,
    publicUrl: admin ? publicUrl : undefined,
    adminKey: admin ? db.adminKey : undefined,
    players: db.players.map(x => admin ? { id: x.id, name: x.name, key: x.key } : { id: x.id, name: x.name }),
    nights: db.nights,
  };
}

/* ---------------- actions ---------------- */
function entryOf(n, eid) { const e = n && n.players.find(x => x.id === eid); if (!e) fail(404, 'That player isn’t in tonight’s game.'); return e; }
function needLive() { const n = liveNight(); if (!n) fail(409, 'No game is running.'); return n; }
function amountOk(v, max = 100000) { const a = money(v); if (!(a > 0 && a <= max)) fail(400, 'Enter an amount above zero.'); return a; }

function act(me, a) {
  const type = a && a.type;
  if (type === 'buyin') { // a player adds chips to their own stack
    if (me.role !== 'player') fail(403, 'Use the buttons on a player’s row.');
    const n = needLive();
    const p = db.players.find(x => x.id === me.pid);
    const amt = a.amount == null ? n.buyIn : amountOk(a.amount, 10000);
    let e = n.players.find(x => x.pid === me.pid);
    if (!e) { e = { id: uid(), pid: p.id, name: p.name, buys: [], out: null }; n.players.push(e); log(n, `${p.name} joined the game`); }
    e.buys.push(amt);
    log(n, `${p.name} added ${chips(amt)}`);
    changed(); return {};
  }
  if (me.role !== 'admin') fail(403, 'Only the host can do that.');

  const c = db.config;
  switch (type) {
    case 'config': {
      if (a.name != null) c.name = cleanName(a.name).slice(0, 40) || 'Private games';
      if (a.buyIn != null) c.buyIn = amountOk(a.buyIn);
      if (a.rate != null) { const r = num(a.rate); if (!(r > 0 && r <= 1000)) fail(400, 'The rate must be above zero.'); c.rate = r; }
      if (a.mode != null) c.mode = a.mode === 'bank' ? 'bank' : 'min';
      if (a.banker != null) c.banker = db.players.some(p => p.name === a.banker) ? a.banker : '';
      break;
    }
    case 'player.add': {
      const nm = cleanName(a.name); if (!nm) fail(400, 'Type a name.');
      if (db.players.some(p => p.name.toLowerCase() === nm.toLowerCase())) fail(409, `${nm} is already a player.`);
      addRosterPlayer(nm); break;
    }
    case 'player.rename': {
      const p = db.players.find(x => x.id === a.id); if (!p) fail(404, 'Player not found.');
      const nm = cleanName(a.name); if (!nm) fail(400, 'Type a name.');
      if (db.players.some(x => x !== p && x.name.toLowerCase() === nm.toLowerCase())) fail(409, `${nm} is already a player.`);
      const n = liveNight(); if (n) for (const e of n.players) if (e.pid === p.id) e.name = nm;
      if (c.banker === p.name) c.banker = nm;
      p.name = nm; break;
    }
    case 'player.remove': {
      const i = db.players.findIndex(x => x.id === a.id); if (i < 0) fail(404, 'Player not found.');
      const [p] = db.players.splice(i, 1); if (c.banker === p.name) c.banker = ''; break;
    }
    case 'player.link': {
      const p = db.players.find(x => x.id === a.id); if (!p) fail(404, 'Player not found.');
      p.key = newKey(); break;
    }
    case 'game.start': {
      if (liveNight()) fail(409, 'A game is already running.');
      const ids = Array.isArray(a.pids) ? a.pids : [];
      const ps = db.players.filter(p => ids.includes(p.id));
      if (ps.length < 2) fail(400, 'Pick at least two players.');
      const buy = a.buyIn == null ? c.buyIn : amountOk(a.buyIn);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(a.date || '') ? a.date : new Date().toISOString().slice(0, 10);
      const n = { id: 'n' + uid(), date, status: 'live', rate: c.rate, buyIn: buy, mode: c.mode, banker: ps.some(p => p.name === c.banker) ? c.banker : '', created: Date.now(), log: [],
        players: ps.map(p => ({ id: uid(), pid: p.id, name: p.name, buys: [buy], out: null })) };
      log(n, `Game started with ${ps.length} players`);
      if (buy !== c.buyIn) c.buyIn = buy;
      db.nights[n.id] = n; break;
    }
    case 'game.addPlayer': {
      const n = needLive();
      let p = a.pid ? db.players.find(x => x.id === a.pid) : null;
      if (!p) { const nm = cleanName(a.name); if (!nm) fail(400, 'Type a name.'); p = addRosterPlayer(nm); }
      if (n.players.some(e => e.pid === p.id)) fail(409, `${p.name} is already in the game.`);
      n.players.push({ id: uid(), pid: p.id, name: p.name, buys: [n.buyIn], out: null });
      log(n, `Host added ${p.name} to the game`); break;
    }
    case 'game.removePlayer': {
      const n = needLive(); const e = entryOf(n, a.eid); const index = n.players.indexOf(e);
      n.players.splice(index, 1); log(n, `Host took ${e.name} out of the game`);
      changed(); return { undo: { type: 'game.restoreEntry', entry: e, index } };
    }
    case 'game.restoreEntry': {
      const n = needLive(); const e = a.entry || {};
      if (n.players.some(x => x.id === e.id || (e.pid && x.pid === e.pid))) fail(409, 'That player is already back in.');
      const entry = { id: String(e.id || uid()), pid: e.pid, name: cleanName(e.name), buys: (e.buys || []).map(money).filter(x => x > 0), out: e.out == null ? null : money(e.out) };
      if (!entry.name) fail(400, 'Bad player.');
      n.players.splice(Math.max(0, Math.min(n.players.length, a.index | 0)), 0, entry);
      log(n, `Host put ${entry.name} back in`); break;
    }
    case 'game.buyin': {
      const n = needLive(); const e = entryOf(n, a.eid); const amt = amountOk(a.amount == null ? n.buyIn : a.amount);
      const i = a.index == null ? e.buys.length : Math.max(0, Math.min(e.buys.length, a.index | 0));
      e.buys.splice(i, 0, amt); log(n, `Host added ${chips(amt)} for ${e.name}`); break;
    }
    case 'game.removeBuyin': {
      const n = needLive(); const e = entryOf(n, a.eid); const i = a.index | 0;
      if (i < 0 || i >= e.buys.length) fail(404, 'That buy-in is gone already.');
      const [amt] = e.buys.splice(i, 1); log(n, `Host removed a ${chips(amt)} buy-in from ${e.name}`);
      changed(); return { undo: { type: 'game.buyin', eid: e.id, amount: amt, index: i } };
    }
    case 'game.cashout': {
      const n = needLive(); const e = entryOf(n, a.eid);
      if (a.out == null || a.out === '') e.out = null;
      else { const v = money(a.out); if (v == null || v < 0 || v > 1e7) fail(400, 'Cash-out must be zero or more.'); e.out = v; }
      break;
    }
    case 'game.mode': {
      const n = needLive(); n.mode = a.mode === 'bank' ? 'bank' : 'min';
      if (a.banker != null) n.banker = n.players.some(e => e.name === a.banker) ? a.banker : '';
      if (n.mode === 'bank' && !n.players.some(e => e.name === n.banker)) n.banker = (n.players.find(e => e.name === c.banker) || n.players[0] || {}).name || '';
      break;
    }
    case 'game.save': {
      const n = needLive();
      if (chipDiff(n)) fail(409, 'The cash-outs don’t add up to the buy-ins yet.');
      n.payments = settle(results(n), n.mode, n.banker); n.status = 'done'; n.closed = Date.now();
      log(n, 'Game saved'); break;
    }
    case 'game.discard': { const n = needLive(); delete db.nights[n.id]; break; }
    case 'night.paid': {
      const n = db.nights[a.nid]; const p = n && n.payments && n.payments[a.k | 0];
      if (!p) fail(404, 'Payment not found.'); p.paid = !!a.paid; break;
    }
    case 'night.reopen': {
      const n = db.nights[a.nid]; if (!n) fail(404, 'Game not found.');
      if (liveNight()) fail(409, 'Finish or discard the game that’s running first.');
      n.status = 'live'; delete n.payments; log(n, 'Host reopened the game'); break;
    }
    case 'night.delete': { if (!db.nights[a.nid]) fail(404, 'Game not found.'); delete db.nights[a.nid]; break; }
    default: fail(400, 'Unknown action.');
  }
  changed();
  return {};
}

/* ---------------- live updates ---------------- */
const streams = new Set();
function broadcast() { for (const res of streams) res.write(`event: rev\ndata: ${db.rev}\n\n`); }
setInterval(() => { for (const res of streams) res.write(': ping\n\n'); }, 25000).unref();

/* ---------------- http ---------------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
const SECURITY = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};
function send(res, status, body, headers = {}) {
  const json = typeof body !== 'string';
  res.writeHead(status, { ...SECURITY, 'Cache-Control': 'no-store', 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', ...headers });
  res.end(json ? JSON.stringify(body) : body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on('data', c => { size += c.length; if (size > 64 * 1024) { reject(Object.assign(new Error('Too much data.'), { status: 413 })); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}
function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.resolve(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'Not found');
  res.writeHead(200, { ...SECURITY, 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}
function cookieFor(req, key, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `pg=${encodeURIComponent(key)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://local');
    const p = url.pathname;

    if (req.method === 'GET' && p.startsWith('/k/')) {
      const key = decodeURIComponent(p.slice(3));
      if (!identify(key)) { res.writeHead(302, { ...SECURITY, Location: '/?link=old' }); return res.end(); }
      res.writeHead(302, { ...SECURITY, 'Set-Cookie': cookieFor(req, key, 60 * 60 * 24 * 400), Location: '/' });
      return res.end();
    }
    if (req.method === 'GET' && p === '/signout') {
      res.writeHead(302, { ...SECURITY, 'Set-Cookie': cookieFor(req, '', 0), Location: '/' });
      return res.end();
    }
    if (p.startsWith('/api/')) {
      const me = who(req);
      if (!me) return send(res, 401, { error: 'Open your personal link to sign in.' });
      if (req.method === 'GET' && p === '/api/state') return send(res, 200, view(me));
      if (req.method === 'GET' && p === '/api/events') {
        res.writeHead(200, { ...SECURITY, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write(`retry: 3000\nevent: rev\ndata: ${db.rev}\n\n`);
        streams.add(res);
        req.on('close', () => streams.delete(res));
        return;
      }
      if (req.method === 'POST' && p === '/api/action') {
        if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'Send JSON.' });
        let body;
        try { body = JSON.parse(await readBody(req) || '{}'); } catch (e) { return send(res, e.status || 400, { error: e.status ? e.message : 'Bad request.' }); }
        try {
          const extra = act(me, body);
          const after = who(req);
          return send(res, 200, { ok: true, ...extra, state: after ? view(after) : null });
        } catch (e) {
          return send(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong on the server.' });
        }
      }
      return send(res, 404, { error: 'Not found.' });
    }
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, p);
    send(res, 405, 'Method not allowed');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'Server error.' });
  }
});

/* ---------------- sharing over the internet ---------------- */
let tunnel = null;
function startTunnel() {
  try {
    tunnel = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`], { windowsHide: true });
  } catch { tunnel = null; }
  if (!tunnel) return;
  const onData = buf => {
    const m = String(buf).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m && m[0] !== publicUrl) {
      publicUrl = m[0];
      console.log(`\n  Friends can reach the site at:  ${publicUrl}`);
      console.log(`  Your admin link for that address: ${publicUrl}/k/${db.adminKey}`);
      console.log('  Send each friend their own link from the Setup tab.\n');
      broadcast();
    }
  };
  tunnel.stdout.on('data', onData);
  tunnel.stderr.on('data', onData);
  tunnel.on('error', () => {
    tunnel = null;
    console.log('\n  To let friends in over the internet, install cloudflared once:');
    console.log('    winget install --id Cloudflare.cloudflared');
    console.log('  then close this window and run start.bat again.\n');
  });
  tunnel.on('exit', code => { if (tunnel) { tunnel = null; console.log(`  The internet link stopped (code ${code}).`); publicUrl = ''; broadcast(); } });
}

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  return null;
}
function openBrowser(url) {
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

load();
server.listen(PORT, HOST, () => {
  const local = `http://localhost:${PORT}`;
  const adminLink = `${local}/k/${db.adminKey}`;
  try { fs.writeFileSync(path.join(DATA, 'ADMIN-LINK.txt'), `Your admin link (keep it private):\n${adminLink}\n\nIf you share the site with start.bat, the window shows the admin link for the internet address too.\n`); } catch {}
  console.log(`\n  ${db.config.name} is running.`);
  console.log(`  On this computer: ${local}`);
  if (HOST === '0.0.0.0') { const lan = lanAddress(); if (lan) console.log(`  On your Wi-Fi:    http://${lan}:${PORT}`); }
  console.log(`  Your admin link (keep it private): ${adminLink}`);
  console.log('  Leave this window open while you play. Press Ctrl+C to stop.\n');
  if (ARGS.has('--open')) openBrowser(adminLink);
  if (SHARE) startTunnel();
});
server.on('error', e => {
  if (e.code === 'EADDRINUSE') console.log(`\n  Port ${PORT} is busy. Is the site already running in another window?\n`);
  else console.log(e);
  process.exit(1);
});
