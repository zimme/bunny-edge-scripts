---
id: RFC-0002
title: "Pull-Based GitOps, GHCR OCI Artifacts, And Unified Operator CLI"
status: implemented
created: 2026-12-29
updated: 2026-12-29
authors:
  - { name: "agent", role: agent }
approvers:
  - { name: "zimme", role: human }
implements:
  - ADR-0004
depends-on: []
validation:
  - deno task validate:fast
  - deno task mutations:check
  - deno task publish:dry-run
---

# RFC-0002: Pull-Based GitOps, GHCR OCI Artifacts, And Unified Operator CLI

## Summary

Specify the implementation contracts for `@zimme/bunny-gitops`
(`packages/bunny-gitops/`), the unified `bunny-edge-scripts` operator CLI
(`packages/bunny-edge-scripts/`), pure GHCR OCI v1.1 + GitHub Releases packaging
(`scripts/build_release_artifacts.ts`, `scripts/publish_oci.ts`), and the
declarative consumer IaC template (`examples/iac-repo/`).

## Motivation

Managing multiple Bunny Edge Scripts requires declarative configuration,
content-addressed artifact verification, least-privilege scoped keys, and
leak-free secret delivery without Terraform, OpenTofu, npm, JSR, or broad
credentials in GitHub Actions.

## Technical Design

### Invariants And Representation

1. **GitOps webhook core (`packages/bunny-gitops/src/core.ts`)**:
   - Requests must arrive over HTTPS unless `allowInsecureHttp` is explicitly
     enabled.
   - `x-github-delivery` must be a valid UUID; incoming webhook bodies are
     stream-bounded (`maxWebhookBytes`, default 1 MiB, returning HTTP `413` on
     overflow); `x-hub-signature-256` must pass constant-time WebCrypto
     HMAC-SHA256 verification before recording the delivery ID in the bounded
     TTL `SeenDeliveries` cache.
   - Repository full name must match `GITOPS_REPO` exactly.
   - Tags must match `GITOPS_TAG_PREFIX` (when configured) or SemVer/CalVer
     syntax; deleted tag pushes are ignored.
   - Manifest fetches and annotated tag peels require non-zero 40-hex commit
     SHAs, `redirect: "error"`, explicit timeouts, and bounded response sizes.
     On GitHub `push` events for annotated tags, `payload.after` (the tag object
     SHA) is passed directly to `/contents?ref=<sha>`, which GitHub resolves
     without an extra subrequest.
   - `BunnyApiClient.request()` bounds response bodies (`maxResponseBytes`,
     default 1 MiB), supports per-request `timeoutMs` (1–60 s, default 10 s),
     and throws `BunnyApiError` exposing `.status`, `.method`, and `.path`.
   - `createGitOpsHandler()` accepts `reconcile` returning either `string[]` or
     `{ actions, extra? }`, merging `extra` into the HTTP `200` JSON body
     without allowing core envelope fields (`ok`, `tag`, `commitSha`, `actions`)
     to be overwritten.
   - A standalone, zero-dependency, plain-ESM bundle (`bunny-gitops-core.js`, no
     `@bunny.net/edgescript-sdk` or `node:` imports) is built, export-verified,
     checksummed, attested, and published to GitHub Releases and
     `ghcr.io/<owner>/<repo>-gitops-core` for external non-Deno consumers.
   - `fetchOciArtifact` accepts only `ghcr.io` repositories and `sha256:`
     digests, verifies the raw manifest SHA-256 before trusting layer metadata,
     strips `Authorization` on cross-origin blob redirects (at most one HTTPS
     redirect), enforces blob size bounds, and verifies blob SHA-256 before
     returning bundle code.
2. **IaC manifest (`packages/bunny-gitops/src/manifest.ts`)**:
   - `bunny-edge-scripts.json` enforces `schema_version: 1`, strict key
     allow-lists, unique script names and non-null script IDs, valid
     `ghcr.io/owner/name` references, SemVer versions (`X.Y.Z` or
     `X.Y.Z-prerelease`), and `sha256:<64-hex>` digests.
   - `variables` rejects known secret names and suffixes (`SECRET`, `TOKEN`,
     `PASSWORD`, `API_KEY`, `ACCESS_KEY`) so secrets never enter Git.
3. **Edge Script reconciler (`packages/bunny-gitops/src/reconciler.ts`)**:
   - Requires non-empty `GITOPS_ALLOWED_SCRIPT_IDS` and positive
     `GITOPS_SELF_SCRIPT_ID`.
   - Rejects configurations where `selfScriptId` appears in `allowedScriptIds`
     or in the manifest (`self-modification` guard).
   - Rejects manifest scripts whose `script_id` is `null` or outside
     `allowedScriptIds`.
   - Runs a two-phase read → plan → write-preflight → execute loop comparing
     `EdgeScriptVariables ?? ScriptVariables` and the managed
     `GITOPS_ARTIFACT_DIGEST` variable so unchanged scripts cost only 1
     subrequest and variable-only diffs skip OCI fetch and `/code`. Preflights
     exact worst-case subrequests (`5` for OCI+code when digest differs, `1` per
     variable upsert/delete, `1` for publish) before executing any OCI fetch or
     Bunny mutation, and never modifies Edge Script secrets.
4. **Operator CLI and secret sinks (`packages/bunny-edge-scripts/src/`)**:
   - Validates Bunny CLI profile names and rejects unknown CLI flags.
   - Redacts `bnyscpd_`, GitHub tokens, and registered secret values from
     errors.
   - `deliverClientSecret` routes generated DDNS client secrets solely through
     fixed non-echoing sinks: local `0600` file (rejecting symlinks via
     `lstat`), validated SSH host and remote path (`ssh -T --`, stdin only,
     stdout discarded), fixed password-manager adapters (`pass`, `op`,
     `keychain`), or private interactive terminal reveal. Never prints secrets
     to stdout or accepts arbitrary shell commands.
   - `--deploy --plan` emits a deterministic `sha256:` `plan_hash`; applying
     changes requires the exact matching `--plan-hash`.

### States And Transitions

- **Webhook delivery lifecycle**: `received` -> `authenticated` ->
  `deduplicated` -> `tag-resolved` -> `manifest-validated` -> `reconciled` ->
  `published`. Invalid HTTPS (`400`), missing/invalid UUID (`400`), invalid HMAC
  (`401`), replay (`409`), repo mismatch (`403`), or ignored events (`200`)
  terminate before any Bunny API request.
- **Consumer manifest lifecycle**: `draft` (`script_id: null` prior to initial
  setup) -> `provisioned` (numeric `script_id` assigned by `--initial-setup`) ->
  `reconciled` (version, digest, and non-secret variables converged via tag
  webhook or hash-locked `--deploy`).
- **Deploy plan lifecycle**: `planned` (read-only diff + `plan_hash`) ->
  `applied` (re-reads live state and refuses drift if hash differs).

### Effects And Failure Recovery

- **GitHub webhook and OCI fetches**: Read-only with timeouts,
  `redirect:
  "error"` (except one stripped HTTPS redirect for GHCR blobs), and
  unconsumed body cancellation.
- **Bunny API mutations**: Code upload (`POST /compute/script/{id}/code`),
  variable upsert (`PUT /compute/script/{id}/variables`), variable deletion
  (`DELETE /compute/script/{id}/variables/{varId}`), and publish
  (`POST /compute/script/{id}/publish`) occur only after manifest validation,
  allow-list and self-script checks, OCI digest verification, and subrequest
  budget preflight. Partial failures report redacted error context and can be
  retried idempotently by re-delivering the webhook or rerunning `--deploy`.
- **Client-secret delivery**: Sinks run directly from the CLI process with
  secret bytes passed in memory or over stdin. Symlink targets and unsafe SSH
  paths fail closed before writing.

### Evidence

| Invariant or control                      | Verification                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------------- |
| HMAC signature verification and replay    | `packages/bunny-gitops/tests/core.test.ts` and `check_mutations.ts`              |
| Repo allow-list and tag/SHA resolution    | `packages/bunny-gitops/tests/core.test.ts` and `check_mutations.ts`              |
| OCI manifest and blob digest verification | `packages/bunny-gitops/tests/core.test.ts` and `check_mutations.ts`              |
| Cross-origin blob `Authorization` strip   | `packages/bunny-gitops/tests/core.test.ts`                                       |
| Secret-name rejection in IaC manifest     | `packages/bunny-gitops/tests/manifest.test.ts`                                   |
| Self-modification and allow-list guards   | `packages/bunny-gitops/tests/reconciler.test.ts` and `check_mutations.ts`        |
| Variable upsert/prune without secret edit | `packages/bunny-gitops/tests/reconciler.test.ts`                                 |
| Secret redaction and SSH/file sinks       | `packages/bunny-edge-scripts/tests/secret_sinks.test.ts`                         |
| Scaffold and `examples/iac-repo/` sync    | `scripts/check_docs.ts` and `packages/bunny-edge-scripts/tests/scaffold.test.ts` |
| OCI dry-run and artifact checksums        | `scripts/build_release_artifacts_test.ts` and `scripts/publish_oci_test.ts`      |

## Acceptance Criteria

- [x] `@zimme/bunny-gitops` implements reusable core, manifest validation, and
      Edge Script reconciler with tests and 8 security mutation witnesses.
- [x] `packages/bunny-edge-scripts/` replaces `packages/create-bunny-ddns/` with
      `--bunny-profile` support, hash-locked `--deploy`, and fixed secret sinks.
- [x] Pure GHCR OCI v1.1 + GitHub Releases build/publish/installer pipeline
      replaces npm, JSR, Node, npm CLI, and `tsc`.
- [x] `examples/iac-repo/` stays synced with `scaffold.ts` and passes
      `scripts/check_workflows.ts` and `scripts/check_docs.ts`.

## Validation

```sh
deno task validate:fast
deno task mutations:check
deno task publish:dry-run
```

## Alternatives Considered

See
[ADR-0004](../decisions/ADR-0004-declarative-iac-gitops-and-ghcr-oci-distribution.md).

## Open Questions

None.

## References

- [ADR-0004](../decisions/ADR-0004-declarative-iac-gitops-and-ghcr-oci-distribution.md)
- [Correctness Contract](../correctness.md)
- [GitOps implementation](../../packages/bunny-gitops/src/core.ts)
- [Operator CLI](../../packages/bunny-edge-scripts/src/main.ts)
