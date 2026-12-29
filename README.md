# Bunny Edge Scripts

A pure-Deno collection of open-source
[bunny.net Edge Scripts](https://bunny.net/edge-scripting/), pull-based GitOps
reconciliation, and declarative IaC tooling.

> Registry/release installation requires a signed release (`MAJOR.MINOR.0`). A
> source version of `0.0.0` denotes unreleased development code.

## Packages

| Package                                                      | Purpose                                                                                            | Distribution                      |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | --------------------------------- |
| [`packages/bunny-ddns`](packages/bunny-ddns)                 | Secure DynDNS-compatible Bunny DNS update handler.                                                 | GHCR OCI v1.1 + GitHub Releases   |
| [`packages/bunny-gitops`](packages/bunny-gitops)             | Reusable GitHub webhook + OCI v1.1 pull core and Edge Script reconciler.                           | GHCR OCI v1.1 + GitHub Releases   |
| [`packages/bunny-edge-scripts`](packages/bunny-edge-scripts) | Unified operator CLI (`bunny-edge-scripts`) for declarative IaC repos (`bunny-edge-scripts.json`). | Compiled binary + GitHub Releases |

The DDNS script is not a reverse tunnel and does not provide NAT traversal. See
[ADR-0003](docs/decisions/ADR-0003-exclude-stateful-reverse-tunnels-from-edge-scripting.md)
for why stateful reverse tunnels are excluded from Edge Scripting.

## Architecture And Governance

- [Governance](GOVERNANCE.md): Human maintainer vs. AI agent decision
  boundaries.
- [Architecture Decisions](docs/decisions/README.md): MADR decision log,
  including
  [ADR-0004](docs/decisions/ADR-0004-declarative-iac-gitops-and-ghcr-oci-distribution.md)
  (declarative multi-script IaC, pull-based GitOps, and GHCR OCI distribution).
- [RFCs](docs/rfcs/README.md) and [Correctness Contract](docs/correctness.md):
  Runtime invariants, budget preflight, and security mutation witness rules.

## Quick Start With AI

Start in an empty folder and paste one prompt into your coding agent:

```text
Set up bunny-ddns for vpn.example.com using a private GitHub IaC repo and my
authorized bunny CLI profile.
```

Or add the skill first:

```sh
npx skills add zimme/bunny-edge-scripts
```

Agents without a local clone can read `AGENTS.md` and
`.agents/skills/setup-bunny-edge-scripts/SKILL.md` directly via `gh api` or raw
GitHub URLs
(`https://raw.githubusercontent.com/zimme/bunny-edge-scripts/main/`).

## Quick Start (Consumer IaC Repo)

1. Install the verified `bunny-edge-scripts` CLI (`scripts/install.sh` on
   Linux/macOS, `scripts/install.ps1` on Windows). For prerelease `-rc.N`
   builds, set `BUNNY_EDGE_SCRIPTS_VERSION=<version>` (GitHub `/releases/latest`
   only resolves stable tags):

```sh
curl -fsSL https://raw.githubusercontent.com/zimme/bunny-edge-scripts/main/scripts/install.sh \
  | BUNNY_EDGE_SCRIPTS_VERIFY_ATTESTATION=1 sh
```

2. Scaffold a declarative multi-script IaC repo (see
   [`examples/iac-repo`](examples/iac-repo)):

```sh
bunny-edge-scripts --scaffold my-bunny-edge-scripts \
  --repo owner/my-bunny-edge-scripts \
  --allowed-hosts home.example.com \
  --zone-ids 123456
```

3. Validate offline:

```sh
bunny-edge-scripts --validate my-bunny-edge-scripts/bunny-edge-scripts.json --json
```

4. After authenticating your `bunny` CLI profile, bootstrap Bunny resources and
   the pull-based GitOps deployer (add `--public-repo` when public; private
   repos capture a read-only GitHub token via a one-shot local loopback browser
   form):

```sh
bunny-edge-scripts --initial-setup \
  --manifest my-bunny-edge-scripts/bunny-edge-scripts.json \
  --bunny-profile <profile> \
  --json
```

See [AI_SETUP.md](AI_SETUP.md) for the agent-assisted workflow and leak-free
DDNS client-secret sinks.

## Security Model

- Zero Bunny API keys or deploy keys reside in GitHub Actions.
- Consumer `bunny-edge-scripts.json` manifests contain only digest-pinned GHCR
  OCI artifact references and non-secret variables.
- The GitOps deployer authenticates webhooks via HMAC-SHA256, rejects replays,
  verifies manifest and blob SHA-256 digests, enforces an allow-list of target
  script IDs, and refuses to modify itself.
- DDNS clients use individually scoped `DDNS_CLIENTS` credentials delivered only
  through fixed non-echoing sinks (`file`, `ssh`, `pass`, `op`, `keychain`, or
  private `terminal`).

See [SECURITY.md](SECURITY.md) for details.

## Development

The development environment is native Docker Compose with pure Deno, `gh`,
`copilot`, `oras`, and `shellcheck`:

```sh
sh .devcontainer/initialize.sh
deno task devcontainer:up
deno task devcontainer:exec deno task validate
deno task devcontainer:down
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [RELEASING.md](RELEASING.md).

## License

[MIT](LICENSE)
