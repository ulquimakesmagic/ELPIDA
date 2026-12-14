#!/usr/bin/env node
// Change the $3K-start (low-cap) launchpad's launch fee on every mainnet. Malik, 10 December 2026: no launch fee at
// all on the $3K start. The fee lives in each ElpidaLowCapFactory (`launchFeeUsd`) and only the treasury Safe can change
// it (`setLaunchFeeUsd`), so this writes one Safe Transaction Builder batch per chain for Malik to execute:
//
//   node scripts/lowcap-launch-fee.mjs batch [--usd 0]     writes deployments/<chain>-lowcap-launch-fee-<usd>-safe-batch.json
//
// After the Safe executes a batch, the site's records are updated (record.terms.launchFeeUsd) so the launch form says so.
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Interface, getAddress, id } from 'ethers';
import { withSafeChecksum } from '../apps/web/safe-batch.mjs';
import { assertLaunchFeeUsd } from '../packages/core/lowcap-economics.mjs';
import { EVM_MAINNETS } from '../packages/core/mainnets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const FACTORY = new Interface(['function setLaunchFeeUsd(uint256 usd)']);
const readJson = p => JSON.parse(readFileSync(p, 'utf8'));
const saveJson = (p, v) => { writeFileSync(p + '.tmp', JSON.stringify(v, null, 2) + '\n'); renameSync(p + '.tmp', p); };

/** Every live low-cap launchpad: { key, name, chainId, factory, treasury, current } from its record and plan. */
export function lowCapLaunchpads(r = root) {
  const out = [];
  for (const t of EVM_MAINNETS.filter(n => !n.retired)) {
    const recordPath = join(r, 'deployments', `${t.planKey}-lowcap.json`), planPath = join(r, 'deployments', 'plans', `${t.planKey}-lowcap.json`);
    if (!existsSync(recordPath) || !existsSync(planPath)) continue;
    const record = readJson(recordPath), plan = readJson(planPath);
    if (!record.contracts?.factory || !plan.treasury) continue;
    out.push({ key: `${t.planKey}-lowcap`, name: t.name, chainId: t.chainId, factory: getAddress(record.contracts.factory), treasury: getAddress(plan.treasury), current: record.terms?.launchFeeUsd ?? null });
  }
  return out;
}

/** The Safe batch that sets one factory's launch fee to `usd` whole dollars (0 = no fee). */
export function launchFeeBatch(pad, usd, now = Date.now()) {
  const fee = assertLaunchFeeUsd(usd);
  return withSafeChecksum({
    version: '1.0', chainId: String(pad.chainId), createdAt: now,
    meta: { name: `ELPIDA $3K start: launch fee ${fee === 0 ? 'off' : `$${fee}`} (${pad.name})`, description: `setLaunchFeeUsd(${fee}) on the low-cap factory ${pad.factory}. ${fee === 0 ? 'Launches on the $3K start become free (network gas only). Existing tokens and pools are not touched.' : ''}`.trim(), createdFromSafeAddress: pad.treasury },
    transactions: [{ to: pad.factory, value: '0', data: FACTORY.encodeFunctionData('setLaunchFeeUsd', [fee]), contractMethod: null, contractInputsValues: null, description: `setLaunchFeeUsd(${fee})` }],
  }, id);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, ...rest] = process.argv.slice(2), i = rest.indexOf('--usd'), usd = i >= 0 ? Number(rest[i + 1]) : 0;
  if (cmd !== 'batch') { console.log('usage: node scripts/lowcap-launch-fee.mjs batch [--usd 0]'); process.exit(2); }
  for (const pad of lowCapLaunchpads()) {
    const file = `${pad.key}-launch-fee-${usd}-safe-batch.json`;
    saveJson(join(root, 'deployments', file), launchFeeBatch(pad, usd));
    console.log(`${pad.name}: factory ${pad.factory}, Safe ${pad.treasury}: deployments/${file}`);
  }
}
