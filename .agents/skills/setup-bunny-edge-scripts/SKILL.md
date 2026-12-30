---
name: setup-bunny-edge-scripts
description: Scaffold, validate, bootstrap, and upgrade a declarative multi-script Bunny Edge Scripts IaC repository using bunny-edge-scripts.json, --bunny-profile, pull-based GitOps, and leak-free DDNS client-secret sinks.
license: MIT
---

# Set up Bunny Edge Scripts

Use this skill to deploy, adopt, review, validate, or upgrade a personal
declarative Bunny Edge Scripts IaC repository. Follow `AI_SETUP.md` and keep all
credentials out of chat, logs, and GitHub.

## Read first

Load references as needed:

- [workflow.md](references/workflow.md): Day-0 setup, Day-1+ GitOps tags,
  upgrades, and client-secret delivery.
- [handoff-schema.md](references/handoff-schema.md): sanitized handoff format.
- [review-checklist.md](references/review-checklist.md): security and boundary
  audit checklist.

## Sparse-prompt intake

When the user asks to set up Bunny Edge Scripts (for example, "Set up bunny-ddns
for vpn.example.com"):

1. Inspect local tools (`bunny-edge-scripts`, `bunny`, `gh`) and `git status`
   first without printing secrets or inspecting unauthorized Bunny profiles. If
   `bunny-edge-scripts` is missing, install it with checksum and SLSA
   verification:

```sh
curl -fsSL https://raw.githubusercontent.com/zimme/bunny-edge-scripts/main/scripts/install.sh \
  | BUNNY_EDGE_SCRIPTS_VERIFY_ATTESTATION=1 sh
```

For `-rc.N` prereleases, set `BUNNY_EDGE_SCRIPTS_VERSION=<version>` (GitHub
`/releases/latest` only resolves stable tags).

2. Ask **once** in a single compact confirmation with sensible defaults:

- Target domain(s) / DNS zone(s) (`DDNS_ALLOWED_HOSTS`, `DDNS_ALLOWED_ZONES`,
  optional `DDNS_ZONE_IDS`, or explicit `--allow-all-hosts`).
- Bunny CLI profile to authorize (for example `zimme`; never inspect other
  profiles).
- GitHub IaC repository (`owner/repo`, private by default; `--public-repo` if
  public).
- Release channel (`stable` by default; `rc` only when evaluating a prerelease).
- Initial DDNS client name and leak-free secret sink (`file`, `ssh`, `pass`,
  `op`, `keychain`, or private `terminal`).

3. Scaffold and validate offline:
   `bunny-edge-scripts --scaffold <dir> --repo <owner/repo> ...` and
   `bunny-edge-scripts --validate bunny-edge-scripts.json --json`.
4. With explicit user approval, run
   `--initial-setup --manifest ... --bunny-profile <profile> --json` (uses the
   embedded deployer bundle by default; optional `--deployer-bundle` overrides
   it, and optional `--geo-zones eu,us` restricts Pull Zone regions). Linked
   Pull Zones are hardened automatically (TLS 1.2+, caching/retries disabled,
   and `ForceSSL: true` on certified hostnames). For private repos, the CLI
   captures a read-only fine-grained GitHub token via a one-shot local loopback
   browser form (`--no-browser` for headless fallback); remind the user to
   switch **Repository access** to **Only select repositories**, choose
   `<owner>/<repo>`, and grant `Contents: Read-only` because GitHub's URL cannot
   pre-select a single repo. Return only the `SAFE AI HANDOFF` block.
5. Record the assigned `script_id` in `bunny-edge-scripts.json`, commit, push
   `main`, and push the initial CalVer tag so the GitOps deployer uploads script
   code and variables before checking `/healthz`.
6. For each DDNS client, run `--provision-ddns-client` with the chosen fixed
   sink. Never request or print client secrets, and never use arbitrary
   shell-command piping.
7. Verify webhook delivery `200` and live `/healthz`. For custom hostnames on
   Bunny DNS zones, prefer native `PZ` (`PullZone`) records over `CNAME`. If
   custom hostname TLS is still pending, check `dig +short NS <domain>` and
   retry once if delegated; do not retry `loadFreeCertificate` in a tight loop
   on ACME errors (Let's Encrypt duplicate-cert limit: 5 per 168 hours). End
   with a concise 3-step handoff:
   - Live endpoint URL and secret sink destination (never the secret value).
   - Ready-to-copy client config snippet referencing the delivered secret path.
   - Day-1+ GitOps summary (edit `bunny-edge-scripts.json`, merge PR, push a
     CalVer `YYYY.MM.DD` / `YYYY.MM.DD.N` or SemVer tag; use `--update-gitops`
     only to upgrade the deployer script itself).

## Never

- Never use Terraform, OpenTofu, or remote state buckets.
- Never store Bunny API keys, deploy keys, or webhook secrets in GitHub.
- Never run secret-producing shell commands (such as `bunny config show` or raw
  `POST /apikey/scoped`) or inspect unauthorized Bunny profiles.

## Day-1+ updates

Update `version`, `digest`, or non-secret `variables` in
`bunny-edge-scripts.json`, open a PR so `check.yml` validates it, merge to
`main`, and push a CalVer (`YYYY.MM.DD` / `YYYY.MM.DD.N`) or SemVer tag.
