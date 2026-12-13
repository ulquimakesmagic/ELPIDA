import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Interface, id } from 'ethers';
import { withSafeChecksum } from '../apps/web/safe-batch.mjs';
import { stockIdentity } from '../packages/core/stock-catalog.mjs';

const load = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url)));
const { networks } = load('docs/evidence/stock-approvals-2026-12-13.json');
const iface = new Interface(['function approvePricedQuote(address,address,uint256)']);
const assets = load('config/tokenized-equity-registry.json').assets;
const expected = {
  base: ['AMDc', 'ANTc', 'CRCLc', 'INTCc', 'NFLXc', 'NOWc', 'ORCLc', 'PLTRc'],
  robinhood: ['DELL', 'SGOV', 'USAR'],
};

for (const [net, symbols] of Object.entries(expected)) {
  const evidence = networks[net];
  const list = load('config/stocks/' + net + '-mainnet.json');
  const candidates = load(list.source);
  for (const tier of ['v23', 'lowcap']) {
    test(net + ' ' + tier + ' Safe batch matches exactly the December additions and fork evidence', () => {
      const slug = net + '-mainnet-' + tier + '.json';
      const deployment = load('deployments/' + slug);
      const plan = load('deployments/plans/' + slug);
      const batch = load('deployments/stock-approvals/2026-12-13/' + net + '-' + tier + '.json');
      const checked = evidence.factories.find(f => f.tier === tier);
      assert.equal(batch.chainId, String(net === 'base' ? 8453 : 4663));
      assert.equal(Number(batch.chainId), list.chainId);
      assert.equal(batch.meta.createdFromSafeAddress, plan.treasury);
      assert.equal(batch.meta.createdFromSafeAddress, checked.treasury);
      assert.equal(batch.meta.checksum, withSafeChecksum(batch, id).meta.checksum);
      assert.equal(batch.meta.checksum, checked.simulation.checksum);
      assert.equal(batch.transactions.length, symbols.length);
      assert.equal(checked.factory, deployment.contracts.factory);
      for (const [i, symbol] of symbols.entries()) {
        const tx = batch.transactions[i];
        const stock = evidence.stocks.find(s => s.symbol === symbol);
        const live = list.stocks.find(s => s.symbol === symbol);
        const rec = assets.find(a => a.network === net && a.symbol === symbol);
        const candidate = candidates.find(a => a.symbol === symbol);
        for (const s of [rec, candidate, live]) {
          assert.equal(s.address.toLowerCase(), stock.address.toLowerCase());
          assert.equal(s.feed.toLowerCase(), stock.feed.toLowerCase());
        }
        assert.equal(live.maxAge, 345600);
        assert.equal(stockIdentity(live.symbol, live).issuer, net === 'base' ? 'Coinbase' : 'Robinhood');
        assert.deepEqual(tx, {
          to: checked.factory, value: '0',
          data: iface.encodeFunctionData('approvePricedQuote', [stock.address, stock.feed, 345600]),
          contractMethod: null, contractInputsValues: null,
        });
        const result = stock[tier];
        assert.ok(result.graduated && result.postGraduationBuyAndSell);
        assert.ok(Math.abs(result.startMcapUsd / plan.startMcapUsd - 1) < 0.003);
        assert.ok(result.roundTripReturnedPct > 95 && result.roundTripReturnedPct < 100);
        assert.ok(tier === 'v23' ? result.raisedUsd > 30000 && result.raisedUsd < 32500
          : result.raisedUsd > 7100 && result.raisedUsd < 7350);
      }
    });
  }
}
