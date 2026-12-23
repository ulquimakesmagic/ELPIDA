// Languages (23 December 2026): the picker, the dictionaries and how interface text is translated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { LANGUAGES, pickLanguage, tr, useDictionary, inEnglish } from '../apps/web/i18n.mjs';

const dir = new URL('../apps/web/assets/i18n/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, dir), 'utf8'));
const web = new URL('../apps/web/', import.meta.url);
const sources = readdirSync(web).filter(f => /\.(mjs|html)$/.test(f)).map(f => readFileSync(new URL(f, web), 'utf8')).join('\n');

test('the browser language picks the site language; a saved choice wins', () => {
  assert.equal(pickLanguage(null, ['zh-TW', 'en']), 'zh-CN', 'every Chinese locale gets Simplified Chinese');
  assert.equal(pickLanguage(null, ['zh-Hans-CN']), 'zh-CN');
  assert.equal(pickLanguage(null, ['pt-BR']), 'pt');
  assert.equal(pickLanguage(null, ['de-DE', 'ko-KR']), 'ko', 'the first offered language in the browser list');
  assert.equal(pickLanguage(null, ['de-DE']), 'en');
  assert.equal(pickLanguage('ja', ['ru-RU']), 'ja');
  assert.equal(pickLanguage('xx', ['ru-RU']), 'ru', 'an unknown saved value is ignored');
  assert.equal(pickLanguage(null, []), 'en');
});

test('every offered language has a dictionary with the same strings, and Simplified Chinese is one of them', () => {
  const codes = LANGUAGES.map(l => l.code);
  assert.ok(codes.includes('zh-CN'));
  const files = readdirSync(dir).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).sort();
  assert.deepEqual(files, codes.filter(c => c !== 'en').sort());
  const keys = Object.keys(read('zh-CN.json')).sort();
  for (const code of files) {
    const d = read(`${code}.json`);
    assert.deepEqual(Object.keys(d).sort(), keys, `${code} has the same strings`);
    for (const [en, t] of Object.entries(d)) assert.ok(typeof t === 'string' && t.trim(), `${code}: "${en}" is translated`);
  }
});

test('dictionary strings are interface text that exists on the site, never a brand, ticker or chain name', () => {
  const keys = Object.keys(read('zh-CN.json'));
  for (const k of keys) for (const part of k.split(/\{\d\}/).filter(s => /[A-Za-z]{2}/.test(s))) assert.ok(sources.includes(part.trim()), `"${k}" is used somewhere in apps/web`);
  for (const name of ['Elpida', 'ETH', 'SOL', 'BNB', 'USDC', 'HYPE', 'Base', 'Solana', 'Ethereum', 'Robinhood', 'Telegram', 'MetaMask', 'Phantom'])
    assert.ok(!keys.includes(name), `${name} stays as it is`);
});

test('tr keeps the English string\'s edge spaces, except in languages written without them', () => {
  useDictionary('es', { 'Market cap': 'Capitalización' });
  assert.equal(tr('Market cap'), 'Capitalización');
  assert.equal(tr(' Market cap '), ' Capitalización ');
  assert.equal(tr('pepe'), 'pepe', 'anything not in the dictionary stays as it is');
  assert.equal(tr(42), 42);
  assert.equal(inEnglish(() => tr('Market cap')), 'Market cap', 'legal text is built in English');
  assert.equal(tr('Market cap'), 'Capitalización', 'and translation comes back after it');
  useDictionary('zh-CN', { 'Market cap': '市值' });
  assert.equal(tr(' Market cap '), '市值');
  useDictionary('en', null);
  assert.equal(tr('Market cap'), 'Market cap');
});

test('patterns translate text built around numbers, and a nested phrase is translated too', () => {
  useDictionary('es', read('es.json'));
  assert.equal(tr('Showing 1–12 of 13'), 'Mostrando 1–12 de 13');
  assert.equal(tr('Bought 5d ago'), 'Comprado hace 5 d');
  assert.equal(tr('· 13 launched'), '· 13 lanzados');
  assert.equal(tr('Dev 4.7%'), 'Dev 4.7%');
  useDictionary('zh-CN', read('zh-CN.json'));
  assert.equal(tr('Page 2 of 5'), '第 2 页，共 5 页');
  assert.equal(tr('Bought 3h ago'), '3 小时前买入');
  assert.equal(tr('Orbit Club'), 'Orbit Club');
  useDictionary('en', null);
});

test('the site wires translation in: h() text and labels, the static page, the picker and the English Terms', () => {
  const ui = readFileSync(new URL('ui.mjs', web), 'utf8'), shell = readFileSync(new URL('shell.mjs', web), 'utf8');
  assert.match(ui, /document\.createTextNode\(typeof child === 'string' \? tr\(child\) : String\(child\)\)/);
  assert.match(ui, /key === 'aria-label' \|\| key === 'placeholder' \|\| key === 'title'\) node\.setAttribute\(key, tr\(String\(value\)\)\)/);
  assert.match(shell, /translatePage\(document\.body\);\n  initLanguage\(\);/);
  assert.match(readFileSync(new URL('index.html', web), 'utf8'), /<select id="lang-select" aria-label="Language">/);
  assert.match(readFileSync(new URL('terms.mjs', web), 'utf8'), /inEnglish\(\(\) => renderTermsBody\(doc\)\)/);
  assert.match(readFileSync(new URL('wallet-identity.mjs', web), 'utf8'), /inEnglish\(\(\)=>renderTermsBody\(doc\)\)/);
  const server = readFileSync(new URL('../apps/api/server.mjs', import.meta.url), 'utf8');
  assert.match(server, /resources\.set\('\/i18n\.mjs', \['i18n\.mjs', 'text\/javascript'\]\);/);
  assert.match(server, /'\.json': 'application\/json; charset=utf-8'/);
});
