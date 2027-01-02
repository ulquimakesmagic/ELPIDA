// Every live chain is fully dressed: one list (packages/core/chain-brands.mjs) feeds the pickers, filters, analytics and
// the payout picture, and the few lists that must stay separate are checked against the chains the server serves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import './helpers/browser-modules.mjs';
import { CHAIN_BRANDS, chainBrand, chainFamily, chainShortName, chainCountText } from '../packages/core/chain-brands.mjs';
import { loadEvmNetworks } from '../apps/api/evm-networks.mjs';
import { CHAIN_ASSET } from '../apps/api/price-keeper.mjs';
import { KYBER_CHAINS } from '../apps/api/swap.mjs';
import { CODEX_NETWORKS } from '../apps/bots/core/any-token.mjs';
import { chainIcon } from '../apps/bots/core/icons.mjs';
import { chainIconFile } from '../apps/web/pnl-scene.mjs';

const url = p => new URL(`../${p}`, import.meta.url), read = p => readFileSync(url(p), 'utf8');
const live = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' } }).networks, keys = [...live.map(n => n.key), 'solana-mainnet'];

test('every live chain has its logo, its analytics colours in both themes, and its bot and PnL icons', () => {
  const css = read('apps/web/docs.css');
  for (const key of keys) {
    const family = chainFamily(key), brand = chainBrand(key);
    assert.ok(brand, `${key} needs an entry in packages/core/chain-brands.mjs`);
    assert.ok(['cover', 'glyph', 'mark'].includes(brand.fit), key);
    assert.ok(css.includes(`\n[data-chain-color="${family}"]`), `${key}: dark analytics colour in docs.css`);
    assert.ok(css.includes(`[data-theme="light"] [data-chain-color="${family}"]`), `${key}: light analytics colour in docs.css`);
    assert.ok(existsSync(url(`apps/web/assets/chains/${chainIconFile(key)}`)), `${key}: PnL card icon`);
    assert.equal(chainIcon(key), family, `${key}: bot icon`);
  }
  for (const [family, b] of Object.entries(CHAIN_BRANDS)) assert.ok(existsSync(url(`apps/web/assets/chains/${b.icon}`)), family);
});

test('every live EVM chain is priced, swappable, and known to the bot\'s token data', () => {
  for (const n of live) {
    assert.equal(CHAIN_ASSET[n.key], n.nativeCurrency.symbol, n.key);
    assert.ok(KYBER_CHAINS[n.key], `${n.key}: swap route`);
    assert.equal(CODEX_NETWORKS[n.key], n.chainId, `${n.key}: Codex`);
  }
});

test('labels and counts come from the chain list, not from sentences', () => {
  const arbitrum = live.find(n => n.key === 'arbitrum-mainnet');
  assert.equal(chainShortName(arbitrum), 'Arbitrum'); assert.equal(chainShortName(live.find(n => n.key === 'base-mainnet')), 'Base');
  assert.equal(chainShortName({ key: 'bnb-testnet', name: 'BNB Chain Testnet' }), 'BNB Chain Testnet', 'a testnet keeps its full name');
  assert.equal(chainBrand('local'), null); assert.equal(chainBrand('constructor'), null);
  assert.equal(chainCountText(8), 'Eight chains'); assert.equal(chainCountText(1), 'One chain'); assert.equal(chainCountText(14), '14 chains');
  for (const file of ['bot-link', 'launch-countdown', 'explore-view', 'app']) assert.doesNotMatch(read(`apps/web/${file}.mjs`), /\b(six|seven|eight|[678]) chains\b/i, file);
  assert.match(read('apps/api/server.mjs'), /\['\/chain-brands\.mjs'/);
});

test('the documents a visitor reads name every live chain', () => {
  for (const file of ['apps/web/terms.mjs', 'README.md']) for (const n of live) assert.ok(read(file).includes(n.name), `${file}: ${n.name}`);
});
