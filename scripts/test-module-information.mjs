import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

// Evaluate the actual production functions, with only browser/host dependencies
// substituted. No device commands are executed by this regression suite.
const source = fs.readFileSync(new URL('../webroot/js/common.js', import.meta.url), 'utf8');
const start = source.indexOf('async function readModuleProp()');
const end = source.indexOf('export async function getModuleActiveState()');
assert.ok(start >= 0 && end > start);
const functions = source.slice(start, end).replaceAll('export async function', 'async function');

async function run(raw, { throws = false, shellFails = false, bridge = true } = {}) {
	let reads = 0;
	const toasts = [];
	const context = {
		isBridgeAvailable: () => bridge,
		moduleInfo: () => { throw new Error('Synchronous metadata must never be called'); },
		execReadOnly: async command => {
			assert.equal(command, 'cat /data/adb/modules/tcp_optimiser/module.prop');
			reads++;
			if (shellFails) throw new Error('permission denied');
			return { stdout: 'id=tcp_optimiser\nversion=3.0.0\nversionCode=30\ndescription=test\n' };
		},
		router_state: { moduleInformation: null },
		console: { warn() {}, error() {} },
		toast: message => toasts.push(message),
		I18N: { t: key => key },
		document: { getElementById: () => null },
	};
	vm.createContext(context);
	await vm.runInContext(`${functions}\nupdateModuleInformation()`, context);
	return { info: context.router_state.moduleInformation, reads, toasts };
}

for (const [name, value, options] of [
	['missing metadata API', undefined, { throws: true }],
	['malformed JSON', '{oops'],
	['null metadata', null],
	['empty object', {}],
	['empty string', ''],
	['array payload', ['bad']],
	['primitive payload', '42'],
]) {
	test(`falls back for ${name}`, async () => {
		const result = await run(value, options);
		assert.equal(result.reads, 1);
		assert.equal(result.info.id, 'tcp_optimiser');
		assert.equal(result.info.moduleDir, '/data/adb/modules/tcp_optimiser');
		assert.equal(result.toasts.length, 0);
	});
}
for (const value of [{ version: '3.0.0', versionCode: 30 }, '{"version":"3.0.0","versionCode":30}']) {
	test(`uses async module.prop even with valid ${typeof value} metadata`, async () => {
		const result = await run(value);
		assert.equal(result.reads, 1);
		assert.equal(result.info.version, '3.0.0');
	});
}
test('reports failure when bridge metadata and shell both fail', async () => {
	const result = await run(null, { throws: true, shellFails: true });
	assert.equal(result.reads, 1);
	assert.equal(result.info, null);
	assert.deepEqual(result.toasts, ['toast_fetch_module_fail']);
});
test('does not attempt commands without a host bridge', async () => {
	const result = await run(null, { bridge: false });
	assert.equal(result.reads, 0);
	assert.equal(result.info, null);
});
