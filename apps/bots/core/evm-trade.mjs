// Trading and token tools for bot wallets (chat bots PR 3; Malik, 21 December 2026): buy and sell Elpida V2 tokens
// paired with the native coin through the launchpad's own router (the launch page's v4Trade), send, burn and lock
// tokens. One wallet per trade. Nothing here buys from several wallets at once.
import { Contract, MaxUint256, formatUnits, getAddress, isAddress } from 'ethers';

export const ROUTER_ABI = ['function buy(address token,uint256 quoteIn,uint256 minTokensOut,address recipient,uint256 deadline) payable returns(uint256)',
  'function sell(address token,uint256 tokensIn,uint256 minQuoteOut,address recipient,uint256 deadline) returns(uint256)',
  'function quote(address token,bool isBuy,uint256 amountIn) returns(uint256 paid,uint256 out)'];
export const HOOK_LAUNCH_ABI = ['function launchOf(address token) view returns (address quote, address creatorVault, uint64 launchedAt, uint16 feeBps, bool graduated, int24 upperTick, int24 lowerTick, uint128 liquidityBonus, uint128 accrued)'];
export const ERC20_ABI = ['function balanceOf(address) view returns(uint256)', 'function decimals() view returns(uint8)', 'function symbol() view returns(string)', 'function name() view returns(string)',
  'function allowance(address,address) view returns(uint256)', 'function approve(address,uint256) returns(bool)', 'function transfer(address,uint256) returns(bool)'];
export const LOCK_ABI = ['function lock(address token,uint256 amount,uint64 unlockAt) returns(uint256 id)', 'event Locked(uint256 indexed id, address indexed token, address indexed owner, uint256 amount, uint64 unlockAt)'];
export const DEAD = '0x000000000000000000000000000000000000dEaD';
export const MAX_LOCK_DAYS = 3650;
export const DEFAULT_SLIPPAGE_BPS = 300;

/** Every V2 launchpad of a network that has a router: the current one, the $3K one and any earlier one. */
export function routedLaunchpads(net) {
  const v2 = net?.v2 ?? {};
  return [v2.shared, v2.lowcap, ...(v2.previous ?? [])].filter(d => d?.hook && d?.router);
}

/**
 * Where `token` trades: { launchpad, quote, feeBps, symbol, name, decimals }, read from chain (each launchpad's hook is
 * asked; the one that launched it answers with a launch time). Throws a plain error for a token Elpida did not launch.
 */
export async function findToken(net, provider, token) {
  if (!isAddress(String(token ?? '').trim())) throw new Error('That is not a token address (0x followed by 40 hex characters).');
  const address = getAddress(String(token).trim());
  for (const d of routedLaunchpads(net)) {
    let info; try { info = await new Contract(d.hook, HOOK_LAUNCH_ABI, provider).launchOf(address); } catch { continue; }
    if (!info || Number(info.launchedAt) === 0) continue;
    const erc = new Contract(address, ERC20_ABI, provider);
    const [symbol, name] = await Promise.all([erc.symbol().catch(() => '?'), erc.name().catch(() => '')]);
    return { address, launchpad: d, quote: info.quote, native: BigInt(info.quote) === 0n, feeBps: Number(info.feeBps), symbol, name, decimals: 18 };
  }
  throw new Error(`That token was not launched on Elpida on ${net.name}.`);
}

const deadlineOf = async provider => BigInt((await provider.getBlock('latest')).timestamp + 600);

/** What a buy of `amountIn` (native) or a sell of `amountIn` (tokens) would return now, and the minimum accepted. */
export async function quoteTrade({ provider, token, side, amountIn, slippageBps = DEFAULT_SLIPPAGE_BPS }) {
  if (!token.native) throw new Error(`${token.symbol} trades against a token, not the native coin. Trade it on elpida.fun.`);
  if (amountIn <= 0n) throw new Error('Enter an amount above zero.');
  const router = new Contract(token.launchpad.router, ROUTER_ABI, provider);
  const [, out] = await router.quote.staticCall(token.address, side === 'buy', amountIn);
  if (out <= 0n) throw new Error('That trade would return nothing at the current price.');
  return { out, minimum: out * (10000n - BigInt(slippageBps)) / 10000n, slippageBps };
}

/** Sends a buy or sell from `signer`. Approves exactly the amount being sold first when needed. Returns { hash, out }. */
export async function executeTrade({ signer, token, side, amountIn, slippageBps = DEFAULT_SLIPPAGE_BPS, progress = () => {} }) {
  const provider = signer.provider, q = await quoteTrade({ provider, token, side, amountIn, slippageBps });
  const router = new Contract(token.launchpad.router, ROUTER_ABI, signer);
  if (side === 'buy') {
    const balance = await provider.getBalance(signer.address);
    if (balance < amountIn) throw new Error(`This wallet holds ${formatUnits(balance, 18)}, less than the amount to spend. Nothing was sent.`);
  } else {
    const erc = new Contract(token.address, ERC20_ABI, signer);
    if (await erc.balanceOf(signer.address) < amountIn) throw new Error(`This wallet holds less ${token.symbol} than that. Nothing was sent.`);
    if (await erc.allowance(signer.address, router.target) < amountIn) {
      progress(`Approving exactly this ${token.symbol} for the router…`);
      const a = await erc.approve(router.target, amountIn); await a.wait();
    }
  }
  progress('Sending the trade…');
  const tx = side === 'buy' ? await router.buy(token.address, amountIn, q.minimum, signer.address, await deadlineOf(provider), { value: amountIn })
    : await router.sell(token.address, amountIn, q.minimum, signer.address, await deadlineOf(provider));
  const r = await tx.wait();
  if (!r || r.status !== 1) throw Object.assign(new Error('The trade failed on chain.'), { hash: tx.hash });
  return { hash: tx.hash, quoted: q.out, minimum: q.minimum };
}

/** Sends `amount` of an ERC-20 from `signer` to `to` (a burn is a send to the dead address). */
export async function sendToken({ signer, token, to, amount }) {
  const erc = new Contract(token, ERC20_ABI, signer);
  if (await erc.balanceOf(signer.address) < amount) throw new Error('This wallet holds less than that. Nothing was sent.');
  const tx = await erc.transfer(to, amount), r = await tx.wait();
  if (!r || r.status !== 1) throw Object.assign(new Error('The transfer failed on chain.'), { hash: tx.hash });
  return tx.hash;
}

/** Locks `amount` of `token` in the chain's Elpida token-lock contract until `unlockAt` (unix seconds). Returns { hash, id }. */
export async function lockToken({ signer, lockAddress, token, amount, unlockAt, progress = () => {} }) {
  const erc = new Contract(token, ERC20_ABI, signer), lock = new Contract(lockAddress, LOCK_ABI, signer);
  if (await erc.balanceOf(signer.address) < amount) throw new Error('This wallet holds less than that. Nothing was locked.');
  if (await erc.allowance(signer.address, lockAddress) < amount) { progress('Approving exactly this amount for the lock…'); await (await erc.approve(lockAddress, amount)).wait(); }
  const tx = await lock.lock(token, amount, BigInt(unlockAt)), r = await tx.wait();
  if (!r || r.status !== 1) throw Object.assign(new Error('The lock failed on chain.'), { hash: tx.hash });
  const event = r.logs.map(l => { try { return lock.interface.parseLog(l); } catch { return null; } }).find(e => e?.name === 'Locked');
  return { hash: tx.hash, id: event ? Number(event.args.id) : null };
}

export const tokenBalance = (provider, token, owner) => new Contract(token, ERC20_ABI, provider).balanceOf(owner);
export { MaxUint256 };
