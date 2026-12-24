import { dispatchConfig as exec, execReadOnly, shellQuote } from './kernelsu.js';
import { runVerifiedWrite, confirmWrite } from './state.js';

export const WRITE_DISABLED_NOTICE = '本版安全模式：此设备写操作已禁用，仅供查看。 / Safety mode: this device-write operation is disabled; read-only in this release.';
export const SAVE_NOTICE = '仅已保存配置并回读确认，不代表内核已应用。 / Configuration saved and read back; this does not confirm kernel application.';
export const UNKNOWN_NOTICE = '结果不确定，写入已锁定；重载不会解锁。仅可只读确认，禁止自动重试。 / Unknown result: writes locked across reload. Read-only confirmation only; no automatic retry.';
export function disableDeviceControl(element) {
  if (!element) return;
  element.disabled = true;
  element.title = WRITE_DISABLED_NOTICE;
  element.setAttribute('aria-description', WRITE_DISABLED_NOTICE);
}
export function ordinaryExpected(dir, draft, observed = {}) {
  const expected = { dir, wlanAlgo: draft.wlanAlgo, rmnetAlgo: draft.rmnetAlgo,
    killConnections: draft.killConnections, initcwndInitrwnd: draft.initcwndInitrwnd };
  // Omit untouched qdisc: an ordinary save must not create or replace an override.
  if (draft.qdisc != null && draft.qdisc !== observed.qdisc) expected.qdisc = draft.qdisc;
  return expected;
}
export async function readConfiguredQdisc(dir) {
  validateExpected({ dir, wlanAlgo: 'cubic', rmnetAlgo: 'cubic', killConnections: false, initcwndInitrwnd: false });
  const file = shellQuote(`${dir}/qdisc`);
  const { stdout } = await execReadOnly(`if [ -e ${file} ] || [ -L ${file} ]; then [ -f ${file} ] && [ ! -L ${file} ] && cat ${file} || exit 1; fi`);
  const value = stdout.trim();
  if (value && !/^[a-z0-9_]+$/.test(value)) throw new Error('Invalid qdisc configuration');
  return value || null;
}
function validateExpected(expected) {
  if (!expected || expected.dir !== '/data/adb/modules/tcp_optimiser'
    || !/^[a-z0-9_]+$/.test(expected.wlanAlgo || '') || !/^[a-z0-9_]+$/.test(expected.rmnetAlgo || '')
    || (Object.hasOwn(expected, 'qdisc') && !/^[a-z0-9_]+$/.test(expected.qdisc || ''))
    || typeof expected.killConnections !== 'boolean' || typeof expected.initcwndInitrwnd !== 'boolean') throw new Error('Invalid settings snapshot');
}
export function configReadCommand(expected) {
  validateExpected(expected);
  const dir = shellQuote(expected.dir);
  return `# settings-config-readback
[ -d ${dir} ] && [ -r ${dir} ] && [ -x ${dir} ] || exit 1
for prefix in wlan rmnet_data; do
 for f in ${dir}/\${prefix}_*; do
  if [ -e "$f" ] || [ -L "$f" ]; then [ -f "$f" ] && [ ! -L "$f" ] || exit 1; printf '%s\\n' "\${f##*/}"; fi
 done
done
for flag in kill_connections initcwnd_initrwnd; do
 if [ -e ${dir}/"$flag" ] || [ -L ${dir}/"$flag" ]; then [ -f ${dir}/"$flag" ] && [ ! -L ${dir}/"$flag" ] || exit 1; printf '%s\\n' "$flag"; fi
done
${Object.hasOwn(expected, 'qdisc') ? `[ -f ${dir}/qdisc ] && [ ! -L ${dir}/qdisc ] || exit 1; printf 'qdisc=%s\\n' "$(cat ${dir}/qdisc)"` : ''}
printf 'CONFIG_READ_OK\\n'`;
}
export function configMatches(expected, output) {
  validateExpected(expected);
  const expectedLines = ['CONFIG_READ_OK', `wlan_${expected.wlanAlgo}`, `rmnet_data_${expected.rmnetAlgo}`];
  if (Object.hasOwn(expected, 'qdisc')) expectedLines.push(`qdisc=${expected.qdisc}`);
  if (expected.killConnections) expectedLines.push('kill_connections');
  if (expected.initcwndInitrwnd) expectedLines.push('initcwnd_initrwnd');
  const actual = output.trim().split('\n').map(line => line.trim()).sort();
  return JSON.stringify(actual) === JSON.stringify(expectedLines.sort());
}
export async function readConfigMatches(expected) {
  const { stdout } = await execReadOnly(configReadCommand(expected));
  return configMatches(expected, stdout);
}
export function configWriteCommand(expected) {
  validateExpected(expected);
  const marker = (prefix, algo) => {
    const selected = shellQuote(`${expected.dir}/${prefix}_${algo}`);
    return `touch ${selected} && for f in ${shellQuote(expected.dir)}/${prefix}_*; do [ "$f" = ${selected} ] || rm -f "$f" || exit 1; done`;
  };
  const flag = (name, on) => `${on ? 'touch' : 'rm -f'} ${shellQuote(`${expected.dir}/${name}`)}`;
  const qdisc = Object.hasOwn(expected, 'qdisc')
    ? `[ ! -L ${shellQuote(`${expected.dir}/qdisc`)} ] && { [ ! -e ${shellQuote(`${expected.dir}/qdisc`)} ] || [ -f ${shellQuote(`${expected.dir}/qdisc`)} ]; } && printf '%s\\n' ${shellQuote(expected.qdisc)} > ${shellQuote(`${expected.dir}/qdisc`)} && ` : '';
  return qdisc + marker('wlan', expected.wlanAlgo) + ` && ${marker('rmnet_data', expected.rmnetAlgo)}`
    + ` && ${flag('kill_connections', expected.killConnections)} && ${flag('initcwnd_initrwnd', expected.initcwndInitrwnd)}`;
}
export async function saveOrdinaryConfig(expected, availableAlgorithms, qdiscCapabilities = []) {
  return runVerifiedWrite('settings', expected, {
    validate() {
      validateExpected(expected);
      if (!availableAlgorithms.includes(expected.wlanAlgo) || !availableAlgorithms.includes(expected.rmnetAlgo)) throw new Error('Unsupported algorithm');
      if (Object.hasOwn(expected, 'qdisc') && !qdiscCapabilities.some(item => item.name === expected.qdisc && item.state === 'supported')) throw new Error('Unsupported qdisc');
    },
    dispatch: () => exec(configWriteCommand(expected)),
    readAndMatch: readConfigMatches,
  });
}
export function confirmOrdinaryConfig() { return confirmWrite('settings', readConfigMatches); }
