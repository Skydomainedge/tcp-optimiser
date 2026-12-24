# WebUI state safety — conservative release

## Supported mutation surface

Only ordinary settings configuration saving is enabled. This writes the Wi-Fi/cellular algorithm marker files, kill_connections and initcwnd_initrwnd flags, and removes pacing_ca/pacing_ss overrides. It does **not** request force_apply or directly change kernel sysctls. A successful save means configuration files were read back and matched, **not** that the service/kernel has applied them.

Force apply, runtime repair, qdisc changes, preset application, advanced sysctl writes, debug-mode flag writes and baseband backup are explicitly disabled in this release. Their controls carry Chinese/English safety descriptions. The common repair/qdisc exports also refuse mutation, and the advanced/preset handlers contain no device command. Theme/language/navigation and preset JSON import/export remain local UI operations; log export/clear and diagnostic logging are not network configuration writes.

## State and write journal

`state.js` is a small read/write coordination module, not a complete MVVM architecture. `settings.js` uses an actual versioned draft model: checkbox/chip edits increment the draft version; an observation cannot replace a dirty or newer draft, and completion of an older save cannot clear newer edits.

All supported configuration writes use the same global pending/unknown gate. The journal uses localStorage (sessionStorage fallback for compatible hosts) and is read back before dispatch. Storage errors fail closed without dispatch. The prior session-only v1 journal is imported rather than silently discarded.

1. Capture a settings snapshot and persist pending with expected values.
2. Validate directory, types and supported algorithms. Validation failure before dispatch releases the lock.
3. Persist dispatched before calling the mutation bridge.
4. Every failure after dispatch is unknown. Even a successful callback is insufficient evidence.
5. Run a separate `execReadOnly` command. Require exactly one matching wlan and rmnet_data marker, exact flag presence/absence, no pacing overrides, and an explicit completion sentinel. Reject duplicate/extra markers, directories and symlinks.
6. Only a matching independent read clears the journal. Mismatch or read failure retains unknown and disables save.

Pending and unknown survive reload: recovered pending becomes unknown. Reload, navigation, polling and button re-entry do not release a lock or resubmit commands. An explicit bilingual **read-only confirmation** button checks the journal's original expected values and can clear it on an exact match; it never dispatches a write or substitutes the current dirty draft. Older journal records lacking an expected snapshot remain locked, requiring out-of-band investigation; there is no unsafe “forget/retry” UI.

The journal is a WebUI safety mechanism, not an OS-level filesystem transaction or a distributed mutex. External tools can still change files, clearing application storage destroys its persistence, and localStorage cannot provide atomic locking between simultaneously active independent WebViews. This release does not claim protection against those external actors. The UI's enabled configuration writer is single-flight within its normal single-WebView lifecycle.

## Reads and bridge

Read probes use `execReadOnly` / `spawnReadOnly`, not a synchronous exec fallback. The verified host ABI is spawn(command, argsJson, optionsJson, callbackName), with readLine-style stdout reconstruction. Unsupported/failed read transport reports unavailable rather than silently using synchronous exec. Writes retain the established exec ABI; disabling the multi-stage high-risk write surfaces avoids claiming unverified asynchronous mutation support.

Read coordinators provide per-key single-flight and TTL caching. Invalidating a coordinator advances its generation, so late completions cannot repopulate its observation. Runtime snapshot invalidation clears both legacy maps and actual runtime coordinators; even the disabled repair entry invalidates these caches before refusing mutation. Hidden-page lifecycle pauses realtime probes, and callback tombstones ignore late completion frames.

## Local acceptance

Run from the repository root:

```sh
node --test scripts/test-*.mjs
node scripts/validate-webui.mjs
node scripts/validate-release.mjs
find webroot/js -name '*.js' -print0 | xargs -0 -n1 node --check
/root/.local/bin/actionlint
bash -n customize.sh post-fs-data.sh service.sh uninstall.sh scripts/package-module.sh scripts/validate-package.sh
shellcheck customize.sh post-fs-data.sh service.sh uninstall.sh scripts/package-module.sh scripts/validate-package.sh
git diff --check
```

Dynamic tests execute production coordination/save functions and actual settings-page event handlers with substituted host/DOM dependencies. Coverage includes pending persistence, cross-operation locks, pre-dispatch validation, post-dispatch unknown, independent confirmation, failed/mismatching readback, recovery without redispatch, storage failure, exact shell enumeration, repair-cache invalidation and newer dirty edits surviving a save. Tests do not execute device commands. No install, commit, push, archive publication or hardware/kernel-application claim is part of this acceptance.
