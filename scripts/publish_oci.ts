import { assertReleaseVersion } from "./release_version.ts";
import { sha256Hex } from "../packages/bunny-gitops/src/core.ts";

export const OCI_ARTIFACT_TYPE =
  "application/vnd.zimme.bunny-edge-script.v1+javascript";

export interface OciTarget {
  name: string;
  file: string;
  repository: string;
}

export interface OrasRunner {
  (
    args: string[],
  ): Promise<{ success: boolean; stdout: string; stderr: string }>;
}

export interface PublishOciOptions {
  version: string;
  repository: string;
  artifactsDir?: string;
  dryRun?: boolean;
  skipExisting?: boolean;
  runOras?: OrasRunner;
}

export function buildOciTargets(
  repository: string,
  artifactsDir: string,
): OciTarget[] {
  const normalized = repository.toLowerCase();
  return [
    {
      name: "ddns",
      file: `${artifactsDir}/bunny-ddns.js`,
      repository: `ghcr.io/${normalized}-ddns`,
    },
    {
      name: "gitops",
      file: `${artifactsDir}/bunny-gitops.js`,
      repository: `ghcr.io/${normalized}-gitops`,
    },
    {
      name: "gitops-core",
      file: `${artifactsDir}/bunny-gitops-core.js`,
      repository: `ghcr.io/${normalized}-gitops-core`,
    },
  ];
}

async function defaultRunOras(args: string[]) {
  const output = await new Deno.Command("oras", {
    args,
    stdout: "piped",
    stderr: "piped",
  }).output();
  return {
    success: output.success,
    stdout: new TextDecoder().decode(output.stdout),
    stderr: new TextDecoder().decode(output.stderr),
  };
}

export async function publishOciArtifacts(
  options: PublishOciOptions,
): Promise<
  Array<{ name: string; ref: string; digest: string; skipped: boolean }>
> {
  assertReleaseVersion(options.version);
  const artifactsDir = options.artifactsDir ?? ".release/artifacts";
  const runOras = options.runOras ?? defaultRunOras;
  const targets = buildOciTargets(options.repository, artifactsDir);
  const results: Array<{
    name: string;
    ref: string;
    digest: string;
    skipped: boolean;
  }> = [];

  for (const target of targets) {
    const bytes = await Deno.readFile(target.file);
    const localDigest = `sha256:${await sha256Hex(bytes)}`;
    const ref = `${target.repository}:${options.version}`;

    if (options.dryRun) {
      results.push({
        name: target.name,
        ref,
        digest: localDigest,
        skipped: true,
      });
      continue;
    }

    const existing = await runOras(["manifest", "fetch", "--descriptor", ref]);
    if (existing.success) {
      if (options.skipExisting) {
        const desc = JSON.parse(existing.stdout) as { digest?: string };
        results.push({
          name: target.name,
          ref,
          digest: desc.digest ?? localDigest,
          skipped: true,
        });
        continue;
      }
      throw new Error(`Refusing to overwrite existing OCI artifact ${ref}.`);
    }

    const push = await runOras([
      "push",
      "--artifact-type",
      OCI_ARTIFACT_TYPE,
      "--format",
      "json",
      ref,
      target.file,
    ]);
    if (!push.success) {
      throw new Error(`oras push ${ref} failed: ${push.stderr.trim()}`);
    }
    const pushed = JSON.parse(push.stdout) as { reference?: string };
    const digestMatch = pushed.reference?.match(/@(sha256:[0-9a-f]{64})$/);
    if (!digestMatch) {
      throw new Error(`oras push ${ref} did not return an immutable digest.`);
    }
    results.push({
      name: target.name,
      ref,
      digest: digestMatch[1],
      skipped: false,
    });
  }

  await Deno.writeTextFile(
    `${artifactsDir}/oci-digests.json`,
    `${
      JSON.stringify({ version: options.version, artifacts: results }, null, 2)
    }\n`,
  );
  return results;
}

if (import.meta.main) {
  const dryRun = Deno.args.includes("--dry-run");
  const skipExisting = Deno.args.includes("--skip-existing");
  const version = Deno.env.get("RELEASE_TAG")?.trim() ||
    (dryRun ? "1.0.0" : "");
  const repository = Deno.env.get("GITHUB_REPOSITORY")?.trim() ||
    "zimme/bunny-edge-scripts";
  if (!version) {
    throw new Error("RELEASE_TAG is required.");
  }
  const results = await publishOciArtifacts({
    version,
    repository,
    dryRun,
    skipExisting,
  });
  for (const item of results) {
    console.log(
      `${
        dryRun ? "[dry-run] " : item.skipped ? "[skipped] " : ""
      }${item.ref}@${item.digest}`,
    );
  }
}
