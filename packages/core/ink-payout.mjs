import { Contract, solidityPacked } from 'ethers';

export const inkDex = Object.freeze({
  name:'Uniswap v4', routerVersion:4,
  manager:'0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32',
  hook:'0xe449E013004DB4a5681E9622ca10c5Ba0eA610cc',
  weth:'0x4200000000000000000000000000000000000006',
  usdc:'0x2D270e6886d130D724215A266106e6832161EAEd',
  quoter:'0x8928074ca1b241d8ec02815881c1af11e8bc5219'
});

export async function inkMinimum(target, amount, quoted) {
  const adapter = new Contract(await target.swapRouter(),
    ['function oracleMinimum(uint256) view returns(uint256)'], target.runner);
  const floor = await adapter.oracleMinimum(amount);
  if (floor <= 0n || quoted < floor) throw new Error('Ink conversion deferred below oracle minimum');
  const minimum = (quoted * 97n + 99n) / 100n;
  return minimum > floor ? minimum : floor;
}

export async function inkQuote(provider,tokenIn,usdc,amount,at={}) {
  const {manager,hook,weth,quoter} = inkDex;
  if (tokenIn.toLowerCase()!==weth.toLowerCase() || usdc.toLowerCase()!==inkDex.usdc.toLowerCase()
      || amount<=0n || amount>=(1n<<127n)) return null;
  if ((await provider.getNetwork()).chainId!==57073n) throw new Error('Wrong Ink payout network');
  const q = new Contract(quoter,[
    'function poolManager() view returns(address)',
    'function quoteExactInputSingle(((address,address,uint24,int24,address),bool,uint128,bytes)) returns(uint256,uint256)'
  ],provider);
  if ((await q.poolManager(at)).toLowerCase()!==manager.toLowerCase()) throw new Error('Ink PoolManager mismatch');
  const [out] = await q.quoteExactInputSingle.staticCall([[usdc,weth,0x800000,1,hook],false,amount,'0x'],at);
  if (out<2n) return null;
  return {path:solidityPacked(['address','uint24','address'],[weth,0,usdc]),out,quoted:out};
}
