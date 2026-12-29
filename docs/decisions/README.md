# Architecture Decisions (ADRs)

Durable architectural and process decisions are recorded here in MADR format.
Accepted ADRs preserve the rationale and constraints behind shipped design
choices; supersede an accepted ADR with a new record rather than reversing its
decision in place.

## Index

| ID                                                                           | Title                                                                      | Status       |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------ |
| [ADR-0001](ADR-0001-ddns-fail-closed-security-and-scoped-credentials.md)     | Fail-Closed DDNS Security And Scoped Client Credentials                    | `accepted`   |
| [ADR-0002](ADR-0002-deno-first-monorepo-comver-and-compose-devcontainer.md)  | Deno-First Monorepo, Lockstep ComVer, And Compose Dev Container            | `superseded` |
| [ADR-0003](ADR-0003-exclude-stateful-reverse-tunnels-from-edge-scripting.md) | Exclude Stateful Reverse Tunnels From Bunny Edge Scripting                 | `accepted`   |
| [ADR-0004](ADR-0004-declarative-iac-gitops-and-ghcr-oci-distribution.md)     | Declarative Multi-Script IaC, Pull-Based GitOps, And GHCR OCI Distribution | `accepted`   |

`scripts/check_docs.ts` validates ADR filenames, frontmatter, references, and
this index table.
