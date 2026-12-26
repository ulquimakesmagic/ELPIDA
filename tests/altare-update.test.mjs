// The Altare server updates itself on restart (Malik, 22 Dec 2026, PC down: "how do I get it updated"): it runs the
// newest main commit right away, without waiting for main's checks ("Can't it be without checks since it also goes
// through GitHub's CI"), skips one whose checks failed, never goes backwards, honours a pin file, and still starts when
// GitHub cannot be reached.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readlinkSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { branchTip, extractTar, latestDeployable, run, exportLines, prune, fallback } from '../scripts/altare-update.mjs';

const sha = c => c.repeat(40);
const A = sha('a'), B = sha('b'), C = sha('c'), D = sha('d');

// A minimal ustar writer, with pax records the way GitHub writes them.
function header(name, { size = 0, type = '0', mode = 0o644, link = '' } = {}) {
  const h = Buffer.alloc(512);
  h.write(name.slice(0, 100), 0); h.write(mode.toString(8).padStart(7, '0') + '\0', 100);
  h.write('0000000\0', 108); h.write('0000000\0', 116); h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136); h.write('        ', 148); h.write(type, 156); h.write(link, 157); h.write('ustar\0' + '00', 257);
  let sum = 0; for (const x of h) sum += x; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}
const pad = b => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
const paxRecord = (k, v) => { const body = ` ${k}=${v}\n`; let len = body.length + 1; while (String(len).length + body.length !== len) len = String(len).length + body.length; return `${len}${body}`; };
function tar(entries) {
  const parts = [];
  for (const e of entries) {
    if (e.pax) { const b = Buffer.from(Object.entries(e.pax).map(([k, v]) => paxRecord(k, v)).join('')); parts.push(header('pax', { size: b.length, type: e.global ? 'g' : 'x' }), pad(b)); if (e.global) continue; }
    const body = Buffer.from(e.body ?? '');
    parts.push(header(e.name, { size: e.type === '5' || e.type === '2' ? 0 : body.length, type: e.type ?? '0', mode: e.mode, link: e.link }));
    if (body.length && (e.type ?? '0') === '0') parts.push(pad(body));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}
const release = (s, extra = []) => tar([
  { global: true, pax: { comment: s } },
  { name: `ELPIDA-${s}/`, type: '5', mode: 0o755 },
  { name: `ELPIDA-${s}/package.json`, body: '{"name":"elpida"}' },
  { name: `ELPIDA-${s}/scripts/altare-update.mjs`, body: `// updater at ${s.slice(0, 7)}\n` },
  ...extra,
]);

/** A fake GitHub: commits on main (newest first), each sha's check runs, and tarballs. */
function github({ commits, checks, tarballs = {}, down = false, listed = null, refused = () => false, tip = commits?.[0] }) {
  // By default `commits` is main's own line, newest first, each the first parent of the one before it.
  const list = listed ?? (commits ?? []).map((s, i) => ({ sha: s, parents: commits[i + 1] ? [{ sha: commits[i + 1] }] : [] }));
  const calls = [];
  const fetchImpl = async url => {
    calls.push(url);
    if (down) throw new Error('getaddrinfo ENOTFOUND api.github.com');
    const json = body => ({ ok: true, status: 200, json: async () => body });
    let m;
    if (url.startsWith('https://api.github.com/') && refused(url)) return { ok: false, status: 403 };
    if (/\.git\/info\/refs\?service=git-upload-pack$/.test(url)) {
      const pkt = l => (l.length + 5).toString(16).padStart(4, '0') + l + '\n';
      return { ok: true, status: 200, text: async () => `001e# service=git-upload-pack\n0000${pkt(`${sha('7')} HEAD\0symref=HEAD:refs/heads/main`)}${pkt(`${sha('8')} refs/heads/main-old`)}${tip ? pkt(`${tip} refs/heads/main`) : ''}${pkt(`${sha('9')} refs/pull/1/head`)}0000` };
    }
    if (/\/commits\?sha=main/.test(url)) return json(list);
    if ((m = /\/commits\/([0-9a-f]{40})\/check-runs/.exec(url))) return json({ check_runs: checks[m[1]] ?? [] });
    if ((m = /tar\.gz\/([0-9a-f]{40})$/.exec(url))) {
      const t = tarballs[m[1]] ?? release(m[1]);
      return { ok: true, status: 200, arrayBuffer: async () => { const g = gzipSync(t); return g.buffer.slice(g.byteOffset, g.byteOffset + g.length); } };
    }
    return { ok: false, status: 404 };
  };
  return { fetchImpl, calls };
}
const ok = [{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'success' }];
const pending = [{ status: 'in_progress', conclusion: null }, { status: 'completed', conclusion: 'success' }];
const red = [{ status: 'completed', conclusion: 'failure' }, { status: 'completed', conclusion: 'success' }];
const home = () => mkdtempSync(join(tmpdir(), 'elpida-home-'));
const onDisk = (h, s, { ours = false } = {}) => { mkdirSync(join(h, `ELPIDA-${s}`), { recursive: true }); writeFileSync(join(h, `ELPIDA-${s}`, 'package.json'), '{}'); if (ours) writeFileSync(join(h, `ELPIDA-${s}`, '.elpida-release'), '{}'); };
const state = h => JSON.parse(readFileSync(join(h, 'elpida-release.json'), 'utf8'));

test('takes the newest main commit at once, without waiting for its checks, and skips only failed ones', async () => {
  assert.equal(await latestDeployable(github({ commits: [A, B], checks: { [A]: pending, [B]: ok } }).fetchImpl), A, 'checks still running');
  assert.equal(await latestDeployable(github({ commits: [A, B], checks: { [A]: [] } }).fetchImpl), A, 'no checks yet');
  const cancelled = [{ status: 'completed', conclusion: 'cancelled' }];
  assert.equal(await latestDeployable(github({ commits: [A, B], checks: { [A]: cancelled } }).fetchImpl), A, 'cancelled is not failed');
  for (const conclusion of ['failure', 'timed_out', 'startup_failure', 'action_required']) {
    const failed = [{ status: 'completed', conclusion }, { status: 'completed', conclusion: 'success' }];
    assert.equal(await latestDeployable(github({ commits: [A, B, C], checks: { [A]: failed, [B]: failed, [C]: pending } }).fetchImpl), C, conclusion);
  }
  assert.equal(await latestDeployable(github({ commits: [A], checks: { [A]: red } }).fetchImpl), null);
});

test('only main\'s own line is walked, never a green commit from inside a pull request', async () => {
  // Seen on 22 Dec: GitHub listed the PR's own commit right after the merge. A PR based on an older main is green but
  // lacks work merged since, so it must not be picked while the merges are still being checked.
  const M2 = sha('e'), M1 = sha('f'), M0 = sha('0'), P = sha('9');
  const listed = [
    { sha: M2, parents: [{ sha: M1 }, { sha: P }] },
    { sha: P, parents: [{ sha: M0 }] },
    { sha: M1, parents: [{ sha: M0 }, { sha: sha('8') }] },
    { sha: M0, parents: [] },
  ];
  const { fetchImpl, calls } = github({ listed, checks: { [M2]: red, [P]: ok, [M1]: red, [M0]: pending } });
  assert.equal(await latestDeployable(fetchImpl), M0);
  assert.ok(!calls.some(u => u.includes(`${P}/check-runs`)), 'the pull request\'s own commit is not even looked at');
});

test('never goes backwards: the walk stops at the release already running', async () => {
  const { fetchImpl, calls } = github({ commits: [A, B, C], checks: { [A]: red, [B]: red, [C]: ok } });
  assert.equal(await latestDeployable(fetchImpl, { current: B }), B, 'even a running release whose checks later failed');
  assert.ok(!calls.some(u => u.includes(`${C}/check-runs`)), 'nothing older than the running release is looked at');
});

test('a restart installs the newest deployable commit, records it and prints the startup lines', async () => {
  const h = home();
  onDisk(h, D);
  const { fetchImpl } = github({ commits: [A, C, D], checks: { [A]: red, [C]: pending, [D]: ok } });
  const logs = [];
  assert.equal(await run({ home: h, fetchImpl, log: m => logs.push(m) }), C);
  assert.ok(existsSync(join(h, `ELPIDA-${C}`, 'package.json')));
  assert.ok(existsSync(join(h, `ELPIDA-${C}`, '.elpida-release')), 'marked as unpacked by the updater');
  assert.ok(!readFileSync(join(h, `ELPIDA-${C}`, 'package.json'), 'utf8').includes('incoming'));
  assert.equal(state(h).sha, C);
  assert.ok(logs.some(m => /skipping aaaaaaa/.test(m)));
  assert.equal(exportLines(h, C), `export ELPIDA_REL='${join(h, `ELPIDA-${C}`)}'\nexport ELPIDA_BUILD='cccccccccccc'\n`);
  // The lines work in the shell the startup command runs in.
  const out = execFileSync('sh', ['-c', `eval "$(printf '%s' "$LINES")" && printf '%s|%s' "$ELPIDA_REL" "$ELPIDA_BUILD"`], { env: { ...process.env, LINES: exportLines(h, C) } }).toString();
  assert.equal(out, `${join(h, `ELPIDA-${C}`)}|cccccccccccc`);
});

test('an already unpacked release is not downloaded again', async () => {
  const h = home();
  onDisk(h, C);
  const { fetchImpl, calls } = github({ commits: [C], checks: { [C]: ok } });
  assert.equal(await run({ home: h, fetchImpl }), C);
  assert.ok(!calls.some(u => u.includes('codeload')));
});

test('GitHub down: starts the release that ran last, else the newest on disk', async () => {
  const h = home();
  onDisk(h, B); onDisk(h, C);
  writeFileSync(join(h, 'elpida-release.json'), JSON.stringify({ sha: B }));
  const logs = [];
  assert.equal(await run({ home: h, fetchImpl: github({ down: true }).fetchImpl, log: m => logs.push(m) }), B);
  assert.ok(logs.some(m => /update skipped/.test(m)));
  const h2 = home();
  onDisk(h2, B); onDisk(h2, C);
  utimesSync(join(h2, `ELPIDA-${B}`), new Date(1000), new Date(1000));
  assert.equal(fallback(h2), C);
  await assert.rejects(run({ home: home(), fetchImpl: github({ down: true }).fetchImpl }), /no Elpida release to start/);
});

test('the API refuses (403, shared address): the newest main commit is read from github.com and installed', async () => {
  const h = home();
  onDisk(h, B);
  writeFileSync(join(h, 'elpida-release.json'), JSON.stringify({ sha: B }));
  const gh = github({ commits: [A, B], refused: () => true });
  const logs = [];
  assert.equal(await run({ home: h, fetchImpl: gh.fetchImpl, log: m => logs.push(m) }), A);
  assert.equal(state(h).sha, A);
  assert.ok(logs.some(m => /answered 403.*reading main from github\.com/.test(m)) && logs.some(m => /without reading its checks/.test(m)));
  assert.equal(await run({ home: h, fetchImpl: gh.fetchImpl }), A, 'already on it');
  assert.equal(await branchTip(gh.fetchImpl), A, 'not HEAD, a similar branch or a pull request');
  await assert.rejects(branchTip(github({ tip: null }).fetchImpl), /did not list the main branch/);
});

test('the API refuses only the checks: the newest commit is taken, not the old release', async () => {
  const { fetchImpl } = github({ commits: [A, B], refused: u => u.includes('/check-runs') });
  assert.equal(await latestDeployable(fetchImpl, { current: B }), A);
});

test('a commit seen failing its checks is not taken while the API refuses, until it passes', async () => {
  const h = home();
  onDisk(h, B);
  writeFileSync(join(h, 'elpida-release.json'), JSON.stringify({ sha: B }));
  const at = opts => run({ home: h, fetchImpl: github({ commits: [A, B], ...opts }).fetchImpl });
  assert.equal(await at({ checks: { [A]: red } }), B);
  assert.equal(await at({ refused: () => true }), B, 'everything refused');
  assert.equal(await at({ refused: u => u.includes('/check-runs') }), B, 'only the checks refused');
  assert.equal(await at({ commits: [C, A, B], refused: () => true }), C, 'a newer commit is taken');
  writeFileSync(join(h, 'elpida-release.json'), JSON.stringify({ sha: B }));
  assert.equal(await at({ checks: { [A]: ok } }), A, 'its checks passed on a re-run');
  assert.deepEqual(JSON.parse(readFileSync(join(h, 'elpida-failed.json'), 'utf8')), []);
});

test('a broken download leaves the running release in place', async () => {
  const h = home();
  onDisk(h, B);
  writeFileSync(join(h, 'elpida-release.json'), JSON.stringify({ sha: B }));
  const bad = tar([{ name: `ELPIDA-${C}/README.md`, body: 'no package.json' }]);
  const { fetchImpl } = github({ commits: [C, B], checks: { [C]: ok, [B]: ok }, tarballs: { [C]: bad } });
  assert.equal(await run({ home: h, fetchImpl }), B);
  assert.ok(!existsSync(join(h, `ELPIDA-${C}`)), 'no half-unpacked folder is left behind');
});

test('elpida-pin.txt: a sha runs that commit, "hold" keeps the last one, anything else is ignored', async () => {
  const h = home();
  onDisk(h, B);
  writeFileSync(join(h, 'elpida-release.json'), JSON.stringify({ sha: B }));
  const gh = github({ commits: [A], checks: { [A]: ok } });
  writeFileSync(join(h, 'elpida-pin.txt'), `${D}\n`);
  assert.equal(await run({ home: h, fetchImpl: gh.fetchImpl }), D, 'a pinned commit runs even if it is not the newest');
  writeFileSync(join(h, 'elpida-pin.txt'), 'hold');
  assert.equal(await run({ home: h, fetchImpl: gh.fetchImpl }), D, 'hold keeps the release that ran last');
  writeFileSync(join(h, 'elpida-pin.txt'), 'yes please');
  assert.equal(await run({ home: h, fetchImpl: gh.fetchImpl }), A);
});

test('the home copy of the updater follows the release, and only its own old releases are removed', async () => {
  const h = home();
  const self = join(h, 'elpida-update.mjs');
  writeFileSync(self, '// old updater\n');
  onDisk(h, D); // unpacked by hand: kept
  for (const [i, s] of [sha('1'), sha('2'), sha('3'), sha('4')].entries()) { onDisk(h, s, { ours: true }); utimesSync(join(h, `ELPIDA-${s}`), new Date(1000 + i), new Date(1000 + i)); }
  writeFileSync(join(h, 'elpida-release.json'), JSON.stringify({ sha: sha('4'), previous: sha('3') }));
  const { fetchImpl } = github({ commits: [A], checks: { [A]: ok } });
  assert.equal(await run({ home: h, fetchImpl, self }), A);
  assert.equal(readFileSync(self, 'utf8'), `// updater at aaaaaaa\n`);
  assert.ok(existsSync(join(h, `ELPIDA-${D}`)), 'a folder unpacked by hand is never removed');
  assert.ok(existsSync(join(h, `ELPIDA-${A}`)) && existsSync(join(h, `ELPIDA-${sha('4')}`)), 'the running and the previous release stay');
  assert.ok(!existsSync(join(h, `ELPIDA-${sha('1')}`)) && !existsSync(join(h, `ELPIDA-${sha('2')}`)));
  assert.equal(state(h).previous, sha('4'));
  prune(h, { running: A, previous: sha('4'), keep: 0 });
  assert.ok(existsSync(join(h, `ELPIDA-${A}`)) && existsSync(join(h, `ELPIDA-${sha('4')}`)));
});

test('the tar reader handles GitHub archives and refuses paths outside the release', () => {
  const d = mkdtempSync(join(tmpdir(), 'elpida-tar-'));
  const long = `ELPIDA-${A}/${'deep/'.repeat(30)}file.txt`;
  const tops = extractTar(tar([
    { global: true, pax: { comment: A } },
    { name: `ELPIDA-${A}/`, type: '5' },
    { name: `ELPIDA-${A}/run.sh`, body: '#!/bin/sh\n', mode: 0o755 },
    { name: 'placeholder', pax: { path: long }, body: 'long path' },
    { name: `ELPIDA-${A}/link`, type: '2', link: 'run.sh' },
  ]), d);
  assert.deepEqual(tops, [`ELPIDA-${A}`]);
  assert.equal(readFileSync(join(d, long), 'utf8'), 'long path');
  assert.equal(statSync(join(d, `ELPIDA-${A}`, 'run.sh')).mode & 0o111, 0o111, 'executable bits are kept');
  assert.equal(readlinkSync(join(d, `ELPIDA-${A}`, 'link')), 'run.sh');
  for (const evil of [{ name: '../escape.txt', body: 'x' }, { name: `ELPIDA-${A}/l1`, type: '2', link: '/etc/passwd' }, { name: `ELPIDA-${A}/l2`, type: '2', link: '../../outside' }]) {
    assert.throws(() => extractTar(tar([evil]), mkdtempSync(join(tmpdir(), 'elpida-tar-'))), /refusing/);
  }
});
