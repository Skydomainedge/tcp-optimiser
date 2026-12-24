// Pure helpers for explicit ordinary-policy preview; no device access or side effects.
export function policyDiff(before, after) {
  return Object.keys(after).filter(key => before?.[key] !== after[key])
    .map(key => ({ key, before: before?.[key], after: after[key] }));
}
export function formatPolicyDiff(rows) {
  return rows.map(({key, before, after}) => `${key}: ${String(before)} → ${String(after)}`).join('\n');
}
export function canCommitPolicy({ blocked, dirty, diffCount }) {
  return !blocked && dirty && diffCount > 0;
}
