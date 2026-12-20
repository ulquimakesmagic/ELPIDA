// The public indexer's pass used to walk the networks one after another, so a slow RPC on one chain delayed the trades
// of every other chain, and the API only shows a trade once its chain has been read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PublicIndexer, standbyRange, StandbyLogProvider } from '../apps/api/public-indexer.mjs';
import { EvmIndexer } from '../packages/indexer/evm-indexer.mjs';
import { V4Indexer } from '../packages/indexer/v4-indexer.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** An indexer with no configured networks, so the pass can be driven with synthetic entries. */
function service() {
  return new PublicIndexer({ networks: [], contracts: {}, dataDir: '.', metadataStore: { retainPublished() {}, resolve: async () => ({}) }, log: () => {} });
}

for (const Index of [EvmIndexer, V4Indexer]) {
  test(`${Index.name}: staging resumes after the last complete range without announcing partial history`, async () => {
    const service = new PublicIndexer({networks:[], staging:true, onTrades:()=>{}, log:()=>{}});
    let tip=null;
    const visited=[];
    const commit=async height=>{visited.push(height);tip={height,hash:'block'};};
    const index=Object.assign(Object.create(Index.prototype),{
      provider:{send:async()=>10,getBlock:async()=>tip},queue:Promise.resolve(),confirmations:0,
      fromBlock:1,batchSize:1,fullRefreshMs:0,lastFull:0,tip:()=>tip,bind:()=>{},
      scanBlock:commit,scanRange:commit,backfillFactoryEvents:async()=>{},
      tokens:()=>[],status:()=>({indexedBlock:tip?.height,lag:10-tip.height})
    });
    const item={...entry('test',0),index};
    service.entries.set('test',item);
    await service.tick();
    assert.deepEqual(visited,[1,2,3,4]);
    assert.equal(item.lastSuccess,null);
    assert.equal(item.pushedHeight,undefined);
    assert.equal(index.lastFull,0);
    await service.tick();
    assert.equal(tip.height,8);
    await service.tick();
    assert.deepEqual(visited,[1,2,3,4,5,6,7,8,9,10]);
    assert.ok(item.lastSuccess);
    assert.equal(item.pushedHeight,10);
    assert.ok(index.lastFull>0);
  });
}

function entry(key, ms, { tokens = [] } = {}) {
  return {
    net: { key },
    validated: true,
    metadata: new Map(),
    index: {
      sync: async () => { await sleep(ms); },
      status: () => ({ indexedBlock: 1, lag: 0 }),
      tokens: () => tokens,
    },
  };
}

test('networks sync side by side instead of one after another', async () => {
  const indexer = service();
  for (const key of ['a', 'b', 'c']) indexer.entries.set(key, entry(key, 120));

  const started = Date.now();
  await indexer.tick();
  const elapsed = Date.now() - started;

  assert.ok(elapsed < 300, `three 120 ms networks finished in ${elapsed} ms; sequentially that is at least 360 ms`);
});

test('a pass that is still running is not started twice', async () => {
  const indexer = service();
  let runs = 0;
  indexer.entries.set('a', { ...entry('a', 150), index: { sync: async () => { runs++; await sleep(150); }, status: () => ({ indexedBlock: 1 }), tokens: () => [] } });

  const first = indexer.tick();
  const second = indexer.tick();
  await Promise.all([first, second]);

  assert.equal(runs, 1, 'the overlapping pass returned immediately');
});

test('a slow network does not hold the next pass back for the others, and a nudge syncs one network only', async () => {
  const indexer = service();
  const runs = { slow: 0, fast: 0 };
  const counted = (key, ms) => ({ ...entry(key, ms), index: { sync: async () => { runs[key]++; await sleep(ms); }, status: () => ({ indexedBlock: 1 }), tokens: () => [] } });
  indexer.entries.set('slow', counted('slow', 300));
  indexer.entries.set('fast', counted('fast', 10));
  const first = indexer.tick();
  await sleep(50);
  await indexer.tick();
  await indexer.tick();
  assert.equal(runs.fast, 3, 'the fast network synced on every pass');
  assert.equal(runs.slow, 1, 'the slow one was not started again while still running');
  await first;
  await indexer.tick('fast');
  assert.deepEqual(runs, { slow: 1, fast: 4 }, 'a nudge for one network leaves the others alone');
  assert.equal(indexer.running, false);
});

test('one failing network does not stop the others, and is reported as a code', async () => {
  const indexer = service();
  indexer.entries.set('slow', entry('slow', 10));
  indexer.entries.set('broken', {
    net: { key: 'broken' },
    validated: true,
    metadata: new Map(),
    index: { sync: async () => { throw Object.assign(new Error('rpc down at https://secret.example'), { code: 'ECONNREFUSED' }); }, status: () => ({}), tokens: () => [] },
  });
  indexer.entries.set('after', entry('after', 10));

  await indexer.tick();

  assert.equal(indexer.entries.get('broken').errorCode, 'ECONNREFUSED');
  assert.equal(indexer.entries.get('broken').error, 'Indexing unavailable; retrying.');
  assert.ok(indexer.entries.get('slow').lastSuccess, 'the healthy networks still synced');
  assert.ok(indexer.entries.get('after').lastSuccess);
});

/** An entry whose index reports a tip and the trades above a height, like the real one. */
function feedEntry(key, { height = 10, trades = [] } = {}) {
  const state = { height, trades, asked: null };
  return {
    net: { key },
    validated: true,
    metadata: new Map(),
    index: {
      tip: () => ({ height: state.height }),
      tradesSince: height => { state.asked = height; return state.trades; },
      sync: async () => {},
      status: () => ({ indexedBlock: state.height }),
      tokens: () => [],
    },
    set(next) { Object.assign(state, next); },
    get asked() { return state.asked; },
  };
}

test('the feed gets only the trades a pass added, and never a replay of history', () => {
  const published = [];
  const indexer = new PublicIndexer({ networks: [], contracts: {}, dataDir: '.', metadataStore: {}, onTrades: (net, trades) => published.push([net, trades]), log: () => {} });
  const entry = feedEntry('base-sepolia');

  indexer.publishFresh(entry);
  assert.equal(published.length, 0, 'the first pass only records the tip');

  entry.set({ height: 12, trades: [{ tx: '0xa', height: 11 }, { tx: '0xb', height: 12 }] });
  indexer.publishFresh(entry);
  assert.equal(entry.asked, 10, 'it asks for what came after the last published height');
  assert.equal(published.length, 1);
  assert.equal(published[0][0], 'base-sepolia');
  assert.equal(published[0][1].length, 2);

  indexer.publishFresh(entry);
  assert.equal(published.length, 1, 'an unchanged tip publishes nothing');

  entry.set({ height: 9, trades: [] });
  indexer.publishFresh(entry);
  assert.equal(published.length, 1, 'a rollback publishes nothing and it resynchronises from the new tip');
});

test('cold standby log ranges are bounded and chain specific', () => {
  const env={ELPIDA_STAGING_LOG_RANGE_8453:'50000'};
  assert.equal(standbyRange(8453,100,env),50000);
  assert.equal(standbyRange(56,100,env),100);
  for(const invalid of ['0','50001','3.5','NaN','-100']){
    assert.equal(standbyRange(99901,2000,{ELPIDA_STAGING_LOG_RANGE_99901:invalid}),2000);
  }
});

for (const Index of [EvmIndexer, V4Indexer]) {
  test(Index.name + ' preserves its committed tip when an RPC omits the block', async () => {
    const index=Object.assign(Object.create(Index.prototype),{
      provider:{send:async()=>10,getBlock:async()=>null},confirmations:0,
      tip:()=>({height:9,hash:'block'}),bind:()=>{},rollback:()=>assert.fail('unexpected rollback')
    });
    await assert.rejects(index.scan(),/Block unavailable/);
  });
}

test('standby delegates historical headers and bytecode to the archive', async () => {
  const rpc=new StandbyLogProvider('https://example.org',56,{
    getBlock:async (n)=>({number:n}), getCode:async (_,n)=>n, destroy:()=>{}
  },{});
  try {
    assert.deepEqual(await rpc.getBlock(42),{number:42});
    assert.equal(await rpc.getCode('token',42),42);
  } finally { rpc.destroy(); }
});
