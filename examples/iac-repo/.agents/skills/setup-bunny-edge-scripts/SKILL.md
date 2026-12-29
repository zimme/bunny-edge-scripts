---
name: setup-bunny-edge-scripts
description: Validate, bootstrap, and operate this declarative Bunny Edge Scripts IaC repository safely.
---

# Operate Bunny Edge Scripts IaC

- Inspect local tools (`bunny-edge-scripts`, `bunny`, `gh`) without printing
  secrets or inspecting unauthorized Bunny profiles.
- Edit `bunny-edge-scripts.json` for version upgrades, GHCR OCI SHA-256 digests,
  and non-secret variables; validate with
  `bunny-edge-scripts --validate bunny-edge-scripts.json --json`.
- Never commit secrets to Git or GitHub Actions, never run Terraform/OpenTofu,
  and never run secret-producing shell commands (such as `bunny config show` or
  raw `POST /apikey/scoped`).
- Run `--initial-setup`, `--deploy`, `--update-gitops`, and
  `--provision-ddns-client` only with explicit human approval and the authorized
  `--bunny-profile`.
- For private repos, `--initial-setup` captures a read-only GitHub token via a
  one-shot local loopback browser form (pass `--public-repo` when public).
- Deploy Day-1+ updates by merging a PR and pushing a CalVer (`YYYY.MM.DD`) or
  SemVer tag.
