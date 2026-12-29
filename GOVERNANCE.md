# Governance

This document defines the decision boundary between the human maintainer and AI
agents across the `bunny-edge-scripts` monorepo.

## Roles

- **Human Maintainer (`@zimme`)**: Owns product direction, security posture, new
  or superseding architecture decision records (ADRs) in
  [`docs/decisions/`](docs/decisions/README.md), protected `release` environment
  approval, signed release tags (`X.Y.0`), and all user-owned Bunny credentials.
- **AI Agents**: Author RFCs in [`docs/rfcs/`](docs/rfcs/README.md), implement
  code and tests, maintain documentation, perform read-only security and
  correctness reviews, and run `deno task validate` within accepted ADR scope.

## Decision Boundary

Human sign-off is required before acting on any of the following:

1. **Product direction and public API changes**: New packages, removed exports,
   changes to DynDNS protocol compatibility, or incompatible (`MAJOR`) changes.
2. **Security posture changes**: Weakening HTTPS enforcement, Basic Auth rules,
   query-credential rejection, `DDNS_CLIENTS` schema constraints,
   `DDNS_ZONE_IDS` behavior, deny-over-allow policy evaluation,
   `multiRecordMode: "reject"`, or `SAFE AI HANDOFF` / private-terminal
   provisioning boundaries.
3. **New or superseding ADRs**: Creating, accepting, or superseding an ADR in
   `docs/decisions/`. Accepted ADRs are immutable in intent; changing an
   accepted decision requires a new ADR signed off by `@zimme`.
4. **Releases and environment approvals**: Preparing release tags, approving the
   protected GitHub `release` environment, signing release tags via
   `deno task release:tag`, or mutating live Bunny resources.
5. **User credentials**: Entering or handling Bunny API keys, DDNS client
   secrets, or GitHub deploy secrets.

Within accepted ADR scope, AI agents may work autonomously to:

- Author or update RFCs in `docs/rfcs/` implementing accepted ADRs.
- Implement features, bug fixes, and refactors in `packages/` and `scripts/`.
- Write and expand unit tests, mutation witnesses, workflow checks, secret
  checks, and documentation drift checks.
- Update living documentation while following
  [`docs/AGENTS.md`](docs/AGENTS.md).
- Run `deno task validate` inside the Dev Container and report verification
  evidence.

## Explicit Stop Conditions

An AI agent must stop and ask `@zimme` (or the repository user during consumer
setup) rather than proceeding autonomously when:

- Implementation requires contradicting an accepted ADR or introducing a new
  architectural concept not covered by existing ADRs.
- A security boundary, authorization default, or credential isolation rule would
  be relaxed.
- A task reaches a Bunny dashboard action, `bunny-edge-scripts` live commands
  (`--initial-setup`, `--deploy --plan-hash`, `--update-gitops`,
  `--set-github-token`, `--provision-ddns-client`), or a protected GitHub
  `release` or `production` environment step.
- Any validation gate fails and cannot be resolved cleanly within accepted ADR
  scope.

## Workflow Lifecycle

1. Capture architectural choices and trade-offs as ADRs in `docs/decisions/` and
   obtain human acceptance.
2. When empirical platform evidence is needed before committing to a design,
   record an isolated experiment under `docs/experiments/`.
3. Author an RFC in `docs/rfcs/` tracing to its governing ADR (`implements`),
   covering invariants, states, effects, and test evidence.
4. Implement the RFC in `packages/` and `scripts/`, update living docs, and
   verify with `deno task validate` inside the Dev Container.
5. Submit Conventional Commits and pull requests for review and merge.
