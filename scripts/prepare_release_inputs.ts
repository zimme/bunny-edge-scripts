import { createHash } from "node:crypto";
import { versionManifestPaths } from "./release_version.ts";

export const EXPECTED_BUILT_FILES = [
  "bunny-ddns.js",
  "bunny-edge-scripts",
  "bunny-edge-scripts-aarch64-apple-darwin",
  "bunny-edge-scripts-aarch64-unknown-linux-gnu",
  "bunny-edge-scripts-x86_64-pc-windows-msvc.exe",
  "bunny-edge-scripts-x86_64-unknown-linux-gnu",
  "bunny-gitops-core.js",
  "bunny-gitops.js",
] as const;

export const UNIX_EXECUTABLE_FILES = [
  "bunny-edge-scripts",
  "bunny-edge-scripts-aarch64-apple-darwin",
  "bunny-edge-scripts-aarch64-unknown-linux-gnu",
  "bunny-edge-scripts-x86_64-unknown-linux-gnu",
] as const;

export const EXPECTED_RELEASE_INPUT_FILES = [
  ...EXPECTED_BUILT_FILES,
  "SHA256SUMS",
  "artifacts.json",
  "build.json",
].sort() as readonly string[];

const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SHA256_PREFIXED_RE = /^sha256:[0-9a-f]{64}$/;
const DEFAULT_ARTIFACTS_DIR = ".release/artifacts";
const HASH_CHUNK_SIZE = 1024 * 1024;

export interface BuildMetadata {
  commit: string;
  version: string;
  run_id: number;
  run_attempt: number;
  checksums_sha256: string;
}

export interface StageReleaseInputsOptions {
  artifactsDir?: string;
  commit: string;
  version: string;
  runId: number;
  runAttempt: number;
}

export async function sha256FileHex(path: string): Promise<string> {
  const hash = createHash("sha256");
  const file = await Deno.open(path, { read: true });
  try {
    const buffer = new Uint8Array(HASH_CHUNK_SIZE);
    while (true) {
      const read = await file.read(buffer);
      if (read === null) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    file.close();
  }
  return hash.digest("hex");
}

function assertExpectedFileSet(
  actualNames: string[],
  sourceLabel: string,
): void {
  const expected = [...EXPECTED_BUILT_FILES].sort();
  const seen = new Set<string>();
  for (const name of actualNames) {
    if (seen.has(name)) {
      throw new Error(`${sourceLabel} contains duplicate entry: ${name}`);
    }
    seen.add(name);
  }
  const actual = [...seen].sort();
  if (
    actual.length !== expected.length ||
    actual.some((name, index) => name !== expected[index])
  ) {
    throw new Error(
      `${sourceLabel} entries do not match expected built artifacts.`,
    );
  }
}

async function assertRegularFile(path: string, label: string): Promise<number> {
  let info: Deno.FileInfo;
  try {
    info = await Deno.lstat(path);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new Error(`Missing required release input file: ${label}`);
    }
    throw error;
  }
  if (!info.isFile) {
    throw new Error(`Release input entry must be a regular file: ${label}`);
  }
  return info.size;
}

export async function verifyStagedChecksums(
  artifactsDir: string,
): Promise<string> {
  const sizes = new Map<string, number>();
  for (const name of EXPECTED_BUILT_FILES) {
    sizes.set(
      name,
      await assertRegularFile(`${artifactsDir}/${name}`, name),
    );
  }
  const checksumsPath = `${artifactsDir}/SHA256SUMS`;
  const manifestPath = `${artifactsDir}/artifacts.json`;
  await assertRegularFile(checksumsPath, "SHA256SUMS");
  await assertRegularFile(manifestPath, "artifacts.json");

  const checksumsText = await Deno.readTextFile(checksumsPath);
  const checksumsMap = new Map<string, string>();
  const checksumsNames: string[] = [];
  for (const rawLine of checksumsText.split(/\r?\n/)) {
    if (!rawLine) continue;
    const match = rawLine.match(/^([0-9a-f]{64}) {2}(.+)$/);
    if (!match) {
      throw new Error(`Invalid SHA256SUMS line: ${rawLine}`);
    }
    const [, hex, name] = match;
    checksumsNames.push(name);
    checksumsMap.set(name, hex);
  }
  assertExpectedFileSet(checksumsNames, "SHA256SUMS");

  const manifestRaw = JSON.parse(await Deno.readTextFile(manifestPath)) as {
    artifacts?: unknown;
  };
  if (
    !manifestRaw ||
    typeof manifestRaw !== "object" ||
    !Array.isArray(manifestRaw.artifacts)
  ) {
    throw new Error("artifacts.json must contain an artifacts array.");
  }
  const manifestMap = new Map<string, { sha256: string; size: number }>();
  const manifestNames: string[] = [];
  for (const entry of manifestRaw.artifacts) {
    if (!entry || typeof entry !== "object") {
      throw new Error("artifacts.json contains a non-object artifact entry.");
    }
    const record = entry as Record<string, unknown>;
    if (
      typeof record.name !== "string" ||
      typeof record.sha256 !== "string" ||
      !SHA256_PREFIXED_RE.test(record.sha256) ||
      typeof record.size !== "number" ||
      !Number.isSafeInteger(record.size) ||
      record.size < 0
    ) {
      throw new Error("artifacts.json contains an invalid artifact entry.");
    }
    manifestNames.push(record.name);
    manifestMap.set(record.name, {
      sha256: record.sha256,
      size: record.size,
    });
  }
  assertExpectedFileSet(manifestNames, "artifacts.json");

  for (const name of EXPECTED_BUILT_FILES) {
    const filePath = `${artifactsDir}/${name}`;
    const actualHex = await sha256FileHex(filePath);
    if (!SHA256_HEX_RE.test(actualHex)) {
      throw new Error(`Failed to compute SHA-256 for ${name}`);
    }
    const expectedHex = checksumsMap.get(name);
    if (actualHex !== expectedHex) {
      throw new Error(`SHA256SUMS mismatch for ${name}`);
    }
    const manifestEntry = manifestMap.get(name)!;
    if (`sha256:${actualHex}` !== manifestEntry.sha256) {
      throw new Error(`artifacts.json digest mismatch for ${name}`);
    }
    const actualSize = sizes.get(name)!;
    if (actualSize !== manifestEntry.size) {
      throw new Error(`artifacts.json size mismatch for ${name}`);
    }
  }

  return `sha256:${await sha256FileHex(checksumsPath)}`;
}

export async function readLockstepPackageVersion(
  repoRoot = ".",
): Promise<string> {
  const versions = new Map<string, string>();
  for (const relativePath of versionManifestPaths) {
    const manifest = JSON.parse(
      await Deno.readTextFile(`${repoRoot}/${relativePath}`),
    ) as { version?: unknown };
    if (typeof manifest.version !== "string" || !manifest.version.trim()) {
      throw new Error(`${relativePath} is missing a string version.`);
    }
    versions.set(relativePath, manifest.version.trim());
  }
  const unique = [...new Set(versions.values())];
  if (unique.length !== 1) {
    const details = [...versions.entries()]
      .map(([path, version]) => `${path}=${version}`)
      .join(", ");
    throw new Error(`Package versions are not in lockstep: ${details}`);
  }
  return unique[0];
}

function parsePositiveSafeInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${label} must be a positive safe integer.`);
  }
  return value;
}

export async function assertExactReleaseInputFiles(
  artifactsDir: string,
): Promise<void> {
  const actual: string[] = [];
  for await (const entry of Deno.readDir(artifactsDir)) {
    actual.push(entry.name);
  }
  actual.sort();
  const expected = [...EXPECTED_RELEASE_INPUT_FILES];
  const unexpected = actual.filter((name) => !expected.includes(name));
  const missing = expected.filter((name) => !actual.includes(name));
  if (unexpected.length > 0 || missing.length > 0) {
    const parts: string[] = [];
    if (unexpected.length > 0) {
      parts.push(`unexpected: ${unexpected.join(", ")}`);
    }
    if (missing.length > 0) {
      parts.push(`missing: ${missing.join(", ")}`);
    }
    throw new Error(
      `Release inputs directory ${artifactsDir} does not match expected files (${
        parts.join("; ")
      }).`,
    );
  }
}

export async function stageReleaseInputs(
  options: StageReleaseInputsOptions,
): Promise<BuildMetadata> {
  const artifactsDir = options.artifactsDir ?? DEFAULT_ARTIFACTS_DIR;
  if (!COMMIT_SHA_RE.test(options.commit)) {
    throw new Error(`Invalid commit SHA: ${options.commit}`);
  }
  if (!options.version || !options.version.trim()) {
    throw new Error("version must be a non-empty string.");
  }
  const runId = parsePositiveSafeInt(options.runId, "run_id");
  const runAttempt = parsePositiveSafeInt(options.runAttempt, "run_attempt");
  const checksumsSha256 = await verifyStagedChecksums(artifactsDir);

  const metadata: BuildMetadata = {
    commit: options.commit,
    version: options.version.trim(),
    run_id: runId,
    run_attempt: runAttempt,
    checksums_sha256: checksumsSha256,
  };
  await Deno.writeTextFile(
    `${artifactsDir}/build.json`,
    `${JSON.stringify(metadata, null, 2)}\n`,
  );
  await assertExactReleaseInputFiles(artifactsDir);
  return metadata;
}

if (import.meta.main) {
  let artifactsDir = DEFAULT_ARTIFACTS_DIR;
  for (let i = 0; i < Deno.args.length; i += 1) {
    const arg = Deno.args[i];
    if (arg === "--artifacts-dir" && Deno.args[i + 1]) {
      artifactsDir = Deno.args[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const commit = Deno.env.get("GITHUB_SHA")?.trim() ?? "";
  const runIdRaw = Deno.env.get("GITHUB_RUN_ID")?.trim() ?? "";
  const runAttemptRaw = Deno.env.get("GITHUB_RUN_ATTEMPT")?.trim() ?? "";
  if (!/^[1-9][0-9]*$/.test(runIdRaw)) {
    throw new Error("GITHUB_RUN_ID must be a positive integer.");
  }
  if (!/^[1-9][0-9]*$/.test(runAttemptRaw)) {
    throw new Error("GITHUB_RUN_ATTEMPT must be a positive integer.");
  }

  const version = await readLockstepPackageVersion();
  const metadata = await stageReleaseInputs({
    artifactsDir,
    commit,
    version,
    runId: Number(runIdRaw),
    runAttempt: Number(runAttemptRaw),
  });
  console.log(
    `Staged release inputs in ${artifactsDir}/build.json (${metadata.version}, ${metadata.commit}, run ${metadata.run_id} attempt ${metadata.run_attempt}).`,
  );
}
