// The honeypot check (Ulquiorra, 29 Dec 2026): a real buy and sale inside one eth_call on EVM networks, and the mint's own
// rules on Solana. "Not measured" is null everywhere, never a "No".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { network } from 'hardhat';
import { BrowserProvider, ContractFactory } from 'ethers';
import { Keypair } from '@solana/web3.js';
import { compileSellCheck } from '../scripts/build-sell-check.mjs';
import { trySale, evmSellCheck, solanaSellCheck, readMint, sellersProve } from '../apps/bots/core/sell-check.mjs';

const SOURCE = `pragma solidity 0.8.24;
contract Coin {
  mapping(address=>uint) public balanceOf; mapping(address=>mapping(address=>uint)) public allowance;
  function deposit() external payable { balanceOf[msg.sender]+=msg.value; }
  function mint(address to,uint v) external { balanceOf[to]+=v; }
  function approve(address s,uint v) external virtual returns(bool){ allowance[msg.sender][s]=v; return true; }
  function transfer(address to,uint v) external returns(bool){ _move(msg.sender,to,v); return true; }
  function transferFrom(address f,address to,uint v) external returns(bool){ allowance[f][msg.sender]-=v; _move(f,to,v); return true; }
  function _move(address f,address to,uint v) internal virtual { balanceOf[f]-=v; balanceOf[to]+=v; }
}
interface IPairSync { function sync() external; }
contract Meme is Coin {
  address public market; uint public tax; bool public closed; bool public swapsBack;
  function set(address m,uint t,bool c,bool s) external { market=m; tax=t; closed=c; swapsBack=s; }
  function _move(address f,address to,uint v) internal override {
    if (to==market) { require(!closed,"no"); if (swapsBack) IPairSync(market).sync(); }
    uint cut = (to==market||f==market) ? v*tax/100 : 0; balanceOf[f]-=v; balanceOf[to]+=v-cut;
  }
}
interface ICallee { function uniswapV2Call(address,uint,uint,bytes calldata) external; function uniswapV3SwapCallback(int256,int256,bytes calldata) external; function unlockCallback(bytes calldata) external returns(bytes memory); }
contract Pair {
  address public token0; address public token1; uint r0; uint r1; bool busy;
  constructor(address a,address b){token0=a;token1=b;}
  modifier lock(){ require(!busy,"LOCKED"); busy=true; _; busy=false; }
  function getReserves() external view returns(uint112,uint112,uint32){ return (uint112(r0),uint112(r1),0); }
  function sync() public lock { _sync(); }
  function _sync() internal { r0=Coin(token0).balanceOf(address(this)); r1=Coin(token1).balanceOf(address(this)); }
  function swap(uint a,uint b,address to,bytes calldata d) external lock {
    uint k=r0*r1; if(a>0) Coin(token0).transfer(to,a); if(b>0) Coin(token1).transfer(to,b);
    if(d.length>0) ICallee(to).uniswapV2Call(msg.sender,a,b,d);
    uint x=Coin(token0).balanceOf(address(this)); uint y=Coin(token1).balanceOf(address(this)); require(x*y>=k,"K"); _sync();
  }
}
contract Pool3 {
  address public token0; address public token1;
  constructor(address a,address b){token0=a;token1=b;}
  function swap(address to,bool z,int256 v,uint160,bytes calldata d) external {
    uint amount=uint(v>0?v:-v); address pay=z?token0:token1; address out=z?token1:token0;
    Coin(out).transfer(to,amount); uint before=Coin(pay).balanceOf(address(this));
    ICallee(to).uniswapV3SwapCallback(z?int256(amount):-int256(amount),z?-int256(amount):int256(amount),d);
    require(Coin(pay).balanceOf(address(this))>=before+amount,"IIA");
  }
}
contract Manager {
  function unlock(bytes calldata d) external returns(bytes memory){ return ICallee(msg.sender).unlockCallback(d); }
  function take(address c,address to,uint v) external { Coin(c).transfer(to,v); }
}`;

test('the code the bot lends is SellCheck.sol, compiled', () => {
  assert.equal(JSON.parse(readFileSync(new URL('../apps/bots/core/sell-check/SellCheck.json', import.meta.url), 'utf8')).code, compileSellCheck());
});

test('EVM: a token that sells, one that refuses, taxes, and every kind of pool', async t => {
  const connection = await network.create('localTest');
  const provider = new BrowserProvider(connection.provider, undefined, { cacheTimeout: -1 }); provider.pollingInterval = 10;
  t.after(async () => { provider.destroy(); await connection.close(); });
  const out = JSON.parse(createRequire(import.meta.url)('solc').compile(JSON.stringify({ language: 'Solidity', sources: { 'T.sol': { content: SOURCE } }, settings: { evmVersion: 'paris', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } } })));
  assert.deepEqual((out.errors ?? []).filter(e => e.severity === 'error').map(e => e.formattedMessage), []);
  const signer = await provider.getSigner(0), make = async (name, ...args) => { const c = out.contracts['T.sol'][name], x = await new ContractFactory(c.abi, c.evm.bytecode.object, signer).deploy(...args); await x.waitForDeployment(); return x; };
  const E = 10n ** 18n, done = async p => (await p).wait();
  const coin = await make('Coin'), meme = await make('Meme'), pair = await make('Pair', coin.target, meme.target), pool3 = await make('Pool3', meme.target, coin.target), manager = await make('Manager');
  for (const p of [pair, pool3, manager]) { await done(coin.mint(p.target, 100n * E)); await done(meme.mint(p.target, 1_000_000n * E)); }
  await done(pair.sync());
  const set = (...a) => done(meme.set(...a)), sale = o => trySale({ provider, token: meme.target, ...o }), check = o => evmSellCheck({ provider, token: meme.target, ...o });
  const v2 = { pool: pair.target, wrapped: coin.target }, v3 = { pool: pool3.target, wrapped: coin.target }, v4 = { v4Manager: manager.target };

  await set(pair.target, 0, false, false);
  assert.deepEqual(await sale(v2), { how: 'sold', tax: 0 }); assert.deepEqual(await sale(v3), { how: 'sold', tax: 0 });
  assert.deepEqual(await sale({ pool: pair.target }), { how: 'moved', tax: 0 }, 'paired with something else: lent by the pool');
  assert.deepEqual(await sale({ pool: pool3.target }), { how: 'moved', tax: 0 });
  assert.deepEqual(await sale({ pool: manager.target, v4: true }), { how: 'moved', tax: 0 });
  assert.deepEqual(await check(v2), { sells: true, tax: 0, by: 'sale' });
  assert.equal(await check(v4), null, 'a v4 hook is not run, so real sellers are needed too');
  assert.equal((await check({ ...v4, sellers: 40, buyers: 60 })).sells, true);

  await set(pair.target, 0, true, false);
  assert.equal((await sale(v2)).how, 'refused'); assert.equal((await sale({ pool: pair.target })).how, 'stuck');
  assert.deepEqual(await check(v2), { sells: false, tax: null, by: 'sale' }, 'a honeypot');
  assert.equal((await check({ ...v2, sellers: 3, buyers: 400 })).sells, false, 'a few let out change nothing');
  assert.equal(await check({ ...v2, sellers: 200, buyers: 300 }), null, 'many did sell: a rule against bots, not a trap');
  await set(pool3.target, 0, true, false); assert.equal((await check(v3)).sells, false);

  await set(pair.target, 10, false, false);
  assert.deepEqual(await check(v2), { sells: true, tax: 10, by: 'sale' });
  await set(pair.target, 60, false, false);
  assert.deepEqual(await check(v2), { sells: false, tax: 60, by: 'sale' }, 'it sells, for less than half');
  await set(pair.target, 5, false, true);
  assert.equal((await check(v2)).sells, true, 'a token that swaps its tax on every sale');
  assert.equal(await check({ pool: pair.target }), null, 'the same while the pool is mid-loan says nothing');
  assert.equal(await check({ pool: coin.target, wrapped: coin.target }), null, 'not a pool');
  assert.equal(await trySale({ provider: { send: async () => { throw new Error('state overrides not supported'); } }, token: meme.target, ...v2 }), null);
});

const mintInfo = (o = {}) => ({ mintAuthority: null, freezeAuthority: null, supply: '1000', extensions: [], ...o });
const ext = (extension, state) => ({ extensions: [{ extension, state }] });
test('Solana: what a mint lets its maker do', () => {
  const v = o => readMint(null, mintInfo(o)).verdict;
  assert.equal(v(), 'sells'); assert.equal(v({ extensions: undefined }), 'sells', 'a classic token');
  assert.equal(v({ freezeAuthority: 'F' }), 'ask');
  for (const [name, state] of [['nonTransferable', {}], ['defaultAccountState', { accountState: 'frozen' }], ['pausableConfig', { authority: 'A', paused: true }], ['transferFeeConfig', { newerTransferFee: { transferFeeBasisPoints: 9000 } }]]) assert.equal(v(ext(name, state)), 'trap', name);
  for (const [name, state] of [['transferHook', { programId: 'H' }], ['permanentDelegate', { delegate: 'D' }], ['pausableConfig', { authority: 'A', paused: false }], ['somethingNew', {}]]) assert.equal(v(ext(name, state)), 'ask', name);
  assert.equal(v(ext('transferHook', { programId: null })), 'sells'); assert.equal(readMint(null, mintInfo(ext('transferFeeConfig', { newerTransferFee: { transferFeeBasisPoints: 500 } }))).tax, 5);
});

test('Solana: a live freeze authority is judged by what it froze and who still sells', async () => {
  const address = Keypair.generate().publicKey.toBase58();
  const connection = (info, frozen = 0) => ({ getParsedAccountInfo: async () => ({ value: { data: { parsed: { type: 'mint', info } } } }),
    getTokenLargestAccounts: async () => ({ value: Array.from({ length: 10 }, () => ({ address: Keypair.generate().publicKey, amount: '1' })) }),
    getMultipleParsedAccounts: async list => ({ value: list.map((_, i) => ({ data: { parsed: { info: { state: i < frozen ? 'frozen' : 'initialized' } } } })) }) });
  const live = mintInfo({ freezeAuthority: 'F' });
  assert.equal((await solanaSellCheck({ connection: connection(mintInfo()), address })).sells, true);
  assert.deepEqual(await solanaSellCheck({ connection: connection(live, 4), address, sellers: 100, buyers: 100 }), { sells: false, tax: 0, by: 'frozen' });
  assert.equal(await solanaSellCheck({ connection: connection(live), address }), null, 'nobody frozen yet proves nothing');
  assert.equal((await solanaSellCheck({ connection: connection(live), address, sellers: 100, buyers: 100 })).sells, true);
  assert.equal(await solanaSellCheck({ connection: { getParsedAccountInfo: async () => { throw new Error('429'); } }, address }), null);
  assert.equal(sellersProve(19, 19), false); assert.equal(sellersProve(20, 101), false); assert.equal(sellersProve(null, 5), false); assert.equal(sellersProve(20, 100), true);
});
