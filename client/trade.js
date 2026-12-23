// What every page uses to act: sign a batch with the YEW account in this browser and hand it to a courier. The courier
// is the relay (it pays the gas) or the visitor's own browser wallet (it pays the gas). Either one can only carry the
// batch: the signature covers every call, the deadline and the gas, and the account ignores who sends it.
import { saved, prepare, prepareRotation, viaRelay, viaWallet, outcome, onChain, keysLeft } from '/account.js';
import { config, deployed, explain, encodeCall, call, decode } from '/ink.js';

const PREF = 'yew_courier';
export const courier = () => { try { return localStorage.getItem(PREF) === 'wallet' ? 'wallet' : 'relay'; } catch { return 'relay'; } };
export const setCourier = (v) => { try { localStorage.setItem(PREF, v); } catch {} };
let relayInfo;
export const relay = () => (relayInfo ||= fetch('/api/relay', { cache: 'no-store' }).then((r) => r.json()).catch(() => ({ on: false })));

/** A small "who pays the gas" switch. Every switch on the page shows the same choice. */
const switches = new Set();
export async function courierSwitch(box, onChange) {
  const r = await relay(), hasWallet = typeof window !== 'undefined' && !!window.ethereum;
  if (!r.on && courier() === 'relay' && hasWallet) setCourier('wallet');
  const draw = () => {
    const c = courier();
    box.innerHTML = `<div class="lbl">Gas paid by</div><div class="seg2" role="radiogroup"><button type="button" role="radio" data-c="relay" aria-checked="${c === 'relay'}" ${r.on ? '' : 'disabled'}>YEW relay${r.on ? '' : ' (off)'}</button><button type="button" role="radio" data-c="wallet" aria-checked="${c === 'wallet'}" ${hasWallet ? '' : 'disabled'}>My browser wallet${hasWallet ? '' : ' (none found)'}</button></div>`;
    box.querySelectorAll('button').forEach((b) => (b.onclick = () => { setCourier(b.dataset.c); switches.forEach((d) => d()); onChange && onChange(); }));
  };
  switches.add(draw);
  draw();
}

/**
 * Simulate, sign and send `calls` from the account in this browser. `say(text, cls)` reports progress.
 * Resolves to { ok, hash, reason }. Throws only before anything was signed.
 */
export async function act(calls, say = () => {}) {
  const c = await config();
  if (!deployed(c)) throw new Error('The YEW contracts are not deployed on Ink yet.');
  const acct = saved();
  if (!acct) throw new Error('Make a YEW account on the Wallet page first.');
  say('Checking it on Ink…');
  let s;
  try { s = await prepare(acct, calls); } catch (e) { if (e.rotate) e.message += ' Open the Wallet page and install the next key set.'; throw e; }
  return deliver(acct, s, say);
}
async function deliver(acct, s, say) {
  const how = courier();
  say(how === 'relay' ? 'Signed. Sending through the relay…' : 'Signed. Confirm the gas payment in your wallet…');
  let hash;
  try { hash = how === 'relay' ? await viaRelay(acct, s) : await viaWallet(acct, s); }
  catch (e) {
    const words = explain(e.data) || e.message;
    // The signature never landed, so its key is still unspent on Ink; this browser has moved past it anyway.
    return { ok: false, reason: words + (how === 'relay' && window.ethereum ? ' You can switch to your own wallet and try again.' : '') };
  }
  say('Sent. Waiting for Ink…');
  const r = await outcome(hash, s.account);
  return { ok: r.ok, hash, reason: r.reason, skipped: r.skipped };
}

/** Install the next key set (key 1023 signs it). */
export async function rotate(say = () => {}, progress) {
  const acct = saved(); if (!acct) throw new Error('No account in this browser.');
  say('Making the next 1,024 keys…');
  const s = await prepareRotation(acct, progress);
  return deliver(acct, s, say);
}

/** The account, as Ink sees it, plus how many keys are left. null if there is none here or nothing is deployed. */
export async function mine() {
  const c = await config(), acct = saved();
  if (!acct || !deployed(c)) return null;
  const chain = await onChain(acct);
  return { acct, chain, left: keysLeft(acct, chain) };
}

// ---------- tokens ----------
export const ERC20 = {
  balanceOf: (who) => encodeCall('balanceOf(address)', [who]),
  allowance: (o, s) => encodeCall('allowance(address,address)', [o, s]),
  approve: (s, v) => encodeCall('approve(address,uint256)', [s, v]),
  transfer: (to, v) => encodeCall('transfer(address,uint256)', [to, v]),
};
export const tokenBalance = async (token, who) => decode(['uint256'], await call(token, ERC20.balanceOf(who)))[0];
export const deadline = (minutes = 20) => BigInt(Math.floor(Date.now() / 1000) + minutes * 60);
/** `amount` less `bps` basis points: the least you accept. */
export const withSlippage = (amount, bps) => (BigInt(amount) * BigInt(10000 - bps)) / 10000n;
const SLIP = 'yew_slippage';
export const slippage = () => { try { const v = +localStorage.getItem(SLIP); return v >= 10 && v <= 5000 ? v : 100; } catch { return 100; } };
export const setSlippage = (bps) => { try { localStorage.setItem(SLIP, String(bps)); } catch {} };

/** A token's picture, drawn from its address: nobody uploads anything, nothing can be faked. */
export function glyph(addr, size = 48) {
  const h = String(addr).toLowerCase().replace(/^0x/, '').padEnd(40, '0'), n = (i) => parseInt(h[i], 16);
  const hue = 250 + (parseInt(h.slice(0, 2), 16) % 70) - 35, cells = [];
  for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) if (n(3 + y * 3 + x) > 6) { cells.push([x, y]); if (x < 2) cells.push([4 - x, y]); }
  return `<svg class="glyph" width="${size}" height="${size}" viewBox="0 0 5 5" aria-hidden="true" shape-rendering="crispEdges"><rect width="5" height="5" fill="hsl(${hue} 40% 12%)"/>${cells.map(([x, y]) => `<rect x="${x}" y="${y}" width="1" height="1" fill="hsl(${hue + n(20) * 4} 85% ${62 + n(21)}%)"/>`).join('')}</svg>`;
}
