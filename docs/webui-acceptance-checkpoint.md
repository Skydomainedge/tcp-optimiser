# Current acceptance checkpoint

Status: source-tested conservative candidate; NOT installed or live-accepted.

This checkpoint supersedes earlier incomplete working-tree notes. See
webui-state-safety.md for the implemented mutation boundary and safety model.
The bridge-blocking-analysis.md remains evidence of the original blocking
call chain, not an assertion that current read probes still use synchronous exec.

Implemented candidate:
- metadata and ordinary read probes use the asynchronous spawn adapter;
- runtime/statistics coordination, hidden lifecycle pause and failure backoff;
- bounded callback tombstones preserving function or .emit shape;
- versioned editable settings draft and independent configuration readback;
- persistent pending/unknown journal and explicit read-only confirmation;
- unsupported multi-stage device writes disabled rather than bypassing protection.

Final local checkpoint: 44 Node tests pass, WebUI validation (280 translations),
release metadata validation, all webroot JS syntax, actionlint and diff checks pass.
No current-candidate Android package was built or installed. No current-candidate
live WebView performance, process-tree cancellation or kernel application outcome
is established. Public prerelease and installation must not be described as done.

Required live matrix:
1. First open, rapid navigation and settings editing during slow observations.
2. Hide/return repeatedly with one refresh chain and no duplicate sampling.
3. Native spawn line framing, output limits and delayed .emit callbacks.
4. Missing spawn reports unavailable, never silently falls back to synchronous exec.
5. Save receipt: exact file readback, not a claim of active kernel application.
6. Post-dispatch timeout retains unknown over reload, no automatic redispatch.
7. Read-only confirmation uses original expected snapshot, not newer dirty draft.
8. Disabled force/repair/advanced/preset/qdisc controls have visible explanations.

No automatic network repair or device policy application is part of validation.
