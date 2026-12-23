// A read-only index of the launchpad's and the DEX's events, so pages can show recent trades and price lines. Ink's
// public RPC answers event queries 1,000 blocks at a time, which is too slow for a page to do itself. This reads Ink and
// nothing else, keeps the newest trades in memory (and in DATA_DIR/index.json when a disk is mounted), and trading never
// depends on it: every quote and every trade goes straight to the contracts.
'use strict';
const fs = require('fs'), path = require('path');
const { kec, selector, words, strings, topicAddress } = require('./abi.js');

const T = {
  launched: kec('Launched(address,address,string,string)'),
  traded: kec('Traded(address,address,bool,uint256,uint256,uint256,uint256,uint256)'),
  graduated: kec('Graduated(address,uint256,uint256,uint256)'),
  opened: kec('PoolOpened(address,address,uint256,uint256,uint256,bool)'),
  added: kec('Added(address,address,uint256,uint256,uint256)'),
  removed: kec('Removed(address,address,uint256,uint256,uint256)'),
  swapped: kec('Swapped(address,address,bool,uint256,uint256,uint256,uint256)'),
};
const VIRTUAL_TOKENS = 1066666666666666666666666667n, SPAN = 1000, KEEP = 4000;
// a price as a JS number of ETH per whole token, from wei over token units (both 18 decimals)
const ratio = (num, den) => (den === 0n ? 0 : Number((num * 10n ** 18n) / den) / 1e18);

module.exports = function indexer(conf, rpc, env = process.env) {
  const file = env.DATA_DIR ? path.join(env.DATA_DIR, `index-${conf.chainId}-${conf.launchpad}.json`) : null;
  let st = { from: conf.startBlock, last: conf.startBlock - 1, tokens: {}, trades: {}, pools: {} };
  if (file) try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); if (s && s.from === conf.startBlock) st = s; } catch {}
  let head = 0, virtualEth = null, busy = false, stopped = false, lastSave = Date.now(), err = null;

  const push = (token, row) => { const list = (st.trades[token] ||= []); list.push(row); if (list.length > KEEP) list.splice(0, list.length - KEEP); };
  function apply(log, time) {
    const t0 = log.topics[0], token = log.topics[1] ? topicAddress(log.topics[1]) : null, by = log.topics[2] ? topicAddress(log.topics[2]) : null;
    const base = { block: parseInt(log.blockNumber, 16), time, tx: log.transactionHash };
    const src = log.address.toLowerCase();
    if (src === conf.launchpad) {
      if (t0 === T.launched) { const [name, symbol] = strings(log.data, 2); st.tokens[token] = { creator: by, name, symbol, block: base.block, time, trades: 0, volume: '0', last: time, graduated: false }; }
      else if (t0 === T.traded) {
        const [buy, eth, tokens, fee, sold, curveEth] = words(log.data), info = st.tokens[token];
        push(token, { ...base, by, side: buy ? 'buy' : 'sell', venue: 'curve', eth: eth.toString(), tokens: tokens.toString(), fee: fee.toString(), price: virtualEth ? ratio(virtualEth + curveEth, VIRTUAL_TOKENS - sold) : null, sold: sold.toString() });
        if (info) { info.trades++; info.volume = (BigInt(info.volume) + eth).toString(); info.last = time; }
      } else if (t0 === T.graduated) { const info = st.tokens[token]; if (info) { info.graduated = true; info.graduatedAt = time; } }
    } else if (src === conf.dex) {
      const w = words(log.data);
      if (t0 === T.swapped) {
        const [buy, amountIn, amountOut, eth, tokens] = w;
        push(token, { ...base, by, side: buy ? 'buy' : 'sell', venue: 'dex', eth: (buy ? amountIn : amountOut).toString(), tokens: (buy ? amountOut : amountIn).toString(), price: ratio(eth, tokens) });
        const info = st.tokens[token]; if (info) { info.trades++; info.volume = (BigInt(info.volume) + (buy ? amountIn : amountOut)).toString(); info.last = time; }
      } else if (t0 === T.opened || t0 === T.added || t0 === T.removed) {
        const p = (st.pools[token] ||= { events: [] }); p.events.push({ ...base, by, kind: t0 === T.opened ? 'open' : t0 === T.added ? 'add' : 'remove', eth: w[0].toString(), tokens: w[1].toString(), shares: w[2].toString() }); if (p.events.length > 500) p.events.shift();
      }
    }
  }

  async function step() {
    if (busy || stopped || !conf.deployed) return;
    busy = true;
    try {
      if (virtualEth === null) virtualEth = BigInt(await rpc('eth_call', [{ to: conf.launchpad, data: selector('virtualEth()') }, 'latest']).catch(() => '0x0')) || null;
      head = parseInt(await rpc('eth_blockNumber', []), 16);
      // up to 10 windows of 1,000 blocks per round while catching up
      for (let round = 0; round < 10 && st.last < head; round++) {
        const from = st.last + 1, to = Math.min(head, from + SPAN - 1);
        const [logs, block] = await Promise.all([rpc('eth_getLogs', [{ fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16), address: [conf.launchpad, conf.dex] }]), rpc('eth_getBlockByNumber', ['0x' + to.toString(16), false])]);
        const tEnd = parseInt(block.timestamp, 16) * 1000;
        // Ink makes a block every second, so a log's time is the window's last block time minus the blocks after it
        for (const log of logs) if (!log.removed) apply(log, tEnd - (to - parseInt(log.blockNumber, 16)) * 1000);
        st.last = to;
      }
      err = null;
      if (file && Date.now() - lastSave > 60e3) { lastSave = Date.now(); fs.promises.writeFile(file + '.tmp', JSON.stringify(st)).then(() => fs.promises.rename(file + '.tmp', file)).catch(() => {}); }
    } catch (e) { err = e.message; } finally { busy = false; }
  }
  const timer = conf.deployed ? setInterval(step, 2500) : null; if (timer) { timer.unref(); step(); }

  return {
    stop: () => { stopped = true; if (timer) clearInterval(timer); },
    step,
    status: () => ({ on: conf.deployed, from: st.from, last: st.last, head, behind: head ? Math.max(0, head - st.last) : null, tokens: Object.keys(st.tokens).length, error: err }),
    tokens: () => st.tokens,
    trades: (token, limit = 200) => (st.trades[token] || []).slice(-limit).reverse(),
    pool: (token) => st.pools[token] || { events: [] },
    by: (who, limit = 100) => { const out = []; for (const [token, list] of Object.entries(st.trades)) for (const r of list) if (r.by === who) out.push({ token, ...r }); return out.sort((a, b) => b.block - a.block).slice(0, limit); },
  };
};
module.exports.TOPICS = T;
