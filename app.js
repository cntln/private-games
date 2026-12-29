'use strict';
{
const $ = s => document.querySelector(s);
const app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad2 = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); };
const pdate = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const fdate = s => pdate(s).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const fdateY = s => pdate(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const ftime = t => { const d = new Date(t); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
const num = v => { const x = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')); return isFinite(x) ? x : null; };
// 1,000 rather than 1000, with pennies only when there are some
const C0 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 }), C2 = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const chips = x => { const a = Math.abs(+x || 0); return (x < 0 ? '−' : '') + '£' + (Math.round(a * 100) % 100 ? C2 : C0).format(a); };
const gbp = p => { const a = Math.abs(p); return '£' + (a % 100 ? C2 : C0).format(a / 100); };
const sgn = p => (p > 0 ? '+' : p < 0 ? '−' : '') + gbp(p);
const sgnA = p => (p > 0 ? '+' : p < 0 ? '-' : ' ') + gbp(p);
const pen = (x, rate) => Math.round(Math.round((x || 0) * 100) * (rate || 1));
const cents = x => Math.round((x || 0) * 100);
const totIn = e => e.buys.reduce((a, b) => a + b, 0);
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const dEsc = s => String(s).replace(/[\\*_~|`>]/g, '\\$&').replace(/@/g, '@\u200b');   // a player called @everyone shouldn't ping the server
const PAL = ['#3b7bff', '#e0663a', '#14a38b', '#c2417e', '#7c5cf0', '#b8860b', '#1597c9', '#d94a5c', '#5b8c32', '#8a6cff'];
const VIEWS = ['tonight', 'leaderboard', 'history', 'setup'];
const smooth = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';

let S = null, signedOut = false, view = 'tonight', needR = false, focusNext = null;
let confirmKey = null, customFor = null, startSel = null, startDate = null, startBuy = null, yearSel = null, renaming = null;
const openN = new Set(), pendOut = new Map(), outTimers = new Map();

const isAdmin = () => S && S.me.role === 'admin';
const myPid = () => S && S.me.pid;
const live = () => S && Object.values(S.nights).find(n => n.status === 'live');
const done = () => S ? Object.values(S.nights).filter(n => n.status === 'done').sort((a, b) => b.date.localeCompare(a.date) || (b.closed || 0) - (a.closed || 0)) : [];
const rosterName = (pid, fallback) => { const p = S.players.find(x => x.id === pid); return p ? p.name : fallback; };

const avc = n => { const k = String(n).toLowerCase(), i = S ? S.players.findIndex(r => r.name.toLowerCase() === k) : -1; if (i >= 0) return PAL[i % PAL.length]; let h = 2166136261; for (const c of k) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0; return PAL[h % PAL.length]; };
const ini = n => { const w = String(n).trim().split(/\s+/); return (w.length > 1 ? [...w[0]][0] + [...w[1]][0] : [...w[0]].slice(0, 2).join('')).toUpperCase(); };
const av = (n, s = '') => `<span class="av ${s}" style="--c:${avc(n)}" aria-hidden="true">${esc(ini(n))}</span>`;

/* ---------- maths ---------- */
function results(n) {
  const rs = n.players.map(e => { const inP = pen(totIn(e), n.rate), outP = pen(e.out || 0, n.rate); return { id: e.id, pid: e.pid, name: e.name, buys: e.buys.length, inP, outP, p: outP - inP }; });
  return (chipDiff(n) ? rs : even(rs)).sort((a, b) => b.p - a.p);
}
// Changing chips into pounds can leave a stray penny or two. The biggest amounts take it, so what's owed always matches what's won
function even(rs) {
  let d = rs.reduce((a, r) => a + r.p, 0); const by = [...rs].sort((a, b) => Math.abs(b.p) - Math.abs(a.p) || (a.name < b.name ? -1 : 1));
  for (let i = 0; d && by.length; i = (i + 1) % by.length) { const s = Math.sign(d); by[i].p -= s; d -= s; } return rs;
}

function chipDiff(n) { return n.players.reduce((a, e) => a + cents(e.out || 0) - cents(totIn(e)), 0); }
function balInfo(n) {
  const tin = n.players.reduce((a, e) => a + totIn(e), 0), tout = n.players.reduce((a, e) => a + (e.out || 0), 0), d = chipDiff(n), blank = n.players.filter(e => e.out == null).length;
  let msg = 'Chips balance', hint = '';
  if (d < 0) { msg = `${chips(-d / 100)} still to cash out`; hint = blank ? `${plural(blank, 'player')} to enter` : 'check for a typo or a buy-in logged twice'; }
  else if (d > 0) { msg = `${chips(d / 100)} more out than in`; const step = cents(n.buyIn); hint = step && d % step === 0 ? `looks like ${d / step === 1 ? 'a rebuy is' : plural(d / step, 'rebuy') + ' are'} missing` : 'check the cash-outs for a typo'; }
  return { tin, tout, d, msg, hint, pct: tin ? Math.max(0, Math.min(100, tout / tin * 100)) : 0 };
}
function settle(rs, mode, banker) {
  const out = [];
  if (mode === 'bank' && rs.some(r => r.name === banker)) {
    for (const r of rs) { if (r.name === banker || !r.p) continue; out.push(r.p < 0 ? { from: r.name, to: banker, amt: -r.p } : { from: banker, to: r.name, amt: r.p }); }
  } else {
    const cr = rs.filter(r => r.p > 0).map(r => ({ n: r.name, a: r.p })), dr = rs.filter(r => r.p < 0).map(r => ({ n: r.name, a: -r.p }));
    for (const d of dr) { const c = cr.find(c => c.a > 0 && c.a === d.a); if (c) { out.push({ from: d.n, to: c.n, amt: d.a }); c.a = 0; d.a = 0; } }
    const D = dr.filter(x => x.a).sort((a, b) => b.a - a.a), C = cr.filter(x => x.a).sort((a, b) => b.a - a.a);
    let i = 0, j = 0;
    while (i < D.length && j < C.length) { const a = Math.min(D[i].a, C[j].a); out.push({ from: D[i].n, to: C[j].n, amt: a }); D[i].a -= a; C[j].a -= a; if (!D[i].a) i++; if (!C[j].a) j++; }
  }
  return out.map(x => ({ ...x, paid: false }));
}
function discordMsg(n, rs, pays) {
  const nm = r => r.name.replace(/`/g, "'").slice(0, 14), ev = n.report && n.report.luck;
  const w = Math.max(4, ...rs.map(r => nm(r).length));
  const pot = rs.reduce((a, r) => a + r.inP, 0);
  let s = `**♠ ${dEsc(S.config.name)} · ${fdate(n.date)}**\nPot ${gbp(pot)} · ${rs.length} players${n.report && n.report.head ? ' · ' + dEsc(n.report.head.split(' · ').slice(0, -1).join(' · ')) : ''}\n\`\`\`\n${ev ? ''.padEnd(w + 1) + 'Result'.padStart(10) + 'Luck'.padStart(10) + '\n' : ''}${rs.map(r => nm(r).padEnd(w + 1) + sgnA(r.p).padStart(10) + (ev ? sgnA(luckOf(n, r)).padStart(10) : '')).join('\n')}\n\`\`\`\n`;
  if (n.report) s += n.report.lines.map(([i, t, x]) => `${i} **${dEsc(t)}:** ${dEsc(x)}\n`).join('') + '\n';
  s += pays.length ? '**Settle up**\n' + pays.map(p => `${dEsc(p.from)} → ${dEsc(p.to)}  **${gbp(p.amt)}**`).join('\n') : 'Everyone broke even. Nothing to pay.';
  return s;
}
function discordHTML(t) {
  return t.split('```').map((part, i) => {
    if (i % 2) return `<pre>${esc(part.replace(/^\n/, '').replace(/\n$/, ''))}</pre>`;
    return esc(part).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\\([\\*_~|`]|&gt;)/g, '$1').replace(/^\n|\n$/g, '').replace(/\n/g, '<br>');
  }).join('');
}

/* ---------- database ---------- */
const CFG = window.PG_CONFIG || {};
const qs = new URLSearchParams(location.search);
if (qs.get('k')) { try { localStorage.setItem('pgKey', qs.get('k')); } catch {} history.replaceState(null, '', location.pathname + location.hash); }
let KEY = null; try { KEY = localStorage.getItem('pgKey'); } catch {}
KEY = qs.get('k') || KEY;   // still signs you in where the browser won't save anything
let linkChanged = false;
async function rpc(fn, args) {
  const r = await fetch(`${CFG.url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: CFG.key, 'Content-Type': 'application/json' }, body: JSON.stringify(args || {}) });
  const j = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error(j && ['P0001', '28000'].includes(j.code) ? j.message : 'That didn’t work. Check what you typed and try again.'); e.signin = j && j.code === '28000'; e.http = r.status; throw e; }
  return j;
}
function signedOutNow() { if (KEY) linkChanged = true; S = null; signedOut = true; setSync('Not signed in', 1); render(true); }
function setSync(t, warn) { const s = $('#sync'); s.textContent = t; s.classList.toggle('warn', !!warn); }
function applyState(s) {
  if (!s) return;
  if (S && S.rev !== s.rev) snaps = null;
  S = s; signedOut = false; if (isAdmin()) copySoon();
  const n = live();
  if (n) for (const [eid, v] of pendOut) { const e = n.players.find(x => x.id === eid); if (e) e.out = v; }
  if (!isAdmin() && view === 'setup') { view = 'tonight'; }
  render();
}
async function refresh() {
  if (!KEY) { signedOutNow(); return false; }
  try { applyState(await rpc('pg_state', { k: KEY })); setSync('Live'); return true; }
  catch (e) { if (e.signin) signedOutNow(); else setSync('Can’t reach the ledger', 1); return false; }
}
async function send(a, quiet) {
  try { const j = await rpc('pg_act', { k: KEY, a }); applyState(j.state); return j; }
  catch (e) {
    if (e.signin) { signedOutNow(); return null; }
    if (!quiet) toast(e.http ? e.message : 'Can’t reach the ledger. Check your connection.');
    refresh(); return null;
  }
}
let polling = false;
async function poll() {
  if (!S) return;
  try { const rev = await rpc('pg_rev', { k: KEY }); setSync('Live'); if (rev > S.rev) await refresh(); }
  catch (e) { if (e.signin) { signedOutNow(); return; } setSync('Reconnecting…', 1); }
}
function connect() {
  if (polling) return; polling = true;
  const tick = async () => { await poll(); if (S) setTimeout(tick, document.hidden ? 15000 : live() ? 2500 : 6000); else polling = false; };
  setTimeout(tick, 2500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
}

/* ---------- views ---------- */
function header() {
  const name = S ? S.config.name : 'Private games';
  $('#gname').textContent = name; document.title = name;
  $('#sub').textContent = S && +S.config.rate !== 1 ? `Poker home game · £1 of chips = ${gbp(pen(1, S.config.rate))}` : 'Poker home game';
  const w = $('#whoami');
  if (S) { w.hidden = false; w.innerHTML = isAdmin() ? 'Host' : `Signed in as <b>${esc(S.me.name)}</b>`; } else w.hidden = true;
  $('#setupTab').hidden = !isAdmin();
  $('#tabs').hidden = !S;
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', b.dataset.view === view);
}
function signinView() {
  const old = linkChanged;
  return `<section class="wrap pad"><div class="center"><div class="panel">
    <h2>${old ? 'That link has changed' : 'Ask the host for your link'}</h2>
    <p class="lead">${old ? 'The host made a new link for you, or the site moved to a new address. Ask them to send you your current link.' : 'Everyone has their own private link to this site. Open the one the host sent you and you’ll be signed in on this device.'}</p>
  </div></div></section>`;
}
function owedList() { const out = []; for (const n of done()) (n.payments || []).forEach((p, k) => { if (!p.paid) out.push({ n, p, k }); }); return out; }
function oweRow(n, p, k, showDate) {
  const box = isAdmin() ? `<input type="checkbox" data-act="paid" data-nid="${esc(n.id)}" data-k="${k}" ${p.paid ? 'checked' : ''} aria-label="${esc(p.from)} paid ${esc(p.to)} ${gbp(p.amt)}">` : `<span class="badge ${p.paid ? 'ok' : 'due'}">${p.paid ? 'Paid' : 'Owed'}</span>`;
  return `<label class="owe">${box}<span class="duo">${av(p.from, 's')}<i aria-hidden="true">→</i>${av(p.to, 's')}</span><span><b>${esc(p.from)}</b> pays <b>${esc(p.to)}</b>${showDate ? `<small>${esc(fdate(n.date))}</small>` : ''}</span><b class="amt">${gbp(p.amt)}</b></label>`;
}
function sidePanels() {
  const owed = owedList(), last = done()[0];
  return `<div class="col">
    <div class="panel"><h3>Still owed</h3>${owed.length ? `<div class="owed">${owed.map(o => oweRow(o.n, o.p, o.k, 1)).join('')}</div>` : '<p class="mut" style="margin:0">Everyone’s square.</p>'}</div>
    ${last ? `<div class="panel"><h3>Last game · ${esc(fdate(last.date))}</h3><ul class="mini">${results(last).map(r => `<li>${av(r.name, 's')}<span class="nm">${esc(r.name)}</span><b class="${r.p > 0 ? 'up' : r.p < 0 ? 'dn' : ''}">${sgn(r.p)}</b></li>`).join('')}</ul></div>` : ''}
  </div>`;
}
function startView() {
  startDate ??= today(); startBuy ??= String(S.config.buyIn);
  const ids = new Set(S.players.map(p => p.id));
  if (!startSel) { const last = done()[0]; startSel = new Set(last ? last.players.map(e => e.pid).filter(x => ids.has(x)) : []); }
  for (const x of [...startSel]) if (!ids.has(x)) startSel.delete(x);
  const k = startSel.size;
  return `<section class="wrap pad"><div class="g2">
  <div class="panel">
    <h2>New game</h2><p class="lead">Pick who’s in tonight, then deal. Players can add their own rebuys from their link.</p>
    <div class="row2"><label>Date<input type="date" id="sDate" value="${esc(startDate)}"></label><label>Buy-in, in chips<span class="dollar"><input id="sBuy" inputmode="decimal" value="${esc(startBuy)}"></span></label></div>
    <p class="lbl">Who’s playing?<span>${k} picked</span></p>
    ${S.players.length ? `<div class="seats">${S.players.map(p => `<button class="seat" data-act="pick" data-pid="${esc(p.id)}" aria-pressed="${startSel.has(p.id)}">${av(p.name, 'l')}<span class="sn">${esc(p.name)}</span></button>`).join('')}</div>` : '<p class="empty">Add your players below. Each one gets a personal link in Setup.</p>'}
    <form id="fAddRoster" class="inl"><input id="addRoster" placeholder="Add a player" autocomplete="off" maxlength="30" aria-label="Player name"><button class="btn">Add</button></form>
    <button class="pri big" data-act="start" ${k < 2 ? 'disabled' : ''}>${k < 2 ? 'Pick at least two players' : `Deal in ${k} players`}</button>
  </div>
  ${sidePanels()}
  </div></section>`;
}
function waitView() {
  return `<section class="wrap pad"><div class="g2">
  <div class="panel"><h2>No game running</h2><p class="lead">When the host deals tonight’s game, it shows up here and you can add your own buy-ins.</p></div>
  ${sidePanels()}
  </div></section>`;
}
function rowHTML(n, e) {
  // a game fed by the poker table is read-only here, so the two always match
  const admin = isAdmin() && !n.locked, mine = !isAdmin() && e.pid === myPid();
  const net = pen(e.out || 0, n.rate) - pen(totIn(e), n.rate), id = esc(e.id);
  const chipsHTML = e.buys.map((b, i) => admin
    ? `<button class="chip" data-act="rmb" data-i="${i}" title="Tap to remove" aria-label="Remove ${chips(b)} buy-in">${chips(b)}</button>`
    : `<span class="chip ro" style="display:inline-flex;align-items:center">${chips(b)}</span>`).join('');
  const canAdd = !n.locked && (admin || mine);
  const adders = canAdd ? `<button class="add" data-act="rebuy">+ ${chips(n.buyIn)}</button>${customFor === e.id ? `<form class="cust" data-eid="${id}"><input id="cust-${id}" inputmode="decimal" placeholder="£" aria-label="Other buy-in amount"><button class="add">Add</button></form>` : `<button class="add alt" data-act="custom">Other</button>`}` : '';
  const out = admin
    ? `<label class="pc-out"><span class="l">Cash-out</span><span class="dollar"><input id="out-${id}" data-act="out" placeholder="0" aria-label="${esc(e.name)} cash-out in chips" value="${e.out == null ? '' : e.out}"></span></label>`
    : `<div class="pc-out"><span class="l">Cash-out</span><b style="font-size:18px">${e.out == null ? '<span class="mut">–</span>' : chips(e.out)}</b></div>`;
  return `<div class="pc ${mine ? 'me' : ''}" data-eid="${id}">
    <div class="pc-id">${av(e.name)}<div><b>${esc(e.name)}${mine ? '<span class="youtag">You</span>' : ''}</b><small>${chips(totIn(e))} in</small></div></div>
    <div class="pc-buy">${chipsHTML}${adders}</div>
    ${out}
    <div class="pc-net ${net > 0 ? 'up' : net < 0 ? 'dn' : ''}" id="net-${id}">${sgn(net)}</div>
    ${admin ? `<button class="x" data-act="rmp" aria-label="Take ${esc(e.name)} out of tonight’s game">×</button>` : '<span></span>'}
  </div>`;
}
function tableHTML(n) {
  const admin = (isAdmin() && !n.locked), b = balInfo(n), pot = n.players.reduce((a, e) => a + pen(totIn(e), n.rate), 0);
  const discard = !admin ? '' : confirmKey === 'discard' ? `<div class="cfm"><span>Throw away tonight’s numbers?</span><button class="danger" data-act="discardYes">Discard</button><button class="btn" data-act="cancel">Keep</button></div>` : `<div class="cfm"><button class="quiet" data-act="discard">Discard game</button></div>`;
  let h = `<p class="k">Tonight’s pot</p><p class="potv">${gbp(pot)}</p>
    <div class="meter ${!b.d ? 'ok' : b.d > 0 ? 'over' : ''}"><i style="width:${b.pct.toFixed(1)}%"></i></div>
    <p class="mstat"><b>${b.d ? esc(b.msg) : '✓ Chips balance'}</b>${b.hint ? ` · ${esc(b.hint)}` : ''}</p>
    <p class="mstat sm">${chips(b.tout)} cashed out of ${chips(b.tin)} bought in</p>
    <hr><h3>Settle up</h3>`;
  if (admin) {
    h += `<div class="seg2" role="group" aria-label="How to settle"><button data-act="mode" data-m="min" aria-pressed="${n.mode !== 'bank'}">Fewest payments</button><button data-act="mode" data-m="bank" aria-pressed="${n.mode === 'bank'}">Through a banker</button></div>
    ${n.mode === 'bank' ? `<label>Banker<select id="banker" aria-label="Banker">${n.players.map(e => `<option value="${esc(e.name)}" ${e.name === n.banker ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></label>` : ''}`;
  } else h += `<p class="ro-note">${n.mode === 'bank' && n.banker ? `Everyone settles with ${esc(n.banker)}.` : 'Fewest payments between players.'} The host enters cash-outs at the end.</p>`;
  if (b.d) return h + `<p class="wait">Payments show up here once every cash-out is in and the chips balance.</p>` + discard;
  const rs = results(n), pays = settle(rs, n.mode, n.banker);
  h += pays.length ? `<ol class="pays">${pays.map(x => `<li class="pay"><span class="duo">${av(x.from, 's')}<i aria-hidden="true">→</i>${av(x.to, 's')}</span><span class="who">${esc(x.from)} <span>pays</span> ${esc(x.to)}</span><b>${gbp(x.amt)}</b></li>`).join('')}</ol>` : '<p class="wait">Everyone broke even. Nothing to pay.</p>';
  h += `<div class="dc"><div class="dch"><span>Preview in Discord</span><button class="dcopy" data-act="copy">Copy message</button></div><div class="dcb">${discordHTML(discordMsg(n, rs, pays))}</div></div>`;
  if (admin) h += `<button class="pri" data-act="saveNight">Save game to the ledger</button>`;
  return h + discard;
}
function feedHTML(n) {
  const L = (n.log || []).slice(-10).reverse();
  return L.length ? `<h3 class="sec" style="margin-top:28px">At the table</h3><ul class="feed">${L.map(x => `<li><time>${ftime(x.t)}</time><span>${esc(x.text.replace(/\$(?=\d)/g, '£'))}</span></li>`).join('')}</ul>` : '';
}
function mbarHTML(n) { const b = balInfo(n); return `<span>${b.d ? esc(b.msg) : '✓ Chips balance'}</span><button class="pri" data-act="toTable">Settle up</button>`; }
function liveView(n) {
  const admin = isAdmin() && !n.locked;
  const mineIn = !isAdmin() && n.players.some(e => e.pid === myPid());
  const others = S.players.filter(p => !n.players.some(e => e.pid === p.id));
  return `<section class="wrap pad"><div class="lv">
    <div>
      <div class="lhead"><div><h2>${esc(fdate(n.date))}</h2><p class="mut">${chips(n.buyIn)} buy-in · ${plural(n.players.length, 'player')}</p></div></div>
      ${!isAdmin() && !mineIn && !n.locked ? `<div class="joincard"><p><b>You’re not in tonight’s game.</b> Join with a ${chips(n.buyIn)} buy-in.</p><button class="pri" data-act="join">Join game</button></div>` : ''}
      ${n.locked ? `<p class="notice"><b>Linked to the poker table.</b> Buy-ins there show up here by themselves. Chips and cash-outs unlock when ${isAdmin() ? 'you send' : 'the host sends'} the final stacks. <a href="../poker-table/" style="color:inherit">Open the table</a></p>` : ''}
      <div class="players">${n.players.map(e => rowHTML(n, e)).join('')}</div>
      ${admin ? `<form id="fAddLive" class="inl addlive"><input id="addLive" list="rosterList" placeholder="Add a late arrival" maxlength="30" autocomplete="off" aria-label="Late arrival name"><button class="btn">Add player</button></form>
      <datalist id="rosterList">${others.map(o => `<option value="${esc(o.name)}">`).join('')}</datalist>` : n.locked ? '' : `<p class="ro-note">You can add buy-ins to your own stack. Only the host can take chips away or change cash-outs.</p>`}
      ${feedHTML(n)}
    </div>
    <aside class="tbl" id="tbl">${tableHTML(n)}</aside>
  </div></section>
  <div class="mbar" id="mbar">${mbarHTML(n)}</div>`;
}
function vBoard() {
  const ds = done(), years = [...new Set(ds.map(n => n.date.slice(0, 4)))].sort().reverse();
  if (!yearSel || (yearSel !== 'all' && !years.includes(yearSel))) yearSel = years[0] || 'all';
  const list = ds.filter(n => yearSel === 'all' || n.date.startsWith(yearSel)), label = yearSel === 'all' ? 'All time' : `${yearSel} season`;
  const agg = {}; let pot = 0, big = null;
  for (const n of list) { results(n).forEach((r, i) => { pot += r.inP; const k = r.pid || r.name.toLowerCase(); const a = agg[k] ??= { name: rosterName(r.pid, r.name), nights: 0, net: 0, tops: 0 }; a.nights++; a.net += r.p; if (i === 0 && r.p > 0) a.tops++; if (!big || r.p > big.p) big = { ...r, date: n.date }; }); }
  const rows = Object.values(agg).sort((a, b) => b.net - a.net), max = Math.max(1, ...rows.map(r => Math.abs(r.net)));
  const title = rows.length ? `${esc(rows[0].name)} ${rows[0].net > 0 ? 'leads' : 'tops the table'} on ${sgn(rows[0].net)}` : 'No games saved yet';
  const sub = r => `${plural(r.nights, 'game')}${r.tops ? ` · ${r.tops} win${r.tops > 1 ? 's' : ''}` : ''}`;
  return `<section class="wrap pad">
    <div class="bhead"><div><p class="mut">${esc(label)}</p><h2 class="title">${title}</h2></div><div class="ctl">${years.length ? `<select id="yearSel" aria-label="Season">${years.map(y => `<option ${y === yearSel ? 'selected' : ''}>${y}</option>`).join('')}<option value="all" ${yearSel === 'all' ? 'selected' : ''}>All time</option></select>` : ''}${rows.length ? '<button class="btn" data-act="copyBoard">Copy for Discord</button>' : ''}</div></div>
    ${rows.length ? `<div class="podium">${rows.slice(0, 3).map((r, i) => `<div class="pod p${i + 1}"><span class="rk">${['1st', '2nd', '3rd'][i]}</span>${av(r.name, 'l')}<span class="nm">${esc(r.name)}</span><span class="v ${i && r.net > 0 ? 'up' : r.net < 0 ? 'dn' : ''}">${sgn(r.net)}</span><small>${sub(r)}</small></div>`).join('')}</div>
    <div class="stats"><div><b>${list.length}</b><span>${list.length === 1 ? 'game' : 'games'} played</span></div><div><b>${gbp(pot)}</b><span>total bought in</span></div><div><b>${big && big.p > 0 ? sgn(big.p) : '–'}</b><span>${big && big.p > 0 ? `best night · ${esc(big.name)}, ${esc(fdate(big.date))}` : 'best night'}</span></div></div>
    <div>${rows.map((r, i) => `<div class="brow"><span class="rkn">${i + 1}</span><span class="bn">${av(r.name, 's')}<span><b>${esc(r.name)}</b><small>${sub(r)}</small></span></span><span class="bar"><i class="${r.net >= 0 ? 'up' : 'dn'}" style="width:${(Math.abs(r.net) / max * 50).toFixed(1)}%"></i></span><b class="bv ${r.net > 0 ? 'up' : r.net < 0 ? 'dn' : ''}">${sgn(r.net)}</b></div>`).join('')}</div>`
    : `<p class="empty">The table fills in after the first saved game.</p>`}
  </section>`;
}
function boardText() {
  const ds = done().filter(n => yearSel === 'all' || n.date.startsWith(yearSel)), agg = {};
  for (const n of ds) for (const r of results(n)) { const k = r.pid || r.name.toLowerCase(); const a = agg[k] ??= { name: rosterName(r.pid, r.name).replace(/`/g, "'").slice(0, 18), nights: 0, net: 0 }; a.nights++; a.net += r.p; }
  const rows = Object.values(agg).sort((a, b) => b.net - a.net), w = Math.max(4, ...rows.map(r => r.name.length));
  return `**♠ ${dEsc(S.config.name)} leaderboard · ${yearSel === 'all' ? 'all time' : yearSel}**\n\`\`\`\n${rows.map((r, i) => `${String(i + 1).padStart(2)}. ${r.name.padEnd(w + 2)}${sgnA(r.net).padStart(10)}  ${plural(r.nights, 'game')}`).join('\n')}\n\`\`\``;
}
// How the cards fell for someone, sent over from the poker table. EV is their result with that taken out
const luckOf = (n, r) => n.report && n.report.luck ? n.report.luck[r.pid] ?? 0 : null;
const evCells = (n, r) => { const l = luckOf(n, r); return l == null ? '' : [['Luck', l], ['EV', r.p - l]].map(([t, v]) => `<td data-l="${t}" class="n ${v > 0 ? 'up' : v < 0 ? 'dn' : ''}">${sgn(v)}</td>`).join(''); };
function vHist() {
  const admin = isAdmin(), owed = owedList(), tot = owed.reduce((a, o) => a + o.p.amt, 0), ds = done();
  return `<section class="wrap pad">
    <div class="bhead"><div><p class="mut">Payments</p><h2 class="title">${owed.length ? `${plural(owed.length, 'payment')} still owed · ${gbp(tot)}` : 'Everyone’s square'}</h2></div></div>
    ${owed.length ? `<div class="owed">${owed.map(o => oweRow(o.n, o.p, o.k, 1)).join('')}</div><p class="hint">${admin ? 'Tick each one off when the money lands.' : 'The host ticks these off once they’re paid.'}</p>` : '<p class="mut">Payments from saved games show up here until they’re paid.</p>'}
    <h3 class="sec">Every game</h3>
    ${ds.length ? ds.map(n => {
      const rs = results(n), pays = n.payments || [], paid = pays.filter(p => p.paid).length, pot = rs.reduce((a, r) => a + r.inP, 0), top = rs[0];
      const del = !admin ? '' : confirmKey === 'del:' + n.id ? `<span>Delete this game for good?</span><button class="danger" data-act="delYes" data-nid="${esc(n.id)}">Delete</button><button class="btn" data-act="cancel">Keep</button>` : `<button class="quiet" data-act="del" data-nid="${esc(n.id)}">Delete</button>`;
      return `<details class="night" data-nid="${esc(n.id)}" ${openN.has(n.id) ? 'open' : ''}><summary><b>${esc(fdateY(n.date))}</b><span class="m mut">${plural(rs.length, 'player')} · pot ${gbp(pot)}</span><span class="m">${top ? `${esc(top.name)} <b class="${top.p > 0 ? 'up' : ''}">${sgn(top.p)}</b>` : ''}</span><span class="badge ${!pays.length || paid === pays.length ? 'ok' : 'due'}">${pays.length ? (paid === pays.length ? 'All paid' : `${paid} of ${pays.length} paid`) : 'Nothing owed'}</span></summary>
      <div class="nb"><div class="scroll"><table class="stack"><thead><tr><th>Player</th><th class="n">Buy-ins</th><th class="n">In</th><th class="n">Out</th><th class="n">Net</th>${n.report && n.report.luck ? '<th class="n">Luck</th><th class="n">EV</th>' : ''}</tr></thead><tbody>${rs.map(r => `<tr><td data-l="Player"><b>${esc(r.name)}</b></td><td data-l="Buy-ins" class="n">${r.buys}</td><td data-l="In" class="n">${gbp(r.inP)}</td><td data-l="Out" class="n">${gbp(r.outP)}</td><td data-l="Net" class="n ${r.p > 0 ? 'up' : r.p < 0 ? 'dn' : ''}">${sgn(r.p)}</td>${evCells(n, r)}</tr>`).join('')}</tbody></table></div>
      ${n.report ? `<h4>Report</h4><p class="mut">${esc(n.report.head)}</p>${n.report.luck ? '<p class="hint">Luck is how much better or worse the cards fell than the odds, from hands that went to a showdown. EV is the result with that taken out.</p>' : ''}<ul class="rep">${n.report.lines.map(([i, t, x]) => `<li><span aria-hidden="true">${esc(i)}</span><div><b>${esc(t)}</b>${esc(x)}</div></li>`).join('')}</ul>` : ''}
      ${pays.length ? `<h4>Payments</h4><div class="owed">${pays.map((p, k) => oweRow(n, p, k, 0)).join('')}</div>` : ''}
      <div class="actions"><button class="btn" data-act="copyNight" data-nid="${esc(n.id)}">Copy for Discord</button>${admin ? `<button class="btn" data-act="reopen" data-nid="${esc(n.id)}">Edit numbers</button>` : ''}${del}</div></div></details>`;
    }).join('') : '<p class="empty">No games saved yet.</p>'}
  </section>`;
}
function linkBase() { return location.origin + location.pathname; }
/* ---------- backups ---------- */
let snaps = null, restoring = null, lastCopy = null;
const COPY = 'pgCopies', copies = () => { try { return JSON.parse(localStorage.getItem(COPY)) || []; } catch { return []; } };
const when = t => new Date(t).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const games = d => d.nights.filter(n => n.status === 'done').length;
// The host's own computer keeps the last few copies too, in case the database is ever lost
async function copyHere() {
  if (!S || !isAdmin() || lastCopy === S.rev) return; const rev = S.rev;
  try {
    const d = await rpc('pg_backup', { k: KEY, a: { type: 'now' } }); lastCopy = rev; const txt = JSON.stringify(d), list = copies(); if (!d.players.length && list.length) return;   // never let an empty ledger push out good copies
    if (list[0] && list[0].d === txt) return;
    const same = list[0] && games(JSON.parse(list[0].d)) === games(d); if (same) list.shift();   // one copy per finished game, kept up to date
    list.unshift({ t: Date.now(), d: txt }); for (let n = Math.min(8, list.length); n > 0; n--) try { localStorage.setItem(COPY, JSON.stringify(list.slice(0, n))); break; } catch {}
  } catch {}
}
let copyT; const copySoon = () => { clearTimeout(copyT); copyT = setTimeout(copyHere, 4000); };
async function loadSnaps() { try { snaps = await rpc('pg_backup', { k: KEY, a: { type: 'list' } }); } catch { snaps = snaps || []; } if (view === 'setup') render(); }
async function restoreNow(a) {
  try { await rpc('pg_backup', { k: KEY, a: { type: 'restore', ...a } }); } catch (e) { toast(e.http ? e.message : 'Can’t reach the ledger. Nothing was changed.'); return; }
  confirmKey = null; restoring = null; await refresh(); await loadSnaps(); toast('Restored. How things were just before is saved in the list too.');
}
function backupsHTML() {
  if (snaps === null) { snaps = undefined; loadSnaps(); }
  const mineC = copies(), row = (key, t, why, n, act) => `<div class="lrow"><span class="nm" style="font-weight:600">${esc(when(t))}<small class="mut" style="display:block;font-weight:400">${esc(why)} · ${plural(n, 'game')}</small></span><span class="acts">${confirmKey === 'rs:' + key ? `<span class="mut">Replace everything with this?</span><button class="danger" data-act="restoreYes" ${act}>Restore</button><button class="btn" data-act="cancel">Keep</button>` : `<button class="btn" data-act="restore" data-key="${key}">Restore</button>`}</span></div>`;
  return `<div class="panel"><h3>Backups</h3>
    <p class="mut" style="margin-top:0">A copy is kept every time a game is saved, and just before anything is deleted or reopened. This computer keeps its own copies as well.</p>
    <div class="actions" style="margin-top:0"><button class="pri" data-act="backupFile">Download a backup</button><label class="btn" style="display:inline-flex;align-items:center;cursor:pointer;min-height:44px;padding:0 16px;border:1px solid #45464f;border-radius:12px;font-weight:600">Restore from a file<input type="file" id="bkFile" accept=".json,application/json" hidden></label></div>
    ${restoring ? `<div class="cfm" style="margin-top:12px"><span>Replace everything with ${esc(restoring.name)} (${plural(games(restoring.d), 'game')}, ${plural(restoring.d.players.length, 'player')})?</span><button class="danger" data-act="restoreFile">Restore</button><button class="btn" data-act="cancel">Keep</button></div>` : ''}
    <p class="hint">The file has everyone’s sign-in links in it, so keep it to yourself.</p>
    <h4 style="margin:16px 0 4px">In the database</h4><div class="links">${snaps && snaps.length ? snaps.slice(0, 6).map(b => row('d' + b.id, b.t, b.why, b.games, `data-id="${b.id}"`)).join('') : `<p class="mut">${snaps ? 'None yet.' : 'Loading…'}</p>`}</div>
    <h4 style="margin:16px 0 4px">On this computer</h4><div class="links">${mineC.length ? mineC.slice(0, 4).map((c, i) => row('c' + i, c.t, 'Copied here', games(JSON.parse(c.d)), `data-c="${i}"`)).join('') : '<p class="mut">The first copy is made a few seconds after you open the ledger.</p>'}</div></div>`;
}
function vSetup() {
  const c = S.config;
  return `<section class="wrap pad setup"><div class="col">
    <div class="bhead" style="margin:0"><div><p class="mut">Setup</p><h2 class="title">Players and links</h2></div></div>
    <div class="panel"><h3>Send each friend their link</h3>
      <p class="mut" style="margin-top:0">Send each link privately (a Discord DM). Anyone with someone’s link can add buy-ins to that person’s stack.</p>
      <div class="links">${S.players.map(p => {
        const confirm = confirmKey === 'link:' + p.id ? `<span class="mut">Old link stops working.</span><button class="danger" data-act="newLinkYes" data-pid="${esc(p.id)}">New link</button><button class="btn" data-act="cancel">Keep</button>`
          : confirmKey === 'rm:' + p.id ? `<span class="mut">Remove from players?</span><button class="danger" data-act="rmPlayerYes" data-pid="${esc(p.id)}">Remove</button><button class="btn" data-act="cancel">Keep</button>`
          : `<button class="btn" data-act="copyLink" data-pid="${esc(p.id)}">Copy link</button><button class="btn" data-act="newLink" data-pid="${esc(p.id)}">New link</button><button class="btn" data-act="rename" data-pid="${esc(p.id)}">Rename</button><button class="btn" data-act="rmPlayer" data-pid="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">×</button>`;
        const nm = renaming === p.id ? `<form class="rename" data-pid="${esc(p.id)}"><input id="ren-${esc(p.id)}" value="${esc(p.name)}" maxlength="30" aria-label="New name"><button class="btn">Save</button></form>` : `<span class="nm">${esc(p.name)}</span>`;
        return `<div class="lrow">${av(p.name, 's')}${nm}<span class="acts">${confirm}</span></div>`;
      }).join('') || '<p class="mut">No players yet.</p>'}</div>
      <form id="fAddRoster2" class="inl" style="margin-top:14px"><input id="addRoster2" placeholder="Add a player" maxlength="30" autocomplete="off" aria-label="Player name"><button class="btn">Add</button></form>
      <div class="actions"><button class="btn" data-act="copyAdmin">Copy my host link</button><span class="mut">Use it to sign in as host on your phone. Keep it to yourself.</span></div>
    </div>
    <div class="panel"><h3>The game</h3><div class="fgrid"><label>Name<input id="cfName" data-cf="name" value="${esc(c.name)}" maxlength="40"></label>
      <label>Default buy-in, in chips<span class="dollar"><input id="cfBuy" data-cf="buyIn" inputmode="decimal" value="${esc(c.buyIn)}"></span></label>
      <label>Real pounds per £1 of chips<input id="cfRate" data-cf="rate" inputmode="decimal" value="${esc(c.rate)}"></label></div>
      <p class="hint">At 1, a £20 stack is worth £20. A new rate only applies to games started after you change it.</p></div>
    <div class="panel"><h3>Settling up</h3><div class="fgrid"><label>Default method<select id="cfMode" data-cf="mode"><option value="min" ${c.mode !== 'bank' ? 'selected' : ''}>Fewest payments between players</option><option value="bank" ${c.mode === 'bank' ? 'selected' : ''}>Everyone settles with a banker</option></select></label>
      <label>Usual banker<select id="cfBank" data-cf="banker"><option value="">Nobody set</option>${S.players.map(p => `<option value="${esc(p.name)}" ${p.name === c.banker ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label></div></div>
    ${backupsHTML()}
    <div class="panel"><h3>Your data</h3>
      <p style="margin:0">Games, players and links are kept in your Supabase database, not in the GitHub repo. The site only reaches them through checks that let players add to their own stack and nothing else.</p>
      <div class="actions"><button class="btn" data-act="csv">Copy every game as CSV</button></div></div>
  </div></section>`;
}
function csvText() {
  const q = v => { v = String(v); if (/^[=+\-@]/.test(v) && isNaN(+v)) v = "'" + v; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const L = [['Date', 'Player', 'Buy-ins', 'Chips in', 'Chips out', 'Net £']];
  for (const n of done().slice().reverse()) for (const r of results(n)) { const e = n.players.find(x => x.id === r.id); L.push([n.date, r.name, e.buys.length, totIn(e), e.out || 0, (r.p / 100).toFixed(2)]); }
  return L.map(r => r.map(q).join(',')).join('\n');
}
function render(force) {
  const a = document.activeElement, typing = a && app.contains(a) && a.matches('input:not([type=checkbox]),textarea');
  if (typing && !force) { needR = true; return; }
  needR = false;
  const fid = typing ? a.id : null; let pos = null; try { pos = typing ? a.selectionStart : null; } catch {}
  header();
  const n = S && view === 'tonight' ? live() : null;
  document.body.classList.toggle('haslive', !!n);
  app.innerHTML = signedOut ? signinView() : !S ? '<section class="wrap pad"><p class="loading">Opening the ledger…</p></section>'
    : view === 'leaderboard' ? vBoard() : view === 'history' ? vHist() : view === 'setup' && isAdmin() ? vSetup()
    : n ? liveView(n) : isAdmin() ? startView() : waitView();
  const f = document.getElementById(focusNext || fid || '');
  if (f) { f.focus(); if (!focusNext && pos != null) try { f.setSelectionRange(pos, pos); } catch {} }
  focusNext = null;
}
function patch(n) {
  for (const e of n.players) { const el = document.getElementById('net-' + e.id); if (el) { const net = pen(e.out || 0, n.rate) - pen(totIn(e), n.rate); el.textContent = sgn(net); el.className = 'pc-net ' + (net > 0 ? 'up' : net < 0 ? 'dn' : ''); } }
  const t = $('#tbl'); if (t) t.innerHTML = tableHTML(n);
  const m = $('#mbar'); if (m) m.innerHTML = mbarHTML(n);
}

/* ---------- actions ---------- */
let toastT, toastUndo = null;
function toast(msg, undo) {
  toastUndo = undo || null;
  const t = $('#toast'); t.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button id="tUndo">Undo</button>' : ''}`; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), undo ? 7000 : 4500);
}
async function copyText(t, btn) {
  try { await navigator.clipboard.writeText(t); if (btn) { const o = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = o; }, 1600); } else toast('Copied'); }
  catch { $('#cpT').value = t; $('#cp').classList.add('on'); $('#cpT').focus(); $('#cpT').select(); }
}
const cleanName = v => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 30);
const entry = eid => { const n = live(); return n && n.players.find(e => e.id === eid); };

const A = {
  pick(b) { const id = b.dataset.pid; startSel.has(id) ? startSel.delete(id) : startSel.add(id); render(true); },
  async start() {
    const r = await send({ type: 'game.start', pids: [...startSel], date: startDate, buyIn: num(startBuy) });
    if (r) { startSel = null; startDate = null; startBuy = null; }
  },
  rebuy(b, eid) { if (isAdmin()) send({ type: 'game.buyin', eid }); else send({ type: 'buyin' }).then(r => r && toast(`Added ${chips(live().buyIn)} to your stack`)); },
  join() { send({ type: 'buyin' }).then(r => r && toast('You’re in. Good luck.')); },
  custom(b, eid) { customFor = eid; focusNext = 'cust-' + eid; render(true); },
  async rmb(b, eid) { const e = entry(eid); const r = await send({ type: 'game.removeBuyin', eid, index: +b.dataset.i }); if (r && r.undo) toast(`Removed a ${chips(r.undo.amount)} buy-in from ${e ? e.name : 'that player'}`, r.undo); },
  async rmp(b, eid) { const e = entry(eid); const r = await send({ type: 'game.removePlayer', eid }); if (r && r.undo) toast(`Took ${e ? e.name : 'that player'} out of tonight’s game`, r.undo); },
  mode(b) { const n = live(); send({ type: 'game.mode', mode: b.dataset.m, banker: n && n.banker }); },
  copy(b) { const n = live(); if (!n) return; const rs = results(n); copyText(discordMsg(n, rs, settle(rs, n.mode, n.banker)), b); },
  toTable() { const t = $('#tbl'); if (t) t.scrollIntoView({ behavior: smooth(), block: 'start' }); },
  async saveNight() { await flushOuts(); const n = live(); if (!n) return; const r = await send({ type: 'game.save', payments: settle(results(n), n.mode, n.banker).map(({ from, to, amt }) => ({ from, to, amt })) }); if (r) { const s = S.nights[n.id]; startSel = null; scrollTo({ top: 0, behavior: smooth() }); toast(s && s.payments && s.payments.length ? `Saved. ${plural(s.payments.length, 'payment')} to collect.` : 'Saved.'); } },
  discard() { confirmKey = 'discard'; render(true); },
  async discardYes() { confirmKey = null; if (await send({ type: 'game.discard' })) toast('Game discarded.'); },
  cancel() { confirmKey = null; renaming = null; restoring = null; render(true); },
  async backupFile() {
    try { const d = await rpc('pg_backup', { k: KEY, a: { type: 'now' } }), a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(d)], { type: 'application/json' })); a.download = `private-games-backup-${new Date().toLocaleDateString('en-CA')}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); toast('Backup downloaded.'); }
    catch (e) { toast(e.http ? e.message : 'Can’t reach the ledger. Check your connection.'); }
  },
  restore(b) { confirmKey = 'rs:' + b.dataset.key; render(true); },
  restoreYes(b) { return restoreNow(b.dataset.id ? { id: +b.dataset.id } : { data: JSON.parse(copies()[+b.dataset.c].d) }); },
  restoreFile() { return restoreNow({ data: restoring.d }); },
  del(b) { confirmKey = 'del:' + b.dataset.nid; render(true); },
  async delYes(b) { confirmKey = null; if (await send({ type: 'night.delete', nid: b.dataset.nid })) toast('Game deleted.'); },
  async reopen(b) { if (await send({ type: 'night.reopen', nid: b.dataset.nid })) { location.hash = 'tonight'; toast('Reopened. Save it again when the numbers are right.'); } },
  copyNight(b) { const n = S.nights[b.dataset.nid]; if (!n) return; const rs = results(n); copyText(discordMsg(n, rs, n.payments || settle(rs, n.mode, n.banker)), b); },
  copyBoard(b) { copyText(boardText(), b); },
  csv(b) { copyText(csvText(), b); },
  copyLink(b) { const p = S.players.find(x => x.id === b.dataset.pid); if (p) copyText(`${linkBase()}?k=${p.key}`, b); },
  copyAdmin(b) { copyText(`${linkBase()}?k=${S.adminKey}`, b); },
  newLink(b) { confirmKey = 'link:' + b.dataset.pid; render(true); },
  async newLinkYes(b) { confirmKey = null; if (await send({ type: 'player.link', id: b.dataset.pid })) toast('New link made. Copy it and send it on.'); },
  rename(b) { renaming = b.dataset.pid; confirmKey = null; focusNext = 'ren-' + renaming; render(true); },
  rmPlayer(b) { confirmKey = 'rm:' + b.dataset.pid; render(true); },
  async rmPlayerYes(b) { confirmKey = null; await send({ type: 'player.remove', id: b.dataset.pid }); },
};

async function flushOuts() {
  const jobs = [];
  for (const [eid, t] of outTimers) { clearTimeout(t); outTimers.delete(eid); if (pendOut.has(eid)) jobs.push(sendOut(eid, pendOut.get(eid))); }
  await Promise.all(jobs);
}
async function sendOut(eid, v) {
  await send({ type: 'game.cashout', eid, out: v }, false);
  if (pendOut.get(eid) === v) pendOut.delete(eid);
}

app.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b || b.tagName === 'INPUT' || b.tagName === 'SELECT' || b.disabled) return;
  const row = b.closest('[data-eid]'); const f = A[b.dataset.act]; if (f) f(b, row && row.dataset.eid, e);
});
app.addEventListener('focusout', e => {
  const t = e.target;
  if (t.dataset && t.dataset.act === 'out') { const eid = t.closest('[data-eid]').dataset.eid; if (outTimers.has(eid)) { clearTimeout(outTimers.get(eid)); outTimers.delete(eid); sendOut(eid, pendOut.get(eid)); } }
  if (needR) setTimeout(() => { if (needR) render(); }, 200);
});
app.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'sDate') { startDate = t.value; return; }
  if (t.id === 'sBuy') { startBuy = t.value; return; }
  if (t.dataset.act === 'out') {
    const eid = t.closest('[data-eid]').dataset.eid, n = live(), en = entry(eid); if (!en) return;
    const v = t.value.trim() === '' ? null : num(t.value);
    en.out = v; pendOut.set(eid, v); patch(n);
    clearTimeout(outTimers.get(eid)); outTimers.set(eid, setTimeout(() => { outTimers.delete(eid); sendOut(eid, v); }, 500));
  }
});
app.addEventListener('change', async e => {
  if (e.target.id === 'bkFile') {
    const f = e.target.files[0]; if (!f) return; try { const d = JSON.parse(await f.text()); if (d.app !== 'private-games' || !Array.isArray(d.nights) || !Array.isArray(d.players)) throw 0; restoring = { name: f.name, d }; } catch { restoring = null; toast('That isn’t a backup from this ledger.'); } return render(true);
  }
  const t = e.target;
  if (t.dataset.act === 'paid') { send({ type: 'night.paid', nid: t.dataset.nid, k: +t.dataset.k, paid: t.checked }); return; }
  if (t.id === 'banker') { send({ type: 'game.mode', mode: 'bank', banker: t.value }); return; }
  if (t.id === 'yearSel') { yearSel = t.value; render(true); return; }
  if (t.dataset.cf) { const k = t.dataset.cf; send({ type: 'config', [k]: k === 'buyIn' || k === 'rate' ? num(t.value) : t.value }); }
});
app.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target;
  if (f.id === 'fAddRoster' || f.id === 'fAddRoster2') {
    const inp = f.querySelector('input'), nm = cleanName(inp.value); if (!nm) return;
    const r = await send({ type: 'player.add', name: nm });
    if (r) { const p = S.players.find(x => x.name.toLowerCase() === nm.toLowerCase()); if (p && startSel && f.id === 'fAddRoster') startSel.add(p.id); inp.value = ''; focusNext = inp.id; render(true); }
    return;
  }
  if (f.id === 'fAddLive') {
    const inp = f.querySelector('input'), nm = cleanName(inp.value); if (!nm) return;
    const p = S.players.find(x => x.name.toLowerCase() === nm.toLowerCase());
    const r = await send(p ? { type: 'game.addPlayer', pid: p.id } : { type: 'game.addPlayer', name: nm });
    if (r) { inp.value = ''; focusNext = 'addLive'; render(true); }
    return;
  }
  if (f.classList.contains('cust')) {
    const eid = f.dataset.eid, v = num(f.querySelector('input').value); customFor = null;
    if (v > 0) { if (isAdmin()) await send({ type: 'game.buyin', eid, amount: v }); else { const r = await send({ type: 'buyin', amount: v }); if (r) toast(`Added ${chips(v)} to your stack`); } }
    render(true); return;
  }
  if (f.classList.contains('rename')) {
    const id = f.dataset.pid, nm = cleanName(f.querySelector('input').value); renaming = null;
    if (nm) await send({ type: 'player.rename', id, name: nm }); render(true);
  }
});
app.addEventListener('toggle', e => { const d = e.target; if (d.matches && d.matches('details.night')) d.open ? openN.add(d.dataset.nid) : openN.delete(d.dataset.nid); }, true);
$('#toast').addEventListener('click', async e => { if (e.target.id === 'tUndo' && toastUndo) { const u = toastUndo; toastUndo = null; $('#toast').classList.remove('on'); await send(u); } });
$('#cpX').addEventListener('click', () => $('#cp').classList.remove('on'));
for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => { if (location.hash.slice(1) !== b.dataset.view) location.hash = b.dataset.view; });
function fromHash() { const h = location.hash.slice(1); view = VIEWS.includes(h) ? h : 'tonight'; if (view === 'setup' && S && !isAdmin()) view = 'tonight'; confirmKey = null; renaming = null; render(true); }
addEventListener('hashchange', fromHash);

view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'tonight';
render(true);
refresh().then(ok => { if (ok) connect(); });
}
