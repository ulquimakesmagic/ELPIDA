import { h, number, bar } from './ui.mjs';

// A standalone educational curve. No provider, server calls, transaction builder or storage.
export function practiceMarket(name, start) {
  if (![3000,20000].includes(start)) throw Error('Choose a practice market.');
  const target = start===3000 ? 30000 : 100000;
  return { name:name.trim().slice(0,32)||'Practice', start, target, cash:30000, tokens:0, fees:0, history:[] };
}
export const marketValue = m => m.start / (1 - m.tokens / 1e9) ** 2;
export function practiceTrade(m, side, amount) {
  if (!['buy','sell'].includes(side) || !Number.isFinite(amount) || amount<=0) throw Error('Enter a positive amount.');
  if (m.graduated) throw Error('Reset the exercise to trade again.');
  const remaining = 1e9-m.tokens, k = m.start*1e9, reserve = k/remaining;
  let cash, tokens, fee;
  if (side==='buy') {
    if (amount>m.cash) throw Error('Insufficient practice balance.');
    const spend = Math.min(amount,(Math.sqrt(k*m.target/1e9)-reserve)/.9875);
    fee = spend*.0125;
    cash = m.cash-spend;
    tokens = 1e9-k/(reserve+spend-fee);
  } else {
    if (amount>m.tokens) throw Error('Insufficient practice tokens.');
    const proceeds = reserve-k/(remaining+amount);
    fee = proceeds*.0125;
    cash = m.cash+proceeds-fee;
    tokens = m.tokens-amount;
  }
  if (tokens===m.tokens || cash===m.cash) throw Error('Amount too small for this exercise.');
  const next = {...m,cash,tokens,fees:m.fees+fee};
  next.graduated = marketValue(next)>=m.target-1e-7;
  next.history = [{side,fee,amount:Math.abs(cash-m.cash)},...m.history].slice(0,10);
  return next;
}

export function academy() {
  const name = h('input.input',{maxLength:32,placeholder:'Practice token','aria-label':'Practice name'});
  const start = h('select.input',{'aria-label':'Starting market cap'},h('option',{value:'3000'},'$3K → $30K'),h('option',{value:'20000'},'$20K → $100K'));
  const output = h('div.hub-box'), status = h('p.hint',{role:'status'});
  let market;
  function draw() {
    const m = market;
    const amount = h('input.input',{type:'number',min:'0',step:'any',value:'100','aria-label':'Practice amount'});
    const action = (side,label,max) => h('button.btn.btn-secondary',{disabled:m.graduated,on:{click:()=>{
      try { market=practiceTrade(m,side,max?m[side==='buy'?'cash':'tokens']:Number(amount.value)); draw(); }
      catch(e) { status.textContent=e.message; }
    }}},label);
    const cap = marketValue(m);
    const metric = (title,value) => h('div.hub-stat',h('small',title),h('strong',value));
    status.textContent = m.graduated ? 'Graduated in practice. No real token was created. Reset to try another model.' :
      (m.history.length ? 'Compare your balance and the change in price. Try selling your position.' : 'Buy with practice dollars. More demand raises the price on this curve.');
    output.replaceChildren(h('div.hub-line',h('h2',m.name),h('strong.hub-positive','Simulation')),
      h('div.hub-columns',metric('Virtual cash','$'+number(m.cash)),metric('Tokens held',number(m.tokens)),metric('Market cap','$'+number(cap))),
      bar(Math.min(100,(cap-m.start)/(m.target-m.start)*100),m.graduated,'Market cap progress'),
      h('p.hint','Target $'+number(m.target)+' · Simulated fees $'+number(m.fees)),
      h('label.hub-field','Buy in dollars or sell in tokens',amount),
      h('div.hub-filters',action('buy','Buy'),action('sell','Sell'),action('buy','Buy to target',true),action('sell','Sell all',true)),
      status, h('h3','How fees split'),h('p','Traders $'+number(m.fees*.5)+' · Creator $'+number(m.fees*.3)+' · Platform $'+number(m.fees*.2)),
      h('p.hint','Illustrative pools only. Real monthly trader rewards depend on eligibility and scores.'),
      ...m.history.map(t=>h('div.hub-line',h('small',t.side==='buy'?'Bought':'Sold'),h('b','$'+number(t.amount)),h('small','Fee $'+number(t.fee)))));
  }
  function launch() { market=practiceMarket(name.value,Number(start.value)); draw(); }
  launch();
  return {root:h('div.hub-pair', h('section.hub-box',h('h2','Practice launch'),h('p','Choose a starting market cap and try a trade with $30,000 of virtual cash.'),
    h('label.hub-field','Token name',name),h('label.hub-field','Market',start),h('button.btn.btn-accent',{on:{click:launch}},'Launch / reset simulation'),
    h('h3','What changes the price?'),h('p','This simplified curve keeps the product of virtual dollars and remaining tokens constant. Buying reduces the remaining supply. Selling reverses that move.'),
    h('p.hint','Uses 1 billion virtual tokens and a 1.25% fee. Real pools have different price ranges, fees and network costs. This exercise cannot quote a live trade.'),
    h('a.hub-link',{href:'#/docs'},'Read the launch guide →')),output)};
}
