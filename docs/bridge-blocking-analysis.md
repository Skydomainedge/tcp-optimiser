# Bakasu WebUI synchronous bridge: static findings

## Evidence scope

Inspected installed manager com.resukisu.resukisu v1.0.0 / 35341, APK SHA-256
5c6bcda2f965bdefbdbb80ed4e9ebe0999c8619985beef4aee1c37bc4932a8da.
Decompiled files are evidence rather than original sources; obfuscated class
names and reconstructed control flow may differ from the source project.
No manager binary or device settings were modified for this analysis.

## Call chain

- `aj7.java:59`: three-argument `exec` calls `gi7.b(command)` before posting the
  JavaScript callback. The callback-shaped API is not proof of asynchronous
  execution. `rb3.java` implements `b` by collecting stdout/stderr and waiting
  for `uv5.e()` before returning a result.
- `aj7.java:103`: `moduleInfo` synchronously obtains and parses a module list.
  It is not a constant-time cached metadata accessor by contract.
- `aj7.java:128`: `spawn` obtains a stream task and subscribes to stdout,
  stderr and exit callbacks. In the inspected local backend, `rn.java:262-283`
  dispatches execution using `CompletableFuture.supplyAsync`. Shell/task setup
  still occurs before that dispatch, so zero blocking is not established.
- Remote backend `l15.java` has separate semaphore/RPC handling. Local spawn
  evidence must not be generalized to every remote mode or manager version.

This supports a WebView/JavaScript responsiveness risk, not a claim that the
Android main UI thread must enter ANR. Wrapping a synchronous native bridge
in Promise or setTimeout cannot interrupt the native call already in progress.
A yielding render task improves first-paint opportunity but does not eliminate
later synchronous stalls. JS timeout is result bookkeeping, not process kill.

## Historical blocking amplifiers (before read migration)

The original paths below explain the observed pressure; they are not a description
of the current read adapter. See the implementation status below.

- `router.js` still awaits metadata and the first runtime read. Navigation is
  bound earlier, but native synchronous calls can still suspend JS execution.
- `theme.js` executes a shell loop of 27 overlay lookups. Deferral moves its
  position in startup; it does not make the bridge asynchronous.
- `common.js` runtime, proxy, capability and fallback probes use `exec`.
  Proxy detection can enumerate processes and query package/system services.
- Rust `stats.rs::network_snapshot`, including runtime-only mode, still calls
  proxy/hosts detection, route inspection and policy verification. Thus the
  lightweight UI request is not a minimal scalar-only snapshot.
- Full statistics additionally execute ss/getprop; several Rust command
  `.output()` sites have no individual timeout. The existing outer shell
  timeout depends on target-ROM tooling and process-tree semantics.
- `stats.js` can launch six fallback reads after snapshot failure. Without
  global coordination and backoff, failure increases query pressure.
- Settings initialization and auxiliary actions still contain synchronous
  reads; some legacy setting controls also write directly. A new store cannot
  automatically make these existing paths read-only or transactional.

## Callback lifetime

Device logs contained `ReferenceError: tcp_exec_... is not defined`.
Deleting a global callback at timeout is incompatible with a later host lookup
by callback name. Bounded tombstones reduce this risk during their lifetime,
but cannot guarantee arbitrary late callbacks or callbacks after navigation.
Spawn uses `window[name].emit(...)`; its tombstone must preserve that object
shape, not only replace the value with a function. This remains an acceptance
requirement for the current uncommitted adapter.

## Current implementation status (working tree; NOT READY FOR RELEASE)

All pure reads in common, theme, settings (including initialization), logs,
and home details now use execReadOnly -> spawnReadOnly. Startup reads module.prop
directly and never calls synchronous moduleInfo. Settings discovery no longer
writes available_algos; existing cache files remain a read-only fallback. Explicit
writes/repairs retain exec and their existing write-lock behavior.

execReadOnly quotes the complete outer shell script and conditionally applies a
shell timeout. The inspected rn/vz2 callbacks are readLine frames, not arbitrary
chunks: every stdout/stderr event is rebuilt with a newline, including blank
lines. Each stream is capped at 1 MiB; the JS deadline rejects the result but does
not prove host process termination. Host setup may still block, and remote modes
remain unverified. No silent synchronous fallback is used.

Stats shares one pending sample, exponentially backs off failed unified snapshots
(5 to 60 seconds), and no longer launches six fallback processes. The router
clears pending timers on hide, checks visibility at tick entry and after status
reads, and resumes only one timer chain without overlapping a pending tick.
A pending host read itself is not cancelled by hiding the page.

Dynamic Node coverage exercises actual window[name].emit lookup for line output,
blank lines, completion/timeout late events and overflow, plus real shell quoting
execution, stats single-flight/backoff and router hide/resume interleavings.
The full scripts/test-*.mjs suite (including test-state) is wired into CI. This
is simulation and local shell validation, not a live Bakasu acceptance session.

Required before publication:

1. Ordinary settings need an independent readback before confirmed success;
   shell exit 0 alone is not evidence that the daemon applied the policy.
2. Any post-dispatch partial/unknown failure must stay protected. Validation
   failures before dispatch must release the lock. Unknown state must not be
   cleared merely by reloading. Cross-operation conflicts need one scope.
3. Maintain required coordinator dependency injection and runtime payload checks;
   do not introduce test-only production bypasses.
4. Invalidate coordinator caches after explicitly requested writes/repair;
   hidden scheduler ticks and rapid resume must not create overlapping work.
5. Verify the simulated spawn ABI and timeout/process-tree behavior on the live
   target host, including remote backends. Bounded tombstones do not protect
   arbitrary late callbacks after eviction or page navigation.
6. Draft ownership/version must be used by actual controls; an unused helper
   is not a completed MVVM state model.
7. Dynamic regression tests must cover these boundaries; existing passing
   tests do not substitute for missing scenarios or a real Bakasu session.

No automatic repair, forced policy application, installation or release is
permitted as a consequence of background observations. Observations, editable
drafts, explicit commands and confirmation receipts must remain distinct.
