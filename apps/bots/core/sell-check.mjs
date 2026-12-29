// Whether a token can be sold, checked by Elpida itself (Ulquiorra, 29 Dec 2026: "find afunction/algorithm to be able to
// check if honeypot or no"). Every answer is { sells: true | false, tax, by } or null, and null means not measured: it is
// never shown as a pass.
// - EVM (evmSellCheck): a buy and a sale in the token's main pool, inside one eth_call. SellCheck.sol is lent to an empty
//   address with some of the network's coin for that read; nothing is signed, sent or paid. It works on any network whose
//   node takes state overrides, for V2 and V3 pools (forks too) and for tokens held by a Uniswap v4 pool manager.
// - Solana (solanaSellCheck): programs there cannot refuse one seller. What can stop a sale is the mint itself: a freeze
//   authority, or Token-2022's pause, default freeze, non-transferable, transfer hook and transfer fee. All are read from
//   the mint, and a live freeze authority is held against what it did to the largest accounts.
import { readFileSync } from 'node:fs';
import { AbiCoder, Interface, getAddress, isAddress, keccak256, toUtf8Bytes, toQuantity } from 'ethers';

const CODE = JSON.parse(readFileSync(new URL('./sell-check/SellCheck.json', import.meta.url), 'utf8')).code;
const ABI = new Interface(['function check(address pool,address token,address wrapped,bool v4) returns (uint8 how,uint256 got,uint256 landed)']);
/** An address nobody holds the key of, with nothing on it: the buyer in the test. */
export const TESTER = getAddress(`0x${keccak256(toUtf8Bytes('elpida.sell-check')).slice(-40)}`);
const HOW = ['nothing', 'sold', 'refused', 'moved', 'stuck'];
/** A sale that keeps this much of what is sold, in percent, is a honeypot in all but name. */
export const TRAP_TAX = 50;
const cap = (p, ms) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('timeout')), ms); })]).finally(() => clearTimeout(t)); };
const ZERO = '0x0000000000000000000000000000000000000000';

/**
 * One test sale: { how, tax } or null. `wrapped`: the wrapped coin when the pool is paired with it. `pool` is the v4
 * pool manager when `v4`. how: sold, refused, moved, stuck or nothing (SellCheck.sol); tax in percent, null unless tokens
 * landed.
 */
export async function trySale({ provider, pool, token, wrapped = null, v4 = false, timeoutMs = 6_000 }) {
  if (!provider?.send || ![pool, token].every(a => isAddress(a))) return null;
  try {
    const data = ABI.encodeFunctionData('check', [getAddress(pool), getAddress(token), isAddress(wrapped) ? getAddress(wrapped) : ZERO, v4]);
    const raw = await cap(provider.send('eth_call', [{ from: TESTER, to: TESTER, data, gas: toQuantity(8_000_000) }, 'latest', { [TESTER]: { code: CODE, balance: toQuantity(100n * 10n ** 18n) } }]), timeoutMs);
    const [how, got, landed] = AbiCoder.defaultAbiCoder().decode(['uint8', 'uint256', 'uint256'], raw);
    const seen = HOW[Number(how)]; if (!seen) return null;
    return { how: seen, tax: ['sold', 'moved'].includes(seen) && got > 0n ? Number(10_000n - (landed > got ? got : landed) * 10_000n / got) / 100 : null };
  } catch { return null; }
}

/**
 * EVM: { sells, tax, by: 'sale' } or null. `sellers`: wallets that sold in the last day, when known. A test sale that is
 * refused is a honeypot, unless many wallets did sell: some tokens refuse a buy and a sale in one block, against bots.
 * A sale refused while the pool is mid-loan says nothing on its own (a token that swaps its tax on every sale cannot do
 * it then), and a v4 pool's hook is not run at all, so those need real sellers beside them.
 */
export async function evmSellCheck({ provider, pool = null, token, wrapped = null, v4Manager = null, sellers = null, buyers = null, timeoutMs }) {
  const v4 = !pool || !isAddress(pool), at = v4 ? v4Manager : pool; if (!at) return null;
  const r = await trySale({ provider, pool: at, token, wrapped: v4 ? null : wrapped, v4, timeoutMs }); if (!r) return null;
  const others = sellersProve(sellers, buyers);
  if (r.tax != null && r.tax >= TRAP_TAX) return { sells: false, tax: r.tax, by: 'sale' };
  if (r.how === 'sold') return { sells: true, tax: r.tax, by: 'sale' };
  if (r.how === 'refused') return others ? null : { sells: false, tax: null, by: 'sale' };
  if (r.how === 'moved') return v4 && !others ? null : { sells: true, tax: r.tax, by: 'sale' };
  return null;
}

/** So many different wallets sold in a day that the token does sell; a trap lets out only its maker's few. */
export const MANY_SELLERS = 20;
/** True when real trading alone shows a token sells: many wallets, and not a handful beside a crowd of buyers. */
export const sellersProve = (sellers, buyers) => sellers != null && buyers != null && sellers >= MANY_SELLERS && sellers * 5 >= buyers;

/** What a parsed Solana mint allows: { verdict: 'sells' | 'trap' | 'ask', tax, freeze }. */
export function readMint(program, info) {
  if (!info) return null;
  const ext = new Map((info.extensions ?? []).map(x => [x?.extension, x?.state ?? {}]));
  const fee = ext.get('transferFeeConfig'), bps = fee ? Math.max(Number(fee.newerTransferFee?.transferFeeBasisPoints ?? 0), Number(fee.olderTransferFee?.transferFeeBasisPoints ?? 0)) : 0, tax = bps / 100;
  const trap = ext.has('nonTransferable') || ext.get('defaultAccountState')?.accountState === 'frozen' || ext.get('pausableConfig')?.paused === true || tax >= TRAP_TAX;
  // A hook is a program of the maker's own that every transfer must pass; null program means none is set.
  const hook = ext.get('transferHook')?.programId ?? null, delegate = ext.get('permanentDelegate')?.delegate ?? null;
  const known = new Set(['metadataPointer', 'tokenMetadata', 'groupPointer', 'groupMemberPointer', 'tokenGroup', 'tokenGroupMember', 'mintCloseAuthority', 'transferFeeConfig', 'interestBearingConfig', 'scaledUiAmountConfig', 'defaultAccountState', 'pausableConfig', 'permanentDelegate', 'transferHook', 'nonTransferable', 'confidentialTransferMint', 'confidentialTransferFeeConfig']);
  const strange = [...ext.keys()].some(k => !known.has(k)), pausable = ext.has('pausableConfig') && !!ext.get('pausableConfig').authority;
  return { verdict: trap ? 'trap' : info.freezeAuthority || hook || delegate || pausable || strange ? 'ask' : 'sells', tax, freeze: info.freezeAuthority ?? null };
}

/**
 * Solana: { sells, tax, by } or null. A mint nobody can freeze, pause or hook sells. With such a power still in someone's
 * hands, accounts already frozen among the largest say trap, and none frozen with many wallets selling says it sells.
 */
export async function solanaSellCheck({ connection, address, sellers = null, buyers = null, timeoutMs = 6_000 }) {
  if (!connection) return null;
  try {
    const { PublicKey } = await import('@solana/web3.js'), mint = new PublicKey(address);
    const acc = await cap(connection.getParsedAccountInfo(mint), timeoutMs), m = readMint(null, acc?.value?.data?.parsed?.type === 'mint' ? acc.value.data.parsed.info : null);
    if (!m) return null;
    if (m.verdict === 'trap') return { sells: false, tax: m.tax, by: 'mint' };
    if (m.verdict === 'sells') return { sells: true, tax: m.tax, by: 'mint' };
    if (m.freeze) {
      const rows = await cap(connection.getTokenLargestAccounts(mint), timeoutMs).then(r => r.value.slice(0, 20), () => []);
      const states = rows.length ? await cap(connection.getMultipleParsedAccounts(rows.map(x => x.address)), timeoutMs).then(r => r.value.map(a => a?.data?.parsed?.info?.state), () => []) : [];
      if (states.filter(s => s === 'frozen').length >= 3) return { sells: false, tax: m.tax, by: 'frozen' };
    }
    return sellersProve(sellers, buyers) ? { sells: true, tax: m.tax, by: 'sellers' } : null;
  } catch { return null; }
}
