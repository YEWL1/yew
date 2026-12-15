// The holder's Robinhood Chain wallet, through the standard window.ethereum interface. This file can do three things: ask for
// the address, read balances, and ask for a signature over a plain sentence. It has no code that sends a transaction.
const RPC = 'https://rpc.mainnet.chain.robinhood.com';
export const found = () => typeof window !== 'undefined' && !!window.ethereum;
export async function connect() { if (!found()) throw new Error('No wallet found in this browser.'); let a; try { [a] = await window.ethereum.request({ method: 'eth_requestAccounts' }); } catch (e) { throw new Error(e.code === 4001 ? 'You closed the request.' : e.message || 'The wallet did not answer.'); }
  if (!/^0x[0-9a-fA-F]{40}$/.test(a || '')) throw new Error('The wallet did not share an address.'); return a.toLowerCase(); }
/** A signature over readable text. It moves nothing and approves nothing. */
export async function signText(address, text) { const hex = '0x' + [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, '0')).join(''); try { return await window.ethereum.request({ method: 'personal_sign', params: [hex, address] }); } catch (e) { throw new Error(e.code === 4001 ? 'You closed the request.' : e.message || 'The wallet did not sign.'); } }
const call = async (method, params) => { const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15000) }), j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result; };
/** How much of a token an address holds, read straight from Robinhood Chain. */
export async function balanceOf(token, address) { const at = (data) => call('eth_call', [{ to: token, data }, 'latest']), [raw, dec] = await Promise.all([at('0x70a08231' + address.slice(2).toLowerCase().padStart(64, '0')), at('0x313ce567')]);
  if (!/^0x[0-9a-f]{64}/i.test(raw) || !/^0x[0-9a-f]{64}/i.test(dec)) throw new Error('That token did not answer.'); const d = Number(BigInt(dec)), v = BigInt(raw), one = 10n ** BigInt(d); return Number(v / one) + Number(v % one) / Number(one); }
