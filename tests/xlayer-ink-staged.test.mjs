// X Layer and Ink (27 December 2026): staged with plans and templates, hidden until a ready deployment record lands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EVM_MAINNETS, mainnetNetwork, serverRpcUrls } from '../packages/core/mainnets.mjs';
import { loadEvmNetworks } from '../apps/api/evm-networks.mjs';
import { stockPairsOff } from '../packages/core/pairs.mjs';
import { CHAIN_ASSET } from '../apps/api/price-keeper.mjs';

const read = key => JSON.parse(readFileSync(new URL(`../deployments/plans/${key}.json`, import.meta.url), 'utf8'));
const a = n => '0x' + n.toString(16).padStart(40, '0');
const CHAINS = [
  { key: 'xlayer-mainnet', chainId: 196, native: 'OKB', alchemy: 'xlayer-mainnet' },
  { key: 'ink-mainnet', chainId: 57073, native: 'ETH', alchemy: 'ink-mainnet' },
];

for (const c of CHAINS) {
  const template = EVM_MAINNETS.find(n => n.key === c.key);

  test(`${c.key}: template and plans agree on the chain, PoolManager, feed and dollar`, () => {
    assert.ok(template, 'template exists');
    assert.equal(template.chainId, c.chainId); assert.equal(template.nativeCurrency.symbol, c.native); assert.notEqual(template.retired, true);
    const v23 = read(`${c.key}-v23`), low = read(`${c.key}-lowcap`);
    for (const p of [v23, low]) {
      assert.equal(p.chainId, c.chainId); assert.equal(p.nativeSymbol, c.native);
      assert.equal(p.poolManager, '0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32');
      assert.ok(p.feedMaxAge > 0 && p.feedMaxAge <= 86400, 'factories accept at most one day');
      assert.equal(p.usdcDecimals, 6);
    }
    assert.equal(v23.model, 'v2.3-hook'); assert.equal(low.model, 'lowcap-hook');
    assert.equal(v23.usdFeed, low.usdFeed); assert.equal(v23.usdc, low.usdc); assert.equal(v23.treasury, low.treasury);
  });

  test(`${c.key}: hidden on the mainnet site until a ready record exists`, () => {
    const { networks, skipped } = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' } });
    assert.equal(networks.some(n => n.key === c.key), false);
    assert.match(skipped.find(s => s.key === c.key)?.reason ?? '', /no mainnet deployment record yet/);
  });

  test(`${c.key}: a ready V2.3 record makes a usable network with native and USDC pairs only`, () => {
    const plan = read(`${c.key}-v23`);
    const record = { network: `${c.key}-v23`, chainId: c.chainId, status: 'ready', block: 1_000_000, model: 'v2.3-hook', contracts: { factory: a(2), hook: a(3), router: a(4), airdrop: a(5) } };
    const { net, reason } = mainnetNetwork(template, null, null, { record, plan });
    assert.equal(reason, null);
    assert.equal(net.v4.poolManager, plan.poolManager); assert.equal(net.usd.feed, plan.usdFeed); assert.equal(net.payoutStable.address, plan.usdc);
    assert.equal(net.payoutDex.name, c.chainId===57073?'Uniswap v4':'Uniswap v3');
    assert.ok(stockPairsOff(c.chainId));
    assert.equal(CHAIN_ASSET[c.key], c.native);
    const urls = serverRpcUrls(net, { ALCHEMY_API_KEYS: 'keyAAAAAAAA' });
    assert.equal(urls[0], `https://${c.alchemy}.g.alchemy.com/v2/keyAAAAAAAA`); assert.equal(urls.at(-1), template.rpcUrl);
  });
}
