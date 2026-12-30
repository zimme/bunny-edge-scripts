# AI Setup Runbook

Use this runbook when a user asks an AI coding agent to set up or maintain a
personal declarative Bunny Edge Scripts IaC repository. Compatible agents should
load `.agents/skills/setup-bunny-edge-scripts/SKILL.md`.

## Credential Boundary

- Never ask for, print, log, or store Bunny API keys, `DDNS_CLIENTS` secrets,
  webhook secrets, or GitHub PATs in chat, files, shell arguments, or GitHub
  Actions secrets.
- Authorize Bunny mutations via an existing local `--bunny-profile` (the `bunny`
  CLI) after explicit human approval.
- Deliver DDNS client secrets only through fixed non-echoing sinks inside
  `bunny-edge-scripts --provision-ddns-client`:
  - `file`: local `0600` file (symlinks rejected).
  - `ssh`: fixed `ssh -T -- <host>` writing a `0600` file over stdin (stdout
    discarded).
  - `pass`, `op`, `keychain`: fixed password-manager adapters (stdout
    discarded).
  - `terminal`: private interactive terminal reveal for Web-UI-only routers.
- Never pass arbitrary shell commands to pipe secrets.
- Never use Terraform, OpenTofu, remote state buckets, or secret-producing shell
  commands (such as `bunny config show` or raw `POST /apikey/scoped`).

## Agent Workflow

1. Inspect local tools (`bunny-edge-scripts`, `bunny`, `gh`) and `git status`
   without printing secrets or inspecting unauthorized Bunny profiles. If
   `bunny-edge-scripts` is missing, install it with checksum and SLSA
   verification (set `BUNNY_EDGE_SCRIPTS_VERSION=<version>` for `-rc.N`
   prereleases because GitHub `/releases/latest` only resolves stable tags):

```sh
curl -fsSL https://raw.githubusercontent.com/zimme/bunny-edge-scripts/main/scripts/install.sh \
  | BUNNY_EDGE_SCRIPTS_VERIFY_ATTESTATION=1 sh
```

2. Confirm once with the user:
   - Target domain(s) / DNS zone(s) (`DDNS_ALLOWED_HOSTS`, `DDNS_ALLOWED_ZONES`,
     optional `DDNS_ZONE_IDS`, or explicit `--allow-all-hosts`).
   - Authorized `bunny` CLI profile.
   - Target GitHub IaC repository (`owner/repo`, private by default;
     `--public-repo` if public).
   - Release channel (`stable` default; `rc` only when evaluating a prerelease).
   - Initial DDNS client name and secret sink.
3. Scaffold and validate offline:

```sh
bunny-edge-scripts --scaffold <dir> \
  --repo <owner/repo> \
  --allowed-hosts home.example.com \
  --zone-ids 123456
bunny-edge-scripts --validate <dir>/bunny-edge-scripts.json --json
```

4. Pin the published release `version` and GHCR OCI `sha256:` `digest` in
   `bunny-edge-scripts.json`.
5. Commit and push the IaC repository (PR validation runs
   `.github/workflows/check.yml` with zero Bunny credentials).
6. Stop for explicit approval, then run `--initial-setup` with
   `--manifest <dir>/bunny-edge-scripts.json` and `--bunny-profile <profile>`
   (optional `--geo-zones eu,us`, `--public-repo` when public, or `--no-browser`
   for headless loopback token capture; linked Pull Zones are hardened
   automatically with `ForceSSL: true` on certified hostnames). For private
   repos, remind the user to switch **Repository access** to **Only select
   repositories** and choose `<owner>/<repo>` (`Contents: Read-only`) on GitHub
   because the URL cannot pre-select a single repo. Resume only from the
   `SAFE AI HANDOFF` block.
7. Record the assigned `script_id` in `bunny-edge-scripts.json`, commit, push
   `main`, and push the initial CalVer tag so the GitOps deployer uploads script
   code and variables before verifying `/healthz`.
8. Run `--provision-ddns-client` with the chosen fixed sink for each DDNS
   client. Pass `--existing-clients-file <path>` to merge with prior clients;
   when omitted, `--provision-ddns-client` replaces `DDNS_CLIENTS` on Bunny with
   the single provisioned client. Report only
   `{ client, sink, destination, secretShown: false }`.
9. Verify webhook delivery `200` and live `/healthz`. For custom hostnames on
   Bunny DNS zones, prefer native `PZ` (`PullZone`) records over `CNAME`. Do not
   retry `loadFreeCertificate` in a tight loop on ACME errors (Let's Encrypt
   duplicate-cert limit: 5 per 168 hours). Return a 3-step handoff: live URL and
   secret sink destination, client config snippet, and Day-1+ tag instructions.
10. For Day-1+ code or digest updates, edit `bunny-edge-scripts.json`, open a
    PR, merge, and push a CalVer (`YYYY.MM.DD` / `YYYY.MM.DD.N`) or SemVer tag.
    For non-secret variable convergence via `api.bunny.net`, run
    `--deploy --plan` and `--deploy --plan-hash <sha256:...>` after explicit
    approval.
