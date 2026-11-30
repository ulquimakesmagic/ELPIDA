// Operator panel: wallet sign-in (single-use challenge, signature must match, allowlist decides), an HttpOnly session
// cookie scoped to /api/admin, a read-only overview behind it, and treasury reads that fail per network, never guessed.
import test from 'node:test';
import './helpers/browser-modules.mjs';
import assert from 'node:assert/strict';
import { Wallet } from 'ethers';
import { AdminAuth, parseAdminAddresses, sessionCookie, clearCookie } from '../apps/api/admin-auth.mjs';
import { readTreasuries, operatorAddresses, cachedLoader } from '../apps/api/admin-overview.mjs';

const operator = Wallet.createRandom(), stranger = Wallet.createRandom();

test('admin addresses parse from a comma or space separated setting and ignore junk', () => {
  assert.deepEqual(parseAdminAddresses(` ${operator.address},nope  ${operator.address.toLowerCase()} 0x123 `), [operator.address.toLowerCase()]);
  assert.deepEqual(parseAdminAddresses(undefined), []);
});

test('sign-in: single-use, expiring, signature must match, allowlist decides; sessions expire and sign out', async () => {
  let clock = 1_000_000;
  const auth = new AdminAuth({ host: 'elpida.test', now: () => clock });
  const allowed = async a => a === operator.address.toLowerCase();
  const c = auth.challenge();
  assert.match(c.message, /Elpida operator sign-in\nSite: elpida\.test\nNonce: [0-9a-f]{32}/);
  const signature = await operator.signMessage(c.message);
  await assert.rejects(auth.signIn({ nonce: c.nonce, signature, address: stranger.address }, allowed), /does not match/);
  await assert.rejects(auth.signIn({ nonce: c.nonce, signature, address: operator.address }, allowed), /expired/, 'a challenge is consumed by any attempt');
  const c2 = auth.challenge();
  await assert.rejects(auth.signIn({ nonce: c2.nonce, signature: await stranger.signMessage(c2.message), address: stranger.address }, allowed), e => e.status === 403);
  const c3 = auth.challenge(); clock += 6 * 60 * 1000;
  await assert.rejects(auth.signIn({ nonce: c3.nonce, signature: await operator.signMessage(c3.message), address: operator.address }, allowed), /expired/);
  const c4 = auth.challenge();
  const session = await auth.signIn({ nonce: c4.nonce, signature: await operator.signMessage(c4.message), address: operator.address }, allowed);
  assert.match(session.token, /^[0-9a-f]{64}$/);
  const cookie = `other=1; elpida_admin=${session.token}`;
  assert.equal(auth.session(cookie).address, operator.address.toLowerCase());
  assert.equal(auth.session('elpida_admin=' + 'f'.repeat(64)), null);
  clock += 9 * 60 * 60 * 1000;
  assert.equal(auth.session(cookie), null, 'sessions expire after eight hours');
  const c5 = auth.challenge();
  const again = await auth.signIn({ nonce: c5.nonce, signature: await operator.signMessage(c5.message), address: operator.address }, allowed);
  assert.equal(auth.signOut(`elpida_admin=${again.token}`), true);
  assert.equal(auth.session(`elpida_admin=${again.token}`), null);
  assert.match(sessionCookie('a'.repeat(64), { secure: true }), /HttpOnly; SameSite=Strict; Path=\/api\/admin; Max-Age=28800; Secure$/);
  assert.match(clearCookie(), /Max-Age=0$/);
});

test('challenges are bounded', () => {
  const auth = new AdminAuth();
  for (let i = 0; i < 250; i++) auth.challenge();
  assert.equal(auth.challenges.size, 200);
});

test('treasuries: read from each factory, balances formatted, one broken network does not hide the others', async () => {
  const T = '0x' + 'ab'.repeat(20), USDC = '0x' + 'cd'.repeat(20);
  const contract = (address, abi) => address === USDC
    ? { balanceOf: async () => 12_500_000n, decimals: async () => 6 }
    : address === '0xbad' ? { treasury: async () => { throw new Error('execution reverted'); } }
    : { treasury: async () => T.toUpperCase().replace('0X', '0x'), feeUsdc: async () => (address === '0xusdc' ? USDC : '0x' + '0'.repeat(40)) };
  const provider = { getBalance: async () => 2n * 10n ** 17n };
  const rows = await readTreasuries([
    { key: 'a', name: 'A', factory: '0xusdc', provider, nativeSymbol: 'ETH' },
    { key: 'b', name: 'B', factory: '0xplain', provider },
    { key: 'c', name: 'C', factory: '0xbad', provider },
    { key: 'd', name: 'D', factory: null, provider },
  ], { contract });
  assert.equal(rows[0].treasury, T); assert.equal(rows[0].native, '0.2'); assert.deepEqual(rows[0].usdc, { address: USDC, balance: '12.5' });
  assert.equal(rows[1].usdc, null);
  assert.match(rows[2].error, /reverted/); assert.equal(rows[2].native, null, 'no guessed balance');
  assert.equal(rows[3].error, 'No factory configured.');
  assert.deepEqual([...operatorAddresses(['0xAA'], rows)], ['0xaa', T]);
  const slow = await readTreasuries([{ key: 's', factory: '0xslow', provider }], { timeoutMs: 20, contract: () => ({ treasury: () => new Promise(() => {}) }) });
  assert.match(slow[0].error, /timed out/);
});

test('the loader caches and shares one request in flight', async () => {
  let calls = 0, now = 0;
  const load = cachedLoader(async () => ++calls, 1000, () => now);
  assert.deepEqual(await Promise.all([load(), load()]), [1, 1]);
  now = 500; assert.equal(await load(), 1);
  now = 1500; assert.equal(await load(), 2);
  assert.equal(await load({ fresh: true }), 3);
});

test('HTTP: challenge, signed session cookie, overview behind it, CSRF and sign-out', async t => {
  const previous = process.env.ELPIDA_ADMIN_ADDRESSES;
  process.env.ELPIDA_ADMIN_ADDRESSES = operator.address;
  const { startServer } = await import('../apps/api/server.mjs');
  const app = await startServer({ port: 0, seed: false });
  t.after(() => { app.close(); if (previous === undefined) delete process.env.ELPIDA_ADMIN_ADDRESSES; else process.env.ELPIDA_ADMIN_ADDRESSES = previous; });
  const config = await (await fetch(app.url + '/api/config')).json();
  const post = (path, body, headers = {}) => fetch(app.url + '/api/' + path, { method: 'POST', headers: { Origin: app.url, 'Content-Type': 'application/json', 'X-Elpida-Token': config.csrf, ...headers }, body: JSON.stringify(body) });
  assert.equal((await fetch(app.url + '/api/admin/overview')).status, 401);
  assert.equal((await fetch(app.url + '/api/admin/safe-wiring')).status, 401);
  assert.deepEqual(await (await fetch(app.url + '/api/admin/session')).json(), { signedIn: false });
  const c = await (await fetch(app.url + '/api/admin/challenge')).json();
  const body = { nonce: c.nonce, address: operator.address, signature: await operator.signMessage(c.message) };
  assert.equal((await post('admin/session', body, { 'X-Elpida-Token': 'bad' })).status, 403, 'CSRF token required');
  const c2 = await (await fetch(app.url + '/api/admin/challenge')).json();
  const refused = await post('admin/session', { nonce: c2.nonce, address: stranger.address, signature: await stranger.signMessage(c2.message) });
  assert.equal(refused.status, 403);
  assert.equal(refused.headers.get('set-cookie'), null);
  const ok = await post('admin/session', body);
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /^elpida_admin=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/api\/admin/);
  const jar = cookie.split(';')[0];
  // An ordinary allowlisted operator cannot read or prepare the one-time Safe batch.
  assert.equal((await (await fetch(app.url + '/api/admin/session', { headers: { Cookie: jar } })).json()).safeWiring, undefined);
  assert.equal((await fetch(app.url + '/api/admin/safe-wiring', { headers: { Cookie: jar } })).status, 403);
  assert.equal((await post('admin/safe-wiring/sign', {}, { Cookie: jar })).status, 403);
  assert.equal((await post('admin/safe-wiring/prepare', {}, { Cookie: jar })).status, 403);
  const overview = await fetch(app.url + '/api/admin/overview', { headers: { Cookie: jar } });
  assert.equal(overview.status, 200);
  const data = await overview.json();
  assert.equal(data.operator, operator.address.toLowerCase());
  for (const key of ['health', 'backup', 'relay', 'graduation', 'storage', 'prices', 'networks', 'treasury', 'activity', 'keepers']) assert.ok(key in data, key);
  assert.equal(data.keepers.evm.state, 'not_configured', 'keepers that are off say why');
  assert.ok(data.keepers.solana.state, 'the Solana keeper reports a state');
  assert.ok(data.activity['24h'] && data.activity.all);
  assert.equal((await post('admin/logout', {}, { Cookie: jar })).status, 200);
  assert.equal((await fetch(app.url + '/api/admin/overview', { headers: { Cookie: jar } })).status, 401, 'signed out');
});

test('Elysium wiring requires an allowlisted selected owner and a signature for the exact batch', async () => {
  const { createAdminSafeWiring, wiringHash } = await import('../apps/api/admin-safe-wiring.mjs');
  const selectedOwner = '0x1e994ec9ae8fa989598fff02a601845118b016c5';
  const omittedOwner = '0x97f1b036d26dddfd60906bf54e70e39f6be6c16b';
  const thirdOwner = '0xa74c0f944ca4fedfad966bd0531d81333db7ba79';
  const provider = { getNetwork: async () => assert.fail('Invalid signatures and owners must be rejected before any RPC request.') };
  const wiring = createAdminSafeWiring({ provider, adminAddresses: [selectedOwner, thirdOwner] });
  assert.equal(wiring.allows(selectedOwner), true);
  assert.equal(wiring.allows(omittedOwner), false);
  assert.equal(wiring.allows(thirdOwner), false);
  await assert.rejects(wiring.status(omittedOwner), { status: 403 });
  await assert.rejects(wiring.prepare(thirdOwner), { status: 403 });
  await assert.rejects(wiring.sign(selectedOwner, operator.signingKey.sign(wiringHash).serialized), { status: 400 });
  await assert.rejects(wiring.sign(selectedOwner, '0x01'), { status: 400 });
});

test('the operator page lives at #/monkey; #/admin is not a page', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../apps/web/app.mjs', import.meta.url), 'utf8'), view = readFileSync(new URL('../apps/web/admin-view.mjs', import.meta.url), 'utf8');
  assert.match(app, /'\/monkey': 'admin'/);
  assert.doesNotMatch(app, /'\/admin':/);
  assert.doesNotMatch(view, /href: '#\/admin/);
});

test('a Solana admin signs in with an ed25519 signature; the address is kept as written and must match', async () => {
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { PublicKey } = await import('@solana/web3.js');
  const keypair = () => { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { privateKey, address: new PublicKey(publicKey.export({ format: 'der', type: 'spki' }).subarray(12)).toBase58() }; };
  const admin = keypair(), other = keypair();
  assert.deepEqual(parseAdminAddresses(`${operator.address} ${admin.address} notbase58! ${admin.address}`), [operator.address.toLowerCase(), admin.address]);
  const allowed = parseAdminAddresses(admin.address), isAllowed = a => allowed.includes(a);
  const sig = (kp, message) => sign(null, Buffer.from(message, 'utf8'), kp.privateKey).toString('base64');
  const auth = new AdminAuth({ host: 'elpida.test' });
  let c = auth.challenge();
  const session = await auth.signIn({ nonce: c.nonce, address: admin.address, signature: sig(admin, c.message) }, isAllowed);
  assert.equal(session.address, admin.address);
  c = auth.challenge();
  await assert.rejects(auth.signIn({ nonce: c.nonce, address: admin.address, signature: sig(other, c.message) }, isAllowed), e => e.status === 401);
  c = auth.challenge();
  await assert.rejects(auth.signIn({ nonce: c.nonce, address: other.address, signature: sig(other, c.message) }, isAllowed), e => e.status === 403);
  c = auth.challenge();
  await assert.rejects(auth.signIn({ nonce: c.nonce, address: admin.address, signature: sig(admin, 'another message') }, isAllowed), e => e.status === 401);
});

test('Elysium treasury Safe: owners only; a withdrawal needs both signatures, matches the Safe hash and is simulated before sending', async () => {
  const { Interface, TypedDataEncoder, getAddress } = await import('ethers');
  const { createAdminSafeTreasury, withdrawalTx, parseAmount, treasurySafe, elysiumUsdc } = await import('../apps/api/admin-safe-treasury.mjs');
  const a = Wallet.createRandom(), b = Wallet.createRandom(), third = Wallet.createRandom();
  const owners = [a.address.toLowerCase(), b.address.toLowerCase()];
  const safeIf = new Interface([
    'function getOwners() view returns (address[])', 'function getThreshold() view returns (uint256)', 'function nonce() view returns (uint256)',
    'function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns (bytes32)',
    'function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes) payable returns (bool)',
  ]);
  const tokenIf = new Interface(['function balanceOf(address) view returns (uint256)', 'function decimals() view returns (uint8)', 'function transfer(address,uint256) returns (bool)']);
  let nonce = 7n, executed = null;
  const hashOf = args => { const [to, value, data, , , , , , , n] = args;
    return TypedDataEncoder.hash({ chainId: 99901, verifyingContract: treasurySafe }, { SafeTx: [
      { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }, { name: 'operation', type: 'uint8' },
      { name: 'safeTxGas', type: 'uint256' }, { name: 'baseGas', type: 'uint256' }, { name: 'gasPrice', type: 'uint256' },
      { name: 'gasToken', type: 'address' }, { name: 'refundReceiver', type: 'address' }, { name: 'nonce', type: 'uint256' }] },
      { to, value, data, operation: 0, safeTxGas: 0, baseGas: 0, gasPrice: 0, gasToken: '0x0000000000000000000000000000000000000000', refundReceiver: '0x0000000000000000000000000000000000000000', nonce: n }); };
  const provider = {
    getNetwork: async () => ({ chainId: 99901n }),
    getBalance: async () => 150_270_000_000_000_000n, // 0.15027 HYPE
    call: async tx => {
      const to = getAddress(tx.to), data = tx.data;
      if (to === getAddress(elysiumUsdc)) { const f = tokenIf.parseTransaction({ data }); return tokenIf.encodeFunctionResult(f.name, [f.name === 'decimals' ? 6 : 25_000_000n]); }
      const f = safeIf.parseTransaction({ data });
      if (f.name === 'getOwners') return safeIf.encodeFunctionResult(f.name, [[a.address, b.address, third.address]]);
      if (f.name === 'getThreshold') return safeIf.encodeFunctionResult(f.name, [2n]);
      if (f.name === 'nonce') return safeIf.encodeFunctionResult(f.name, [nonce]);
      if (f.name === 'getTransactionHash') return safeIf.encodeFunctionResult(f.name, [hashOf([...f.args])]);
      if (f.name === 'execTransaction') { executed = f.args; return safeIf.encodeFunctionResult(f.name, [true]); }
      throw new Error('unexpected call ' + f.name);
    },
  };
  const t = createAdminSafeTreasury({ provider, adminAddresses: [...owners, third.address.toLowerCase()], owners });
  assert.equal(t.allows(owners[0]), true);
  assert.equal(t.allows(third.address.toLowerCase()), false, 'the third owner never uses the panel');
  await assert.rejects(t.status(third.address.toLowerCase()), { status: 403 });

  assert.equal(parseAmount('0.1', 18), 10n ** 17n);
  assert.equal(parseAmount('1.1234567', 6), null);
  assert.equal(parseAmount('0', 6), null);
  assert.equal(parseAmount('-1', 6), null);

  const s = await t.status(owners[0]);
  assert.equal(s.balances.HYPE.raw, '150270000000000000');
  assert.equal(s.balances.USDC.decimals, 6);
  assert.equal(s.proposal, null);

  const recipient = Wallet.createRandom().address;
  await assert.rejects(t.propose(owners[0], { asset: 'HYPE', recipient: treasurySafe, amount: '0.1' }), { status: 400 });
  await assert.rejects(t.propose(owners[0], { asset: 'HYPE', recipient, amount: '1' }), /holds less HYPE/);
  await assert.rejects(t.propose(owners[0], { asset: 'DOGE', recipient, amount: '1' }), { status: 400 });

  const usdc = await t.propose(owners[0], { asset: 'USDC', recipient, amount: '5' });
  const expected = withdrawalTx({ asset: 'USDC', recipient: getAddress(recipient), amount: 5_000_000n, nonce: 7n });
  assert.equal(usdc.proposal.hash, expected.hash);
  assert.equal(expected.message.to, elysiumUsdc, 'a USDC withdrawal calls the token');
  assert.deepEqual([...tokenIf.decodeFunctionData('transfer', expected.message.data)].map(String), [getAddress(recipient), '5000000']);
  await t.cancel(owners[0]);

  const hype = await t.propose(owners[0], { asset: 'HYPE', recipient, amount: '0.1' });
  assert.equal(hype.proposal.asset, 'HYPE');
  assert.ok(hype.proposal.typedData, 'an owner who has not signed gets the typed data');
  await assert.rejects(t.prepare(owners[0]), /Both Safe owners must sign/);
  await assert.rejects(t.sign(owners[0], third.signingKey.sign(hype.proposal.hash).serialized), { status: 400 });
  await t.sign(owners[0], a.signingKey.sign(hype.proposal.hash).serialized);
  await assert.rejects(t.propose(owners[1], { asset: 'HYPE', recipient, amount: '0.05' }), /signed withdrawal is waiting/);
  assert.equal((await t.status(owners[0])).proposal.typedData, undefined, 'a signer is not asked twice');
  await t.sign(owners[1], b.signingKey.sign(hype.proposal.hash).serialized);
  const tx = await t.prepare(owners[1]);
  assert.equal(getAddress(tx.to), getAddress(treasurySafe));
  assert.equal(executed[0], getAddress(recipient));
  assert.equal(executed[1], 10n ** 17n);
  const sigs = executed[9].slice(2), first = sigs.slice(0, 130);
  const lowest = owners.slice().sort()[0];
  assert.equal(first, (lowest === owners[0] ? a : b).signingKey.sign(hype.proposal.hash).serialized.slice(2), 'signatures sorted by owner address');

  nonce = 8n; // executed on chain
  assert.equal((await t.status(owners[0])).proposal, null, 'a moved nonce clears the finished proposal');
});

test('the operator page shows the Elysium Safe tab and tells non-owners how to open it', async () => {
  const { readFileSync } = await import('node:fs');
  const view = readFileSync(new URL('../apps/web/admin-view.mjs', import.meta.url), 'utf8');
  assert.match(view, /'Elysium Safe'\)/);
  assert.match(view, /renderSafeTreasury\(ctx/);
  assert.match(view, /ending 016C5 or 6c16B/);
});

test('Elysium Safe panel: shows balances, proposes a withdrawal, then offers signing and cancelling', async () => {
  const { installFakeDom, settle } = await import('./helpers/fake-dom.mjs');
  const dom = installFakeDom();
  const { renderSafeTreasury, formatUnitsShort } = await import('../apps/web/admin-safe-treasury.mjs');
  assert.equal(formatUnitsShort('150270000000000000', 18), '0.15027');
  assert.equal(formatUnitsShort('25000000', 6), '25');
  const owner = '0x1e994ec9ae8fa989598fff02a601845118b016c5';
  const base = { safe: '0x99654F654450F0e070Bf62ee2566005b69d54428', threshold: 2, nonce: '3',
    balances: { HYPE: { raw: '150270000000000000', decimals: 18 }, USDC: { raw: '25000000', decimals: 6 } },
    owners: [{ address: owner, signed: false }, { address: '0x97f1b036d26dddfd60906bf54e70e39f6be6c16b', signed: false }], proposal: null };
  const proposal = { asset: 'HYPE', recipient: '0x9D92cd8e26C0b6F3da282182B12132d2c86CB29B', amount: '100000000000000000', decimals: 18,
    nonce: '3', hash: '0x' + 'ab'.repeat(32), proposedBy: owner, signatures: 0, typedData: { domain: {}, types: {}, message: {} } };
  const calls = [];
  let current = base;
  const getJson = async (path, init) => {
    calls.push([path, init?.body ? JSON.parse(init.body) : null]);
    if (path === 'admin/safe-treasury/propose') { current = { ...base, proposal }; return current; }
    if (path === 'admin/safe-treasury/cancel') { current = base; return { cancelled: true }; }
    return current;
  };
  const root = renderSafeTreasury({ config: { csrf: 'token' } }, { getJson, address: owner });
  dom.body.append(root);
  await settle(); await settle();
  assert.match(root.textContent, /0\.15027 HYPE/);
  assert.match(root.textContent, /25 USDC/);
  assert.match(root.textContent, /No withdrawal pending/);
  const [amount, recipient] = root.querySelectorAll('input');
  root.querySelector('select').value = 'HYPE'; // a browser select starts on its first option
  root.querySelectorAll('button').find(b => b.textContent === 'Max').click();
  assert.equal(amount.value, '0.15027', 'Max fills the whole Safe balance of the chosen asset');
  amount.value = '0.1'; recipient.value = proposal.recipient;
  root.querySelectorAll('button').find(b => b.textContent === 'Propose withdrawal').click();
  await settle(); await settle();
  assert.deepEqual(calls.find(c => c[0] === 'admin/safe-treasury/propose')[1], { asset: 'HYPE', recipient: proposal.recipient, amount: '0.1' });
  assert.match(root.textContent, /Pending withdrawal/);
  assert.match(root.textContent, /0\.1 HYPE/);
  assert.ok(root.querySelectorAll('button').some(b => b.textContent === 'Sign withdrawal'));
  root.querySelectorAll('button').find(b => b.textContent === 'Cancel proposal').click();
  await settle(); await settle();
  assert.match(root.textContent, /No withdrawal pending/);
  root.remove();
});

// Malik, 30 Nov 2026: the Elysium Safe panel said "temporarily unreachable" when its first RPC (Alchemy) hit the
// monthly cap. The panels now move to the next RPC on any transport failure or rate limit.
test('Elysium admin RPC: fails over past a dead, an erroring and a rate-limited RPC', async () => {
  const { createServer } = await import('node:http');
  const { FailoverRpcProvider, elysiumRpcUrls, ELYSIUM_PUBLIC_RPCS } = await import('../apps/api/admin-safe-wiring.mjs');
  const hits = { error: 0, limited: 0, good: 0 };
  const serve = handler => new Promise(resolve => { const s = createServer(handler).listen(0, '127.0.0.1', () => resolve(s)); });
  const body = req => new Promise(r => { let d = ''; req.on('data', c => { d += c; }); req.on('end', () => r(JSON.parse(d))); });
  const error = await serve((req, res) => { hits.error++; res.writeHead(503).end('down'); });
  const limited = await serve(async (req, res) => { hits.limited++; const p = await body(req);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: p.id, error: { code: 429, message: 'Monthly capacity limit exceeded' } })); });
  const good = await serve(async (req, res) => { hits.good++; const p = await body(req);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: p.id, result: p.method === 'eth_getBalance' ? '0x2a' : '0x1' })); });
  const url = s => `http://127.0.0.1:${s.address().port}`;
  try {
    const dead = 'http://127.0.0.1:1';
    const provider = new FailoverRpcProvider([dead, url(error), url(limited), url(good)], { timeout: 3000 });
    assert.equal(await provider.getBalance('0x' + '11'.repeat(20)), 42n);
    assert.ok(hits.error >= 1 && hits.limited >= 1 && hits.good >= 1);
    const before = hits.error;
    assert.equal(await provider.getBalance('0x' + '11'.repeat(20)), 42n, 'stays on the RPC that worked');
    assert.equal(hits.error, before);
    const allDown = new FailoverRpcProvider([dead, url(error)], { timeout: 3000 });
    await assert.rejects(allDown.getBalance('0x' + '11'.repeat(20)));
    allDown.destroy(); provider.destroy();
  } finally { for (const s of [error, limited, good]) s.close(); }
  // Configured URLs (with extra Alchemy keys) first, then the public ones; plain http is dropped.
  const urls = elysiumRpcUrls({ ELPIDA_RPC_99901: 'https://elysium-mainnet.g.alchemy.com/v2/keyAAAAAAAA, http://insecure.example, https://rpc.elysium.kinetiq.xyz', ALCHEMY_API_KEYS: 'keyBBBBBBBB' });
  assert.deepEqual(urls, ['https://elysium-mainnet.g.alchemy.com/v2/keyAAAAAAAA', 'https://elysium-mainnet.g.alchemy.com/v2/keyBBBBBBBB', 'https://rpc.elysium.kinetiq.xyz', ELYSIUM_PUBLIC_RPCS[0]]);
  assert.deepEqual(elysiumRpcUrls({}), [...ELYSIUM_PUBLIC_RPCS]);
});
