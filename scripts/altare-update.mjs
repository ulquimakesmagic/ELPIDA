#!/usr/bin/env node
// Self-update for the Altare server (Malik, 22 Dec 2026, with his PC down: "Just merged more again how do I get it
// updated"; agreed: the server pulls the latest main by itself on every restart). Altare has no shell, so a deploy used
// to be: upload the GitHub zip, decompress it, edit two values in the startup command, restart. With this script the
// startup command picks the release itself, and a restart from the phone is the whole deploy.
//
// It runs first in the startup command, from the server's home folder:
//
//   eval "$(node /home/container/elpida-update.mjs)" && cd "$ELPIDA_REL" && ... ELPIDA_BUILD=$ELPIDA_BUILD ...
//
// What it picks, in order:
//   1. elpida-pin.txt in the home folder, if present: a full commit sha runs that commit; "hold" keeps the release that
//      ran last. This is the rollback: write the file from Altare's file manager and restart. Delete it to go back to
//      automatic updates.
//   2. Otherwise the newest commit on main, following main's own line (first parents: merge commits and direct pushes,
//      never a commit from inside a pull request). It does not wait for main's checks (Malik, 22 Dec: "Can't it be
//      without checks since it also goes through GitHub's CI": each PR's CI already tests the merged result), but a
//      commit whose checks have failed is skipped. The walk stops at the release already running, so it never goes back.
//      GitHub's API limits anonymous callers by address, and Altare's address is shared (26 Dec 2026: "GitHub answered
//      403", so a restart came back on the old release). When the API refuses, main's newest commit is read the way
//      `git` reads it, from github.com, which that limit does not cover. Its checks cannot be read then, so it is run
//      without them, unless this server already saw them fail.
//   3. If GitHub cannot be reached at all, the release that ran last (elpida-release.json), else the newest ELPIDA-<sha>
//      folder on disk. The server always starts.
//
// A new release is downloaded from GitHub as a tarball, unpacked into a scratch folder and moved into place only when
// complete. It prints two shell lines on stdout (ELPIDA_REL and ELPIDA_BUILD) and everything else on stderr. It then
// copies its own newest version over elpida-update.mjs, and removes old releases that it unpacked itself, keeping the
// three newest. Folders unpacked by hand are never removed. Reads only public GitHub data; needs no keys.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, chmodSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const REPO = 'ulquimakesmagic/ELPIDA';
export const BRANCH = 'main';
export const KEEP_RELEASES = 3;
const SHA = /^[0-9a-f]{40}$/;
const RELEASE_DIR = /^ELPIDA-([0-9a-f]{40})$/;
const MARKER = '.elpida-release';
const FAILED = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);
const API_TIMEOUT_MS = 20_000, TARBALL_TIMEOUT_MS = 180_000, WALK = 15, LIST = 100;

const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** The shell lines the startup command evaluates. */
export function exportLines(home, sha) {
  return `export ELPIDA_REL=${q(join(home, `ELPIDA-${sha}`))}\nexport ELPIDA_BUILD=${q(sha.slice(0, 12))}\n`;
}

async function getJson(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'elpida-update' }, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${url.replace('https://api.github.com', '')}`);
  return res.json();
}

/** Failed = at least one check run finished as a failure (or timed out, or never started). Running or cancelled is not. */
export async function hasFailed(fetchImpl, sha, repo = REPO) {
  const body = await getJson(fetchImpl, `https://api.github.com/repos/${repo}/commits/${sha}/check-runs?per_page=100`);
  return (body?.check_runs ?? []).some(r => r.status === 'completed' && FAILED.has(r.conclusion));
}

/** main's newest commit as `git ls-remote` reads it: from github.com, not from the rate-limited API. */
export async function branchTip(fetchImpl, { repo = REPO, branch = BRANCH } = {}) {
  const res = await fetchImpl(`https://github.com/${repo}.git/info/refs?service=git-upload-pack`, { headers: { 'user-agent': 'elpida-update' }, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for the ${branch} branch`);
  // One line per ref: four hex digits of length, the sha, a space and the ref's name.
  for (const line of (await res.text()).split('\n')) {
    const m = /^[0-9a-f]{4}([0-9a-f]{40}) (\S+)$/.exec(line);
    if (m?.[2] === `refs/heads/${branch}`) return m[1];
  }
  throw new Error(`GitHub did not list the ${branch} branch`);
}

/**
 * The commit to run: the newest commit on main whose checks have not failed, or the current one if the walk reaches it
 * first (never go back), or null when every one of the last WALK commits failed. When the API refuses, main's newest
 * commit from branchTip. `failed` holds the shas whose checks were seen failing; it is read and added to. Throws when
 * GitHub cannot be read either way.
 */
export async function latestDeployable(fetchImpl, { current = null, repo = REPO, branch = BRANCH, failed = new Set(), log = () => {} } = {}) {
  // GitHub lists every commit reachable from main, including the commits inside merged pull requests. A PR's own commit
  // can be based on an older main (missing work merged since), so only main's own line is walked: from the
  // newest commit, always to its first parent (the merge commits and direct pushes, each checked by CI on push).
  let listed;
  try { listed = await getJson(fetchImpl, `https://api.github.com/repos/${repo}/commits?sha=${branch}&per_page=${LIST}`); }
  catch (e) {
    log(`the GitHub API is unavailable (${e.message}); reading ${branch} from github.com instead`);
    const tip = await branchTip(fetchImpl, { repo, branch });
    if (tip === current) { log(`already on the newest commit ${tip.slice(0, 7)}`); return tip; }
    if (failed.has(tip)) throw new Error(`the newest commit ${tip.slice(0, 7)} failed its checks earlier`);
    log(`taking ${tip.slice(0, 7)} without reading its checks`);
    return tip;
  }
  const parent = new Map(listed.filter(c => SHA.test(String(c?.sha ?? ''))).map(c => [c.sha, c.parents?.[0]?.sha ?? null]));
  const line = [];
  for (let sha = listed[0]?.sha; sha && parent.has(sha) && line.length < WALK; sha = parent.get(sha)) line.push(sha);
  for (const sha of line) {
    if (sha === current) { log(`already on the newest commit ${sha.slice(0, 7)}`); return sha; }
    let bad;
    try { bad = await hasFailed(fetchImpl, sha, repo); }
    catch (e) { bad = failed.has(sha); log(`could not read the checks of ${sha.slice(0, 7)} (${e.message})`); }
    if (!bad) { failed.delete(sha); return sha; }
    failed.add(sha);
    log(`skipping ${sha.slice(0, 7)}: its checks failed`);
  }
  return null;
}

/**
 * Unpacks a tar archive (as GitHub serves it: pax headers, folders, files, symlinks) under dest. Every path must stay
 * inside dest. Returns the archive's top-level folder names.
 */
export function extractTar(buf, dest) {
  const root = resolve(dest) + sep, tops = new Set();
  const inside = name => { const p = resolve(dest, name); if (!(p + sep).startsWith(root) && p + sep !== root) throw new Error(`refusing a path outside the release: ${name}`); return p; };
  const str = (b, o, n) => { const s = b.subarray(o, o + n); const z = s.indexOf(0); return s.subarray(0, z < 0 ? n : z).toString('utf8'); };
  const oct = (b, o, n) => parseInt(str(b, o, n).trim() || '0', 8);
  const pax = body => { const out = {}; let i = 0; while (i < body.length) { const sp = body.indexOf(0x20, i); const len = parseInt(body.subarray(i, sp).toString(), 10); if (!(len > 0)) break; const rec = body.subarray(sp + 1, i + len - 1).toString('utf8'); const eq = rec.indexOf('='); out[rec.slice(0, eq)] = rec.slice(eq + 1); i += len; } return out; };
  let off = 0, next = {};
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every(x => x === 0)) break;
    const size = oct(h, 124, 12), type = String.fromCharCode(h[156] || 48), body = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'g') continue;
    if (type === 'x') { next = pax(body); continue; }
    if (type === 'L') { next = { ...next, path: str(body, 0, body.length) }; continue; }
    const prefix = str(h, 345, 155), name = next.path ?? (prefix ? `${prefix}/${str(h, 0, 100)}` : str(h, 0, 100));
    const linkname = next.linkpath ?? str(h, 157, 100), mode = oct(h, 100, 8) & 0o777;
    next = {};
    if (!name || name === './') continue;
    tops.add(name.split('/')[0]);
    const p = inside(name);
    if (type === '5') { mkdirSync(p, { recursive: true }); continue; }
    mkdirSync(dirname(p), { recursive: true });
    if (type === '0' || type === '7') { writeFileSync(p, body); if (mode) chmodSync(p, mode); }
    else if (type === '2') {
      if (!linkname || linkname.startsWith('/')) throw new Error(`refusing a link outside the release: ${name}`);
      inside(join(dirname(name), linkname)); symlinkSync(linkname, p);
    }
    // Hard links and device entries are not part of a source tree; anything else is skipped.
  }
  return [...tops];
}

/** Downloads commit sha and moves it into home/ELPIDA-<sha> once fully unpacked. */
export async function install(fetchImpl, home, sha, { repo = REPO, log = () => {} } = {}) {
  const target = join(home, `ELPIDA-${sha}`);
  if (existsSync(join(target, 'package.json'))) return target;
  log(`downloading ${sha.slice(0, 7)}`);
  const res = await fetchImpl(`https://codeload.github.com/${repo}/tar.gz/${sha}`, { headers: { 'user-agent': 'elpida-update' }, signal: AbortSignal.timeout(TARBALL_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for the ${sha.slice(0, 7)} tarball`);
  const tar = gunzipSync(Buffer.from(await res.arrayBuffer()));
  const scratch = join(home, `.elpida-incoming-${sha.slice(0, 12)}`);
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  try {
    const tops = extractTar(tar, scratch);
    const top = tops.find(t => t === `ELPIDA-${sha}`) ?? (tops.length === 1 ? tops[0] : null);
    if (!top || !existsSync(join(scratch, top, 'package.json'))) throw new Error(`the ${sha.slice(0, 7)} tarball is not an Elpida release`);
    writeFileSync(join(scratch, top, MARKER), JSON.stringify({ sha, at: new Date().toISOString() }) + '\n');
    rmSync(target, { recursive: true, force: true });
    renameSync(join(scratch, top), target);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  log(`unpacked ${sha.slice(0, 7)}`);
  return target;
}

const readState = home => { try { const s = JSON.parse(readFileSync(join(home, 'elpida-release.json'), 'utf8')); return SHA.test(s?.sha) ? s : null; } catch { return null; } };
// The commits whose checks were seen failing, kept for a restart during which the API refuses to say so.
const failedFile = home => join(home, 'elpida-failed.json');
const readFailed = home => { try { return new Set(JSON.parse(readFileSync(failedFile(home), 'utf8')).filter(s => SHA.test(s))); } catch { return new Set(); } };
const releases = home => readdirSync(home).map(n => RELEASE_DIR.exec(n)).filter(Boolean)
  .map(m => ({ sha: m[1], dir: join(home, m[0]) })).filter(r => existsSync(join(r.dir, 'package.json')))
  .map(r => ({ ...r, mtime: statSync(r.dir).mtimeMs })).sort((a, b) => b.mtime - a.mtime);

/** What to run when GitHub cannot be read: the last release, else the newest one on disk. */
export function fallback(home) {
  const s = readState(home);
  if (s && existsSync(join(home, `ELPIDA-${s.sha}`, 'package.json'))) return s.sha;
  return releases(home)[0]?.sha ?? null;
}

/** Removes releases this script unpacked, beyond the newest `keep`, never the running one or the previous one. */
export function prune(home, { running, previous, keep = KEEP_RELEASES, log = () => {} } = {}) {
  const ours = releases(home).filter(r => existsSync(join(r.dir, MARKER)));
  for (const r of ours.slice(keep)) {
    if (r.sha === running || r.sha === previous) continue;
    rmSync(r.dir, { recursive: true, force: true });
    log(`removed old release ${r.sha.slice(0, 7)}`);
  }
}

/** Picks, installs and records the release. Returns the sha to run. */
export async function run({ home, fetchImpl = globalThis.fetch, log = () => {}, self = null } = {}) {
  const state = readState(home), current = state?.sha ?? null;
  let pin = null;
  try { pin = readFileSync(join(home, 'elpida-pin.txt'), 'utf8').trim().toLowerCase(); } catch {}
  let sha = null;
  try {
    if (pin === 'hold') { sha = fallback(home); log(`pinned: holding ${sha?.slice(0, 7) ?? 'nothing'}`); }
    else if (pin && SHA.test(pin)) { sha = pin; log(`pinned to ${pin.slice(0, 7)}`); }
    else {
      if (pin) log(`ignoring elpida-pin.txt: it is neither a full commit sha nor "hold"`);
      const failed = readFailed(home), before = JSON.stringify([...failed]);
      try { sha = await latestDeployable(fetchImpl, { current, failed, log }); }
      finally {
        const after = JSON.stringify([...failed].slice(-LIST));
        if (after !== before) try { writeFileSync(failedFile(home), after + '\n'); } catch (e) { log(`could not save the failed commits: ${e.message}`); }
      }
      if (!sha) { sha = fallback(home); log(`every one of the last ${WALK} commits on ${BRANCH} failed its checks; keeping ${sha?.slice(0, 7) ?? 'nothing'}`); }
    }
    if (sha) await install(fetchImpl, home, sha, { log });
  } catch (e) {
    const back = fallback(home);
    log(`update skipped (${e.message}); starting ${back?.slice(0, 7) ?? 'nothing'}`);
    sha = back;
  }
  if (!sha || !existsSync(join(home, `ELPIDA-${sha}`, 'package.json'))) throw new Error('no Elpida release to start');
  if (sha !== current) writeFileSync(join(home, 'elpida-release.json'), JSON.stringify({ sha, previous: current, at: new Date().toISOString() }) + '\n');
  // Keep the copy in the home folder up to date with the release's own version of this script.
  const mine = join(home, `ELPIDA-${sha}`, 'scripts', 'altare-update.mjs');
  if (self && existsSync(mine) && resolve(self) !== resolve(mine)) {
    const digest = p => { try { return createHash('sha256').update(readFileSync(p)).digest('hex'); } catch { return null; } };
    if (digest(mine) !== digest(self)) { const tmp = `${self}.new`; copyFileSync(mine, tmp); renameSync(tmp, self); log('updated elpida-update.mjs'); }
  }
  try { prune(home, { running: sha, previous: sha === current ? state?.previous : current, log }); } catch (e) { log(`could not remove old releases: ${e.message}`); }
  log(`starting ${sha.slice(0, 7)}`);
  return sha;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const self = fileURLToPath(import.meta.url);
  const home = process.env.ELPIDA_HOME || (self.includes(`${sep}scripts${sep}`) ? resolve(dirname(self), '..', '..') : dirname(self));
  const log = m => process.stderr.write(`elpida-update: ${m}\n`);
  try { process.stdout.write(exportLines(home, await run({ home, log, self }))); }
  catch (e) { log(e.message); process.exit(1); }
}
