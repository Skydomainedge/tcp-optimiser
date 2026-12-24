import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const file = path.resolve('webroot/js/policy-request.js');
const source = fs.readFileSync(file, 'utf8');
assert.match(source, /createReadCoordinator/);
assert.match(source, /isWriteBlocked/);
assert.match(source, /window\.confirm/);
assert.match(source, /execReadOnly/);
assert.doesNotMatch(source, /kill_connections|execWrite|sysctl -w|pkill|killall/);
assert.match(source, /button\.disabled = true/);
assert.match(source, /finally/);
const langs = ['source/string','zh'].map(f=>JSON.parse(fs.readFileSync(`webroot/lang/${f}.json`,'utf8')));
for (const key of ['policy_request_readonly_confirm','policy_request_pending','policy_request_readonly_result','policy_request_no_data','policy_request_readonly_failed']) {
  assert.ok(langs.every(lang=>lang[key]), `translation pair missing: ${key}`);
}
console.log('policy-request static safety and translation contract: PASS');
