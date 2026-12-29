# GitHub Workflows Instructions

This file governs edits under `.github/workflows/` and example/generated
workflow templates. It applies alongside the root
[`AGENTS.md`](../../AGENTS.md).

## Security Constraints

1. **Full SHA pinning**: Pin every third-party action (`uses:`) to a full
   40-character hexadecimal commit SHA (with a trailing version comment such as
   `# v7.0.1`). Local `./...` actions are allowed; `docker://`, branches, tags,
   and short SHAs are forbidden.
2. **Container image digests**: Any literal container `image:` reference without
   `${{ ... }}` expressions must be pinned with `@sha256:<64-hex>`.
3. **Explicit minimal `permissions:`**: Declare `permissions:` at the workflow
   or every job level using least privilege. `write-all` is forbidden.
4. **Checkout credential safety**: Set `with: persist-credentials: false` on
   every `actions/checkout` step.
5. **No expression injection in `run:`**: Never interpolate `${{ ... }}`
   directly inside `run:` shell scripts. Pass dynamic GitHub context values
   through `env:` variables and quote shell expansions properly.
6. **Pull request isolation**: Never use `pull_request_target`. On
   `pull_request` workflows, forbid `secrets.*` / `secrets: inherit`, forbid
   `id-token: write`, and allow only read permissions (except
   `security-events: write` when uploading SARIF).
7. **Deployment and release separation**: Keep `publish.yml` triggered only by
   `*.*.*` tags, validate before entering the protected `release` environment,
   and keep OIDC publication separate from `contents: write` release creation.

## Verification

- Validate every workflow change with `scripts/check_workflows.ts` (including
  `.github/workflows/`, `examples/ddns-edge-script-repo/.github/workflows/`, and
  generated `github-action` workflows from `packages/create-bunny-ddns`).
- Keep `examples/ddns-edge-script-repo/.github/workflows/deploy.yml` identical
  to the workflow emitted by `scaffoldProject` in
  [`packages/create-bunny-ddns/src/mod.ts`](../../packages/create-bunny-ddns/src/mod.ts);
  `scripts/check_docs.ts` enforces this mechanically.
