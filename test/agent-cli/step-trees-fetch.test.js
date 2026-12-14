// step-trees.sh fetches a step's repositories several at once before working through them in turn: one fetch after
// another, a project of a few dozen repositories spent most of a step's start or end (about 40 seconds) on them. Run
// as workstation-variation.bash wsv_trees runs it (git-hooks.sh, then it, on bash's stdin), against bare local
// repositories standing in for GitLab, with a git on PATH whose fetches are slow and logged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HERE = new URL('../../src/agent-cli/workstation/on-workstation/', import.meta.url).pathname;
const SCRIPT = readFileSync(join(HERE, 'git-hooks.sh'), 'utf8') + readFileSync(join(HERE, 'step-trees.sh'), 'utf8');
const REAL_GIT = execFileSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const git = (cwd, ...args) => execFileSync(REAL_GIT, [...ID, ...args], { cwd, encoding: 'utf8' }).trim();

// n repositories r1…rn, each a bare origin with one commit on master and its clone under <root>/repos/; a git wrapper
// that logs each fetch's begin and end (ms since the epoch, the repository) and sleeps `ms` in it, failing the first
// fetch of each repository named in `failFirst`.
function fixture(n, { ms = 400, failFirst = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'step-trees-'));
  const root = join(dir, 'machine'), bin = join(dir, 'bin'), log = join(dir, 'fetches.log');
  mkdirSync(join(root, 'repos'), { recursive: true }); mkdirSync(bin);
  const specs = [];
  for (let i = 1; i <= n; i++) {
    const name = `r${i}`, work = join(dir, `${name}-work`), bare = join(dir, `${name}.git`);
    mkdirSync(work);
    git(work, 'init', '-q', '-b', 'master');
    writeFileSync(join(work, 'README.md'), `${name}\n`);
    git(work, 'add', '.'); git(work, 'commit', '-q', '-m', 'one');
    git(dir, 'clone', '-q', '--bare', work, bare);
    git(dir, 'clone', '-q', bare, join(root, 'repos', name));
    git(work, 'commit', '-q', '--allow-empty', '-m', 'two'); git(work, 'push', '-q', bare, 'master');   // GitLab moved on
    specs.push(`${name}:::${bare}`);
  }
  writeFileSync(join(bin, 'git'), `#!/bin/bash
if [ "$1" = fetch ]; then
  r="$(basename "$PWD")"
  echo "begin $(node -e 'console.log(Date.now())') $r" >> "${log}"
  sleep ${ms / 1000}
  if [[ " ${failFirst.join(' ')} " == *" $r "* ]] && ! grep -q "^failed $r$" "${log}"; then echo "failed $r" >> "${log}"; echo "fatal: unable to access GitLab" >&2; exit 128; fi
  "${REAL_GIT}" "$@"; rc=$?
  echo "end $(node -e 'console.log(Date.now())') $r" >> "${log}"
  exit $rc
fi
exec "${REAL_GIT}" "$@"
`, { mode: 0o755 });
  const run = (...args) => spawnSync('bash', ['-s', '--', ...args, ...specs], {
    input: SCRIPT, encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HARNESS_VM_ROOT: root, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' },
  });
  const fetches = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []).map(l => l.split(' '));
  return { root, run, fetches, repo: name => join(root, 'repos', name), origin: name => join(dir, `${name}.git`) };
}

const overlapping = fetches => {
  let now = 0, most = 0;
  for (const [what] of fetches.filter(([w]) => w === 'begin' || w === 'end').sort((a, b) => Number(a[1]) - Number(b[1]) || (a[0] === 'end' ? -1 : 1))) {
    now += what === 'begin' ? 1 : -1; most = Math.max(most, now);
  }
  return most;
};

test('a step\'s start fetches its repositories several at once, each once, then works through them as before', () => {
  const s = fixture(6);
  const out = s.run('start', 'ABC-1');
  assert.equal(out.status, 0, out.stderr + out.stdout);
  const f = s.fetches();
  assert.deepEqual(f.filter(([w]) => w === 'begin').map(([, , r]) => r).sort(), ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'], 'each fetched once');
  assert.ok(overlapping(f) >= 3, `fetches overlap:\n${f.map(x => x.join(' ')).join('\n')}`);
  for (let i = 1; i <= 6; i++) {
    const r = `r${i}`;
    assert.equal(git(s.repo(r), 'rev-parse', 'HEAD'), git(s.origin(r), 'rev-parse', 'master'), `${r} at GitLab's latest`);
    assert.match(out.stdout, new RegExp(`^${r}: on master at `, 'm'));
  }
  assert.doesNotMatch(out.stdout, /could not fetch/);
});

test('STEP_TREES_FETCH_JOBS=1 fetches one at a time; a step\'s end fetches up front too', () => {
  const s = fixture(3, { ms: 200 });
  process.env.STEP_TREES_FETCH_JOBS = '1';
  try {
    const out = s.run('end', 'ABC-1', 'incomplete', 'a message');
    assert.equal(out.status, 0, out.stderr + out.stdout);
  } finally { delete process.env.STEP_TREES_FETCH_JOBS; }
  assert.equal(overlapping(s.fetches()), 1);
  assert.equal(s.fetches().filter(([w]) => w === 'begin').length, 3);
});

test('a repository whose fetch up front failed is fetched again in its turn, as before', () => {
  const s = fixture(3, { ms: 50, failFirst: ['r2'] });
  const out = s.run('start', 'ABC-1');
  assert.equal(out.status, 0, out.stderr + out.stdout);
  assert.deepEqual(s.fetches().filter(([w]) => w === 'begin').map(([, , r]) => r).sort(), ['r1', 'r2', 'r2', 'r3']);
  assert.equal(git(s.repo('r2'), 'rev-parse', 'HEAD'), git(s.origin('r2'), 'rev-parse', 'master'));
  assert.doesNotMatch(out.stdout, /could not fetch/);
});
