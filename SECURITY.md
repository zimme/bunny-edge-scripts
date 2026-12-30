# Security Policy

## Supported Versions

Security fixes target the latest Compatible Version (`MAJOR.MINOR.0`) released
on GHCR OCI and GitHub Releases. Source checkouts at `0.0.0` are unreleased.

## Reporting A Vulnerability

Use GitHub private vulnerability reporting. Do not disclose vulnerabilities,
secrets, or Bunny account details in public issues.

## Threat Model

- **GitOps deployer (`@zimme/bunny-gitops`)**: Authenticates GitHub webhooks
  with constant-time HMAC-SHA256, rejects replays after signature verification
  in a bounded isolate-local cache, enforces an exact `GITOPS_REPO` allow-list,
  fetches manifests strictly by non-zero 40-hex commit SHA, verifies raw OCI
  manifest and blob SHA-256 digests, strips `Authorization` on cross-origin blob
  redirects, rejects secret-like variable names, enforces
  `GITOPS_ALLOWED_SCRIPT_IDS`, and refuses to modify `GITOPS_SELF_SCRIPT_ID`.
- **DDNS runtime (`@zimme/bunny-ddns`)**: Enforces HTTPS, per-client scoped
  `DDNS_CLIENTS` Basic Auth, query-credential rejection, explicit IP query
  parameters, deny-over-allow authorization, optional `DDNS_ZONE_IDS`,
  `redirect: "error"`, subrequest budget preflight, and conservative
  multi-record handling.
- **Operator CLI (`bunny-edge-scripts`)**: Supports `--bunny-profile` without
  exposing raw API keys, mints resource-pinned `bnyscpd_` scoped keys, redacts
  tokens from errors, and delivers DDNS client secrets only through fixed
  non-echoing sinks (`file`, `ssh`, `pass`, `op`, `keychain`, or private
  `terminal`). Never prints secrets to agent stdout or accepts arbitrary
  shell-command pipes.
- **GitHub Actions**: Zero Bunny API keys, deploy keys, or webhook secrets in
  consumer GitHub repositories. All third-party actions are pinned to 40-hex
  SHAs with minimal permissions and `persist-credentials: false`.

## Operational Guidance

- Keep `GITOPS_SELF_SCRIPT_ID` distinct from `GITOPS_ALLOWED_SCRIPT_IDS`.
- Keep `ForceSSL: true` enabled on every Bunny Edge Script linked Pull Zone
  hostname that holds a certificate (`--initial-setup` sets this automatically).
  Bunny's edge may forward `https:` in `request.url` even for unencrypted
  visitor HTTP requests when `ForceSSL` is disabled.
- Scope runtime DDNS keys via `DDNS_ZONE_IDS` (`DnsZone.Read`,
  `DnsZone.Update`).
- Scope deployer keys to exact target `EdgeScript` IDs (`EdgeScript.Read`,
  `EdgeScript.Update`).
- Rotate secrets promptly if ever exposed in logs, chat, or git history.
