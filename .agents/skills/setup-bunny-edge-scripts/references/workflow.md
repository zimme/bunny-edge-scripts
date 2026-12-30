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
   (uses the embedded deployer bundle by default; add `--geo-zones eu,us` to
   restrict Pull Zone regions, `--public-repo` when public, or `--no-browser`
   for headless loopback token capture). Linked Pull Zones are hardened
   automatically (TLS 1.2+, caching/retries disabled, and `ForceSSL: true` on
   certified hostnames). For private repos, remind the user to switch
   **Repository access** to **Only select repositories**, choose
   `<owner>/<repo>`, and grant `Contents: Read-only` because GitHub's URL cannot
   pre-select a single repo.
5. Record the assigned `script_id` in `bunny-edge-scripts.json`, commit, push
   `main`, and push the initial CalVer tag so the GitOps deployer uploads script
   code and variables before checking `/healthz`.
6. Deliver DDNS client secrets with `--provision-ddns-client` using one of the
   fixed non-echoing sinks (`file`, `ssh`, `pass`, `op`, `keychain`, or
   `terminal`).
7. Verify webhook delivery `200` and live `/healthz`. For custom hostnames on
   Bunny DNS zones, prefer native `PZ` (`PullZone`) records over `CNAME`. If
   custom hostname TLS is still pending, inspect `dig +short NS <domain>` and
   retry once if delegated; do not retry `loadFreeCertificate` in a tight loop
   on ACME errors (Let's Encrypt duplicate-cert limit: 5 per 168 hours). Present
   the 3-step handoff (live URL + sink destination, client snippet, Day-1+ tag
   summary).

## Day-1+ Updates And Rollback

- Update `version`, `digest`, or non-secret `variables` in
  `bunny-edge-scripts.json`.
- Validate locally and via the PR `check.yml` workflow.
- Push a CalVer (`YYYY.MM.DD`) or SemVer tag to trigger the pull-based GitOps
  deployer.
- Roll back by tagging an earlier commit with an older pinned digest.
- Upgrade only the deployer script via `--update-gitops` without touching
  secrets or target scripts.
