# Bunny Edge Scripts IaC

Declarative multi-script deployment repository for
`zimme/my-bunny-edge-scripts`.

## Files

- `bunny-edge-scripts.json`: Desired Edge Script versions, GHCR OCI SHA-256
  digests, and non-secret environment variables.
- `.github/workflows/check.yml`: Secret-free pull-request validation.
- `.github/workflows/check-updates.yml`: Weekly attested update check.
- `AGENTS.md` and `.agents/skills/setup-bunny-edge-scripts/SKILL.md`: AI agent
  instructions and credential boundaries.

## Day-0 Setup

1. Install the verified `bunny-edge-scripts` CLI.
2. Authenticate the `bunny` CLI profile you want to authorize.
3. Run (add `--public-repo` if this repository is public):

```sh
bunny-edge-scripts --initial-setup \
  --manifest bunny-edge-scripts.json \
  --bunny-profile <profile> \
  --json
```

## Day-1+ Updates

Update `version`, `digest`, or non-secret `variables` in
`bunny-edge-scripts.json`, open a PR, merge to `main`, and push a CalVer tag
(for example `2026.12.29`). The pull-based GitOps Edge Script verifies the
signed webhook, fetches this manifest at the exact commit SHA, verifies each
GHCR OCI bundle digest, updates code and variables, and publishes.
