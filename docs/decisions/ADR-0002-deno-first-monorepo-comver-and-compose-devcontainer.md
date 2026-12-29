---
id: ADR-0002
title: "Deno-First Monorepo, Lockstep ComVer, And Compose Dev Container"
status: superseded
type: architecture
created: 2026-12-29
updated: 2026-12-29
authors:
  - { name: "zimme", role: human }
approvers:
  - { name: "zimme", role: human }
supersedes: []
superseded-by: "ADR-0004"
---

# ADR-0002: Deno-First Monorepo, Lockstep ComVer, And Compose Dev Container

## Summary

Standardize on Deno as the sole authoring and CI toolchain, publish both
packages to JSR and npm under lockstep Compatible Versioning (ComVer) via OIDC,
and share one Docker Compose-native Dev Container across local, editor, and CI
workflows.

## Context

Bunny Edge Scripting runs Deno-compatible TypeScript/JavaScript bundles, while
ecosystem users may invoke `@zimme/create-bunny-ddns` or import
`@zimme/bunny-ddns` from either JSR or npm. Meanwhile, developer environments,
coding agents, and GitHub Actions need identical toolchains and reproducible
release verification.

## Decision Drivers

- Keep runtime dependencies minimal (zero runtime npm dependencies in the
  packages) and verify both JSR and npm package artifacts before release.
- Ensure CI, Copilot, and local contributors run identical checks via one task
  interface (`deno task validate`).
- Prevent release drift between packages and avoid long-lived registry tokens.

## Decision

1. **Deno-first toolchain**: Use Deno for formatting, linting, type checking,
   JSDoc lint, unit testing, bundling, and release scripts. Emit npm packages
   via `scripts/build_npm_package.ts` and verify `.d.ts` files against
   `.js`/`.ts` sources via `scripts/verify_dts.ts`.
2. **Lockstep ComVer (`X.Y.0`)**: Release `@zimme/bunny-ddns` and
   `@zimme/create-bunny-ddns` at matching versions (`0.0.0` in unreleased
   source). Enforce Conventional Commits via tracked `.githooks/*` and
   `deno task commits:check`, bump `MINOR` for compatible releases and `MAJOR`
   for any incompatible change (`!` or `BREAKING CHANGE:`), and generate
   `CHANGELOG.md` strictly as a release artifact.
3. **Tag-only OIDC publication**: Trigger `.github/workflows/publish.yml` solely
   on signed `*.*.*` tags, validate in a read-only `prepare` job before entering
   the protected `release` environment, publish via OIDC with retry-safe skip
   checks, and attach SLSA provenance attestations.
4. **Docker Compose-native Dev Container**: Keep `.devcontainer/Dockerfile` and
   `.devcontainer/compose.yaml` authoritative for local development, VS Code Dev
   Containers, and CI (`devcontainers/ci`), with
   `.devcontainer/devcontainer.json` restricted to editor settings and wait-only
   health synchronization.

## Consequences

- **Positive**: Local developers, coding agents, and CI see identical behavior;
  releases require no stored JSR/npm tokens; JSR and npm consumers get verified
  declarations and identical versions.
- **Negative**: Maintaining hand-authored `.d.ts` entry files for JSR/npm
  compatibility requires `scripts/verify_dts.ts` to keep declarations exact.

## Alternatives Considered

- **Separate independent package versions**: Rejected because
  `create-bunny-ddns` scaffolds imports of `@zimme/bunny-ddns` at the matching
  version and benefits from lockstep verification.
- **Dev Container Features and mutating `postCreateCommand` hooks**: Rejected
  because they diverge plain `docker compose` runs from editor runs.

## When To Reconsider

Revisit if Bunny Edge Scripting changes its runtime toolchain or if Deno
eliminates the need for separate `.d.ts` verification across JSR and npm
exports.

## References

- [Contributing Guide](../../CONTRIBUTING.md)
- [Release Guide](../../RELEASING.md)
- [Repository correctness contract](../correctness.md)
