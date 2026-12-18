// Solana's coins and chain chip stay in Explore while an EVM chain is selected (18 Dec 2026). On mainnet Solana runs
// through Raydium LaunchLab with no Elpida program, so its index must be read when either one is configured.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../apps/web/app.mjs', import.meta.url), 'utf8');

test('Solana\'s index is read on every refresh when Solana has a program or a LaunchLab platform', () => {
  const line = app.split('\n').find(l => l.includes('const solanaRead='));
  assert.ok(line, 'the Solana index read is still started with the other networks');
  assert.match(line, /solWallet\.deployment\|\|solWallet\.launchlab/);
  assert.match(line, /!config\.solana\?\.disabled/, 'a switched-off Solana is not read');
  assert.doesNotMatch(line, /&&solWallet\.deployment\?/, 'a LaunchLab-only Solana is no longer skipped');
});

test('the Solana wallet reads LaunchLab tokens from the public index without a program', async () => {
  const src = readFileSync(new URL('../apps/web/solana-wallet.mjs', import.meta.url), 'utf8');
  assert.match(src, /get launchlab\(\) \{ return this\.net\?\.launchlab \?\? null; \}/);
  assert.match(src, /async indexedTokens\(\) \{\s*const response = await fetch\('\/api\/public\/tokens\?network=' \+ encodeURIComponent\(this\.net\.key\)\);/);
});
