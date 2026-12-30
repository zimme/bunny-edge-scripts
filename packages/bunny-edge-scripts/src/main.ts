import { validateIacManifest } from "@zimme/bunny-gitops";
import { type BunnyTransport, openBunnyTransport } from "./bunny_transport.ts";
import { resolveDeployerCode } from "./embedded_deployer.ts";
import { captureGitHubTokenViaLoopback } from "./github_token.ts";
import {
  applyDeploy,
  initialSetup,
  parseGeoZones,
  planDeploy,
  provisionDdnsClient,
  setGitHubToken,
  updateGitOps,
  validateExistingClientsJson,
} from "./gitops_setup.ts";
import { defaultScaffoldOptions, scaffoldIacRepo } from "./scaffold.ts";
import { readSafeTextFile, type SinkTargetOptions } from "./secret_sinks.ts";
import { RELEASE_VERSION } from "./version.ts";

if (import.meta.main) {
  await main(Deno.args);
}

export function helpText(): string {
  return `bunny-edge-scripts ${RELEASE_VERSION}

Operator CLI for declarative Bunny Edge Scripts IaC repositories.

Usage:
  bunny-edge-scripts --version [--json]
  bunny-edge-scripts --validate <bunny-edge-scripts.json> [--json]
  bunny-edge-scripts --scaffold <dir> --repo <owner/repo> [options]
  bunny-edge-scripts --initial-setup --manifest <file> --bunny-profile <name> [--deployer-bundle <path>] [--geo-zones <list>] [--public-repo] [--no-browser] [--skip-webhook] [--json]
  bunny-edge-scripts --deploy <file> (--plan | --plan-hash <sha256:...>) --bunny-profile <name> [--json]
  bunny-edge-scripts --update-gitops --deployer-script-id <id> --bunny-profile <name> [--deployer-bundle <path>] [--json]
  bunny-edge-scripts --set-github-token --deployer-script-id <id> --bunny-profile <name> [--repo <owner/repo>] [--no-browser] [--json]
  bunny-edge-scripts --provision-ddns-client --script-id <id> --username <name> --sink <file|ssh|pass|op|keychain|terminal> [--existing-clients-file <path>] [options] [--json]
`;
}

function parseFlags(args: string[]): {
  flags: Set<string>;
  values: Map<string, string>;
} {
  const knownFlags = new Set([
    "--help",
    "-h",
    "--version",
    "--json",
    "--dry-run",
    "--force",
    "--yes",
    "-y",
    "--allow-all-hosts",
    "--initial-setup",
    "--plan",
    "--update-gitops",
    "--set-github-token",
    "--provision-ddns-client",
    "--public-repo",
    "--no-browser",
    "--skip-webhook",
  ]);
  const knownValueOptions = new Set([
    "--validate",
    "--scaffold",
    "--repo",
    "--allowed-hosts",
    "--allowed-zones",
    "--zone-ids",
    "--geo-zones",
    "--manifest",
    "--deploy",
    "--plan-hash",
    "--bunny-profile",
    "--deployer-bundle",
    "--deployer-script-id",
    "--script-id",
    "--username",
    "--sink",
    "--secret-file",
    "--ssh-host",
    "--remote-secret-path",
    "--pm-entry",
    "--existing-clients-file",
  ]);

  const flags = new Set<string>();
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (knownFlags.has(arg)) {
      flags.add(arg);
      continue;
    }
    if (knownValueOptions.has(arg)) {
      const next = args[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error(`Missing value for ${arg}.`);
      }
      values.set(arg, next);
      i += 1;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }
  return { flags, values };
}

function splitList(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  return raw.split(",").map((part) => part.trim()).filter(Boolean);
}

function requirePositiveInt(raw: string | undefined, name: string): number {
  if (!raw || !/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return Number(raw);
}

export interface MainDependencies {
  openTransport?: (options: { profile?: string }) => BunnyTransport;
  captureGitHubToken?: (
    options: { repo: string; openBrowser: boolean },
  ) => Promise<string>;
}

export async function main(
  args: string[],
  deps: MainDependencies = {},
): Promise<void> {
  const { flags, values } = parseFlags(args);
  const asJson = flags.has("--json");
  const openTransport = deps.openTransport ?? openBunnyTransport;

  if (flags.has("--help") || flags.has("-h") || args.length === 0) {
    console.log(helpText());
    return;
  }

  if (flags.has("--version")) {
    console.log(
      asJson
        ? JSON.stringify({ version: RELEASE_VERSION })
        : `bunny-edge-scripts ${RELEASE_VERSION}`,
    );
    return;
  }

  if (values.has("--validate")) {
    const path = values.get("--validate")!;
    const manifest = validateIacManifest(
      JSON.parse(await Deno.readTextFile(path)),
    );
    console.log(
      asJson
        ? JSON.stringify({
          ok: true,
          repo: manifest.repo,
          scripts: manifest.scripts.length,
        })
        : `Valid manifest for ${manifest.repo} (${manifest.scripts.length} scripts).`,
    );
    return;
  }

  if (values.has("--scaffold")) {
    const defaults = defaultScaffoldOptions();
    const result = await scaffoldIacRepo({
      ...defaults,
      directory: values.get("--scaffold")!,
      repo: values.get("--repo") ?? defaults.repo,
      allowedHosts: values.get("--allowed-hosts") ??
        (values.has("--allowed-zones") || flags.has("--allow-all-hosts")
          ? ""
          : defaults.allowedHosts),
      allowedZones: values.get("--allowed-zones") ?? "",
      zoneIds: values.get("--zone-ids") ?? "",
      allowAllHosts: flags.has("--allow-all-hosts"),
      force: flags.has("--force"),
      dryRun: flags.has("--dry-run"),
    });
    console.log(
      asJson
        ? JSON.stringify({ ok: true, ...result })
        : `Scaffolded ${result.files.length} files in ${result.directory}.`,
    );
    return;
  }

  if (flags.has("--initial-setup")) {
    const manifestPath = values.get("--manifest") ?? "bunny-edge-scripts.json";
    const manifest = validateIacManifest(
      JSON.parse(await Deno.readTextFile(manifestPath)),
    );
    const deployerCode = await resolveDeployerCode(
      values.get("--deployer-bundle"),
    );
    let githubReadToken = Deno.env.get("GITHUB_READ_TOKEN")?.trim() ||
      undefined;
    if (
      !githubReadToken &&
      !flags.has("--public-repo") &&
      !flags.has("--skip-webhook")
    ) {
      const capture = deps.captureGitHubToken ??
        ((opts) => captureGitHubTokenViaLoopback(opts));
      githubReadToken = await capture({
        repo: manifest.repo,
        openBrowser: !flags.has("--no-browser"),
      });
    }
    const transport = openTransport({
      profile: values.get("--bunny-profile"),
    });
    const result = await initialSetup({
      manifest,
      transport,
      deployerCode,
      githubReadToken,
      geoZones: parseGeoZones(values.get("--geo-zones")),
      skipWebhook: flags.has("--skip-webhook"),
    });
    console.log(asJson ? JSON.stringify(result) : result.safeAiHandoff);
    return;
  }

  if (values.has("--deploy")) {
    const manifest = validateIacManifest(
      JSON.parse(await Deno.readTextFile(values.get("--deploy")!)),
    );
    const transport = openTransport({
      profile: values.get("--bunny-profile"),
    });
    if (flags.has("--plan")) {
      const plan = await planDeploy(manifest, transport);
      console.log(JSON.stringify(plan, null, 2));
      return;
    }
    const planHash = values.get("--plan-hash");
    if (!planHash) {
      throw new Error("--deploy requires --plan or --plan-hash <sha256:...>.");
    }
    const applied = await applyDeploy({
      manifest,
      expectedPlanHash: planHash,
      transport,
    });
    console.log(JSON.stringify({ ok: true, ...applied }, null, 2));
    return;
  }

  if (flags.has("--update-gitops")) {
    const deployerScriptId = requirePositiveInt(
      values.get("--deployer-script-id"),
      "--deployer-script-id",
    );
    const deployerCode = await resolveDeployerCode(
      values.get("--deployer-bundle"),
    );
    const transport = openTransport({
      profile: values.get("--bunny-profile"),
    });
    const res = await updateGitOps({
      deployerScriptId,
      deployerCode,
      transport,
    });
    console.log(JSON.stringify(res));
    return;
  }

  if (flags.has("--set-github-token")) {
    const deployerScriptId = requirePositiveInt(
      values.get("--deployer-script-id"),
      "--deployer-script-id",
    );
    let token = Deno.env.get("GITHUB_READ_TOKEN")?.trim() || "";
    if (!token) {
      const repo = values.get("--repo");
      if (!repo) {
        throw new Error(
          "Provide --repo <owner/repo> for loopback browser capture, or set GITHUB_READ_TOKEN in a private terminal.",
        );
      }
      const capture = deps.captureGitHubToken ??
        ((opts) => captureGitHubTokenViaLoopback(opts));
      token = await capture({
        repo,
        openBrowser: !flags.has("--no-browser"),
      });
    }
    const transport = openTransport({
      profile: values.get("--bunny-profile"),
    });
    const res = await setGitHubToken({ deployerScriptId, token, transport });
    console.log(JSON.stringify(res));
    return;
  }

  if (flags.has("--provision-ddns-client")) {
    const scriptId = requirePositiveInt(
      values.get("--script-id"),
      "--script-id",
    );
    const username = values.get("--username");
    if (!username) {
      throw new Error("--provision-ddns-client requires --username <name>.");
    }
    const sinkKind = values.get("--sink");
    let sink: SinkTargetOptions;
    if (sinkKind === "file") {
      const path = values.get("--secret-file");
      if (!path) throw new Error("--sink file requires --secret-file <path>.");
      sink = { sink: "file" as const, path };
    } else if (sinkKind === "ssh") {
      const host = values.get("--ssh-host");
      const remotePath = values.get("--remote-secret-path");
      if (!host || !remotePath) {
        throw new Error(
          "--sink ssh requires --ssh-host <host> and --remote-secret-path <path>.",
        );
      }
      sink = { sink: "ssh" as const, host, remotePath };
    } else if (
      sinkKind === "pass" || sinkKind === "op" || sinkKind === "keychain"
    ) {
      const entry = values.get("--pm-entry");
      if (!entry) {
        throw new Error(`--sink ${sinkKind} requires --pm-entry <entry>.`);
      }
      sink = { sink: sinkKind, entry };
    } else if (sinkKind === "terminal") {
      sink = { sink: "terminal" as const };
    } else {
      throw new Error(
        "--sink must be one of: file, ssh, pass, op, keychain, terminal.",
      );
    }

    let existingClientsJson: string | undefined;
    const existingClientsFile = values.get("--existing-clients-file");
    if (existingClientsFile !== undefined) {
      const raw = await readSafeTextFile(existingClientsFile);
      validateExistingClientsJson(raw);
      existingClientsJson = raw;
    }

    const transport = openTransport({
      profile: values.get("--bunny-profile"),
    });

    const result = await provisionDdnsClient({
      scriptId,
      username,
      allowedHosts: splitList(values.get("--allowed-hosts")),
      allowedZones: splitList(values.get("--allowed-zones")),
      allowAllHosts: flags.has("--allow-all-hosts"),
      existingClientsJson,
      transport,
      sink,
    });
    console.log(JSON.stringify(result));
    return;
  }

  throw new Error("No command specified. Run with --help.");
}
