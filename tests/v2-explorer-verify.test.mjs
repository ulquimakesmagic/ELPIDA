// Explorer source verification for a V2 deployment (scripts/v2-explorer-verify.mjs): the submitted Standard JSON input
// is self-contained and rebuilds the deployed bytecode, the constructor arguments come from the creation transactions
// (including the hook's CREATE2 call), a Windows (CRLF) build is recognised, and the API key never appears in output.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AbiCoder, Interface, Wallet } from 'ethers';
import { standardInput, buildBytecode, explorerJobs, submit, verifyOnExplorer, compilerVersion, CONTRACTS } from '../scripts/v2-explorer-verify.mjs';
import { artifacts } from '../scripts/v2-mainnet-deploy.mjs';

const art = artifacts(), enc = (types, values) => AbiCoder.defaultAbiCoder().encode(types, values).slice(2);
const addr = () => Wallet.createRandom().address;

test('the Standard JSON input is self-contained, uses the build settings and rebuilds the same bytecode', () => {
  const input = standardInput(CONTRACTS.airdrop);
  assert.ok(input.sources['contracts/evm/v2/ElpidaV2Distributor.sol']);
  assert.equal(input.settings.viaIR, true); assert.equal(input.settings.evmVersion, 'cancun'); assert.deepEqual(input.settings.optimizer, { enabled: true, runs: 200 });
  assert.equal(buildBytecode(CONTRACTS.airdrop, 'disk'), art.distributor.bytecode.replace(/^0x/, '').toLowerCase(), 'no import callback needed, same bytecode');
  const crlf = standardInput(CONTRACTS.router, { eol: 'crlf' });
  for (const [key, s] of Object.entries(crlf.sources)) assert.equal(/(?<!\r)\n/.test(s.content), key.startsWith('@'), `${key}: only repository files follow the checkout`);
  assert.match(compilerVersion(), /^v0\.8\.26\+commit\.[0-9a-f]{8}$/);
});

test('jobs: constructor arguments from the creation transactions, the hook through CREATE2, an alternate line ending recognised, a foreign build refused', async () => {
  const factoryArgs = enc(['address', 'uint256', 'bool'], [addr(), 20_000, true]);
  const hookArgs = enc(['address', 'address', 'address', 'address', 'address', 'address', 'uint256'], [addr(), addr(), addr(), addr(), addr(), addr(), 100]);
  const dropArgs = enc(['address', 'uint256', 'uint256', 'string', 'address', 'address', 'address'], [addr(), 0, 1_793_491_200, 'trader-airdrop', addr(), addr(), addr()]);
  const sourcePath = CONTRACTS.airdrop.split(':')[0];
  const diskSource = standardInput(CONTRACTS.airdrop).sources[sourcePath].content;
  const alternateEol = diskSource.includes('\r\n') ? 'lf' : 'crlf';
  const alternateDrop = buildBytecode(CONTRACTS.airdrop, alternateEol);
  assert.notEqual(alternateDrop, art.distributor.bytecode.replace(/^0x/, '').toLowerCase(), 'line endings change the metadata hash');
  const txs = {
    '0xf': art.factory.bytecode + factoryArgs,
    '0xh': new Interface(['function deploy(bytes,bytes32) returns(address)']).encodeFunctionData('deploy', [art.hook.bytecode + hookArgs, '0x' + '00'.repeat(31) + '12']),
    '0xa': '0x' + alternateDrop + dropArgs,
    '0xr': '0x6080' + 'ab'.repeat(40),
  };
  const provider = { getTransaction: async h => (txs[h] ? { data: txs[h] } : null) };
  const record = { contracts: { factory: addr(), hook: addr(), airdrop: addr(), router: addr(), holder: addr(), flywheel: addr() },
    txs: { factory: { hash: '0xf' }, hook: { hash: '0xh' }, airdrop: { hash: '0xa' }, router: { hash: '0xr' }, holder: { hash: '0xmissing' } } };
  const jobs = Object.fromEntries((await explorerJobs({ provider, record, art })).map(j => [j.key, j]));
  assert.deepEqual([jobs.factory.ok, jobs.factory.eol, jobs.factory.args], [true, 'disk', factoryArgs]);
  assert.deepEqual([jobs.hook.ok, jobs.hook.args], [true, hookArgs], 'the hook\'s arguments come out of the CREATE2 call');
  assert.deepEqual([jobs.airdrop.ok, jobs.airdrop.eol, jobs.airdrop.args], [true, alternateEol, dropArgs], 'the matched source line endings are used for verification');
  assert.equal(jobs.router.ok, false); assert.match(jobs.router.detail, /gitCommit/);
  assert.match(jobs.holder.detail, /not found/); assert.match(jobs.flywheel.detail, /no creation transaction/);
  assert.equal(jobs.create2, undefined, 'no address, no job');
});

const KEY = 'SECRETAPIKEY123';
function explorer(script) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    const params = Object.fromEntries(new URLSearchParams(opts.body ?? url.split('?')[1]));
    calls.push({ url, params, post: opts.method === 'POST' });
    const reply = script(params, calls.length);
    return { ok: reply !== 500, status: reply === 500 ? 500 : 200, json: async () => reply };
  };
  return { fetch, calls };
}
const job = { key: 'airdrop', address: '0x19e98b21FC07315D4f621A662688c6D3Da2570C0', contractName: CONTRACTS.airdrop, args: 'ab', eol: 'crlf' };
const sleep = async () => {};

test('submit: skips a verified contract, waits through the queue, reports a failure, never leaks the key', async () => {
  let e = explorer(p => (p.action === 'getsourcecode' ? { status: '1', result: [{ SourceCode: 'pragma solidity' }] } : assert.fail('nothing submitted')));
  assert.deepEqual(await submit({ fetch: e.fetch, sleep, chainId: 84532, apiKey: KEY, job }), { ok: true, detail: 'already verified' });

  e = explorer((p, n) => p.action === 'getsourcecode' ? { status: '1', result: [{ SourceCode: '' }] }
    : p.action === 'verifysourcecode' ? { status: '1', result: 'guid-1' }
    : { status: n < 5 ? '0' : '1', result: n < 5 ? 'Pending in queue' : 'Pass - Verified' });
  assert.deepEqual(await submit({ fetch: e.fetch, sleep, chainId: 84532, apiKey: KEY, job }), { ok: true, detail: 'verified' });
  const sent = e.calls.find(c => c.params.action === 'verifysourcecode');
  assert.ok(sent.post && sent.url.endsWith('chainid=84532') && !sent.url.includes(KEY), 'the key goes in the POST body, not the URL');
  assert.equal(sent.params.contractname, CONTRACTS.airdrop); assert.equal(sent.params.constructorArguements, 'ab'); assert.equal(sent.params.codeformat, 'solidity-standard-json-input');
  assert.ok(JSON.parse(sent.params.sourceCode).sources['contracts/evm/v2/ElpidaV2Distributor.sol'].content.includes('\r\n'), 'CRLF sources for a CRLF build');

  e = explorer(p => p.action === 'getsourcecode' ? { status: '1', result: [{}] } : p.action === 'verifysourcecode' ? { status: '1', result: 'g' } : { status: '0', result: 'Fail - Unable to verify. Compiled contract deployment bytecode does NOT match' });
  const fail = await submit({ fetch: e.fetch, sleep, chainId: 84532, apiKey: KEY, job });
  assert.equal(fail.ok, false); assert.match(fail.detail, /does NOT match/); assert.ok(!fail.detail.includes(KEY));

  e = explorer(p => p.action === 'getsourcecode' ? { status: '1', result: [{}] } : { status: '0', message: 'NOTOK', result: 'Contract source code already verified' });
  assert.deepEqual(await submit({ fetch: e.fetch, sleep, chainId: 84532, apiKey: KEY, job }), { ok: true, detail: 'already verified' });

  e = explorer(p => p.action === 'getsourcecode' ? { status: '1', result: [{}] } : p.action === 'verifysourcecode' ? { status: '1', result: 'g' } : { status: '0', result: 'Pending in queue' });
  assert.match((await submit({ fetch: e.fetch, sleep, chainId: 84532, apiKey: KEY, job, polls: 3 })).detail, /run this again/);

  // The free tier's 3 calls a second (seen on the rehearsal, 13 November): waited out, not reported as a failure.
  let limited = 0;
  e = explorer(p => p.action === 'getsourcecode' ? { status: '1', result: [{}] }
    : p.action === 'verifysourcecode' ? (limited++ < 2 ? { status: '0', message: 'NOTOK', result: 'Max calls per sec rate limit reached (3/sec)' } : { status: '1', result: 'g' })
    : { status: '1', result: 'Pass - Verified' });
  assert.deepEqual(await submit({ fetch: e.fetch, sleep, chainId: 84532, apiKey: KEY, job }), { ok: true, detail: 'verified' });
  assert.equal(e.calls.filter(c => c.params.action === 'verifysourcecode').length, 3);

  e = explorer(() => 500);
  await assert.rejects(submit({ fetch: e.fetch, sleep, chainId: 84532, apiKey: KEY, job }), err => /HTTP 500/.test(err.message) && !err.message.includes(KEY));
});

test('verifyOnExplorer refuses the wrong chain or an unknown explorer, and reports each contract with its explorer link', async () => {
  const provider = { getNetwork: async () => ({ chainId: 8453n }), getTransaction: async () => ({ data: art.factory.bytecode + enc(['address', 'uint256', 'bool'], [addr(), 20_000, true]) }) };
  const record = { contracts: { factory: '0x167bff77A4Ed0054784186B89Cf8A33D83e2213D' }, txs: { factory: { hash: '0x1' } } };
  await assert.rejects(verifyOnExplorer({ provider, plan: { chainId: 84532 }, record, apiKey: KEY }), /RPC is chain 8453/);
  await assert.rejects(verifyOnExplorer({ provider, plan: { chainId: 99901 }, record, apiKey: KEY }), /No explorer/);
  const e = explorer(p => (p.action === 'getsourcecode' ? { status: '1', result: [{ SourceCode: 'x' }] } : assert.fail()));
  const out = await verifyOnExplorer({ provider, plan: { chainId: 8453 }, record, apiKey: KEY, fetch: e.fetch, sleep });
  assert.deepEqual(out, [{ check: 'factory', ok: true, detail: 'already verified: https://basescan.org/address/0x167bff77A4Ed0054784186B89Cf8A33D83e2213D#code' }]);
  const arbitrum = { ...provider, getNetwork: async () => ({ chainId: 42161n }) };
  const arbOut = await verifyOnExplorer({ provider: arbitrum, plan: { chainId: 42161 }, record, apiKey: KEY, fetch: e.fetch, sleep });
  assert.deepEqual(arbOut, [{ check: 'factory', ok: true, detail: 'already verified: https://arbiscan.io/address/0x167bff77A4Ed0054784186B89Cf8A33D83e2213D#code' }]);
  assert.match(e.calls.at(-1).url, /^https:\/\/api\.etherscan\.io\/v2\/api\?chainid=42161&/);
});

test('creation tx is read raw where ethers refuses an empty "to" (BNB Chain, 20 Nov)', async () => {
  const { creationTx } = await import('../scripts/v2-explorer-verify.mjs');
  const calls = [];
  const provider = { send: async (m, p) => { calls.push(m); return { to: '', input: '0x60c0abcd' }; }, getTransaction: async () => { throw new Error('invalid value for value.to'); } };
  assert.deepEqual(await creationTx(provider, '0x' + '1'.repeat(64)), { data: '0x60c0abcd' });
  assert.deepEqual(calls, ['eth_getTransactionByHash']);
  assert.equal(await creationTx({ send: async () => null }, '0x' + '2'.repeat(64)), null);
});

test('Robinhood Chain verifies on its Blockscout (no Etherscan key, its own API, no chainid)', async () => {
  const { BLOCKSCOUT, EXPLORERS, needsApiKey } = await import('../scripts/v2-explorer-verify.mjs');
  assert.equal(EXPLORERS[4663], 'https://robinhoodchain.blockscout.com'); assert.equal(needsApiKey(4663), false); assert.equal(needsApiKey(8453), true);
  const e = explorer(p => p.action === 'getsourcecode' ? { status: '1', result: [{ SourceCode: '' }] } : p.action === 'verifysourcecode' ? { status: '1', result: 'guid-1' } : { status: '1', result: 'Pass - Verified' });
  assert.deepEqual(await submit({ fetch: e.fetch, sleep, chainId: 4663, apiKey: '', job }), { ok: true, detail: 'verified' });
  for (const c of e.calls) { assert.ok(c.url.startsWith(BLOCKSCOUT[4663]), c.url); assert.doesNotMatch(c.url, /etherscan|chainid=/); }
  assert.ok(e.calls.find(c => c.post && c.params.action === 'verifysourcecode'), 'the source is posted');
  const base = explorer(() => ({ status: '1', result: [{ SourceCode: 'x' }] }));
  await submit({ fetch: base.fetch, sleep, chainId: 8453, apiKey: KEY, job });
  assert.match(base.calls[0].url, /^https:\/\/api\.etherscan\.io\/v2\/api\?chainid=8453&/, 'Etherscan chains unchanged');
});

test('an HTTP 429 from the explorer is waited out and retried, not reported as a failure', async () => {
  let n = 0; const waits = [];
  const fetch = async () => (++n < 3 ? { ok: false, status: 429, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ status: '1', result: [{ SourceCode: 'x' }] }) });
  assert.deepEqual(await submit({ fetch, sleep: async ms => { waits.push(ms); }, chainId: 4663, apiKey: '', job }), { ok: true, detail: 'already verified' });
  assert.equal(n, 3); assert.deepEqual(waits, [3000, 6000]);
});

test('a Blockscout PRO key routes Robinhood Chain calls to api.blockscout.com with the chain id', async () => {
  const e = explorer(() => ({ status: '1', result: [{ SourceCode: 'x' }] }));
  await submit({ fetch: e.fetch, sleep, chainId: 4663, apiKey: 'proapi_test', job });
  assert.match(e.calls[0].url, /^https:\/\/api\.blockscout\.com\/v2\/api\?chainid=4663&/);
  const other = explorer(() => ({ status: '1', result: [{ SourceCode: 'x' }] }));
  await submit({ fetch: other.fetch, sleep, chainId: 4663, apiKey: 'ETHERSCANKEY', job });
  assert.match(other.calls[0].url, /^https:\/\/robinhoodchain\.blockscout\.com\/api\?/, 'an Etherscan key (the keeper\'s) keeps the keyless route');
});

test('a refused or rate-limited explorer is reported, with the manual route on Blockscout', async () => {
  const status = code => async () => ({ ok: false, status: code, json: async () => ({}) });
  const run = async (chainId, code) => { try { return await submit({ fetch: status(code), sleep: async () => {}, chainId, apiKey: chainId === 4663 ? '' : KEY, job }); } catch (e) { return { thrown: e.message }; } };
  const rh = await run(4663, 403), base = await run(8453, 403), busy = await run(4663, 429);
  assert.match(JSON.stringify(rh), /HTTP 403.*Verify & Publish/);
  assert.match(JSON.stringify(base), /HTTP 403/); assert.doesNotMatch(JSON.stringify(base), /Verify & Publish/);
  assert.match(JSON.stringify(busy), /HTTP 429/, 'after the retries run out, the 429 is reported');
});

test('a $3K launchpad record verifies its own factory and hook, and the USDC distributor; HyperEVM has an explorer (7 Dec 2026)', async () => {
  const { MODEL_CONTRACTS, EXPLORERS } = await import('../scripts/v2-explorer-verify.mjs');
  const low = MODEL_CONTRACTS['lowcap-hook'];
  assert.match(low.factory, /ElpidaLowCapFactory$/); assert.match(low.hook, /ElpidaLowCapHook$/);
  assert.match(CONTRACTS.usdcAirdrop, /ElpidaV2UsdcDistributor$/);
  assert.equal(EXPLORERS[999], 'https://hyperevmscan.io');
  const factoryArgs = enc(['address', 'uint256'], [addr(), 3000]), usdcArgs = enc(['address'], [addr()]);
  const built = { [low.factory]: 'aa11', [CONTRACTS.usdcAirdrop]: 'cc33' };
  const build = (name, eol) => (eol === 'disk' ? built[name] ?? 'ff' : 'ee');
  const txs = { '0xf': '0xaa11' + factoryArgs, '0xu': '0xcc33' + usdcArgs };
  const provider = { getTransaction: async h => (txs[h] ? { data: txs[h] } : null) };
  const record = { model: 'lowcap-hook', contracts: { factory: addr(), usdcAirdrop: addr() }, txs: { factory: { hash: '0xf' }, usdcAirdrop: { hash: '0xu' } } };
  const jobs = Object.fromEntries((await explorerJobs({ provider, record, art, build })).map(j => [j.key, j]));
  assert.deepEqual([jobs.factory.ok, jobs.factory.contractName, jobs.factory.args], [true, low.factory, factoryArgs], 'built from ElpidaLowCapFactory, not the V2 factory artifact');
  assert.deepEqual([jobs.usdcAirdrop.ok, jobs.usdcAirdrop.args], [true, usdcArgs]);
});

test('X Layer verifies on Sourcify: no key, the creation transaction sent, failures and rate limits reported (1 Jan 2027)', async () => {
  const { SOURCIFY, EXPLORERS, needsApiKey } = await import('../scripts/v2-explorer-verify.mjs');
  assert.equal(needsApiKey(196), false); assert.equal(EXPLORERS[196], 'https://repo.sourcify.dev');
  const sourcify = script => { const calls = []; return { calls, fetch: async (url, opts = {}) => {
    calls.push({ url, post: opts.method === 'POST', body: opts.body ? JSON.parse(opts.body) : null });
    const [status, body] = script(url, opts.method === 'POST', calls.length); return { ok: status < 400, status, json: async () => body }; } }; };
  const xjob = { ...job, txHash: '0x' + 'a'.repeat(64) }, run = s => submit({ fetch: s.fetch, sleep, chainId: 196, apiKey: KEY, job: xjob, polls: 3 });
  let polls = 0;
  const good = sourcify((url, post) => url.includes('/v2/contract/') ? [404, {}] : post ? [202, { verificationId: 'job-1' }]
    : ++polls < 2 ? [200, { isJobCompleted: false }] : [200, { isJobCompleted: true, contract: { match: 'exact_match' } }]);
  assert.deepEqual(await run(good), { ok: true, detail: 'verified' });
  for (const c of good.calls) { assert.ok(c.url.startsWith(SOURCIFY[196])); assert.ok(!(c.url + JSON.stringify(c.body)).includes(KEY), 'an Etherscan key is never sent to Sourcify'); }
  const sent = good.calls.find(c => c.post);
  assert.ok(sent.url.endsWith(`/v2/verify/196/${job.address}`));
  assert.equal(sent.body.contractIdentifier, CONTRACTS.airdrop); assert.equal(sent.body.creationTransactionHash, xjob.txHash);
  assert.match(sent.body.compilerVersion, /^0\.8\.26\+commit\.[0-9a-f]{8}$/); assert.equal(sent.body.stdJsonInput.language, 'Solidity');

  assert.deepEqual(await run(sourcify((url, post) => post ? assert.fail('nothing submitted') : [200, { match: 'match' }])), { ok: true, detail: 'already verified' });
  const bad = await run(sourcify((url, post) => url.includes('/v2/contract/') ? [404, {}] : post ? [202, { verificationId: 'j' }] : [200, { isJobCompleted: true, contract: { match: null }, error: { message: "The onchain and recompiled bytecodes don't match." } }]));
  assert.equal(bad.ok, false); assert.match(bad.detail, /don't match/);
  assert.match((await run(sourcify((url, post) => url.includes('/v2/contract/') ? [404, {}] : post ? [202, { verificationId: 'j' }] : [200, { isJobCompleted: false }]))).detail, /run this again/);
  const limited = sourcify((url, post, n) => n < 3 ? [429, {}] : [200, { match: 'match' }]);
  assert.deepEqual(await run(limited), { ok: true, detail: 'already verified' }); assert.equal(limited.calls.length, 3);
  await assert.rejects(run(sourcify(() => [400, { message: 'bad request' }])), /HTTP 400: bad request/);

  const provider = { getNetwork: async () => ({ chainId: 196n }), getTransaction: async () => ({ data: art.factory.bytecode + enc(['address', 'uint256', 'bool'], [addr(), 20_000, true]) }) };
  const record = { contracts: { factory: job.address }, txs: { factory: { hash: '0x1' } } };
  const out = await verifyOnExplorer({ provider, plan: { chainId: 196 }, record, apiKey: '', fetch: sourcify(() => [200, { match: 'match' }]).fetch, sleep });
  assert.deepEqual(out, [{ check: 'factory', ok: true, detail: `already verified: https://repo.sourcify.dev/196/${job.address}` }]);
});
