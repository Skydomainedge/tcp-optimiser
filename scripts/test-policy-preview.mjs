import test from 'node:test';
import assert from 'node:assert/strict';
import { policyDiff, formatPolicyDiff, canCommitPolicy } from '../webroot/js/policy-preview.js';
test('preview lists only changed ordinary policy fields', () => {
  const rows = policyDiff({ wlanAlgo: 'cubic', keep: true }, { wlanAlgo: 'bbr', keep: true });
  assert.deepEqual(rows, [{ key: 'wlanAlgo', before: 'cubic', after: 'bbr' }]);
  assert.equal(formatPolicyDiff(rows), 'wlanAlgo: cubic → bbr');
});
test('commit requires explicit dirty draft, difference, and no lock', () => {
  assert.equal(canCommitPolicy({blocked:false,dirty:true,diffCount:1}), true);
  assert.equal(canCommitPolicy({blocked:true,dirty:true,diffCount:1}), false);
  assert.equal(canCommitPolicy({blocked:false,dirty:false,diffCount:1}), false);
  assert.equal(canCommitPolicy({blocked:false,dirty:true,diffCount:0}), false);
});
