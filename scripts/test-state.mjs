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
    fs.symlinkSync('/missing', path.join(dir, 'pacing_ca'));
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
    constructor(id = '') { this.id = id; this.listeners = {}; this.checked = false; this.disabled = false; this.dataset = {}; this.children = []; this.classList = { toggle() {}, add() {}, remove() {}, contains() { return false; } }; }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    setAttribute() {}
    appendChild(child) { this.children.push(child); }
    append(...children) { this.children.push(...children); }
    after(child) { elements.set(child.textContent || 'note', child); }
    querySelectorAll() { return []; }
    querySelector() { return null; }
  }
  const elements = new Map();
  for (const id of ['kill-connections', 'initcwnd-initrwnd', 'apply-btn', 'force-apply-btn', 'debug-toggle']) elements.set(id, new Element(id));
  const document = { getElementById: id => elements.get(id) || null, querySelectorAll: () => [], createElement: () => new Element() };
  const c = harness(storage(), { document, window: {}, toast() {}, disableDeviceControl: el => { if (el) el.disabled = true; }, WRITE_DISABLED_NOTICE: 'disabled', SAVE_NOTICE: 'saved', UNKNOWN_NOTICE: 'unknown',
    I18N: { t: key => key }, router_state: { moduleInformation: { moduleDir: '/data/adb/modules/tcp_optimiser' }, settingsPageParams: { wlanAlgo: 'cubic', rmnetAlgo: 'cubic', killConnections: false, initcwndInitrwnd: false }, available_algorithms: ['cubic', 'bbr'] },
    getDefaultQdisc: async () => 'fq', getQdiscCapabilities: async () => [], fetchIsConfigFile: async () => false,
    ordinaryExpected: (dir, value) => ({ dir, ...value }),
  });
  Object.assign(c, c.api);
  const settings = fs.readFileSync(new URL('../webroot/js/settings.js', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
  vm.runInContext(settings, c);
  let resolve; let confirms = 0;
  c.saveOrdinaryConfig = () => new Promise(r => { resolve = r; });
  c.confirmOrdinaryConfig = async () => { confirms++; return true; };
  await c.initSettings();
  assert.equal(elements.get('force-apply-btn').disabled, true);
  assert.equal(elements.get('debug-toggle').disabled, true);
  const kill = elements.get('kill-connections'); kill.checked = true; kill.listeners.change();
  const saving = elements.get('apply-btn').listeners.click();
  kill.checked = false; kill.listeners.change(); resolve(true); await saving;
  assert.equal(vm.runInContext('settingsDraft.dirty', c), true);
  assert.equal(vm.runInContext('settingsDraft.snapshot().value.killConnections', c), false);
  assert.equal(confirms, 0);
  const confirmation = [...elements.values()].find(el => String(el.textContent).includes('Confirm pending'));
  await confirmation.listeners.click(); assert.equal(confirms, 1);
});
