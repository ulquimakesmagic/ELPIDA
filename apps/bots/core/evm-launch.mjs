// Launches on Elpida's V2 launchpads from a bot wallet: the same factory call, checks, first-buy cap and launch fee as
// the launch page (apps/web/v2-launchpad.mjs launchV2), for the native pair. Token details are pinned by the server's
// own metadata store and their IPFS reference goes into the launch transaction, as on the site.
import { Contract, ZeroAddress, formatUnits, parseUnits } from 'ethers';
import { V2, maxFirstBuyGross, virtualToken, feeOn, modelVersionOf, feeSplitOf } from '../../../packages/core/v2-economics.mjs';

export const FACTORY_ABI = [
  'function launch(string name,string symbol,address asset,uint256 feeBps,uint256 firstBuy,uint256 minOut,address reward,string uri,bool inUsdc) payable returns(address token,uint256 bought)',
  'function launchFee() view returns(uint256)', 'function nativeVirtualQuote() view returns(uint256)', 'function hook() view returns(address)', 'function MODEL_VERSION() view returns(uint256)',
  'function launchesLeftToday() view returns(uint256)',
  'event Launched(address indexed creator,address indexed token,address indexed quote,uint256 feeBps,uint256 firstBuy,uint256 bought)'];
export const HOOK_ABI = ['function minFeeBps() view returns(uint256)'];

/** The tiers a network offers, as { id, label, startUsd, graduationUsd, deployment }. */
export function launchTiers(net) {
  const shared = net?.v2?.shared, low = net?.v2?.lowcap, out = [];
  if (low?.factory && low.hook) out.push({ id: 'lowcap', label: `$${Number(low.terms?.startMcapUsd ?? 3000).toLocaleString('en-US')}`, startUsd: Number(low.terms?.startMcapUsd ?? 3000), graduationUsd: Number(low.terms?.graduationMcapUsd ?? 30000), deployment: low });
  if (shared?.factory && shared.hook && net?.v4?.poolManager) out.push({ id: 'standard', label: '$20,000', startUsd: Number(V2.startFdvUsdE6 / 1_000_000n), graduationUsd: Number(V2.graduationFdvUsdE6 / 1_000_000n), deployment: shared });
  return out;
}
/**
 * How a launchpad's trading fee is shared, in words for the review (the V2.3 and low-cap hooks pay 50/30/20; the V2.0
 * hook pays five ways).
 */
export function feeSplitText(model) {
  const s = feeSplitOf(model), p = v => `${v / 100}%`;
  return s.flywheel != null ? `${p(s.traderAirdrop)} traders, ${p(s.creator)} you, ${p(s.flywheel)} flywheel, ${p(s.holderRewards)} holders, ${p(s.treasury)} Elpida`
    : `${p(s.traderAirdrop)} traders, ${p(s.creator)} you, ${p(s.treasury)} Elpida`;
}
/**
 * Launches the launchpad still takes today: 0 while its guardian has paused launches or the daily cap is reached; null
 * when the factory is older and has no such controls, or the read failed (the launch itself checks again).
 */
export async function launchesLeft({ net, tier, provider }) {
  const t = launchTiers(net).find(x => x.id === tier);
  if (!t) return 0n;
  try { return await new Contract(t.deployment.factory, FACTORY_ABI, provider).launchesLeftToday(); } catch { return null; }
}
export const launchNetworks = networks => networks.filter(n => n.kind !== 'solana' && launchTiers(n).length);
const curveOf = d => (d?.terms ? { vT: BigInt(d.terms.virtualToken), feeUsd: Number(d.terms.launchFeeUsd) } : { vT: virtualToken(), feeUsd: Number(V2.launchFeeUsdE6 / 1_000_000n) });

/** Tokens a native first buy of `gross` gets on a fresh curve. */
export function firstBuyTokens(vQ, gross, feeBps, vT) {
  if (gross <= 0n) return 0n;
  const net = gross - feeOn(gross, feeBps);
  return vT * net / (vQ + net);
}

/**
 * Everything the review card shows, read from chain: launch fee (with the page's 1% buffer for a price move), the
 * first-buy cap, the tokens it buys, the gas estimate and the total the wallet needs. Throws a plain-language error.
 */
export async function quoteLaunch({ net, tier, provider, feeBps = V2.defaultFeeBps, firstBuy = 0n, from, gasLimit = 6_500_000n }) {
  const t = launchTiers(net).find(x => x.id === tier);
  if (!t) throw new Error(`There is no ${tier === 'lowcap' ? '$3K' : '$20K'} launchpad on ${net.name}.`);
  const d = t.deployment, { vT, feeUsd } = curveOf(d);
  const factory = new Contract(d.factory, FACTORY_ABI, provider), hook = new Contract(d.hook, HOOK_ABI, provider);
  const [version, hookAddress, minFeeRaw, fee, vQ, feeData, balance] = await Promise.all([factory.MODEL_VERSION(), factory.hook(), hook.minFeeBps(), factory.launchFee(), factory.nativeVirtualQuote(), provider.getFeeData(), from ? provider.getBalance(from) : Promise.resolve(null)]);
  if (Number(version) !== modelVersionOf(d.model) || String(hookAddress).toLowerCase() !== d.hook.toLowerCase()) throw new Error('The launchpad does not match its record. Nothing was submitted.');
  const minFee = Number(minFeeRaw);
  if (!Number.isInteger(feeBps) || feeBps < minFee || feeBps > V2.maxFeeBps) throw new Error(`Choose a fee from ${(minFee / 100).toFixed(2)}% to ${(V2.maxFeeBps / 100).toFixed(2)}%.`);
  if (vQ === 0n) throw new Error(`Launch pricing is not active on ${net.name} right now. Nothing was submitted.`);
  if (await launchesLeft({ net, tier, provider }) === 0n) throw new Error(`Launches on this ${net.name} launchpad are paused or full for today. Try again later. Nothing was submitted.`);
  const cap = maxFirstBuyGross({ feeBps, vQ, vT });
  const launchValue = (fee * 101n + 99n) / 100n;
  const gasPrice = feeData.maxFeePerGas ?? feeData.gasPrice ?? 0n, gasCost = gasPrice * gasLimit;
  return { net, tier: t, feeBps, minFeeBps: minFee, fee, launchValue, feeUsd, vQ, vT, cap, firstBuy, tokens: firstBuyTokens(vQ, firstBuy, feeBps, vT),
    total: launchValue + firstBuy, gasCost, balance, symbol: net.nativeCurrency.symbol, decimals: net.nativeCurrency.decimals ?? 18 };
}

export const supplyPercent = tokens => Number(tokens * 10000n / V2.tokenSupply) / 100;
export const fmt = (wei, decimals = 18, places = 6) => { const s = formatUnits(wei, decimals); const [i, f = ''] = s.split('.'); const t = f.slice(0, places).replace(/0+$/, ''); return t ? `${i}.${t}` : i; };
/**
 * A typed amount. Commas that group thousands go (1,000 or 2,500.5); a lone comma is a decimal point (0,5 is 0.5, not 5).
 */
export const parseNative = (text, decimals = 18) => {
  let v = String(text ?? '').trim();
  if (/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(v)) v = v.replace(/,/g, '');
  else if (/^\d+,\d+$/.test(v)) v = v.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(v)) throw new Error('Enter an amount like 0.05.');
  return parseUnits(v, decimals);
};

/**
 * Sends the launch. `publish` stages the token details and returns an ipfs:// URI. `progress(text)` reports each step.
 * Returns { hash, token, bought }.
 */
export async function executeLaunch({ signer, net, tier, name, symbol, feeBps, firstBuy, slippageBps = 100, publish, progress = () => {} }) {
  const q = await quoteLaunch({ net, tier, provider: signer.provider, feeBps, firstBuy, from: signer.address });
  if (firstBuy > q.cap) throw new Error(`The first buy can take at most 3% of the supply: up to ${fmt(q.cap, q.decimals)} ${q.symbol}. Nothing was submitted.`);
  if (q.balance < q.total) throw new Error(`This wallet needs ${fmt(q.total, q.decimals)} ${q.symbol} plus gas, and holds ${fmt(q.balance, q.decimals)}. Nothing was submitted.`);
  progress('Pinning your token details to IPFS…');
  const uri = await publish();
  if (!/^ipfs:\/\//.test(uri)) throw new Error('Token details were not staged safely. Nothing was submitted.');
  const minOut = q.tokens * (10000n - BigInt(slippageBps)) / 10000n;
  const factory = new Contract(q.tier.deployment.factory, FACTORY_ABI, signer);
  progress(`Sending the launch on ${net.name}…`);
  const tx = await factory.launch(name, symbol, ZeroAddress, feeBps, firstBuy, minOut, signer.address, uri, false, { value: q.total });
  progress('Submitted. Waiting for the network to confirm…');
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw Object.assign(new Error('The launch transaction failed on chain.'), { hash: tx.hash });
  const event = receipt.logs.map(l => { try { return factory.interface.parseLog(l); } catch { return null; } }).find(e => e?.name === 'Launched');
  return { hash: tx.hash, token: event?.args?.token ?? null, bought: event?.args?.bought ?? null, uri };
}
