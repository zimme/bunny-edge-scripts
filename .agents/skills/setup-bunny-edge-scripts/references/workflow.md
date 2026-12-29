# Workflow Reference

## Day-0 Setup

1. Install `bunny-edge-scripts` via `scripts/install.sh` (or `install.ps1`),
   verifying SHA-256 and `gh attestation verify`. Set
   `BUNNY_EDGE_SCRIPTS_VERSION=<version>` for `-rc.N` prereleases because GitHub
   `/releases/latest` only resolves stable tags:

```sh
curl -fsSL https://raw.githubusercontent.com/zimme/bunny-edge-scripts/main/scripts/install.sh \
  | BUNNY_EDGE_SCRIPTS_VERIFY_ATTESTATION=1 sh
```

2. Scaffold the personal IaC repository:

```sh
bunny-edge-scripts --scaffold my-bunny-edge-scripts \
  --repo owner/my-bunny-edge-scripts \
  --allowed-hosts home.example.com \
  --zone-ids 123456
```

3. Pin the release `version` and GHCR OCI `sha256:` `digest` in
   `bunny-edge-scripts.json` and run `--validate`.
4. After explicit human approval, bootstrap Bunny resources with
   `--initial-setup --manifest bunny-edge-scripts.json --bunny-profile <profile> --json`
   (uses the embedded deployer bundle by default; add `--public-repo` when
   public, or `--no-browser` for headless loopback token capture).
5. Deliver DDNS client secrets with `--provision-ddns-client` using one of the
   fixed non-echoing sinks (`file`, `ssh`, `pass`, `op`, `keychain`, or
   `terminal`).
6. Verify live `/healthz` (if custom hostname TLS is still pending, inspect
   `dig +short NS <domain>` and retry once if delegated) and present the 3-step
   handoff (live URL + sink destination, client snippet, Day-1+ tag summary).

## Day-1+ Updates And Rollback

- Update `version`, `digest`, or non-secret `variables` in
  `bunny-edge-scripts.json`.
- Validate locally and via the PR `check.yml` workflow.
- Push a CalVer (`YYYY.MM.DD`) or SemVer tag to trigger the pull-based GitOps
  deployer.
- Roll back by tagging an earlier commit with an older pinned digest.
- Upgrade only the deployer script via `--update-gitops` without touching
  secrets or target scripts.
