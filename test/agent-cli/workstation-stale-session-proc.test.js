// ASS-501, without ss or sudo: a GCP workstation has no `ss` and no sudo
// without a password, so workstation:connect's stale-session clear read
// nothing there and ended nothing, and the connect failed on "remote port
// forwarding failed for listen port <p>" after every restart. ws_clear_remote
// now reads /proc instead (ws_clear_proc): the forward ports listening on
// 127.0.0.1 from net/tcp, each socket's process from the user's own processes'
// fd links — and, as an sshd session is not dumpable (its fd folder root's),
// a port held by a socket of the user's whose process it cannot read is freed
// by ending the user's sshd sessions without a terminal, never its own
// session's, oldest first and only until the port is free.
// A fake /proc tree (HARNESS_WS_PROC) stands in for the machine's; the
// processes in it are real ones the test starts, ended for real, and its
// net/tcp keeps only the sockets whose process is still alive.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, renameSync, symlinkSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture, AGENT } from './harness-fixture.js';
import { fakeWorkstation } from '../support/fake-workstation.js';

const run = promisify(execFile);
const WORKSTATION_BASH = join(import.meta.dirname, '..', '..', 'src', 'agent-cli', 'workstation.bash');
const ME = process.getuid();
const cleanups = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const gone = async pid => { for (let i = 0; i < 50 && alive(pid); i++) await new Promise(r => setTimeout(r, 100)); return !alive(pid); };

function sleeper() {
  const p = spawn('sleep', ['600'], { stdio: 'ignore', detached: true });
  p.unref();
  cleanups.push(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } });
  return p.pid;
}

// fakeProc() — a /proc tree: process(pid, { comm, cmdline, uid, start, readable, sockets }) adds one (readable:
// false is a process that is not dumpable, its fd folder unreadable); listen(port, inode, { uid, pid }) a socket
// listening on 127.0.0.1:<port>, in net/tcp while its pid lives (rewritten every 50 ms, as the kernel's would be).
function fakeProc() {
  const root = mkdtempSync(join(tmpdir(), 'proc-'));
  mkdirSync(join(root, 'net'));
  const sockets = [], hex = n => n.toString(16).toUpperCase().padStart(4, '0');
  const write = () => {
    const lines = ['  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode'];
    sockets.filter(s => !s.pid || alive(s.pid)).forEach((s, i) => lines.push(`   ${i}: ${s.addr}:${hex(s.port)} 00000000:0000 ${s.state} 00000000:00000000 00:00000000 00000000  ${s.uid}        0 ${s.inode} 1 0000000000000000 100 0 0 10 0`));
    writeFileSync(join(root, 'net', 'tcp.new'), `${lines.join('\n')}\n`);
    renameSync(join(root, 'net', 'tcp.new'), join(root, 'net', 'tcp'));
  };
  write();
  const timer = setInterval(write, 50);
  const fdDirs = [];
  cleanups.push(() => { clearInterval(timer); for (const d of fdDirs) chmodSync(d, 0o755); rmSync(root, { recursive: true, force: true }); });
  return {
    root,
    process(pid, { comm = 'sshd', cmdline = ['sshd: ada@notty'], uid = ME, start = 1000, readable = false, sockets: held = [] } = {}) {
      const d = join(root, String(pid));
      mkdirSync(join(d, 'fd'), { recursive: true });
      writeFileSync(join(d, 'status'), `Name:\t${comm}\nState:\tS (sleeping)\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`);
      writeFileSync(join(d, 'comm'), `${comm}\n`);
      writeFileSync(join(d, 'cmdline'), cmdline.map(a => `${a}\0`).join(''));
      writeFileSync(join(d, 'stat'), `${pid} (${comm}) S 1 ${Array(17).fill(0).join(' ')} ${start} 0 0\n`);
      held.forEach((inode, i) => symlinkSync(`socket:[${inode}]`, join(d, 'fd', String(i + 3))));
      symlinkSync('/dev/null', join(d, 'fd', '0'));
      if (!readable) { chmodSync(join(d, 'fd'), 0o000); fdDirs.push(join(d, 'fd')); }
    },
    listen(port, inode, { uid = ME, pid = null, addr = '0100007F', state = '0A' } = {}) { sockets.push({ port, inode, uid, pid, addr, state }); write(); },
  };
}

// The machine's own commands: no ss, and a sudo that wants a password.
function machineBin() {
  const bin = mkdtempSync(join(tmpdir(), 'mbin-'));
  writeFileSync(join(bin, 'sudo'), '#!/bin/bash\necho "sudo: a password is required" >&2\nexit 1\n', { mode: 0o755 });
  cleanups.push(() => rmSync(bin, { recursive: true, force: true }));
  return bin;
}

// ws_clear_remote <ports…> run as the short session runs it; prelude is bash run first, in the same shell.
async function clear(proc, ports, prelude = '') {
  const env = { ...process.env, PATH: `${machineBin()}:${process.env.PATH}`, HARNESS_WS_PROC: proc.root, P: proc.root };
  const r = await run('bash', ['-c', `source "${WORKSTATION_BASH}"\n${prelude}\nws_clear_remote "$@"`, '_', ...ports.map(String)], { env });
  const rows = r.stdout.trim().split('\n').filter(Boolean).map(l => l.split('\t'));
  return { notes: rows.filter(x => x[0] === 'note').map(x => x[1]), ended: rows.filter(x => x[0] === 'ended').map(x => x.slice(1)) };
}

test('without ss or sudo: a forward port held by a process it can read is mapped through its fd links; only an sshd of the user\'s is ended, another user\'s socket and a process that is not sshd left alone and noted', async () => {
  const proc = fakeProc();
  const sshd = sleeper(), node = sleeper(), other = sleeper();
  proc.process(sshd, { readable: true, sockets: [101] });
  proc.process(node, { comm: 'node', cmdline: ['node', 'server.js'], readable: true, sockets: [102] });
  proc.process(other, { readable: false, sockets: [104] });
  proc.listen(7787, 101, { pid: sshd });
  proc.listen(8888, 102, { pid: node });
  proc.listen(5101, 103, { uid: 0 });
  proc.listen(9999, 104, { pid: other });                    // not a forward port
  proc.listen(7787, 105, { addr: '00000000', pid: other });  // not on 127.0.0.1
  const r = await clear(proc, [7787, 8888, 5101]);
  assert.equal(r.ended.length, 1, JSON.stringify(r));
  assert.deepEqual(r.ended[0].slice(0, 2), [String(sshd), '7787']);
  assert.match(r.ended[0][2], /^\w{3} \w{3} +\d+ \d\d:\d\d:\d\d \d{4}$/);
  assert.ok(await gone(sshd));
  assert.ok(alive(node) && alive(other));
  assert.ok(r.notes.some(n => /^sudo -n ss failed \(no ss, or no sudo without a password\): read .*net\/tcp/.test(n)), r.notes.join('\n'));
  assert.ok(r.notes.includes(`port 8888 is held by pid ${node} (node), not an sshd: left alone`), r.notes.join('\n'));
  assert.ok(r.notes.includes(`port 5101 is held by uid 0, not this user (${ME}): left alone`), r.notes.join('\n'));
});

test('without ss or sudo: a forward port held by an sshd session it cannot read (not dumpable) is freed by ending the user\'s sshd sessions without a terminal, oldest first, until it is free — never its own session\'s, an interactive one or another user\'s', async () => {
  const proc = fakeProc();
  const innocent = sleeper(), stale = sleeper(), newer = sleeper(), interactive = sleeper(), others = sleeper(), notSshd = sleeper();
  proc.process(innocent, { start: 200 });                    // the oldest without a terminal, holding nothing
  proc.process(stale, { start: 300 });                       // holding both forward ports
  proc.process(newer, { start: 900 });                       // never reached: the ports are free by then
  proc.process(interactive, { cmdline: ['sshd: ada@pts/0'], start: 10 });
  proc.process(others, { uid: 0, start: 20 });
  proc.process(notSshd, { comm: 'bash', cmdline: ['bash'], start: 30 });
  proc.listen(7787, 201, { pid: stale });
  proc.listen(8888, 202, { pid: stale });
  // This session's own sshd (an ancestor: here the shell itself), the oldest of all.
  const prelude = `mkdir -p "$P/$$/fd"; printf 'Uid:\\t%s\\t%s\\n' "$(id -u)" "$(id -u)" > "$P/$$/status"; echo sshd > "$P/$$/comm"
printf 'sshd: ada@notty\\0' > "$P/$$/cmdline"; echo "$$ (sshd) S 1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0" > "$P/$$/stat"; chmod 000 "$P/$$/fd"
trap 'chmod 755 "$P/$$/fd"' EXIT`;
  const r = await clear(proc, [7787, 8888, 5101], prelude);
  assert.deepEqual(r.ended.map(e => e.slice(0, 2)), [[String(innocent), '-'], [String(stale), '7787,8888']], JSON.stringify(r));
  assert.ok(await gone(innocent) && await gone(stale));
  for (const pid of [newer, interactive, others, notSshd]) assert.ok(alive(pid), `${pid} left alone`);
  assert.ok(r.notes.some(n => /^port\(s\) 7787 8888 held by this user's process it cannot read .*oldest first/.test(n)), r.notes.join('\n'));
});

test('without ss or sudo: nothing listening on a forward port ends nothing, and says so', async () => {
  const proc = fakeProc();
  const s = sleeper();
  proc.process(s);
  const r = await clear(proc, [7787]);
  assert.deepEqual(r.ended, []);
  assert.ok(alive(s));
  assert.ok(r.notes.includes('none of the forwarded ports (7787) is listening on 127.0.0.1'), r.notes.join('\n'));
});

test('workstation:connect on a workstation without ss or sudo: the stale sshd session holding a forward port (not dumpable) is ended and the connect retried and made', async () => {
  const f = fixture(), w = fakeWorkstation(f.env), id = 'ada-dev';
  const pj = join(f.dir, 'projects', 'p', 'project.json'), hj = join(f.dir, 'harness.json');
  const p = JSON.parse(readFileSync(pj, 'utf8'));
  p['dev-environments'] = { mode: 'workstation', workstations: [{ id, 'gcp-project': 'example-gcp-project', region: 'us-central1', cluster: 'example-workstations', config: 'example-config' }] };
  p.hindsight = { port: 8888 };
  p.registry = { port: 5101 };
  writeFileSync(pj, JSON.stringify(p));
  const h = JSON.parse(readFileSync(hj, 'utf8'));
  h['forwarder-port'] = 7787;
  writeFileSync(hj, JSON.stringify(h));
  w.workstation(id, 'STATE_RUNNING');
  rmSync(join(w.system(id), 'ss'));
  writeFileSync(join(w.system(id), 'sudo'), '#!/bin/bash\necho "sudo: a password is required" >&2\nexit 1\n', { mode: 0o755 });
  const proc = fakeProc();
  const stale = sleeper(), interactive = sleeper();
  proc.process(stale, { start: 300 });
  proc.process(interactive, { cmdline: ['sshd: ada@pts/0'], start: 10 });
  proc.listen(7787, 301, { pid: stale });
  // The master is refused while the stale session's process lives (fake-ssh-master.js heldPort).
  w.listen(id, [`LISTEN 0      128        127.0.0.1:7787      0.0.0.0:*    users:(("sshd",pid=${stale},fd=10))`]);
  const env = { ...w.env, HARNESS_WS_PROC: proc.root };
  cleanups.push(() => run(AGENT, ['workstation:disconnect', 'p', id], { env }).catch(() => {}));
  const r = await run(AGENT, ['workstation:connect', 'p', id], { env }).then(x => ({ code: 0, out: x.stdout, err: x.stderr }), e => ({ code: e.code, out: e.stdout, err: e.stderr }));
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).connected, true);
  assert.match(r.err, new RegExp(`workstation:connect: p's workstation ${id}: ended a stale SSH session holding its forwarded port 7787: pid ${stale}, started `));
  assert.match(r.err, /clearing a stale SSH session: sudo -n ss failed \(no ss, or no sudo without a password\)/);
  assert.ok(await gone(stale));
  assert.ok(alive(interactive));
});
