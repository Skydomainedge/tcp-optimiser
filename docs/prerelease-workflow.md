# Fork prerelease workflow

The existing `CI` workflow supports an opt-in testing release without changing
stable module metadata or the stable update feed.

## Prerequisites

- Enable GitHub Actions in your fork.
- Configure repository secret `MODULE_SIGNING_KEY` with the Ed25519 private key
  corresponding to `keys/module-signing-public.pem`. Upstream secrets are not
  copied into forks. Never commit a private key or disable signature checks.
- If maintaining an independent signing identity, review and update the public
  verification key and all installer verification consumers together before
  publishing. Merely creating a new secret does not establish compatibility.
- The workflow must exist on the repository's default branch to expose the
  manual dispatch entry in GitHub Actions. After review, merge the changes into
  your fork's default branch. Do not push release tags to test this workflow.

## Run

1. Open **Actions → CI → Run workflow**.
2. Select the branch containing the fix to test.
3. Enable `prerelease` and run.

The workflow rejects tag-based prerelease dispatches and checks that the signing
secret exists before expensive build jobs. Package signature validation still
checks that the key actually matches the repository public key.

Validation → three Android ABI builds → signed package validation → checksum
verification → GitHub prerelease. Failed prerequisites block dependent jobs.

Tags use `v<module-version>-pre.<run-number>.<run-attempt>`; archives include the
same prerelease suffix. The release targets the exact dispatched commit and is
created with `--prerelease --latest=false`. Existing releases are never replaced.
Reruns receive a new run-attempt suffix. No automatic update feed or versionCode
is changed; these are manually installed testing builds, not stable upgrades.

Normal manual runs with the option disabled retain artifact-only behavior.
The existing stable tag-push release path remains separate. The tag created by
this workflow uses `GITHUB_TOKEN`, so it must not be relied on to trigger a
second tag-push workflow run.

## Validation scope

Local WebUI regression tests, static metadata checks and diff checks cover the
source changes. Actual Android compilation, signed package validation, GitHub
permissions and real WebUI recovery require a successful workflow/device run.
No prerelease should be described as validated before those stages complete.

## Fork signing identity

This fork uses its own Ed25519 signing identity, not the upstream signing key.
The repository secret `MODULE_SIGNING_KEY` is configured for the matching public
key in `keys/module-signing-public.pem`; `src/integrity.rs` embeds the same raw
32-byte public key. Both verification consumers must remain in sync.

Public-key fingerprint (SHA-256 of DER SubjectPublicKeyInfo):

```
c23ab81be0b9d0200abbd656a3e06901b364b228bed6e04cc93416afe4460395
```

This identifies the fork's package signing key, not an upstream endorsement.
Do not mix a fork-signed manifest with an old upstream-built verifier binary.
All ABI binaries must be rebuilt with this fork's embedded public key.

Local workflow validation tools: actionlint 1.7.12 (release checksum verified),
ShellCheck 0.10.0 and PyYAML 6.0.2. These checks do not replace an actual signed
Android build and install-time verification.
