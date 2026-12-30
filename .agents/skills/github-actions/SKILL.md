---
name: github-actions
description: Maintain or review GitHub Actions workflows, reusable workflow templates, OpenSSF Scorecard, and release pipeline security in bunny-edge-scripts.
---

# GitHub Actions work

Read root `AGENTS.md`, `.github/workflows/AGENTS.md`, and
`scripts/check_workflows.ts` before editing any file under `.github/workflows/`,
`examples/iac-repo/.github/workflows/`, or workflow generation in
`packages/bunny-edge-scripts/src/scaffold.ts`.

## Security Invariants

1. **Full SHA pinning**: Pin every third-party `uses:` reference to a 40-char
   hexadecimal commit SHA with a version comment (for example `# v7.0.1`).
   Disallow `docker://`, branch refs, tags, and short SHAs.
2. **Digest-pinned containers**: Pin literal container `image:` references with
   `@sha256:<64-hex>`.
3. **Minimal explicit permissions**: Declare `permissions:` at the workflow or
   every job level with least privilege. Never use `write-all`.
4. **Checkout credential safety**: Set `persist-credentials: false` under
   `with:` on every `actions/checkout` step.
5. **No expression injection in `run:`**: Never interpolate `${{ ... }}` inside
   `run:` scripts. Bind dynamic context values through `env:` and quote shell
   variables.
6. **Pull request isolation**: Never use `pull_request_target`. On
   `pull_request` workflows, forbid `secrets.*`, `secrets: inherit`,
   `id-token: write`, and any `: write` permission other than
   `security-events: write`.
7. **Build, release, and Dev Container discipline**: Build and upload immutable
   `release-inputs-<sha>-<attempt>` artifacts only in `ci.yml` on `push` to
   `main`. Keep `publish.yml` free of `deno build`/`compile`/`bundle`, verify
   tag and CI artifacts in a read-only `prepare` job (`actions: read`, no
   environment) before the protected `release` environment, gate every
   `contents: write` job behind `environment: release`, keep OIDC publication
   separate from `contents: write` release creation, preserve SLSA attestations,
   initialize Compose with `.devcontainer/initialize.sh`, and run
   `.devcontainer/diagnose.sh` on failure.

## Verification

1. Keep `examples/iac-repo/.github/workflows/check.yml` in sync with
   `scaffoldIacRepo` in `packages/bunny-edge-scripts/src/scaffold.ts`.
2. Run `deno task workflows:check`, `deno task secrets:check`, and
   `deno task docs:lint`.
3. Run `deno task validate` inside the Dev Container before handoff.
