---
name: github-actions
description: Maintain or review GitHub Actions workflows, reusable workflow templates, OpenSSF Scorecard, and release pipeline security in bunny-edge-scripts.
---

# GitHub Actions work

Read root `AGENTS.md`, `.github/workflows/AGENTS.md`, and
`scripts/check_workflows.ts` before editing any file under `.github/workflows/`,
`examples/ddns-edge-script-repo/.github/workflows/`, or workflow generation in
`packages/create-bunny-ddns/src/mod.ts`.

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
7. **Release and Dev Container discipline**: Keep validation in a read-only
   `prepare` job before the protected `release` environment, keep OIDC
   publication separate from `contents: write` release creation, preserve SLSA
   attestations, initialize Compose with `.devcontainer/initialize.sh`, and run
   `.devcontainer/diagnose.sh` on failure.

## Verification

1. Keep `examples/ddns-edge-script-repo/.github/workflows/deploy.yml` in sync
   with `scaffoldProject` in `packages/create-bunny-ddns/src/mod.ts`.
2. Run `deno task workflows:check`, `deno task secrets:check`, and
   `deno task docs:lint`.
3. Run `deno task validate` inside the Dev Container before handoff.
