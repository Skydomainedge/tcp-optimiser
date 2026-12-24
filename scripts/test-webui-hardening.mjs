import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const source = name => fs.readFileSync(new URL(`../webroot/js/${name}`, import.meta.url), 'utf8');
const stripImports = text => text.replace(/^import .*;\n/gm, '').replace(/\bexport (?:default )?/g, '');
const pending = () => new Promise(() => {});
const rejected = async () => { throw new Error('probe unavailable'); };
const snapshot = { module_active: true, active_iface: 'wlan0', algorithm: 'bbr', default_qdisc: 'fq', init_windows: [32, 32], hosts: 'none', available_algorithms: ['bbr'], verification: {} };

function homeHarness(overrides = {}) {
  const state = { moduleInformation: {}, runtimeSnapshot: null, homePageParams: { module_status: 'Loading...', active_algorithm: 'Unknown', hosts_status: 'unknown' } };
  const renders = [], queued = [], failures = [];
  const context = vm.createContext({
    router_state: state, updateHomeUI: () => renders.push(structuredClone(state.homePageParams)),
    classifyInterface: () => 'Wi-Fi', deferAfterPaint: task => queued.push(task),
    reportProbeFailure: (...args) => failures.push(args),
    getRuntimeSnapshot: async () => snapshot, getProxyStatus: pending, getQdiscCapabilities: pending,
    getModuleActiveState: rejected, get_active_iface: rejected, get_active_algorithm: rejected,
    getInitcwndInitrwndValue: rejected, getDefaultQdisc: rejected, getHostsStatus: rejected,
    ...overrides,
  });
  vm.runInContext(stripImports(source('home.js').split('function verificationCheckLabel')[0]), context);
  return { context, state, renders, queued, failures };
}

test('snapshot renders and core call returns while auxiliary probes stay pending; concurrent calls share work', async () => {
  const h = homeHarness();
  const first = h.context.updateModuleStatus();
  assert.equal(h.context.updateModuleStatus(), first);
  await first;
  assert.equal(h.state.homePageParams.module_status, 'Enabled');
  assert.equal(h.renders.length, 1);
  assert.equal(h.queued.length, 1);
  let auxiliaryFinished = false;
  h.queued[0]().then(() => { auxiliaryFinished = true; });
  await Promise.resolve();
  assert.equal(auxiliaryFinished, false);
  assert.equal(h.renders[0].active_algorithm, 'bbr');
});

test('first snapshot plus all fallback failures settle Loading to Unknown and render', async () => {
  const h = homeHarness({ getRuntimeSnapshot: rejected });
  await h.context.updateModuleStatus();
  assert.equal(h.state.homePageParams.module_status, 'Unknown');
  assert.equal(h.state.homePageParams.status_read_failed, true);
  assert.equal(h.renders.length, 1);
  assert.equal(h.failures.filter(([op]) => op.startsWith('home-fallback-')).length, 6);
});

test('failed refresh preserves established snapshot and core values without invoking fallback', async () => {
  let fail = false, fallbackCalls = 0;
  const h = homeHarness({ getRuntimeSnapshot: async () => fail ? rejected() : snapshot,
    getModuleActiveState: async () => { fallbackCalls++; return false; } });
  await h.context.updateModuleStatus();
  const previous = structuredClone(h.state.homePageParams);
  fail = true;
  await h.context.updateModuleStatus(true);
  assert.equal(h.state.runtimeSnapshot, snapshot);
  assert.equal(h.state.homePageParams.module_status, previous.module_status);
  assert.equal(h.state.homePageParams.active_algorithm, previous.active_algorithm);
  assert.equal(h.state.homePageParams.default_qdisc, previous.default_qdisc);
  assert.equal(fallbackCalls, 0);
  assert.equal(h.state.homePageParams.status_read_failed, true);
});

test('fallback hosts and independent successful values survive other fallback failures', async () => {
  const h = homeHarness({ getRuntimeSnapshot: rejected, getModuleActiveState: async () => true,
    getHostsStatus: async () => 'adblock', getInitcwndInitrwndValue: async () => [] });
  await h.context.updateModuleStatus();
  assert.equal(h.state.homePageParams.hosts_status, 'adblock');
  assert.equal(h.state.homePageParams.module_status, 'Enabled');
  assert.equal(h.renders[0].hosts_status, 'adblock');
});

for (const page of ['settings', 'adv']) {
  test(`early navigation to ${page} initializes settings after delayed metadata resolves`, async () => {
    let domReady, finishMetadata, signalMetadataStarted, settingsCalls = 0;
    const metadataStarted = new Promise(resolve => { signalMetadataStarted = resolve; });
    const metadata = new Promise(resolve => { finishMetadata = resolve; });
    const nav = ['home', 'settings', 'adv'].map(page => ({ dataset: { page }, classList: { toggle() {} }, setAttribute() {}, removeAttribute() {}, addEventListener(type, fn) { this.click = fn; } }));
    const c = vm.createContext({
      document: { addEventListener(type, fn) { if (type === 'DOMContentLoaded') domReady = fn; }, querySelectorAll(selector) { return selector === '.nav-item' ? nav : []; }, getElementById: () => null, querySelector: () => null },
      window: { addEventListener() {} }, history: { pushState() {}, replaceState() {} },
      I18N: { init: async () => {}, t: key => key }, syncAdvancedNavVisibility() {}, initMotion() {},
      initHome: async () => {}, initLogs() {}, initStatsUI() {}, updateHomeUI() {}, nextPaint: async () => {},
      updateModuleInformation: async () => { signalMetadataStarted(); await metadata; c.state.moduleInformation = {}; },
      updateModuleStatus: async () => {}, initSettings: async () => { settingsCalls++; },
      deferAfterPaint() {}, setTimeout: () => 1, clearTimeout() {}, console,
    });
    vm.runInContext(stripImports(source('router.js').replace('export default router_state;', 'globalThis.state = router_state;')), c);
    const initialized = domReady();
    await metadataStarted;
    nav.find(n => n.dataset.page === page).click({ preventDefault() {} });
    await Promise.resolve();
    assert.equal(settingsCalls, 0);
    finishMetadata();
    await initialized;
    assert.equal(c.state.current_active_page, page);
    assert.equal(settingsCalls, 1);
    nav.find(n => n.dataset.page === page).click({ preventDefault() {} });
    assert.equal(settingsCalls, 1);
  });
}

function commonHarness(exec, spawnReadOnly = exec) {
  const createReadCoordinator = (_name, reader) => ({ read: reader });
  const c = vm.createContext({ exec, execReadOnly: spawnReadOnly, spawnReadOnly, createReadCoordinator, isBridgeAvailable: () => true, ALL_QDISCS: ['fq', 'fq_codel', 'cake', 'pfifo_fast', 'codel', 'fq_pie', 'pfifo', 'pie', 'pfifo_head_drop'], shellQuote: value => `'${String(value).replaceAll("'", "'\"'\"'")}'`, router_state: { moduleInformation: {} }, reportProbeFailure() {}, Date, setTimeout, clearTimeout });
  vm.runInContext(stripImports(source('common.js')), c);
  return c;
}

test('init-window empty output returns no values and command failures propagate', async () => {
  const empty = commonHarness(async () => ({ stdout: '' }));
  assert.equal((await empty.getInitcwndInitrwndValue()).length, 0);
  const values = commonHarness(async () => ({ stdout: '10\n78\n' }));
  assert.deepEqual(Array.from(await values.getInitcwndInitrwndValue()), ['10', '78']);
  await assert.rejects(commonHarness(rejected).getInitcwndInitrwndValue(), /probe unavailable/);
});

test('qdisc shell trusts explicit builtin config and active evidence, never NET_SCHED alone', async () => {
  let command;
  const c = commonHarness(async cmd => { command = cmd; return { stdout: c.ALL_QDISCS.map(q => `${q}:unknown`).join('\n') }; });
  await c.getQdiscCapabilities();
  assert.doesNotMatch(command, /tc qdisc (add|replace|del)/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qdisc-test-'));
  try {
    fs.writeFileSync(path.join(dir, 'config'), 'fixture');
    const script = `cat() { printf 'pfifo\\n'; }\ntc() { printf 'qdisc pfifo_fast 0: dev wlan0 root\\n'; }\nprintf() { /usr/bin/printf "$@"; }\nzcat() { awk 'BEGIN{for(i=0;i<16000;i++)print "CONFIG_OTHER_" i "=y"}'; printf 'CONFIG_NET_SCH_CODEL=y\\nCONFIG_NET_SCHED=y\\nCONFIG_NET_SCH_FQ=y\\nCONFIG_NET_SCH_CAKE=m\\n'; }\n${command.replaceAll('/proc/config.gz', path.join(dir, 'config')).replaceAll('/sys/module/', `${dir}/modules/`)}`;
    const run = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const states = Object.fromEntries(run.stdout.trim().split('\n').map(line => line.split(':')));
    assert.equal(states.fq, 'supported');
    assert.equal(states.codel, 'supported');
    assert.equal(run.stderr, '');
    assert.equal(states.pfifo, 'supported');
    assert.equal(states.pfifo_fast, 'supported');
    assert.equal(states.pfifo_head_drop, 'unknown');
    assert.equal(states.cake, 'unknown');
    assert.equal(states.fq_codel, 'unknown');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function bridgeHarness(handler) {
  const logs = [], timers = new Map();
  let nextTimer = 0;
  const window = { location: { search: '', hostname: 'device', protocol: 'file:' }, _debug: { log: (...args) => logs.push(args) } };
  window.ksu = { exec: (command, options, callback) => handler(window, command, options, callback) };
  const c = vm.createContext({ window, URLSearchParams, console, setTimeout: fn => { timers.set(++nextTimer, fn); return nextTimer; }, clearTimeout: id => timers.delete(id) });
  vm.runInContext(stripImports(source('kernelsu.js')) + '\nglobalThis.diagnostics = commandDiagnostics;', c);
  return { c, window, logs, timers };
}

test('bridge accepts string errno and preserves host ABI, removes callback and timer', async () => {
  const h = bridgeHarness((w, command, options, cb) => { assert.equal(command, '# test\necho ok'); assert.deepEqual(JSON.parse(options), { cwd: '/tmp' }); w[cb]('0', 'ok', ''); });
  assert.equal((await h.c.exec('# test\necho ok', { cwd: '/tmp' })).stdout, 'ok');
  assert.equal(h.timers.size, 0);
  assert.equal(Object.keys(h.window).filter(k => k.startsWith('tcp_exec_')).length, 0);
});

test('bridge diagnostics and rejection redact secret commands, stdout, stderr and thrown messages', async () => {
  const secret = 'secret-token-123 /private/path 192.0.2.1';
  for (const handler of [(w, cmd, opts, cb) => w[cb](1, secret, `permission denied ${secret}`), () => { throw new Error(secret); }]) {
    const h = bridgeHarness(handler);
    const error = await h.c.exec(`# safe-probe\n${secret}`).catch(e => e);
    assert.equal(JSON.stringify([h.logs, h.c.diagnostics, error.message, error.stderr]).includes(secret), false);
    assert.equal(h.c.diagnostics.length, 1);
    assert.equal(h.timers.size, 0);
  }
});

test('bridge timeout rejects, cleans up, and ignores late callbacks', async () => {
  let callback;
  const h = bridgeHarness((w, cmd, opts, cb) => { callback = w[cb]; });
  const result = h.c.exec('# timeout-probe\nread-only').catch(e => e);
  Array.from(h.timers.values())[0]();
  assert.equal((await result).errno, 'ETIMEDOUT');
  callback(0, 'late', '');
  assert.equal(h.c.diagnostics.length, 1);
  assert.equal(h.timers.size, 0);
});

test('runtime command uses isolated shell and shell timeout', async () => {
  let command;
  const c = commonHarness(async cmd => { command = cmd; return { stdout: JSON.stringify(snapshot) }; });
  await c.getRuntimeSnapshot();
  assert.match(command, /timeout 12s sh -c/);
  assert.match(command, /else sh -c/);
  assert.doesNotMatch(command, /exec "\$rust_bin"/);
});

function spawnHarness(handler) {
  const timers = new Map();
  let serial = 0;
  const window = { location: { search: '', hostname: 'device', protocol: 'file:' } };
  window.ksu = { spawn: (command, args, options, name) => handler(window, command, JSON.parse(args), JSON.parse(options), name), exec() { throw new Error('Synchronous fallback forbidden'); } };
  const c = vm.createContext({ window, URLSearchParams, console, setTimeout: fn => { timers.set(++serial, fn); return serial; }, clearTimeout: id => timers.delete(id) });
  vm.runInContext(stripImports(source('kernelsu.js')), c);
  return { c, window, timers };
}

test('spawn reconstructs host readLine frames including blank lines and leaves emit tombstone', async () => {
  let name;
  const h = spawnHarness((w, command, args, options, cb) => {
    name = cb;
    assert.equal(command, 'sh');
    for (const line of ['id=module', '', 'version=3']) w[cb].emit('stdout', line);
    w[cb].emit('stderr', 'warning');
    w[cb].emit('exit', '0');
  });
  const result = await h.c.execReadOnly('cat module.prop');
  assert.equal(result.stdout, 'id=module\n\nversion=3\n');
  assert.equal(result.stderr, 'warning\n');
  assert.equal(h.timers.size, 0);
  assert.equal(typeof h.window[name].emit, 'function');
  assert.doesNotThrow(() => h.window[name].emit('stdout', 'late'));
  assert.doesNotThrow(() => h.window[name].emit('exit', 1));
});

test('spawn timeout ignores real global-name late events without sync fallback', async () => {
  let name;
  const h = spawnHarness((w, command, args, options, cb) => { name = cb; });
  const promise = h.c.execReadOnly('sleep 20', 10).catch(error => error);
  const [id, timer] = [...h.timers][0];
  h.timers.delete(id);
  timer();
  assert.equal((await promise).errno, 'ETIMEDOUT');
  assert.doesNotThrow(() => h.window[name].emit('stdout', 'late'));
  assert.doesNotThrow(() => h.window[name].emit('exit', 0));
});

test('read-only shell quoting survives multiline quotes metacharacters and executes outer timeout', async () => {
  const command = "printf '%s\\n' \"quote' \\\" dollar\\$ semi;\"\nprintf '%s\\n' 'second'";
  let joined;
  const h = spawnHarness((w, executable, args, options, name) => {
    joined = [executable, ...args].join(' ');
    const run = spawnSync('sh', ['-c', joined], { encoding: 'utf8' });
    for (const line of run.stdout.trimEnd().split('\n')) w[name].emit('stdout', line);
    w[name].emit('exit', run.status);
  });
  assert.equal((await h.c.execReadOnly(command)).stdout, "quote' \" dollar$ semi;\nsecond\n");
  assert.match(joined, /timeout 10s/);
});

test('spawn output overflow rejects and late emit is safe', async () => {
  let name;
  const h = spawnHarness((w, cmd, args, opts, cb) => { name = cb; w[cb].emit('stdout', 'x'.repeat(1024 * 1024)); });
  await assert.rejects(h.c.execReadOnly('read'), error => error.errno === 'EOVERFLOW');
  assert.doesNotThrow(() => h.window[name].emit('exit', 0));
  assert.equal(h.timers.size, 0);
});

test('stats shares in-flight work, backs off failure, never launches compatibility probes and pauses hidden', async () => {
  let calls = 0, release, now = 10000;
  const document = { visibilityState: 'visible', addEventListener() {} };
  const c = vm.createContext({ document, window: { addEventListener() {} }, Date: { now: () => now }, console: { warn() {} }, setTimeout, clearTimeout,
    router_state: { homePageParams: {}, current_active_page: 'home' },
    getRuntimeSnapshot: () => { calls++; return new Promise((resolve, reject) => { release = () => reject(new Error('failed')); }); },
  });
  const text = source('stats.js').replace(/^import[\s\S]*?from '\.\/common.js';\n/, '');
  vm.runInContext(stripImports(text), c);
  const a = c.updateStats();
  assert.strictEqual(c.updateStats(), a);
  assert.equal(calls, 1);
  release(); await a;
  await c.updateStats(); assert.equal(calls, 1);
  now += 5001;
  const b = c.updateStats(); assert.equal(calls, 2); release(); await b;
  document.visibilityState = 'hidden'; now += 60000;
  await c.updateStats(); assert.equal(calls, 2);
});

test('router cancels hidden timer, gates entry and resumes without overlapping in-flight tick', async () => {
  let visibility, release, calls = 0, serial = 0;
  const timers = new Map();
  const document = { visibilityState: 'visible', addEventListener(type, fn) { if (type === 'visibilitychange') visibility = fn; } };
  const c = vm.createContext({ document, window: { addEventListener() {} }, console, setReadLifecycle() {},
    setTimeout: fn => { timers.set(++serial, fn); return serial; }, clearTimeout: id => timers.delete(id),
    updateModuleStatus: () => { calls++; return new Promise(resolve => { release = resolve; }); }, updateHomeUI() {},
  });
  vm.runInContext(stripImports(source('router.js')) + '\nglobalThis.start = startRealtimeUpdater; globalThis.tick = runRealtimeUpdate; globalThis.state = router_state;', c);
  c.state.isInitializing = false;
  c.start(); assert.equal(timers.size, 1);
  document.visibilityState = 'hidden'; visibility(); assert.equal(timers.size, 0);
  await c.tick(); assert.equal(calls, 0);
  document.visibilityState = 'visible'; visibility(); assert.equal(timers.size, 1);
  const [id, fn] = [...timers][0]; timers.delete(id); const running = fn(); assert.equal(calls, 1);
  document.visibilityState = 'hidden'; visibility();
  document.visibilityState = 'visible'; visibility(); visibility(); assert.equal(timers.size, 0);
  release(); await running; assert.equal(timers.size, 1);
});

// Baka-SU/BakaSU 4ccbfff, WebViewInterface.kt:104-130
 test('BakaSU nested streams feed real module.prop parser and allow late data', async () => {
  let name;
  const h = spawnHarness((w, cmd, args, opts, cb) => {
    name = cb;
    for (const line of ['id=tcp_optimiser', 'version=3.0.0', 'versionCode=30']) w[cb].stdout.emit('data',line);
    w[cb].stderr.emit('data','warning');
    w[cb].emit('exit',0);
  });
  const code = source('common.js');
  vm.runInContext(code.slice(code.indexOf('async function readModuleProp'),code.indexOf('export async function updateModuleInformation')),h.c);
  const info = await h.c.readModuleProp();
  assert.equal(info.id,'tcp_optimiser'); assert.equal(info.version,'3.0.0');
  h.window[name].stdout.emit('data','late'); h.window[name].stderr.emit('data','late');
});

test('BakaSU nonzero exit followed by error rejects once and redacts stderr', async () => {
  let name;
  const h = spawnHarness((w,c,a,o,n) => { name=n; w[n].stderr.emit('data','private-value'); w[n].emit('exit',7); });
  await assert.rejects(h.c.execReadOnly('false'), e => e.errno===7 && !e.stderr.includes('private-value'));
  h.window[name].emit('error',{exitCode:7}); assert.equal(h.timers.size,0);
});

test('BakaSU standalone error terminates the pending read', async () => {
  const h=spawnHarness((w,c,a,o,n)=>w[n].emit('error',{exitCode:2}));
  await assert.rejects(h.c.execReadOnly('false'), e=>e.errno===2);
});
