import {
  type IacManifest,
  isValidRepo,
  validateIacManifest,
} from "@zimme/bunny-gitops";
import { RELEASE_VERSION } from "./version.ts";

export interface ScaffoldOptions {
  directory: string;
  repo: string;
  allowedHosts: string;
  allowedZones: string;
  zoneIds: string;
  allowAllHosts: boolean;
  ddnsDigest?: string;
  ddnsVersion?: string;
  force: boolean;
  dryRun: boolean;
}

export interface ScaffoldResult {
  directory: string;
  files: string[];
}

export const PLACEHOLDER_DIGEST = `sha256:${"0".repeat(64)}`;

export function defaultScaffoldOptions(): ScaffoldOptions {
  return {
    directory: "my-bunny-edge-scripts",
    repo: "owner/my-bunny-edge-scripts",
    allowedHosts: "home.example.com",
    allowedZones: "",
    zoneIds: "",
    allowAllHosts: false,
    ddnsDigest: PLACEHOLDER_DIGEST,
    ddnsVersion: (RELEASE_VERSION as string) === "0.0.0"
      ? "1.0.0"
      : RELEASE_VERSION,
    force: false,
    dryRun: false,
  };
}

function validatePatternList(name: string, value: string): string {
  if (value.length > 4096 || /[\r\n]/.test(value)) {
    throw new Error(
      `${name} must not exceed 4096 characters or contain newlines.`,
    );
  }
  const trimmed = value.trim();
  if (!trimmed) return "";
  const parts = trimmed.split(",").map((part) => part.trim());
  for (const part of parts) {
    const candidate = part.replace(/\.$/, "").toLowerCase();
    const host = candidate.startsWith("*.") ? candidate.slice(2) : candidate;
    if (!host.includes(".") || host.length > 253) {
      throw new Error(`${name} contains an invalid DNS pattern: ${part}`);
    }
    const labels = host.split(".");
    if (
      !labels.every((label) =>
        label.length >= 1 &&
        label.length <= 63 &&
        /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
      )
    ) {
      throw new Error(`${name} contains an invalid DNS pattern: ${part}`);
    }
  }
  return parts.map((part) => part.replace(/\.$/, "").toLowerCase()).join(",");
}

function validateZoneIds(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const ids = trimmed.split(",").map((part) => part.trim());
  for (const id of ids) {
    if (!/^[1-9][0-9]*$/.test(id)) {
      throw new Error(`Invalid DDNS_ZONE_IDS entry: ${id}`);
    }
  }
  return [...new Set(ids)].join(",");
}

export function buildManifestJson(options: ScaffoldOptions): string {
  if (!isValidRepo(options.repo)) {
    throw new Error("Repository must be a valid owner/repo value.");
  }
  const allowedHosts = validatePatternList(
    "allowedHosts",
    options.allowedHosts,
  );
  const allowedZones = validatePatternList(
    "allowedZones",
    options.allowedZones,
  );
  const zoneIds = validateZoneIds(options.zoneIds);
  if (options.allowAllHosts && (allowedHosts || allowedZones)) {
    throw new Error(
      "allowAllHosts cannot be combined with allowedHosts or allowedZones.",
    );
  }
  if (!options.allowAllHosts && !allowedHosts && !allowedZones) {
    throw new Error(
      "Set allowedHosts, allowedZones, or explicitly pass --allow-all-hosts.",
    );
  }

  const variables: Record<string, string> = {
    DDNS_ALLOW_ALL_HOSTS: String(options.allowAllHosts),
  };
  if (allowedHosts) variables.DDNS_ALLOWED_HOSTS = allowedHosts;
  if (allowedZones) variables.DDNS_ALLOWED_ZONES = allowedZones;
  if (zoneIds) variables.DDNS_ZONE_IDS = zoneIds;

  const manifest: IacManifest = {
    schema_version: 1,
    repo: options.repo,
    scripts: [
      {
        name: "home-ddns",
        script_id: null,
        artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
        version: options.ddnsVersion ?? "1.0.0",
        digest: options.ddnsDigest ?? PLACEHOLDER_DIGEST,
        variables,
      },
    ],
  };
  validateIacManifest(manifest);
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function generateCheckWorkflow(): string {
  return `name: Check IaC manifest

on:
  pull_request:
  push:
    branches:
      - main

permissions:
  contents: read

jobs:
  validate:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - name: Checkout repository
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false

      - name: Install verified bunny-edge-scripts CLI and validate manifest
        env:
          GH_TOKEN: \${{ github.token }}
          BUNNY_EDGE_SCRIPTS_VERIFY_ATTESTATION: "1"
        run: |
          version=\$(jq -er '([.scripts[] | select(.artifact | startswith("ghcr.io/zimme/bunny-edge-scripts-")) | .version][0]) // .scripts[0].version' bunny-edge-scripts.json)
          case "\$version" in
            ""|*[!0-9A-Za-z._-]*)
              echo "Invalid release version in bunny-edge-scripts.json: \$version" >&2
              exit 1
              ;;
          esac
          export BUNNY_EDGE_SCRIPTS_VERSION="\$version"
          curl -fsSL "https://raw.githubusercontent.com/zimme/bunny-edge-scripts/refs/tags/\${version}/scripts/install.sh" | sh
          "\$HOME/.local/bin/bunny-edge-scripts" --validate bunny-edge-scripts.json --json
`;
}

export function generateCheckUpdatesWorkflow(): string {
  return `name: Check for Bunny Edge Scripts updates

on:
  schedule:
    - cron: "0 9 * * 1"
  workflow_dispatch:

permissions:
  contents: read

jobs:
  check-updates:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      contents: write
      pull-requests: write
    steps:
      - name: Checkout repository
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false

      - name: Check latest stable release and open update PR
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          set -eu
          tag="\$(gh release view --repo zimme/bunny-edge-scripts --json tagName --jq '.tagName' 2>/dev/null || true)"
          if [ -z "\$tag" ]; then
            echo "No stable release published yet; skipping update check."
            exit 0
          fi
          case "\$tag" in
            *[!0-9A-Za-z._-]*)
              echo "Unexpected release tag: \$tag" >&2
              exit 1
              ;;
          esac
          tmp="\$(mktemp -d)"
          trap 'rm -rf "\$tmp"' EXIT
          gh release download "\$tag" --repo zimme/bunny-edge-scripts --pattern "oci-digests.json" --dir "\$tmp"
          gh attestation verify "\$tmp/oci-digests.json" --repo zimme/bunny-edge-scripts
          jq --slurpfile rel "\$tmp/oci-digests.json" --arg ver "\$tag" '
            .scripts |= map(
              . as \$s |
              (\$rel[0].artifacts | map(select((.ref | split(":")[0]) == \$s.artifact)) | .[0]) as \$match |
              if \$match then .version = \$ver | .digest = \$match.digest else . end
            )
          ' bunny-edge-scripts.json > "\$tmp/bunny-edge-scripts.json"
          mv "\$tmp/bunny-edge-scripts.json" bunny-edge-scripts.json
          if git diff --quiet bunny-edge-scripts.json; then
            echo "Already up to date with \$tag."
            exit 0
          fi
          branch="chore/update-bunny-edge-scripts-\${tag}"
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git checkout -b "\$branch"
          git add bunny-edge-scripts.json
          git commit -m "chore(deps): update bunny-edge-scripts to \${tag}"
          gh auth setup-git
          git push --force-with-lease origin "\$branch"
          existing="\$(gh pr list --head "\$branch" --state open --json number --jq 'length')"
          if [ "\$existing" -eq 0 ]; then
            gh pr create \\
              --head "\$branch" \\
              --title "chore(deps): update bunny-edge-scripts to \${tag}" \\
              --body "Automated update to verified stable release \\\`\${tag}\\\` using attested \\\`oci-digests.json\\\`. Review the diff, merge when CI passes, and push a CalVer tag to deploy."
          fi
`;
}

function generateGitignore(): string {
  return `.env
.env.*
!.env.example
.DS_Store
.bunny/
`;
}

function generateAgentsMd(): string {
  return `# AGENTS.md

Declarative Bunny Edge Scripts IaC repository managed via pull-based GitOps.

## Allowed Commands

- Offline validation:
  \`bunny-edge-scripts --validate bunny-edge-scripts.json --json\`
- Non-secret variable diff/apply (requires approval):
  \`bunny-edge-scripts --deploy bunny-edge-scripts.json --plan --bunny-profile <profile> --json\`
- Upgrade deployer script only (requires approval):
  \`bunny-edge-scripts --update-gitops --deployer-script-id <id> --bunny-profile <profile> --json\`
- Provision or rotate a DDNS client secret via a fixed sink:
  \`bunny-edge-scripts --provision-ddns-client --script-id <id> --username <name> --bunny-profile <profile> --sink <file|ssh|pass|op|keychain|terminal>\`

## Boundaries

- Never commit Bunny API keys, \`DDNS_CLIENTS\` secrets, webhook secrets, or
  tokens to Git or GitHub Actions secrets.
- Never use Terraform, OpenTofu, remote state buckets, or secret-echoing shell
  commands.
- Day-1+ code and digest updates deploy on pushed CalVer (\`YYYY.MM.DD\`) or
  SemVer tags.
- Load \`.agents/skills/setup-bunny-edge-scripts/SKILL.md\` for the full setup and
  operations workflow.
`;
}

function generateConsumerSkillMd(): string {
  return `---
name: setup-bunny-edge-scripts
description: Validate, bootstrap, and operate this declarative Bunny Edge Scripts IaC repository safely.
---

# Operate Bunny Edge Scripts IaC

- Inspect local tools (\`bunny-edge-scripts\`, \`bunny\`, \`gh\`) without printing
  secrets or inspecting unauthorized Bunny profiles.
- Edit \`bunny-edge-scripts.json\` for version upgrades, GHCR OCI SHA-256 digests,
  and non-secret variables; validate with
  \`bunny-edge-scripts --validate bunny-edge-scripts.json --json\`.
- Never commit secrets to Git or GitHub Actions, never run Terraform/OpenTofu,
  and never run secret-producing shell commands (such as \`bunny config show\` or
  raw \`POST /apikey/scoped\`).
- Run \`--initial-setup\`, \`--deploy\`, \`--update-gitops\`, and
  \`--provision-ddns-client\` only with explicit human approval and the authorized
  \`--bunny-profile\`.
- For private repos, \`--initial-setup\` captures a read-only GitHub token via a
  one-shot local loopback browser form (pass \`--public-repo\` when public).
- Deploy Day-1+ updates by merging a PR and pushing a CalVer (\`YYYY.MM.DD\`) or
  SemVer tag.
`;
}

function generateReadme(options: ScaffoldOptions): string {
  const intro =
    `Declarative multi-script deployment repository for \`${options.repo}\`.`;
  const wrappedIntro = intro.length > 80
    ? `Declarative multi-script deployment repository for\n\`${options.repo}\`.`
    : intro;
  return `# Bunny Edge Scripts IaC

${wrappedIntro}

## Files

- \`bunny-edge-scripts.json\`: Desired Edge Script versions, GHCR OCI SHA-256
  digests, and non-secret environment variables.
- \`.github/workflows/check.yml\`: Secret-free pull-request validation.
- \`.github/workflows/check-updates.yml\`: Weekly attested update check.
- \`AGENTS.md\` and \`.agents/skills/setup-bunny-edge-scripts/SKILL.md\`: AI agent
  instructions and credential boundaries.

## Day-0 Setup

1. Install the verified \`bunny-edge-scripts\` CLI.
2. Authenticate the \`bunny\` CLI profile you want to authorize.
3. Run (add \`--public-repo\` if this repository is public):

\`\`\`sh
bunny-edge-scripts --initial-setup \\
  --manifest bunny-edge-scripts.json \\
  --bunny-profile <profile> \\
  --json
\`\`\`

## Day-1+ Updates

Update \`version\`, \`digest\`, or non-secret \`variables\` in
\`bunny-edge-scripts.json\`, open a PR, merge to \`main\`, and push a CalVer tag
(for example \`2026.12.29\`). The pull-based GitOps Edge Script verifies the
signed webhook, fetches this manifest at the exact commit SHA, verifies each
GHCR OCI bundle digest, updates code and variables, and publishes.
`;
}

function generateLicense(): string {
  return `MIT License

Copyright (c) 2026 zimme

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
}

async function ensureWritableDir(
  directory: string,
  force: boolean,
): Promise<void> {
  try {
    const info = await Deno.lstat(directory);
    if (info.isSymlink) {
      throw new Error(`Target directory "${directory}" cannot be a symlink.`);
    }
    let count = 0;
    for await (const _ of Deno.readDir(directory)) {
      count += 1;
      break;
    }
    if (count > 0 && !force) {
      throw new Error(
        `Directory "${directory}" already exists and is not empty. Use --force.`,
      );
    }
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      await Deno.mkdir(directory, { recursive: true });
      return;
    }
    throw error;
  }
}

async function rejectSymlink(
  directory: string,
  relativePath: string,
): Promise<void> {
  let current = directory;
  for (const part of relativePath.split("/")) {
    current = `${current}/${part}`;
    try {
      const info = await Deno.lstat(current);
      if (info.isSymlink) {
        throw new Error(`Refusing to write through symlink "${current}".`);
      }
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return;
      throw error;
    }
  }
}

export async function scaffoldIacRepo(
  options: ScaffoldOptions,
): Promise<ScaffoldResult> {
  if (!options.directory || options.directory.includes("\0")) {
    throw new Error("Target directory must be a valid non-empty path.");
  }
  const files: Array<{ path: string; content: string }> = [
    { path: "bunny-edge-scripts.json", content: buildManifestJson(options) },
    { path: ".github/workflows/check.yml", content: generateCheckWorkflow() },
    {
      path: ".github/workflows/check-updates.yml",
      content: generateCheckUpdatesWorkflow(),
    },
    { path: ".gitignore", content: generateGitignore() },
    { path: "AGENTS.md", content: generateAgentsMd() },
    {
      path: ".agents/skills/setup-bunny-edge-scripts/SKILL.md",
      content: generateConsumerSkillMd(),
    },
    { path: "README.md", content: generateReadme(options) },
    { path: "LICENSE", content: generateLicense() },
  ];

  if (!options.dryRun) {
    await ensureWritableDir(options.directory, options.force);
    for (const file of files) {
      await rejectSymlink(options.directory, file.path);
    }
    for (const file of files) {
      const target = `${options.directory}/${file.path}`;
      const parent = target.slice(0, target.lastIndexOf("/"));
      await Deno.mkdir(parent, { recursive: true });
      await Deno.writeTextFile(target, file.content);
    }
  }

  return {
    directory: options.directory,
    files: files.map((file) => file.path),
  };
}
