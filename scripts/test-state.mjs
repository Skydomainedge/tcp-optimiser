import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
const stateSource = fs.readFileSync(new URL('../webroot/js/state.js', import.meta.url), 'utf8').replace(/^export /gm, '');
const safetySource = fs.readFileSync(new URL('../webroot/js/settings-safety.js', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
function storage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}
function harness(journal = storage(), deps = {}) {
  const c = vm.createContext({ Date, Math, structuredClone, Promise, localStorage: journal, ...deps });
  vm.runInContext(stateSource + '\nglobalThis.api = { createReadCoordinator, beginWrite, markWriteDispatched, settleWrite, confirmWrite, runVerifiedWrite, writeStatus, writeRecord, isWriteBlocked, createDraft, setReadLifecycle };', c);
  return c;
}
test('read coordinator single-flight, TTL and lifecycle', async () => {
  const c = harness(); let calls = 0; let resolve;
  const gate = new Promise(r => { resolve = r; });
  const reader = c.api.createReadCoordinator('read', async () => { calls++; await gate; return 7; });
  const a = reader.read(); assert.equal(a, reader.read()); await Promise.resolve(); assert.equal(calls, 1);
  resolve(); assert.equal(await a, 7); c.api.setReadLifecycle(true); assert.equal(await reader.read(), 7);
});
test('global lock blocks settings/advanced/repair/qdisc/preset/force and persists pending across reload', () => {
  const journal = storage(); const c = harness(journal); const token = c.api.beginWrite('settings', { x: 1 });
  assert.ok(token); assert.equal(c.api.writeStatus('settings'), 'pending');
  for (const name of ['advanced', 'repair', 'qdisc', 'preset', 'force']) assert.equal(c.api.beginWrite(name), null);
  const restored = harness(journal);
  assert.equal(restored.api.writeStatus('settings'), 'unknown'); assert.equal(restored.api.beginWrite('repair'), null);
});
test('validation failure releases before dispatch; any dispatched failure stays unknown', async () => {
  const c = harness(); let dispatches = 0;
  const options = { validate() { throw Error('invalid'); }, dispatch() { dispatches++; }, readAndMatch: async () => true };
  assert.equal(await c.api.runVerifiedWrite('settings', { x: 1 }, options), false);
  assert.equal(dispatches, 0); assert.equal(c.api.isWriteBlocked(), false);
  assert.equal(await c.api.runVerifiedWrite('settings', { x: 1 }, { ...options, validate() {}, dispatch() { dispatches++; throw Error('timeout'); } }), false);
  assert.equal(dispatches, 1); assert.equal(c.api.writeStatus('settings'), 'unknown');
  const record = c.api.writeRecord('settings'); c.api.settleWrite('settings', record.token, 'ok');
  assert.equal(c.api.isWriteBlocked(), true);
});
test('callback success requires independent confirmation, mismatch and read errors remain locked', async () => {
  const c = harness(); let dispatched = 0; let reads = 0;
  assert.equal(await c.api.runVerifiedWrite('settings', { x: 2 }, { validate() {}, dispatch() { dispatched++; }, readAndMatch() { reads++; return false; } }), false);
  assert.equal(c.api.writeStatus('settings'), 'unknown');
  assert.equal(await c.api.confirmWrite('settings', async () => { throw Error('read failed'); }), false);
  assert.equal(await c.api.confirmWrite('settings', async expected => expected.x === 2), true);
  assert.equal(c.api.isWriteBlocked(), false); assert.equal(dispatched, 1); assert.equal(reads, 1);
});
test('read-only recovery after reload never dispatches a second write', async () => {
  const journal = storage(); const c = harness(journal); let calls = 0;
  await c.api.runVerifiedWrite('settings', { x: 3 }, { validate() {}, dispatch() { calls++; }, readAndMatch: async () => false });
  const next = harness(journal);
  assert.equal(await next.api.confirmWrite('settings', async expected => expected.x === 3), true);
  assert.equal(calls, 1); assert.equal(harness(journal).api.isWriteBlocked(), false);
});
test('journal failure fails closed without dispatch', async () => {
  let dispatches = 0;
  const c = harness({ getItem() { return null; }, setItem() { throw Error('quota'); } });
  assert.equal(await c.api.runVerifiedWrite('settings', {}, { validate() {}, dispatch() { dispatches++; }, readAndMatch: async () => true }), false);
  assert.equal(dispatches, 0); assert.equal(c.api.isWriteBlocked(), true);
});
test('dirty draft versions reject stale observations and a save cannot clear newer edits', () => {
  const c = harness(); const draft = c.api.createDraft({ wlanAlgo: 'cubic' });
  const loading = draft.snapshot(); draft.edit({ wlanAlgo: 'bbr' });
  assert.equal(draft.observe({ wlanAlgo: 'reno' }, loading.version), false);
  assert.equal(draft.snapshot().value.wlanAlgo, 'bbr');
  const saving = draft.snapshot(); draft.edit({ wlanAlgo: 'vegas' });
  assert.equal(draft.saved(saving.value, saving.version), false); assert.equal(draft.dirty, true);
  assert.equal(draft.snapshot().value.wlanAlgo, 'vegas');
  assert.equal(draft.saved(draft.snapshot().value, draft.snapshot().version), true); assert.equal(draft.dirty, false);
});
test('actual ordinary-save module dispatches once and verifies with independent read-only bridge', async () => {
  const commands = []; const c = harness(storage(), {
    exec: async command => { commands.push(['write', command]); return { stdout: 'not proof' }; },
    execReadOnly: async command => { commands.push(['read', command]); return { stdout: 'wlan_bbr\nrmnet_data_cubic\nkill_connections\nCONFIG_READ_OK\n' }; },
    shellQuote: value => `'${String(value).replaceAll("'", "'\"'\"'")}'`,
  });
  vm.runInContext(safetySource, c);
  const expected = { dir: '/data/adb/modules/tcp_optimiser', wlanAlgo: 'bbr', rmnetAlgo: 'cubic', killConnections: true, initcwndInitrwnd: false };
  assert.equal(await c.saveOrdinaryConfig(expected, ['bbr', 'cubic']), true);
  assert.deepEqual(commands.map(row => row[0]), ['write', 'read']);
  assert.equal(c.configMatches(expected, 'wlan_bbr\nrmnet_data_cubic\nkill_connections\npacing_ca\nCONFIG_READ_OK\n'), false);
  assert.equal(c.configMatches(expected, 'wlan_bbr\nrmnet_data_cubic\nkill_connections\n'), false);
});
test('readback shell enumerates exact markers and flags, catches leftovers and symlinks', () => {
  const c = harness(storage(), { shellQuote: value => `'${value}'` }); vm.runInContext(safetySource, c);
  const expected = { dir: '/data/adb/modules/tcp_optimiser', wlanAlgo: 'bbr', rmnetAlgo: 'cubic', killConnections: true, initcwndInitrwnd: false };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcp-config-'));
  try {
    for (const file of ['wlan_bbr', 'rmnet_data_cubic', 'kill_connections']) fs.writeFileSync(path.join(dir, file), '');
    const command = c.configReadCommand(expected).replaceAll(expected.dir, dir);
    assert.equal(c.configMatches(expected, execFileSync('sh', ['-c', command], { encoding: 'utf8' })), true);
    fs.writeFileSync(path.join(dir, 'wlan_reno'), '');
    assert.equal(c.configMatches(expected, execFileSync('sh', ['-c', command], { encoding: 'utf8' })), false);
    fs.symlinkSync('/missing', path.join(dir, 'initcwnd_initrwnd'));
    assert.throws(() => execFileSync('sh', ['-c', command], { stdio: 'pipe' }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('disabled common write exports cannot dispatch and repair invalidates real coordinator cache', async () => {
  const c = harness(storage(), { WRITE_DISABLED_NOTICE: 'disabled', router_state: { moduleInformation: {} }, shellQuote: value => `'${value}'`, isBridgeAvailable: () => true,
    exec() { throw Error('must not dispatch'); }, execReadOnly: async () => ({ stdout: JSON.stringify({ module_active: true, active_iface: 'wlan0', algorithm: 'bbr', default_qdisc: 'fq', verification: {} }) }) });
  const common = fs.readFileSync(new URL('../webroot/js/common.js', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
  vm.runInContext(common, c);
  await c.getRuntimeSnapshot();
  await assert.rejects(c.repairRuntimePolicy(), /disabled/);
  await assert.rejects(c.setDefaultQdisc('fq'), /disabled/);
  assert.equal(vm.runInContext("runtimeReadCoordinators.get('runtime').observed", c), null);
});
test('actual settings page keeps newer dirty edits while a save resolves and only confirms on request', async () => {
  class Element {
    constructor(id = '') { this.id = id; this.listeners = {}; this.checked = false; this.disabled = false; this.dataset = {}; this.children = []; this.classes = new Set(); this.classList = { toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name), add: name => this.classes.add(name), remove: name => this.classes.delete(name), contains: name => this.classes.has(name) }; }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    setAttribute() {}
    appendChild(child) { this.children.push(child); }
    append(...children) { this.children.push(...children); }
    after(child) { elements.set(child.textContent || 'note', child); }
    querySelectorAll() { return this.children.filter(child => child.dataset.qdisc); }
    querySelector() { return null; }
  }
  const elements = new Map();
  for (const id of ['kill-connections', 'initcwnd-initrwnd', 'apply-btn', 'force-apply-btn', 'debug-toggle', 'qdisc-chips']) elements.set(id, new Element(id));
  const document = { getElementById: id => elements.get(id) || null, querySelectorAll: selector => selector.includes('#qdisc-chips') ? elements.get('qdisc-chips').children : [], createElement: () => new Element() };
  const c = harness(storage(), { document, installPolicyRequest: btn => btn.disabled = false, window: { confirm: () => true }, toast() {}, disableDeviceControl: el => { if (el) el.disabled = true; }, WRITE_DISABLED_NOTICE: 'disabled', SAVE_NOTICE: 'saved', UNKNOWN_NOTICE: 'unknown',
    I18N: { t: key => key }, router_state: { moduleInformation: { moduleDir: '/data/adb/modules/tcp_optimiser' }, settingsPageParams: { wlanAlgo: 'cubic', rmnetAlgo: 'cubic', killConnections: false, initcwndInitrwnd: false }, available_algorithms: ['cubic', 'bbr'] },
    ALL_QDISCS: ['fq', 'fq_codel'], getQdiscDescription: q => q,
    getDefaultQdisc: async () => 'fq', getQdiscCapabilities: async () => [{ name: 'fq', state: 'supported' }, { name: 'fq_codel', state: 'unsupported' }], fetchIsConfigFile: async () => false,
    execReadOnly: async () => ({ stdout: '' }), shellQuote: value => `'${value}'`,
  });
  Object.assign(c, c.api);
  vm.runInContext(safetySource, c);
  const settings = fs.readFileSync(new URL('../webroot/js/settings.js', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
  const preview = fs.readFileSync(new URL('../webroot/js/policy-preview.js', import.meta.url), 'utf8').replace(/^export /gm, '');
  vm.runInContext(preview + '\n' + settings, c);
  let resolve; let confirms = 0; let saves = 0; let savedExpected;
  c.saveOrdinaryConfig = expected => { saves++; savedExpected = expected; return new Promise(r => { resolve = r; }); };
  c.confirmOrdinaryConfig = async () => { confirms++; return true; };
  await c.initSettings();
  assert.equal(elements.get('force-apply-btn').disabled, false);
  assert.equal(typeof elements.get('debug-toggle').listeners.change, 'function');
  const chips = elements.get('qdisc-chips').children;
  assert.equal(chips[0].disabled, false); assert.equal(chips[1].disabled, true);
  chips[0].listeners.click();
  assert.equal(vm.runInContext('settingsDraft.snapshot().value.qdisc', c), 'fq');
  let previewText;
  c.window.confirm = message => { previewText = message; return false; };
  await elements.get('apply-btn').listeners.click();
  assert.match(previewText, /qdisc: null → fq/); assert.equal(saves, 0);
  const preset = { wlanAlgo: 'bbr', cellAlgo: 'cubic', killConnections: false, initcwndInitrwnd: false, qdisc: 'fq_codel' };
  await c.applyPreset(preset);
  assert.equal(vm.runInContext('settingsDraft.snapshot().value.qdisc', c), 'fq');
  await c.applyPreset({ ...preset, qdisc: 'fq' });
  assert.equal(chips[0].classList.contains('selected'), true);
  c.window.confirm = () => true;
  const kill = elements.get('kill-connections'); kill.checked = true; kill.listeners.change();
  const saving = elements.get('apply-btn').listeners.click();
  await Promise.resolve();
  assert.equal(savedExpected.qdisc, 'fq'); assert.equal(saves, 1);
  kill.checked = false; kill.listeners.change(); resolve(true); await saving;
  assert.equal(vm.runInContext('settingsDraft.dirty', c), true);
  assert.equal(vm.runInContext('settingsDraft.snapshot().value.killConnections', c), false);
  assert.equal(confirms, 0);
  const confirmation = [...elements.values()].find(el => el.dataset?.i18n === 'policy_recheck');
  await confirmation.listeners.click(); assert.equal(confirms, 1);
});

test('qdisc shell saves module override only and preserves untouched qdisc and pacing files', () => {
  const c = harness(storage(), { shellQuote: value => `'${value}'` }); vm.runInContext(safetySource, c);
  const base = { dir: '/data/adb/modules/tcp_optimiser', wlanAlgo: 'bbr', rmnetAlgo: 'cubic', killConnections: false, initcwndInitrwnd: false };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcp-qdisc-'));
  const run = command => execFileSync('sh', ['-c', command.replaceAll(base.dir, dir)], { encoding: 'utf8' });
  try {
    fs.writeFileSync(path.join(dir, 'qdisc'), 'fq_codel\n');
    fs.writeFileSync(path.join(dir, 'pacing_ca'), '180\n');
    fs.writeFileSync(path.join(dir, 'pacing_ss'), '250\n');
    const unchanged = c.ordinaryExpected(base.dir, { ...base, qdisc: 'fq_codel' }, { qdisc: 'fq_codel' });
    assert.equal(Object.hasOwn(unchanged, 'qdisc'), false);
    assert.doesNotMatch(c.configWriteCommand(unchanged), /qdisc|pacing|\/proc\/|sysctl|tc /);
    run(c.configWriteCommand(unchanged));
    assert.equal(fs.readFileSync(path.join(dir, 'qdisc'), 'utf8'), 'fq_codel\n');
    const changed = c.ordinaryExpected(base.dir, { ...base, qdisc: 'fq' }, { qdisc: 'fq_codel' });
    assert.equal(changed.qdisc, 'fq');
    run(c.configWriteCommand(changed));
    assert.equal(fs.readFileSync(path.join(dir, 'qdisc'), 'utf8'), 'fq\n');
    assert.equal(c.configMatches(changed, run(c.configReadCommand(changed))), true);
    assert.equal(c.configMatches({ ...changed, qdisc: 'cake' }, run(c.configReadCommand(changed))), false);
    for (const [name, value] of [['pacing_ca', '180\n'], ['pacing_ss', '250\n']]) assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), value);
    fs.unlinkSync(path.join(dir, 'qdisc'));
    fs.symlinkSync('pacing_ca', path.join(dir, 'qdisc'));
    assert.throws(() => run(c.configWriteCommand(changed)));
    assert.equal(fs.readFileSync(path.join(dir, 'pacing_ca'), 'utf8'), '180\n');
    assert.throws(() => run(c.configReadCommand(changed)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('unsupported qdisc never dispatches; uncertain qdisc save recovers via read-only after reload', async () => {
  const journal = storage(); let writes = 0; let reads = 0; let value = 'fq_codel';
  const deps = {
    shellQuote: value => `'${value}'`,
    exec: async () => { writes++; },
    execReadOnly: async () => { reads++; return { stdout: `wlan_bbr\nrmnet_data_cubic\nqdisc=${value}\nCONFIG_READ_OK\n` }; },
  };
  const c = harness(journal, deps); vm.runInContext(safetySource, c);
  const expected = { dir: '/data/adb/modules/tcp_optimiser', wlanAlgo: 'bbr', rmnetAlgo: 'cubic', killConnections: false, initcwndInitrwnd: false, qdisc: 'fq' };
  assert.equal(await c.saveOrdinaryConfig(expected, ['bbr', 'cubic'], [{ name: 'fq', state: 'unknown' }]), false);
  assert.equal(writes, 0); assert.equal(c.api.isWriteBlocked(), false);
  assert.equal(await c.saveOrdinaryConfig(expected, ['bbr', 'cubic'], [{ name: 'fq', state: 'supported' }]), false);
  assert.equal(writes, 1); assert.equal(c.api.writeStatus('settings'), 'unknown');
  const next = harness(journal, deps); vm.runInContext(safetySource, next); value = 'fq';
  assert.equal(await next.confirmOrdinaryConfig(), true);
  assert.equal(writes, 1); assert.equal(reads, 2); assert.equal(next.api.isWriteBlocked(), false);
});
