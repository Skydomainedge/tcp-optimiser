// Read coordination and conservative device-write state; not a full MVVM framework.
const coordinators = new Map();
const tombstoneListeners = new Set();
let paused = false;
const WRITE_STORAGE_KEY = 'tcp_webui_write_state_v1';
const writes = new Map();
let storageHealthy = true;
function storage() { return globalThis.localStorage || globalThis.sessionStorage; }
function loadWrites(recover = false) {
  try {
    const raw = storage()?.getItem(WRITE_STORAGE_KEY);
    const rows = JSON.parse(raw || '{}');
    for (const [name, row] of Object.entries(rows)) {
      if (row?.status === 'pending' || row?.status === 'unknown') {
        if (!writes.has(name)) writes.set(name, recover ? { ...row, status: 'unknown', dispatched: true, recoveredAfterReload: true } : row);
      }
    }
  } catch { storageHealthy = false; }
}
function persistWrites() {
  try {
    if (!storage()) throw new Error('Persistent write journal unavailable');
    const rows = Object.fromEntries(writes);
    const text = JSON.stringify(rows);
    storage().setItem(WRITE_STORAGE_KEY, text);
    if (storage().getItem(WRITE_STORAGE_KEY) !== text) throw new Error('Journal readback failed');
    return true;
  } catch { storageHealthy = false; return false; }
}

export function createReadCoordinator(name, reader, { ttlMs = 1500 } = {}) {
  if (coordinators.has(name)) return coordinators.get(name);
  let inFlight = null;
  let observed = null;
  let observedAt = 0;
  let generation = 0;
  const coordinator = {
    read(force = false) {
      const now = Date.now();
      if (paused && !force) { if (observed !== null) return observed; return Promise.reject(new Error('Read paused without an observation')); }
      if (!force && observed !== null && now - observedAt < ttlMs) return observed;
      if (inFlight) return inFlight;
      const token = ++generation;
      inFlight = Promise.resolve().then(() => reader(force)).then(value => {
        if (token !== generation) throw new Error('Read invalidated before completion');
        observed = value; observedAt = Date.now();
        return value;
      }).finally(() => { if (token === generation) inFlight = null; });
      return inFlight;
    },
    invalidate() { observed = null; observedAt = 0; generation++; inFlight = null; },
    get observed() { return observed; },
    get inFlight() { return inFlight; },
  };
  coordinators.set(name, coordinator);
  return coordinator;
}
export function setReadLifecycle(isPaused) { paused = Boolean(isPaused); for (const listener of tombstoneListeners) listener(paused); }
export function isReadPaused() { return paused; }
export function onReadLifecycle(listener) { tombstoneListeners.add(listener); return () => tombstoneListeners.delete(listener); }
loadWrites(true);
// Import the previous session journal too: upgrading this page must not discard an unknown write.
try {
  const legacy = JSON.parse(globalThis.sessionStorage?.getItem(WRITE_STORAGE_KEY) || '{}');
  for (const [name, row] of Object.entries(legacy)) if (['pending', 'unknown'].includes(row?.status)) writes.set(name, { ...row, status: 'unknown', dispatched: true });
  if (Object.keys(legacy).length && persistWrites()) globalThis.sessionStorage.removeItem(WRITE_STORAGE_KEY);
} catch { storageHealthy = false; }

export function isWriteBlocked() {
  // Read journals from other WebViews before every mutation; never erase a foreign lock.
  loadWrites();
  return !storageHealthy || [...writes.values()].some(row => ['pending', 'unknown'].includes(row.status));
}
export function beginWrite(name, expected = null) {
  if (isWriteBlocked()) return null;
  const token = `${name}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  writes.set(name, { token, status: 'pending', dispatched: false, expected, startedAt: Date.now() });
  if (!persistWrites()) return null;
  return token;
}
export function markWriteDispatched(name, token) {
  const row = writes.get(name);
  if (!row || row.token !== token) return false;
  row.dispatched = true;
  return persistWrites();
}
export function settleWrite(name, token, status) {
  const row = writes.get(name);
  if (!row || row.token !== token) return false;
  // A caller cannot release a dispatched write using a failure result or an unverified 'ok'.
  if (!row.dispatched && status === 'failed') writes.delete(name);
  else row.status = 'unknown';
  return persistWrites();
}
export function writeStatus(name) { return writes.get(name)?.status || 'idle'; }
export function writeRecord(name) { const row = writes.get(name); return row ? JSON.parse(JSON.stringify(row)) : null; }
export async function confirmWrite(name, readAndMatch) {
  const row = writes.get(name);
  if (!row || row.status !== 'unknown' || !row.expected || !storageHealthy) return false;
  const token = row.token;
  try {
    if (!await readAndMatch(row.expected)) return false;
    if (writes.get(name)?.token !== token) return false;
    writes.delete(name);
    return persistWrites();
  } catch { return false; }
}
export async function runVerifiedWrite(name, expected, { validate, dispatch, readAndMatch }) {
  const token = beginWrite(name, expected);
  if (!token) return false;
  try {
    await validate();
    if (!markWriteDispatched(name, token)) throw new Error('Cannot persist dispatch');
    await dispatch();
    // Even a successful callback is not evidence of the saved configuration.
    settleWrite(name, token, 'unknown');
    return await confirmWrite(name, readAndMatch);
  } catch {
    settleWrite(name, token, 'failed');
    return false;
  }
}
export function createDraft(initial) {
  let version = 0;
  let draft = structuredClone(initial);
  let observed = null;
  let dirty = false;
  return {
    edit(patch) { draft = { ...draft, ...patch }; dirty = true; version++; },
    snapshot() { return { version, value: structuredClone(draft) }; },
    observe(value, capturedVersion = version) {
      observed = structuredClone(value);
      if (capturedVersion !== version || dirty) return false;
      draft = structuredClone(value); return true;
    },
    saved(value, capturedVersion) {
      observed = structuredClone(value);
      if (capturedVersion !== version) return false;
      draft = structuredClone(value); dirty = false; return true;
    },
    get dirty() { return dirty; },
    get observed() { return structuredClone(observed); },
  };
}
