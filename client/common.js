// Shared header, footer and small helpers for every page.
// The line below is written by `node scripts/configure.cjs` from project.config.json. Empty values hide their buttons.
const SITE = { url: 'https://yewl1.net', x: 'https://x.com/YEWChain', github: 'https://github.com/YEWL1/yew', token: '0x4b65b6b74ab65e736714e77084f7a32df04ac80d', explorer: 'https://explorer.inkonchain.com' };
const NAME = 'YEW', TICKER = '$YEW';

// the mark: one trunk, two splits, four ends. It is how an account commits to its 1,024 one-time keys: every leaf hashed up to one root.
const MARK = '<path d="M20 37V24M20 25 11 16M20 25l9-9M11 16.5 5.6 8.4M11 16.5l4.6-8.1M29 16.5l-4.6-8.1M29 16.5l5.4-8.1" fill="none" stroke="url(#markg)" stroke-width="3.1" stroke-linecap="round" stroke-linejoin="round"/><g fill="#f6f4ff"><circle cx="5.2" cy="7.4" r="2.7"/><circle cx="15.8" cy="7.4" r="2.7"/><circle cx="24.2" cy="7.4" r="2.7"/><circle cx="34.8" cy="7.4" r="2.7"/></g>';
const LOGO = `<svg viewBox="0 0 40 40" aria-hidden="true"><defs><linearGradient id="markg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#bbb4ff"/><stop offset=".55" stop-color="#7132f5"/><stop offset="1" stop-color="#4615c8"/></linearGradient></defs>${MARK}</svg>`;
const NAV = [['/wallet', 'Wallet'], ['/launchpad', 'Launchpad'], ['/dex', 'DEX'], ['/scan', 'Scanner'], ['/docs', 'Docs']];
const MORE = [['/lab', 'Signature lab'], ['/whitepaper', 'Whitepaper']];
const ICON_X = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.9 1.2h3.7l-8 9.2 9.4 12.4h-7.4l-5.8-7.6-6.6 7.6H.5l8.6-9.8L.1 1.2h7.6l5.2 6.9 6-6.9Zm-1.3 19.4h2L6.5 3.3H4.3l13.3 17.3Z"/></svg>';
const ICON_GH = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.8 1.19 1.83 1.19 3.09 0 4.42-2.69 5.39-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z"/></svg>';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (x, d = 4) => (+x || 0).toLocaleString(undefined, { maximumFractionDigits: d });
const short = (h, a = 8, b = 6) => (h ? h.slice(0, a) + '…' + h.slice(-b) : '');
const ago = (t) => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? s + 's ago' : s < 3600 ? Math.round(s / 60) + 'm ago' : s < 172800 ? Math.round(s / 3600) + 'h ago' : Math.round(s / 86400) + 'd ago'; };
const kpis = (rows) => rows.map(([k, v, c]) => `<div class="card"><div class="k">${k}</div><div class="v ${c || ''}">${v}</div></div>`).join('');
const siteUrl = () => SITE.url || location.origin, siteHost = () => siteUrl().replace(/^https?:\/\//, '');
const shareUrl = (text) => 'https://x.com/intent/tweet?text=' + encodeURIComponent(text);
function toast(m) { let t = document.querySelector('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); } t.textContent = m; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), 2800); }
function copy(v) { navigator.clipboard.writeText(v).then(() => toast('Copied'), () => toast('Copy is blocked in this browser')); }
// polling that survives a failed round: it is skipped and tried again next time
const every = (ms, fn) => { const run = () => Promise.resolve().then(fn).catch(() => {}); run(); return setInterval(() => document.hidden || run(), ms); };

/** Area chart with a hover readout. rows = [[time, value], …], fmt turns a value into text. Redraws only when the data changed. */
function lineChart(box, rows, fmt) {
  const key = rows.length + ':' + rows[rows.length - 1]; if (box._key === key) return; box._key = key;
  if (rows.length < 2) rows = [[(rows[0] || [Date.now()])[0] - 1000, (rows[0] || [0, 0])[1]], rows[0] || [Date.now(), 0]];
  const W = 640, H = 230, t0 = rows[0][0], t1 = rows[rows.length - 1][0], vals = rows.map((r) => r[1]), top = Math.max(...vals), low = Math.min(...vals), flat = top - low <= top * 1e-9, pad = flat ? top * 0.02 || 1 : 0;
  const X = (t) => ((t - t0) / (t1 - t0 || 1)) * W, Y = (v) => H - 14 - ((v - low + pad) / (top - low + pad * 2)) * (H - 34), d = rows.map((r, i) => (i ? 'L' : 'M') + X(r[0]).toFixed(1) + ' ' + Y(r[1]).toFixed(1)).join(''), clock = (t) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  box.classList.add('chart'); box.innerHTML = `<div class="plot"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Price, now ${fmt(vals[vals.length - 1])}, highest ${fmt(top)}, lowest ${fmt(low)}"><defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7132f5" stop-opacity=".28"/><stop offset="1" stop-color="#7132f5" stop-opacity="0"/></linearGradient></defs><path d="${d}L${W} ${H}L0 ${H}Z" fill="url(#cg)"/><path d="${d}" fill="none" stroke="#7132f5" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg><i></i><b></b></div>
    <div class="ax"><span>${clock(t0)}</span><span class="tip">${flat ? '' : 'High ' + fmt(top) + ', low ' + fmt(low)}</span><span>${clock(t1)}</span></div>`;
  const plot = box.firstChild, line = plot.querySelector('i'), dot = plot.querySelector('b'), tip = box.querySelector('.tip'), rest = tip.textContent;
  plot.onpointermove = (e) => { const r = plot.getBoundingClientRect(), t = t0 + ((e.clientX - r.left) / r.width) * (t1 - t0), p = rows.reduce((a, b) => (Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a)); plot.classList.add('on'); line.style.left = dot.style.left = (X(p[0]) / W) * 100 + '%'; dot.style.top = (Y(p[1]) / H) * 100 + '%'; tip.textContent = fmt(p[1]) + ' at ' + clock(p[0]); };
  plot.onpointerleave = () => { plot.classList.remove('on'); tip.textContent = rest; };
}

// where the contracts are, read once per page from the site (see server/config.js)
let siteConf; const getConf = () => (siteConf ||= fetch('/config.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})));

/** The token's address across the very top of every page. It scrolls away, and the menu below it moves up as it goes. */
function addressBar() {
  const H = 38, root = document.documentElement, bar = document.createElement('div'); bar.className = 'cabar';
  bar.innerHTML = `<button aria-label="Copy the ${TICKER} contract address, ${SITE.token}"><b>${TICKER}</b><code>${SITE.token}</code><span>Copy</span></button>`;
  bar.firstChild.onclick = () => copy(SITE.token); document.body.prepend(bar); root.classList.add('cab');
  const place = () => root.style.setProperty('--cab', Math.max(0, H - scrollY) + 'px'); addEventListener('scroll', place, { passive: true }); place();
}

function shell(active, links) {
  const ext = (u, label, icon) => (u ? `<a class="btn ico" href="${u}" target="_blank" rel="noopener" aria-label="${label}">${icon}</a>` : '');
  const h = document.createElement('header'); h.className = 'nav';
  h.innerHTML = `<a class="logo" href="/">${LOGO}<span>${NAME}</span></a><nav>${(links || NAV).map(([u, l]) => `<a href="${u}" class="${active === u ? 'on' : ''}">${l}</a>`).join('')}</nav>
    <span class="pill" title="The YEW contracts on Ink"><span class="dot" id="navd"></span><span id="navh">Ink</span></span>${ext(SITE.x, NAME + ' on X', ICON_X)}${ext(SITE.github, NAME + ' on GitHub', ICON_GH)}<a class="btn ow" href="/wallet">Open wallet</a><button class="btn burger" aria-label="Menu" aria-expanded="false">Menu</button>`;
  document.body.prepend(h); const b = h.querySelector('.burger'), set = (open) => { h.classList.toggle('open', open); b.setAttribute('aria-expanded', open); };
  if (SITE.token) addressBar();
  b.onclick = () => set(!h.classList.contains('open')); h.querySelectorAll('nav a').forEach((a) => a.addEventListener('click', () => set(false)));
  const f = document.createElement('footer'); f.className = 'foot';
  f.innerHTML = `<div class="wrap"><a class="logo" href="/">${LOGO}<span>${NAME}</span></a><div class="fl">${[...NAV, ...MORE].map(([u, l]) => `<a href="${u}">${l}</a>`).join('')}${SITE.x ? `<a href="${SITE.x}" target="_blank" rel="noopener">X</a>` : ''}${SITE.github ? `<a href="${SITE.github}" target="_blank" rel="noopener">GitHub</a>` : ''}</div>
    <p>${NAME} is post-quantum accounts, a launchpad and a DEX on Ink. An account moves only on a Winternitz one-time signature (keccak-256, 1,024 keys under one Merkle root) that its contract checks on Ink. Ink itself, its sequencer and the wallet that pays the gas use ordinary keys. The contracts have not had an outside audit.</p></div>`;
  document.body.append(f);
  getConf().then((c) => { $('navd').classList.toggle('on', !!c.deployed); $('navh').textContent = c.deployed ? 'Live on Ink' : 'Ink · not deployed yet'; });
  return h;
}
