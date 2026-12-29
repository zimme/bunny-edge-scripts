# Correctness Contract

This repository validates behavior at trust boundaries, isolates pure planning
logic from Bunny API I/O, and requires test and mutation-witness evidence for
security-sensitive controls.

## Boundary Validation And Fail-Closed Defaults

- **GitOps webhook and OCI boundary (`packages/bunny-gitops/src/`)**: Enforce
  HTTPS, valid delivery UUID, bounded incoming webhook payloads (HTTP `413` via
  `PayloadTooLargeError`), bounded Bunny API responses (default 1 MiB,
  per-request `timeoutMs` up to 60 s, typed `BunnyApiError` status),
  constant-time HMAC-SHA256 verification before recording replay state, exact
  repo allow-list, non-zero 40-hex commit SHA manifest fetch (including
  annotated tag SHAs on GitHub `push` events), raw manifest and blob SHA-256
  verification, cross-origin `Authorization` stripping on blob redirects, secret
  variable name rejection, `GITOPS_ALLOWED_SCRIPT_IDS`, and no self-modification
  of `GITOPS_SELF_SCRIPT_ID`.
- **DDNS HTTP boundary (`packages/bunny-ddns/src/app.js`)**: Reject plain HTTP
  unless `DDNS_ALLOW_INSECURE_HTTP=true`, reject query-string credentials before
  auth evaluation, require constant-time Basic Auth against scoped
  `DDNS_CLIENTS`, enforce strict hostname/IP parsing (`myip6` rejects IPv4), and
  evaluate deny rules before allow rules across both global and client policies.
- **Operator CLI and secret delivery boundary
  (`packages/bunny-edge-scripts/src/`)**: Validate Bunny CLI profile names,
  reject unknown options, reject symlinks when writing local files, pass SSH
  secrets only on stdin discarding stdout, reject secret variable names in
  `bunny-edge-scripts.json`, and redact credential-shaped tokens from error
  messages.
- **CI and supply chain boundaries (`scripts/`)**: Validate GitHub workflow
  pinning, permissions, and expression handling (`scripts/check_workflows.ts`),
  scan tracked files for accidental secret patterns
  (`scripts/check_secrets.ts`), check package types with `deno check`, and
  validate documentation links and drift
  ([`scripts/check_docs.ts`](../scripts/check_docs.ts)).

## Functional Core Vs. Bunny HTTP Shell

Keep planning deterministic and side-effect-free before mutating external state:

- In the DDNS runtime, zone matching (`findBestZone`), policy checks
  (`isHostnameAllowed`), and mutation planning (`planHostnameUpdate`,
  `countMutations`) run purely in memory before `executePlan` issues `PUT` or
  `POST` requests.
- Every Bunny API call enforces `redirect: "error"` so `AccessKey` headers are
  never forwarded to redirect targets, and unconsumed response bodies are
  explicitly cancelled.

## Subrequest Budget And Partial-Effect Safety

Bunny Edge Scripting caps each invocation at 50 subrequests
(`SubrequestBudget`):

- Read-phase calls (`listZones`, `getZone`, `listRecords`) preflight
  `selectedZones.size * addresses.values.length > budget.remaining` and catch
  `SubrequestBudgetExhaustedError` to return `numhost\n` with zero DNS writes.
- Write-phase mutations preflight
  `mutationCount > config.maxMutations ||
  mutationCount > budget.remaining`
  before modifying any record.
- In the GitOps reconciler (`reconcileEdgeScripts`), reads run first
  (`manifest.scripts.length > budget.remaining`), pure planning compares
  `GITOPS_ARTIFACT_DIGEST` and `EdgeScriptVariables ?? ScriptVariables` so
  unchanged scripts consume only 1 subrequest and variable-only diffs skip OCI
  fetch and `/code`, and a write-phase preflight checks
  `totalPlannedSubrequests > budget.remaining` before any OCI fetch or Bunny
  mutation.
- Because Bunny DNS provides no multi-record transaction, failed mid-request
  writes report `911` per failed host while preserving prior host status; later
  forced DDNS requests re-read live Bunny records and reconcile drift
  idempotently.

## Mutation Witness Contract

Every critical DDNS and GitOps security guard must have a corresponding mutation
witness verified by `scripts/check_mutations.ts` (and `deno task validate`).
Each witness copies its package into an isolated temporary directory, disables
one security guard at a time, and confirms the targeted unit test fails:

DDNS witnesses (10):

- `https-enforcement`: HTTPS-only enforcement (`isSecureRequest`)
- `query-credentials`: Query-credential rejection (`hasQueryCredentials`)
- `deny-over-allow`: Deny-over-allow policy (`isHostnameAllowed` deny rules)
- `fail-closed-is-hostname-allowed`: Fail-closed direct `isHostnameAllowed`
  check when allow lists are empty
- `constant-time-client-secret`: Constant-time client secret comparison
  (`authorizationPolicy`)
- `write-phase-subrequest-budget`: Write-phase subrequest budget preflight
  (`mutationCount > budget.remaining`)
- `read-phase-subrequest-preflight`: Read-phase subrequest budget preflight
  before fetching zone records
- `read-phase-exhaustion-numhost`: Read-phase pagination exhaustion mapped to
  `numhost` without DNS writes
- `myip6-ipv4-rejection`: `myip6` IPv4 rejection (`parseRequestedAddresses`)
- `bunny-api-redirect-error`: Bunny API `redirect: "error"` enforcement
  (`BunnyDnsClient`)

GitOps witnesses (8):

- `gitops-hmac-signature`: HMAC-SHA256 webhook signature verification
  (`verifyGitHubSignature`)
- `gitops-replay-rejection`: Replay delivery rejection (`SeenDeliveries`)
- `gitops-repo-allowlist`: Exact repository allow-list (`createGitOpsHandler`)
- `gitops-oci-manifest-digest`: OCI manifest SHA-256 verification
  (`fetchOciArtifact`)
- `gitops-oci-blob-digest`: OCI blob SHA-256 verification (`fetchOciArtifact`)
- `gitops-self-modification-guard`: Deployer self-modification guard
  (`reconcileEdgeScripts`)
- `gitops-webhook-body-bound`: Webhook payload byte bound (`createGitOpsHandler`
  -> HTTP `413`)
- `gitops-reconciler-budget-preflight`: Reconciler write-phase subrequest budget
  preflight (`reconcileEdgeScripts`)

When modifying or relocating a security guard, update both its behavioral tests
and its mutation witness so disabled guards never silently pass.
