import { sha256Hex } from "../packages/bunny-gitops/src/core.ts";

export const RELEASE_TARGETS = [
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
  "aarch64-apple-darwin",
  "x86_64-pc-windows-msvc",
] as const;

export interface BuildArtifactsOptions {
  outDir?: string;
  target?: string;
  allTargets?: boolean;
  skipCompile?: boolean;
  runDeno?: (args: string[]) => Promise<void>;
  runSmoke?: (binaryPath: string) => Promise<void>;
  verifyCore?: (bundlePath: string) => Promise<void>;
}

export interface BuiltArtifactsManifest {
  artifacts: Array<{ name: string; sha256: string; size: number }>;
}

const DEFAULT_OUT_DIR = ".release/artifacts";
const REQUIRED_CORE_EXPORTS = [
  "BunnyApiClient",
  "BunnyApiError",
  "PayloadTooLargeError",
  "createGitOpsHandler",
  "extractDeployTag",
  "fetchGitHubFile",
  "fetchOciArtifact",
  "resolveCommitSha",
  "SeenDeliveries",
  "SubrequestBudget",
  "SubrequestBudgetExhaustedError",
  "verifyGitHubSignature",
  "sha256Hex",
] as const;

if (import.meta.main) {
  let outDir = DEFAULT_OUT_DIR;
  let target: string | undefined;
  let allTargets = false;
  let skipCompile = false;

  for (let i = 0; i < Deno.args.length; i += 1) {
    const arg = Deno.args[i];
    if (arg === "--out-dir" && Deno.args[i + 1]) {
      outDir = Deno.args[++i];
    } else if (arg === "--target" && Deno.args[i + 1]) {
      target = Deno.args[++i];
    } else if (arg === "--all-targets") {
      allTargets = true;
    } else if (arg === "--skip-compile") {
      skipCompile = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const manifest = await buildReleaseArtifacts({
    outDir,
    target,
    allTargets,
    skipCompile,
  });
  console.log(
    `Built and checksummed ${manifest.artifacts.length} release artifacts in ${outDir}.`,
  );
}

export async function runDeno(args: string[]): Promise<void> {
  const status = await new Deno.Command("deno", {
    args,
    stderr: "inherit",
    stdout: "inherit",
  }).spawn().status;
  if (!status.success) {
    throw new Error(`deno ${args.join(" ")} failed.`);
  }
}

export async function writeChecksums(
  dir: string,
  fileNames: string[],
): Promise<BuiltArtifactsManifest> {
  const sorted = [...fileNames].sort();
  const lines: string[] = [];
  const artifacts: BuiltArtifactsManifest["artifacts"] = [];
  for (const name of sorted) {
    const bytes = await Deno.readFile(`${dir}/${name}`);
    const digest = await sha256Hex(bytes);
    lines.push(`${digest}  ${name}`);
    artifacts.push({
      name,
      sha256: `sha256:${digest}`,
      size: bytes.byteLength,
    });
  }
  await Deno.writeTextFile(`${dir}/SHA256SUMS`, `${lines.join("\n")}\n`);
  const manifest: BuiltArtifactsManifest = { artifacts };
  await Deno.writeTextFile(
    `${dir}/artifacts.json`,
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return manifest;
}

export function targetBinaryName(target?: string): string {
  return target
    ? `bunny-edge-scripts-${target}${target.includes("windows") ? ".exe" : ""}`
    : "bunny-edge-scripts";
}

export function compileAllowRunList(target?: string): string {
  const os = target?.includes("darwin")
    ? "darwin"
    : target?.includes("windows")
    ? "windows"
    : target?.includes("linux")
    ? "linux"
    : Deno.build.os;
  if (os === "darwin") return "bunny,gh,ssh,pass,op,security,open";
  if (os === "windows") return "bunny,gh,ssh,op";
  return "bunny,gh,ssh,pass,op,xdg-open";
}

export async function buildReleaseArtifacts(
  options: BuildArtifactsOptions = {},
): Promise<BuiltArtifactsManifest> {
  if (options.target && options.allTargets) {
    throw new Error("Cannot combine --target and --all-targets.");
  }

  const outDir = options.outDir ?? DEFAULT_OUT_DIR;
  const execDeno = options.runDeno ?? runDeno;
  const execSmoke = options.runSmoke ?? runSmokeChecks;
  const execVerifyCore = options.verifyCore ?? verifyCoreBundle;
  await Deno.mkdir(outDir, { recursive: true });

  await execDeno([
    "bundle",
    "--external",
    "@bunny.net/edgescript-sdk",
    "packages/bunny-ddns/src/main.js",
    "-o",
    `${outDir}/bunny-ddns.js`,
  ]);
  await execDeno([
    "bundle",
    "--external",
    "@bunny.net/edgescript-sdk",
    "packages/bunny-gitops/src/main.ts",
    "-o",
    `${outDir}/bunny-gitops.js`,
  ]);
  await execDeno([
    "bundle",
    "packages/bunny-gitops/src/core.ts",
    "-o",
    `${outDir}/bunny-gitops-core.js`,
  ]);
  await execVerifyCore(`${outDir}/bunny-gitops-core.js`);

  const files = [
    "bunny-ddns.js",
    "bunny-gitops.js",
    "bunny-gitops-core.js",
  ];

  if (!options.skipCompile) {
    const targetsToCompile: Array<string | undefined> = options.allTargets
      ? [undefined, ...RELEASE_TARGETS]
      : [options.target];

    for (const compileTarget of targetsToCompile) {
      const binaryName = targetBinaryName(compileTarget);
      const compileArgs = [
        "compile",
        "--allow-read",
        "--allow-write",
        "--allow-env",
        "--allow-net=api.bunny.net,127.0.0.1",
        `--allow-run=${compileAllowRunList(compileTarget)}`,
        "--include",
        `${outDir}/bunny-gitops.js`,
      ];
      if (compileTarget) {
        compileArgs.push("--target", compileTarget);
      }
      compileArgs.push(
        "-o",
        `${outDir}/${binaryName}`,
        "packages/bunny-edge-scripts/src/main.ts",
      );
      await execDeno(compileArgs);
      files.push(binaryName);

      if (!compileTarget) {
        await execSmoke(`${outDir}/${binaryName}`);
      }
    }
  }

  return await writeChecksums(outDir, files);
}

export async function verifyCoreBundle(bundlePath: string): Promise<void> {
  const source = await Deno.readTextFile(bundlePath);
  if (source.includes("@bunny.net/edgescript-sdk")) {
    throw new Error(
      `${bundlePath} must not import @bunny.net/edgescript-sdk.`,
    );
  }
  if (source.includes("node:")) {
    throw new Error(`${bundlePath} must not reference node: builtins.`);
  }
  if (
    /\bDeno\s*(?:\?\s*)?(?:\.|\[)/.test(source) ||
    /\bglobalThis\s*(?:\?\s*)?\.\s*Deno\b/.test(source) ||
    /\bglobalThis\s*(?:\?\s*\.\s*)?\[\s*["']Deno["']\s*\]/.test(source)
  ) {
    throw new Error(
      `${bundlePath} must not reference Deno runtime globals.`,
    );
  }
  const absPath = await Deno.realPath(bundlePath);
  const fileUrl = `file://${absPath.startsWith("/") ? "" : "/"}${
    absPath.replaceAll("\\", "/")
  }`;
  const mod = await import(fileUrl) as Record<string, unknown>;
  for (const name of REQUIRED_CORE_EXPORTS) {
    if (typeof mod[name] !== "function") {
      throw new Error(
        `${bundlePath} is missing expected exported function "${name}".`,
      );
    }
  }
}

async function runSmokeChecks(binaryPath: string): Promise<void> {
  for (
    const args of [
      ["--version", "--json"],
      ["--validate", "examples/iac-repo/bunny-edge-scripts.json", "--json"],
    ]
  ) {
    const output = await new Deno.Command(binaryPath, {
      args,
      stdout: "piped",
      stderr: "inherit",
    }).output();
    if (!output.success) {
      throw new Error(
        `CLI smoke check failed: ${binaryPath} ${args.join(" ")}`,
      );
    }
  }
}
