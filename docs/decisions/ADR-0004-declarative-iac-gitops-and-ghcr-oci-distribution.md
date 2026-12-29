---
id: ADR-0004
title: "Declarative Multi-Script IaC, Pull-Based GitOps, And GHCR OCI Distribution"
status: accepted
type: architecture
created: 2026-12-29
updated: 2026-12-29
authors:
  - { name: "agent", role: agent }
  - { name: "zimme", role: human }
approvers:
  - { name: "zimme", role: human }
supersedes:
  - ADR-0002
superseded-by: ""
---

# ADR-0004: Declarative Multi-Script IaC, Pull-Based GitOps, And GHCR OCI Distribution

## Summary

Standardize `bunny-edge-scripts` on one distribution plane, one reusable
pull-based GitOps Edge Script package, and one unified operator CLI:

1. Distribute prebuilt Edge Script bundles exclusively as attested GHCR OCI v1.1
   Artifacts (`ghcr.io/zimme/bunny-edge-scripts-<artifact>:<version>` pinned by
   `@sha256:` digest) alongside GitHub Releases bundles, compiled
   `bunny-edge-scripts` CLI binaries, `SHA256SUMS`, and SLSA provenance
   (`actions/attest`). Drop both npm and JSR publication, along with Node, npm,
   `tsc`, and `.d.ts` parity scripts.
2. Provide `@zimme/bunny-gitops` (`packages/bunny-gitops/`), cleanly separating
   a reusable GitHub webhook, replay-guard, commit-SHA, OCI pull, and hardened
   Bunny API core from an Edge Script reconciler.
3. Provide the unified `bunny-edge-scripts` operator CLI
   (`packages/bunny-edge-scripts/`), replacing `@zimme/create-bunny-ddns`, with
   `--bunny-profile` (`bunny api` CLI) support, declarative multi-script
   consumer IaC repositories (`bunny-edge-scripts.json`), and fixed non-echoing
   DDNS client-secret sinks.

This decision supersedes
[ADR-0002](ADR-0002-deno-first-monorepo-comver-and-compose-devcontainer.md)
regarding npm/JSR distribution and per-script deployment repositories while
retaining the Deno-first toolchain, lockstep ComVer (`X.Y.0`), and Docker
Compose-native Dev Container.

## Context

`bunny-edge-scripts` is expanding beyond a single DDNS script. Per-script Deno
deployment repositories with manual dashboard configuration updates do not scale
for Day-1+ operations (adding scripts, updating versions, changing
`DDNS_ZONE_IDS`, or rotating DDNS client credentials).

At the same time:

- Pull-based Bunny Edge Script GitOps reconciliation triggered by signed GitHub
  tag webhooks avoids Bunny API keys in GitHub and avoids Terraform or OpenTofu
  state.
- Bunny Scoped API keys (`bnyscpd_`) support `EdgeScript.Read` and
  `EdgeScript.Update` pinned to individual script IDs.
- Publishing to npm and JSR adds external registry setup, Node, npm, `tsc`, and
  `.d.ts` parity machinery even though Bunny Edge Scripting runs Web-standard
  bundles and the consumer IaC workflow needs only attested bundles and a
  compiled CLI binary.

## Decision Drivers

- Manage multiple Bunny Edge Scripts from one small declarative consumer IaC
  repository without Terraform, OpenTofu, or Bunny credentials in GitHub.
- Keep all runtime, DNS, and webhook secrets write-only inside Bunny Edge Script
  secrets, and deliver user-facing DDNS client secrets only through fixed
  non-echoing sinks.
- Share one audited GitHub webhook, replay-guard, commit-SHA resolution, OCI
  pull, and hardened Bunny API core across Edge Script deployments and external
  non-Deno consumers.
- Use content-addressed SHA-256 digest pinning and SLSA build provenance
  (`actions/attest`) using a consistent GHCR OCI distribution model.
- Operate a single GitHub-hosted distribution plane without npm, JSR, Node, or
  `tsc` overhead.

## Decision

### 1. Pure GHCR OCI v1.1 And GitHub Releases Distribution

- Bundle each Edge Script into a single file (`bunny-ddns.js`,
  `bunny-gitops.js`) with `@bunny.net/edgescript-sdk` kept external.
- Publish bundles as immutable OCI v1.1 artifacts on
  `ghcr.io/zimme/bunny-edge-scripts-ddns:<version>` and
  `ghcr.io/zimme/bunny-edge-scripts-gitops:<version>` using ORAS, pinned by
  `@sha256:` digest in consumer manifests.
- Attach SLSA build provenance via `actions/attest` (`push-to-registry: true`
  for GHCR OCI artifacts, and `subject-path` for GitHub Release bundles,
  compiled `bunny-edge-scripts` CLI binaries, and `SHA256SUMS`).
- Ship `scripts/install.sh` and `scripts/install.ps1` with SHA-256 verification
  and optional `gh attestation verify`.
- Drop both npm and JSR publishing, root/package `package.json`, Node, npm CLI,
  `tsc`, and `.d.ts` parity scripts. Install `oras` in the Dev Container
  alongside `deno`, `gh`, `copilot`, and `shellcheck`.

### 2. Reusable `@zimme/bunny-gitops` Core And Edge Script Reconciler

Create `packages/bunny-gitops/` with zero runtime dependencies:

- **Reusable core (`src/core.ts`)**: `GET /healthz`, `POST /webhook`, HTTPS
  enforcement, `x-github-delivery` UUID validation, bounded isolate-local
  `SeenDeliveries` replay cache recorded only after HMAC-SHA256 verification,
  exact repository allow-list, CalVer/SemVer/prefix tag filtering, 40-hex commit
  SHA resolution (peeling annotated tags), authenticated GitHub file fetch,
  single-layer GHCR OCI v1.1 pull client (verifying manifest and blob SHA-256
  digests and stripping `Authorization` on cross-origin blob redirects within 3
  to 4 subrequests), `SubrequestBudget`, and hardened `BunnyApiClient`
  (`redirect: "error"`, timeouts, response-body cancellation, secret redaction).
- **Manifest validator (`src/manifest.ts`)**: Strict validation of
  `bunny-edge-scripts.json` (`schema_version: 1`), rejecting unknown fields,
  duplicate names or script IDs, invalid OCI references or digests, and any
  secret-like variable name.
- **Edge Script reconciler (`src/reconciler.ts`)**: Fail-closed
  `GITOPS_ALLOWED_SCRIPT_IDS` and mandatory `GITOPS_SELF_SCRIPT_ID` guard
  preventing self-modification or out-of-scope mutations. Preflights subrequest
  budget, pulls and verifies each OCI bundle, uploads code
  (`POST /compute/script/{id}/code`), converges non-secret variables (`PUT` and
  `DELETE /compute/script/{id}/variables`), and publishes
  (`POST /compute/script/{id}/publish`). Never touches Bunny Edge Script
  secrets.

This repository keeps `packages/bunny-gitops/src/core.ts` cleanly decoupled from
Edge Script reconciliation so external deployment scripts can reuse the core
directly.

### 3. Unified `bunny-edge-scripts` Operator CLI And Consumer IaC Repo

Replace `packages/create-bunny-ddns/` with `packages/bunny-edge-scripts/`,
compiled via `deno compile` into standalone binaries:

- **Authorizations and transports**: Support `--bunny-profile` (invoking
  `bunny api` with strict profile validation and error redaction) as well as
  direct HTTPS `BUNNY_API_KEY` transport (`redirect: "error"`).
- **Operator command surface**:
  - `--validate <file> [--json]` (offline, secret-free manifest validation)
  - `--scaffold <dir>` (generates declarative consumer IaC repo)
  - `--initial-setup` (creates missing target scripts and deployer script, mints
    resource-pinned `bnyscpd_` scoped keys, generates random webhook secret,
    uploads write-only secrets, sets plain variables, registers GitHub webhook
    over `gh api --input -` stdin, emits `SAFE AI HANDOFF`)
  - `--deploy <file> (--plan | --plan-hash <sha256:...>)` (read-only live plan
    and hash-locked convergence)
  - `--update-gitops` (updates deployer code only without touching secrets or
    target scripts)
  - `--set-github-token` (rotates private-repo read-only GitHub token)
  - `--provision-ddns-client` (adds or rotates a named client in `DDNS_CLIENTS`
    and delivers the generated secret through a fixed non-echoing sink)
- **Leak-free DDNS client-secret sinks**: Never print client secrets to stdout
  or accept arbitrary shell-command pipe targets. Deliver secrets only via:
  1. Local `0600` file (rejecting symlinks via `lstat`).
  2. Fixed SSH target (`ssh -T -- <host>` writing `0600` file over stdin,
     discarding stdout).
  3. Fixed password-manager adapters (`pass`, `op`, `keychain`, discarding
     stdout).
  4. Private interactive terminal reveal (or operator-controlled dashboard
     entry).
- **Consumer IaC repository (`examples/iac-repo/`)**: Declarative
  `bunny-edge-scripts.json`, PR validation workflow
  (`.github/workflows/check.yml`, SHA-pinned, `persist-credentials: false`, zero
  secrets), `AGENTS.md`, `README.md`, `.gitignore`, and `LICENSE`. Day-1+
  updates deploy via CalVer or SemVer Git tags.

## Consequences

### Positive

- One declarative consumer IaC repo manages multiple Edge Scripts, covering both
  digest-pinned code upgrades and non-secret variable convergence.
- Zero Bunny API keys, deploy keys, or webhook secrets reside in GitHub.
- One distribution plane (GHCR OCI v1.1 + GitHub Releases) with SLSA provenance
  and SHA-256 checksum verification.
- Simpler pure-Deno Dev Container and CI without Node, npm, `tsc`, or external
  registry trusted-publisher configuration.
- DDNS client secrets can be delivered directly into homelab clients without
  crossing AI agent transcripts or tool output.

### Negative

- Adds one minimal deployer Edge Script per consumer account to bootstrap once
  and keep isolated from target scripts.
- Consumers cannot run `deno bundle` inside the reconciler; managed scripts must
  publish prebuilt digest-pinned bundles.
- Adding library imports via JSR or npm is deferred until real consumer demand
  emerges.

## Alternatives Considered

- **Retain JSR alongside GHCR OCI**: Convenient for custom multi-route Deno
  composition, but introduces a second distribution plane and registry setup
  before any external library consumer requires it. Reversible as a future minor
  addition.
- **Retain npm**: Adds heavy Node, npm, and `tsc` maintenance with little value
  when Bunny Edge Scripting and the CLI are Deno-based.
- **Per-script Deno repos with Bunny Git integration**: Creates repository
  sprawl and manual Day-1+ dashboard edits once multiple scripts exist.
- **Terraform or OpenTofu**: Adds remote state bucket management and broad API
  key handling compared to a lightweight pull-based webhook reconciler.

## When To Reconsider

Revisit this decision if:

- Bunny adds native declarative GitOps for Edge Script code, variables,
  hostnames, and secrets without needing a separate deployer script.
- External consumers request `jsr:` or `npm:` library imports for embedding
  handlers inside custom Edge Scripts.

## References

- [Architecture Decisions](README.md)
- [ADR-0001](ADR-0001-ddns-fail-closed-security-and-scoped-credentials.md)
- [ADR-0002](ADR-0002-deno-first-monorepo-comver-and-compose-devcontainer.md)
- [RFC-0002](../rfcs/RFC-0002-gitops-oci-and-declarative-iac-cli.md)
