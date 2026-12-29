# @zimme/bunny-gitops

Pull-based GitOps webhook core and Bunny Edge Script reconciler.

It separates two layers with zero runtime dependencies:

1. **Reusable core (`src/core.ts`)**: HTTPS check, delivery UUID validation,
   bounded webhook payload reads (HTTP `413` on overflow), constant-time
   HMAC-SHA256 verification, bounded isolate-local replay cache, repository
   allow-list, CalVer/SemVer tag filtering, immutable 40-hex commit SHA
   resolution (including annotated tag SHAs on GitHub `push` events),
   authenticated GitHub file fetch, single-layer GHCR OCI v1.1 pull client
   (verifying manifest and blob SHA-256 digests and stripping `Authorization` on
   cross-origin blob redirects), `SubrequestBudget`, extensible
   `ReconcileResult` response fields, and hardened `BunnyApiClient` (bounded
   responses, per-request `timeoutMs`, typed `BunnyApiError` status). Also
   published as a standalone plain-ESM Web-Standards bundle
   (`bunny-gitops-core.js`) with no `@bunny.net/edgescript-sdk` or `node:`
   imports.
2. **Edge Script reconciler (`src/manifest.ts`, `src/reconciler.ts`)**:
   validates `bunny-edge-scripts.json` (`schema_version: 1`, SemVer versions),
   blocks secret variable names, blocks self-modification
   (`GITOPS_SELF_SCRIPT_ID`), enforces `GITOPS_ALLOWED_SCRIPT_IDS`, skips
   unchanged scripts via `GITOPS_ARTIFACT_DIGEST`, preflights exact variable
   subrequests, pulls digest-pinned bundles from GHCR OCI, uploads code,
   converges non-secret variables, and publishes each script.

## Environment Variables

| Name                         | Required | Description                                                                     |
| ---------------------------- | -------- | ------------------------------------------------------------------------------- |
| `BUNNY_API_KEY`              | Yes      | Resource-pinned `bnyscpd_` scoped key (`EdgeScript.Read`, `EdgeScript.Update`). |
| `GITHUB_WEBHOOK_SECRET`      | Yes      | HMAC-SHA256 webhook secret.                                                     |
| `GITOPS_REPO`                | Yes      | Exact `owner/repo` allowed to trigger reconciliations.                          |
| `GITOPS_ALLOWED_SCRIPT_IDS`  | Yes      | Comma-separated numeric Bunny Edge Script IDs this deployer may manage.         |
| `GITOPS_SELF_SCRIPT_ID`      | Yes      | Numeric ID of this deployer script (must never be in allowed IDs).              |
| `GITOPS_MANIFEST_PATH`       | No       | Manifest path in the repository (default `bunny-edge-scripts.json`).            |
| `GITOPS_TAG_PREFIX`          | No       | Optional required tag prefix (otherwise accepts SemVer and CalVer tags).        |
| `GITHUB_READ_TOKEN`          | No       | Optional fine-grained `contents:read` token for private repositories or GHCR.   |
| `GITOPS_ALLOW_INSECURE_HTTP` | No       | Local testing only (`false` by default).                                        |
