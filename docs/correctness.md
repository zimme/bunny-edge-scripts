# Correctness Contract

This repository validates behavior at trust boundaries, isolates pure planning
logic from Bunny API I/O, and requires test and mutation-witness evidence for
security-sensitive controls.

## Boundary Validation And Fail-Closed Defaults

- **DDNS HTTP boundary (`packages/bunny-ddns/src/app.js`)**: Reject plain HTTP
  unless `DDNS_ALLOW_INSECURE_HTTP=true`, reject query-string credentials before
  auth evaluation, require constant-time Basic Auth against scoped
  `DDNS_CLIENTS`, enforce strict hostname/IP parsing (`myip6` rejects IPv4), and
  evaluate deny rules before allow rules across both global and client policies.
- **Generator and provisioning boundary (`packages/create-bunny-ddns/src/`)**:
  Validate project names, usernames, SemVer ranges, and DNS patterns before
  creating files, refuse symlinked outputs, isolate
  `provisionFromPrivateTerminal` behind an interactive private-terminal
  acknowledgement, bound Edge Script collision pagination
  (`MAX_EDGE_SCRIPT_PAGES`), and delete partially configured scripts on failure
  without printing secrets.
- **CI and supply chain boundaries (`scripts/`)**: Validate GitHub workflow
  pinning, permissions, and expression handling (`scripts/check_workflows.ts`),
  scan tracked files for accidental secret patterns
  (`scripts/check_secrets.ts`), enforce `.d.ts` declaration parity
  ([`scripts/verify_dts.ts`](../scripts/verify_dts.ts)), and validate
  documentation links and drift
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
- Because Bunny DNS provides no multi-record transaction, failed mid-request
  writes report `911` per failed host while preserving prior host status; later
  forced DDNS requests re-read live Bunny records and reconcile drift
  idempotently.

## Mutation Witness Contract

Every critical DDNS security guard must have a corresponding mutation witness
verified by `scripts/check_mutations.ts` (and `deno task validate`). Each
witness copies `packages/bunny-ddns` into an isolated temporary directory,
disables one security guard at a time, and confirms the targeted unit test
fails:

- HTTPS-only enforcement (`isSecureRequest`)
- Query-credential rejection (`hasQueryCredentials`)
- Deny-over-allow policy (`isHostnameAllowed` deny rules)
- Fail-closed direct `isHostnameAllowed` check when allow lists are empty
- Constant-time client secret comparison (`authorizationPolicy`)
- Write-phase subrequest budget preflight (`mutationCount > budget.remaining`)
- Read-phase subrequest budget preflight and `numhost` error mapping
- `myip6` IPv4 rejection (`parseRequestedAddresses`)
- Bunny API `redirect: "error"` enforcement (`BunnyDnsClient`)

When modifying or relocating a security guard, update both its behavioral tests
and its mutation witness so disabled guards never silently pass.
