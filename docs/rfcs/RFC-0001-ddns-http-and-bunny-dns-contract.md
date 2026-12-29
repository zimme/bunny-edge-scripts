---
id: RFC-0001
title: "DDNS HTTP Request, Subrequest Budget, And Bunny DNS Contract"
status: implemented
created: 2026-12-29
updated: 2026-12-29
authors:
  - { name: "agent", role: agent }
approvers:
  - { name: "zimme", role: human }
implements:
  - ADR-0001
depends-on: []
validation:
  - deno task --filter @zimme/bunny-ddns test
  - deno task docs:check
---

# RFC-0001: DDNS HTTP Request, Subrequest Budget, And Bunny DNS Contract

## Summary

Specify the runtime contract of `@zimme/bunny-ddns`
(`packages/bunny-ddns/src/app.js`), covering configuration parsing, HTTP
routing, authentication, hostname/zone authorization, subrequest budgeting,
Bunny DNS record mutation planning, and failure responses.

## Motivation

Bunny Edge Scripting enforces a strict per-request subrequest ceiling (50
outgoing `fetch` calls) and serves untrusted internet traffic over HTTPS. A
clear state and effect contract ensures read-phase budget exhaustion, redirect
responses, multi-record ambiguity, and invalid client configurations fail safely
without leaking credentials or leaving partial record mutations unrecoverable.

## Technical Design

### Invariants And Representation

1. **Configuration invariants (`readConfigFromEnv` /
   `normalizeRuntimeConfig`)**:
   - `BUNNY_API_KEY` (or fallback `BUNNY_ACCESS_KEY`) must be non-empty after
     trimming (`nonEmptyEnv`); blank values do not shadow fallback keys.
   - `DDNS_API_BASE_URL` uses HTTPS unless `DDNS_ALLOW_INSECURE_HTTP=true`,
     forbids embedded credentials/query/fragment, and defaults to
     `https://api.bunny.net` when unset or blank.
   - Legacy authentication keys (`DDNS_SHARED_SECRET`, `DDNS_SHARED_SECRETS`,
     `DDNS_USERNAME`) fail startup whenever defined, even if empty.
   - `DDNS_CLIENTS` must parse as a non-empty JSON array of unique Basic Auth
     usernames, non-empty `sharedSecrets` (`32` to `256` printable ASCII
     characters without whitespace or commas), and either non-empty
     `allowedHosts`/`allowedZones` or explicit `allowAllHosts: true` (never
     both).
   - Global policy requires non-empty `allowedHosts` or `allowedZones`, or
     explicit `allowAllHosts: true`. Exported `isHostnameAllowed` also fails
     closed when allow lists are empty and `allowAllHosts !== true`.
   - `DDNS_ZONE_IDS`, when defined, must contain `1` to `25` distinct positive
     integer zone IDs (blank or invalid strings fail startup).
   - `maxHostnames` is bounded to `1..100` (default `25`); `maxMutations` is
     bounded to `1..40` (default `40`); `multiRecordMode` is `"reject"`
     (default) or `"update-all"`.
2. **Request invariants (`routeRequest`)**:
   - Plain HTTP requests fail immediately with HTTP `400` `badagent\n` unless
     `allowInsecureHttp` is `true`.
   - `/health` and `/healthz` return HTTP `200` `ok\n` without calling Bunny.
   - `/checkip`, `/nic/checkip`, and `/ip` accept only `GET`/`HEAD` (`405`
     otherwise) and return HTTP `200` `<ip>\n` or `badip\n`.
   - `/nic/update` and `/update` accept only `GET` (`405` with `Allow: GET`
     otherwise).
   - Any query parameter key matching `user`, `username`, `password`, `pass`, or
     `token` (case-insensitive) returns HTTP `401` `badauth\n` before Basic Auth
     evaluation.
   - Basic Auth compares usernames and secrets in constant time
     (`constantTimeEqual`).
   - `myip` and `ip` accept IPv4 or IPv6; `myip6` requires IPv6 (`badip` on IPv4
     or conflicting same-family addresses). Duplicate parameter keys or missing
     addresses return `badip`.

### States And Transitions

A `/nic/update` request progresses through strictly ordered stages:

1. **Preflight validation (0 Bunny subrequests)**: transport protocol, method,
   query-credential absence, Basic Auth client selection, hostname parsing
   (`nohost` / `notfqdn` / `numhost`), and IP parsing (`badip`).
2. **Zone discovery or lookup (`SubrequestBudget` max 50)**:
   - When `zoneIds` is omitted: paginated `GET /dnszone` (capped at
     `MAX_ZONE_PAGES = 10`).
   - When `zoneIds` is configured: per-ID `GET /dnszone/{id}` with strict
     `zone.Id === id` verification and zero fallback to `listZones`.
3. **Record read preflight and fetch**:
   - Match each requested hostname to its longest zone domain; collect
     authorized `selectedZones` passing both global and client
     `isHostnameAllowed`.
   - Preflight
     `selectedZones.size * addresses.values.length > budget.remaining`: if true,
     return HTTP `200` `numhost\n` before issuing any `listRecords` subrequest.
   - Fetch paginated records per `(selectedZone, address.type)`. Any
     `SubrequestBudgetExhaustedError` during zone or record reads returns HTTP
     `200` `numhost\n` with zero DNS mutations.
4. **Mutation planning and budget guard (pure)**:
   - Match zone (`nohost`), evaluate global and client policy (`!yours`), check
     existing non-disabled records: unchanged returns `nochg`, missing creates
     if `autoCreate` else `nohost`, multiple matching records return `dnserr`
     when `multiRecordMode === "reject"`.
   - If
     `mutationCount > config.maxMutations || mutationCount > budget.remaining`,
     return HTTP `200` `numhost\n` before performing any write.
5. **Mutation execution**:
   - Execute creates (`PUT /dnszone/{zoneId}/records`) and updates
     (`POST /dnszone/{zoneId}/records/{recordId}`) per hostname, returning one
     result line (`good <ips>`, `nochg <ips>`, error code, or `911` on write
     failure).

### Effects And Failure Recovery

- **Bunny API fetch hardening (`BunnyDnsClient`)**: Every outgoing request sets
  `redirect: "error"` so HTTP redirects never forward `AccessKey`. Unconsumed
  response bodies are cancelled (`await response.body?.cancel()`) on both failed
  responses (`assertBunnyResponse`) and write successes (`updateRecord`,
  `createRecord`).
- **Partial mutation failure and convergence**: Bunny DNS offers no multi-record
  cross-hostname transaction. When one mutation fails mid-request, earlier
  hostnames report their true outcome (`good`/`nochg`) and the failed hostname
  reports `911`. Periodic client retries re-read live Bunny records and converge
  remaining records (`nochg` for already-updated records, `good` for pending
  ones) without storing local state.
- **Drift reconciliation**: Every authorized request reads current Bunny records
  even when the IP is unchanged, repairing external value edits and recreating
  deleted records when `autoCreate` is `true` while refusing to overwrite
  ambiguous duplicate record sets under `multiRecordMode: "reject"`.

### Evidence

| Invariant / Failure Mode                                       | Verification Source                                        |
| -------------------------------------------------------------- | ---------------------------------------------------------- |
| Config validation, blank env fallback, legacy var rejection    | `packages/bunny-ddns/tests/app.test.ts`, `clients.test.ts` |
| Constant-time Basic Auth, query-credential block, rotation     | `packages/bunny-ddns/tests/app.test.ts`, `clients.test.ts` |
| Deny-over-allow, wildcard non-apex, direct `isHostnameAllowed` | `packages/bunny-ddns/tests/app.test.ts`                    |
| `DDNS_ZONE_IDS` strict lookup & zero discovery fallback        | `packages/bunny-ddns/tests/app.test.ts`                    |
| Read-phase preflight & pagination exhaustion -> `numhost`      | `packages/bunny-ddns/tests/app.test.ts`                    |
| `redirect: "error"` & response body cancellation               | `packages/bunny-ddns/tests/app.test.ts`                    |
| `myip6` IPv4 rejection, `ip` alias, routes & HTTP 404/405      | `packages/bunny-ddns/tests/app.test.ts`                    |
| Drift repair, deletion recreation, duplicate record safety     | `packages/bunny-ddns/tests/drift.test.ts`                  |

## Acceptance Criteria

- [x] All configuration, authorization, budget, and HTTP invariants enforced in
      `packages/bunny-ddns/src/app.js`.
- [x] Hand-maintained declarations verified via `scripts/verify_dts.ts`.
- [x] Behavior, client scoping, and drift tests passing under `deno task test`.

## Validation

```sh
deno task --filter @zimme/bunny-ddns test
deno task docs:check
```

## References

- [ADR-0001](../decisions/ADR-0001-ddns-fail-closed-security-and-scoped-credentials.md)
- [Correctness Contract](../correctness.md)
- [Runtime implementation](../../packages/bunny-ddns/src/app.js)
