---
id: ADR-0001
title: "Fail-Closed DDNS Security And Scoped Client Credentials"
status: accepted
type: security
created: 2026-12-29
updated: 2026-12-29
authors:
  - { name: "zimme", role: human }
approvers:
  - { name: "zimme", role: human }
supersedes: []
superseded-by: ""
---

# ADR-0001: Fail-Closed DDNS Security And Scoped Client Credentials

## Summary

Enforce fail-closed defaults, per-client scoped Basic Auth credentials, explicit
IP parameters, deny-over-allow authorization, conservative multi-record mutation
rules, and strict agent credential isolation across the DDNS runtime and
generator.

## Context

DynDNS endpoints are frequently exposed directly to routers and NAS appliances
whose credentials should never grant full Bunny account control or unrestricted
DNS mutation access across unrelated domains. At the same time, AI-assisted
setup workflows must never inspect, store, or relay user Bunny API keys or DDNS
secrets.

## Decision Drivers

- Keep Bunny API credentials inside Bunny Edge Scripting and away from DDNS
  clients and AI agent contexts.
- Bound the blast radius of a compromised DDNS client secret to specific
  hostnames or zones.
- Prevent accidental overwrites of round-robin or multi-value DNS record sets.
- Support Bunny API keys restricted to selected DNS zones via `DnsZone.Update`.

## Decision

1. **Transport and authentication**: Require HTTPS (`DDNS_ALLOW_INSECURE_HTTP`
   defaults to `false`) and HTTP Basic Auth only (`badauth` on query-string
   credentials).
2. **Named scoped clients**: Require `DDNS_CLIENTS` (unique usernames, 32 to 256
   printable ASCII secret strings without whitespace or commas, per-client
   `allowedHosts` / `allowedZones` or explicit `allowAllHosts: true`). Reject
   legacy `DDNS_SHARED_SECRET`, `DDNS_SHARED_SECRETS`, and `DDNS_USERNAME`
   variables at startup, even when empty.
3. **Cumulative authorization**: Intersect global and client allow lists (and
   intersect `allowedHosts` with `allowedZones` when both are non-empty). Apply
   global and client deny rules first so deny always wins. Require explicit
   opt-in (`DDNS_ALLOW_ALL_HOSTS=true` and client `allowAllHosts=true`) when no
   allow list is set.
4. **Optional zone-ID scoping**: Allow `DDNS_ZONE_IDS` (`1` to `25` distinct
   positive integer IDs) so runtime keys scoped to `DnsZone.Update` on selected
   zones never invoke account-wide `/dnszone` listing and never fall back to
   discovery on lookup failure.
5. **Explicit addresses and conservative writes**: Require explicit `myip`,
   `ip`, or `myip6` query parameters (never infer DNS values from forwarding
   headers), enforce `redirect: "error"` on Bunny API calls, and keep
   `DDNS_MULTI_RECORD_MODE=reject` as the default.
6. **Private-terminal credential boundary**: Keep `@zimme/create-bunny-ddns`
   free of Bunny network calls by default and isolate `deno task provision`
   behind an interactive private-terminal acknowledgement and a non-secret
   `SAFE AI HANDOFF` block.

## Consequences

- **Positive**: Each router or device holds a revocable, least-privilege client
  secret; compromised client credentials cannot touch unrelated zones or
  ambiguous record sets; AI agents can build and validate deployment repos
  without seeing secrets.
- **Negative**: Users migrating from single-secret setups must configure
  `DDNS_CLIENTS` JSON, and clients cannot rely on unauthenticated header
  detection for DNS updates.

## Alternatives Considered

- **Single shared secret (`DDNS_SHARED_SECRET`)**: Rejected because compromise
  or rotation of one device forces rotating every client and prevents per-client
  host/zone scoping.
- **Automatic header-based IP detection on `/nic/update`**: Rejected because
  forwarding headers can be spoofed or vary across edge hops, turning updates
  into unintended record rewrites.

## When To Reconsider

Revisit only if Bunny Edge Scripting adds native per-client mTLS identity
primitives or verified signed client-IP headers documented as non-spoofable,
while preserving fail-closed authorization and private credential isolation.

## References

- [Security Policy](../../SECURITY.md)
- [RFC-0001: DDNS HTTP And Bunny DNS Contract](../rfcs/RFC-0001-ddns-http-and-bunny-dns-contract.md)
- [Runtime package README](../../packages/bunny-ddns/README.md)
