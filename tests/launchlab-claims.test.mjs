// Per-token creator fee claims for LaunchLab tokens (apps/api/launchlab-claims.mjs and the token page card): only the
// token's creator wallet may start a payout, with a fresh signature used once, and the keeper pays that token only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, sign } from 'node:crypto';
import * as web3 from '@solana/web3.js';
import { LaunchLabClaims, creatorClaimMessage } from '../apps/api/launchlab-claims.mjs';
import './helpers/browser-modules.mjs';

const { creatorClaimMessage: browserMessage } = await import('../apps/web/launchlab-creator-view.mjs');

const creator = web3.Keypair.generate(), other = web3.Keypair.generate();
const mint = web3.Keypair.generate().publicKey.toBase58(), mint2 = web3.Keypair.generate().publicKey.toBase58();
const network = 'solana-devnet', NOW = Date.UTC(2026, 11, 15, 18);
const signText = (kp, text) => {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(kp.secretKey.subarray(0, 32))]), format: 'der', type: 'pkcs8' });
  return sign(null, Buffer.from(text, 'utf8'), key).toString('base64');
};
const request = (kp = creator, { m = mint, at = NOW, net = network } = {}) => ({ network: net, mint: m, wallet: kp.publicKey.toBase58(), signedAt: at, signature: signText(kp, creatorClaimMessage({ network: net, mint: m, signedAt: at })) });

const ROW = { index: 0, kind: 'wallet', target: creator.publicKey.toBase58(), bps: 10_000, wallet: creator.publicKey.toBase58(), earned: '6000000', pending: '0', paid: '0', claimable: '6000000' };
function setup({ keeper = true, fail = null, rows = [ROW] } = {}) {
  const paid = [];
  const k = { creatorFees: m => ({ mint: m, earned: '6000000', pending: '0', paid: '0', claimable: '6000000', minimum: '1000000', unfinished: false, rows, split: 'creator' }),
    splitOf: async () => ({}),
    payCreator: async (m, idx = 0) => { if (fail) throw Object.assign(new Error('x'), { code: fail }); paid.push(idx ? `${m}#${idx}` : m); return { mint: m, wallet: rows[idx].wallet, lamports: '6000000', signature: 'SIG' }; } };
  const tokens = { [mint]: { launchlab: true, creator: creator.publicKey.toBase58() }, [mint2]: { launchlab: false, creator: creator.publicKey.toBase58() } };
  return { paid, claims: new LaunchLabClaims({ network, keeper: () => (keeper ? k : null), token: m => tokens[m] ?? null, now: () => NOW + 1_000 }) };
}

test('the browser signs exactly the text the server checks', () => {
  assert.equal(browserMessage({ network, mint, signedAt: NOW }), creatorClaimMessage({ network, mint, signedAt: NOW }));
  assert.match(creatorClaimMessage({ network, mint, signedAt: NOW }), new RegExp(mint));
});

test('the token page view: the creator and the token\'s own fees, or claims closed without the keeper', async () => {
  const { claims } = setup();
  assert.deepEqual(await claims.view(mint), { network, mint, creator: creator.publicKey.toBase58(), enabled: true, earned: '6000000', pending: '0', paid: '0', claimable: '6000000', minimum: '1000000', unfinished: false, rows: [ROW], split: 'creator' });
  await assert.rejects(claims.view(mint2), e => e.status === 404);
  await assert.rejects(claims.view('nope'), e => e.status === 400);
  assert.deepEqual(await setup({ keeper: false }).claims.view(mint), { network, mint, creator: creator.publicKey.toBase58(), enabled: false });
});

test('only the creator wallet, with a fresh signature used once, starts a payout of that token', async () => {
  const { claims, paid } = setup();
  await assert.rejects(claims.claim(request(other)), e => e.status === 403 && /created this token/.test(e.message));
  await assert.rejects(claims.claim({ ...request(), signature: signText(other, creatorClaimMessage({ network, mint, signedAt: NOW })) }), e => e.status === 403 && /signature/.test(e.message));
  await assert.rejects(claims.claim(request(creator, { at: NOW - 10 * 60_000 })), e => /expired/.test(e.message));
  await assert.rejects(claims.claim(request(creator, { net: 'solana-mainnet' })), e => e.status === 400);
  await assert.rejects(claims.claim(request(creator, { m: mint2 })), e => e.status === 404);
  // A signature for one token cannot claim another.
  await assert.rejects(claims.claim({ ...request(), mint: mint2 }), e => e.status === 404);
  const good = request();
  assert.deepEqual(await claims.claim(good), { mint, wallet: creator.publicKey.toBase58(), lamports: '6000000', signature: 'SIG' });
  await assert.rejects(claims.claim(good), e => e.status === 409 && /already used/.test(e.message));
  assert.deepEqual(paid, [mint]);
});

test('keeper errors become plain messages; claims are closed without the keeper', async () => {
  await assert.rejects(setup({ fail: 'LAUNCHLAB_NOTHING_TO_CLAIM' }).claims.claim(request()), e => e.status === 409 && /Nothing to claim/.test(e.message));
  await assert.rejects(setup({ fail: 'LAUNCHLAB_KEEPER_LOW_BALANCE' }).claims.claim(request()), e => e.status === 503 && /Nothing was sent/.test(e.message));
  await assert.rejects(setup({ keeper: false }).claims.claim(request()), e => e.status === 503 && /not open/.test(e.message));
});

// 16 Dec 2026, creator splits on Solana: every recipient with a wallet claims its own row, signing a text that names it.
test('a split recipient claims its own allocation; held identity rows and other wallets cannot', async () => {
  const friend = web3.Keypair.generate();
  const rows = [ROW, { index: 1, kind: 'wallet', target: friend.publicKey.toBase58(), bps: 3_000, wallet: friend.publicKey.toBase58() }, { index: 2, kind: 'x', target: 'elpidadotfun', bps: 1_000, wallet: null }];
  const { claims, paid } = setup({ rows });
  const rowRequest = (kp, row) => ({ network, mint, wallet: kp.publicKey.toBase58(), signedAt: NOW, row, signature: signText(kp, creatorClaimMessage({ network, mint, signedAt: NOW, row })) });
  assert.match(creatorClaimMessage({ network, mint, signedAt: NOW, row: 1 }), /claim allocation 2 of the creator fees/);
  assert.equal(browserMessage({ network, mint, signedAt: NOW, row: 1 }), creatorClaimMessage({ network, mint, signedAt: NOW, row: 1 }));
  await assert.rejects(claims.claim(rowRequest(creator, 1)), e => e.status === 403 && /wallet of this allocation/.test(e.message));
  await assert.rejects(claims.claim({ ...rowRequest(friend, 1), signature: signText(friend, creatorClaimMessage({ network, mint, signedAt: NOW, row: 0 })) }), e => e.status === 403 && /signature/.test(e.message), 'a row-0 text cannot claim row 1');
  await assert.rejects(claims.claim(rowRequest(friend, 2)), e => e.status === 409 && /held until its owner verifies/.test(e.message));
  await assert.rejects(claims.claim(rowRequest(friend, 9)), e => e.status === 400);
  await claims.claim(rowRequest(friend, 1));
  assert.deepEqual(paid, [`${mint}#1`]);
});
