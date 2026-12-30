import { createHash } from "node:crypto";
import { dirname } from "node:path";
import {
  type BuildMetadata,
  EXPECTED_RELEASE_INPUT_FILES,
  UNIX_EXECUTABLE_FILES,
  verifyStagedChecksums,
} from "./prepare_release_inputs.ts";
import { assertReleaseVersion } from "./release_version.ts";

const REPO_RE = /^[^/\s]+\/[^/\s]+$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const SHA256_PREFIXED_RE = /^sha256:[0-9a-f]{64}$/;
const ARTIFACT_PREFIX = "release-inputs";

export interface SelectedArtifact {
  id: string;
  digest: string;
}

export interface SelectedArtifactsMap {
  "release-inputs": SelectedArtifact;
}

export interface FetchReleaseInputsResult {
  ciRun: string;
  runId: number;
  runAttempt: number;
  artifactAttempt: number;
  artifacts: SelectedArtifactsMap;
  build: BuildMetadata;
}

interface WorkflowRunRecord {
  id: number;
  event: string;
  head_branch: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  path: string;
  run_attempt: number;
  repository?: { id?: number };
  head_repository?: { id?: number };
}

interface ArtifactRecord {
  id: number;
  name?: string;
  expired: boolean;
  digest?: string | null;
  workflow_run?: {
    id?: number;
    repository_id?: number;
    head_repository_id?: number;
    head_branch?: string;
    head_sha?: string;
  };
}

export interface FetchReleaseInputsOptions {
  repository: string;
  repositoryId: number;
  commit: string;
  version: string;
  destination?: string;
  expected?: SelectedArtifactsMap;
  ghApiJson?: (path: string, field: string) => Promise<unknown[]>;
  ghDownloadArtifact?: (
    repository: string,
    artifactId: number,
    zipPath: string,
  ) => Promise<string>;
  runUnzip?: (args: string[]) => Promise<{ stdout: string }>;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

async function defaultGhApiJson(
  path: string,
  field: string,
): Promise<unknown[]> {
  const output = await new Deno.Command("gh", {
    args: ["api", "--paginate", "--slurp", path],
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!output.success) {
    const stderr = new TextDecoder().decode(output.stderr).trim();
    throw new Error(`gh api ${path} failed: ${stderr}`);
  }
  const pages = JSON.parse(new TextDecoder().decode(output.stdout)) as Array<
    Record<string, unknown>
  >;
  const items: unknown[] = [];
  for (const page of pages) {
    const list = page[field];
    if (!Array.isArray(list)) {
      throw new Error(`gh api ${path} response missing array field '${field}'`);
    }
    items.push(...list);
  }
  return items;
}

async function defaultGhDownloadArtifact(
  repository: string,
  artifactId: number,
  zipPath: string,
): Promise<string> {
  const child = new Deno.Command("gh", {
    args: ["api", `repos/${repository}/actions/artifacts/${artifactId}/zip`],
    stdout: "piped",
    stderr: "piped",
  }).spawn();

  const file = await Deno.open(zipPath, {
    write: true,
    create: true,
    truncate: true,
  });
  const hash = createHash("sha256");
  const stderrChunks: Uint8Array[] = [];
  const stderrReader = (async () => {
    const reader = child.stderr.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      stderrChunks.push(value);
    }
  })();

  try {
    const reader = child.stdout.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      hash.update(value);
      let offset = 0;
      while (offset < value.byteLength) {
        offset += await file.write(value.subarray(offset));
      }
    }
  } finally {
    file.close();
  }

  await stderrReader;
  const status = await child.status;
  if (!status.success) {
    const decoder = new TextDecoder();
    const stderr = stderrChunks.map((chunk) =>
      decoder.decode(chunk, { stream: true })
    ).join("") + decoder.decode();
    throw new Error(
      `gh api download artifact ${artifactId} failed: ${stderr.trim()}`,
    );
  }
  return `sha256:${hash.digest("hex")}`;
}

async function defaultRunUnzip(args: string[]): Promise<{ stdout: string }> {
  const output = await new Deno.Command("unzip", {
    args,
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!output.success) {
    const stderr = new TextDecoder().decode(output.stderr).trim();
    throw new Error(`unzip ${args.join(" ")} failed: ${stderr}`);
  }
  return { stdout: new TextDecoder().decode(output.stdout) };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function assertExpectedMatches(
  expected: SelectedArtifactsMap,
  selected: SelectedArtifactsMap,
): void {
  const expectedKeys = Object.keys(expected).sort();
  if (expectedKeys.length !== 1 || expectedKeys[0] !== ARTIFACT_PREFIX) {
    throw new Error("Selected CI artifact changed since release preflight");
  }
  const exp = expected[ARTIFACT_PREFIX];
  const sel = selected[ARTIFACT_PREFIX];
  if (!exp || exp.id !== sel.id || exp.digest !== sel.digest) {
    throw new Error("Selected CI artifact changed since release preflight");
  }
}

function validateZipEntryNames(stdout: string): void {
  const entries = stdout.split(/\r?\n/).filter((line) => line.length > 0);
  const seen = new Set<string>();
  for (const entry of entries) {
    if (
      entry.includes("/") ||
      entry.includes("\\") ||
      entry === "." ||
      entry === ".." ||
      entry.includes("..")
    ) {
      throw new Error(`Unexpected CI artifact path entry: ${entry}`);
    }
    if (seen.has(entry)) {
      throw new Error(`Duplicate CI artifact entry: ${entry}`);
    }
    seen.add(entry);
  }
  const sorted = [...seen].sort();
  if (
    sorted.length !== EXPECTED_RELEASE_INPUT_FILES.length ||
    sorted.some((name, index) => name !== EXPECTED_RELEASE_INPUT_FILES[index])
  ) {
    throw new Error("Unexpected CI artifact contents");
  }
}

function assertBuildMetadataMatches(
  build: unknown,
  expected: {
    commit: string;
    version: string;
    runId: number;
    artifactAttempt: number;
    checksumsSha256: string;
  },
): BuildMetadata {
  if (!build || typeof build !== "object") {
    throw new Error(
      "CI build metadata does not match the tagged commit and selected attempt",
    );
  }
  const record = build as Record<string, unknown>;
  if (
    record.commit !== expected.commit ||
    record.version !== expected.version ||
    record.run_id !== expected.runId ||
    record.run_attempt !== expected.artifactAttempt ||
    record.checksums_sha256 !== expected.checksumsSha256
  ) {
    throw new Error(
      "CI build metadata does not match the tagged commit and selected attempt",
    );
  }
  return {
    commit: record.commit,
    version: record.version,
    run_id: record.run_id,
    run_attempt: record.run_attempt,
    checksums_sha256: record.checksums_sha256,
  };
}

export async function fetchReleaseInputs(
  options: FetchReleaseInputsOptions,
): Promise<FetchReleaseInputsResult> {
  if (!REPO_RE.test(options.repository)) {
    throw new Error(`Invalid repository name: ${options.repository}`);
  }
  if (!isPositiveSafeInt(options.repositoryId)) {
    throw new Error(`Invalid repository ID: ${options.repositoryId}`);
  }
  if (!COMMIT_SHA_RE.test(options.commit)) {
    throw new Error(`Invalid commit SHA: ${options.commit}`);
  }
  assertReleaseVersion(options.version);

  const ghApiJson = options.ghApiJson ?? defaultGhApiJson;
  const ghDownloadArtifact = options.ghDownloadArtifact ??
    defaultGhDownloadArtifact;
  const runUnzip = options.runUnzip ?? defaultRunUnzip;

  const runsPath =
    `repos/${options.repository}/actions/workflows/ci.yml/runs?event=push&branch=main&status=success&head_sha=${options.commit}&per_page=100`;
  const runs =
    (await ghApiJson(runsPath, "workflow_runs")) as WorkflowRunRecord[];

  const eligible = runs.filter((run) =>
    run &&
    run.event === "push" &&
    run.head_branch === "main" &&
    run.head_sha === options.commit &&
    run.status === "completed" &&
    run.conclusion === "success" &&
    typeof run.path === "string" &&
    run.path.split("@", 1)[0] === ".github/workflows/ci.yml" &&
    run.repository?.id === options.repositoryId &&
    run.head_repository?.id === options.repositoryId
  );

  if (eligible.length === 0) {
    throw new Error(`No successful main CI push for ${options.commit}`);
  }

  const run = eligible.reduce((best, current) =>
    current.id > best.id ? current : best
  );
  const runId = run.id;
  const runAttempt = run.run_attempt;
  if (!isPositiveSafeInt(runId)) {
    throw new Error(`Invalid CI run ID ${runId}`);
  }
  if (!isPositiveSafeInt(runAttempt)) {
    throw new Error(`Invalid CI run attempt ${runAttempt} in CI run ${runId}`);
  }

  const artifactsPath =
    `repos/${options.repository}/actions/runs/${runId}/artifacts?per_page=100`;
  const allArtifacts = (await ghApiJson(
    artifactsPath,
    "artifacts",
  )) as ArtifactRecord[];

  const namePattern = new RegExp(
    `^${escapeRegExp(ARTIFACT_PREFIX)}-${
      escapeRegExp(options.commit)
    }-([1-9][0-9]*)$`,
  );
  const zeroName = `${ARTIFACT_PREFIX}-${options.commit}-0`;
  const candidates = new Map<number, ArtifactRecord>();

  for (const artifact of allArtifacts) {
    if (!artifact || artifact.expired !== false) continue;
    const wf = artifact.workflow_run;
    if (
      !wf ||
      wf.id !== runId ||
      wf.repository_id !== options.repositoryId ||
      wf.head_repository_id !== options.repositoryId ||
      wf.head_branch !== "main" ||
      wf.head_sha !== options.commit
    ) {
      continue;
    }
    const name = artifact.name ?? "";
    if (name === zeroName) {
      throw new Error(
        `Invalid attempt 0 artifact ${name} in CI run ${runId}`,
      );
    }
    const match = name.match(namePattern);
    if (!match) continue;

    const artifactAttempt = Number(match[1]);
    if (artifactAttempt > runAttempt) {
      throw new Error(
        `Expected one unexpired, digest-verified ${ARTIFACT_PREFIX}-${options.commit}-1..${runAttempt} in CI run ${runId}; found future attempt ${artifactAttempt}`,
      );
    }
    if (
      typeof artifact.digest !== "string" ||
      !SHA256_PREFIXED_RE.test(artifact.digest)
    ) {
      throw new Error(
        `Expected one unexpired, digest-verified ${name} in CI run ${runId}`,
      );
    }
    if (candidates.has(artifactAttempt)) {
      throw new Error(`Duplicate unexpired ${name} in CI run ${runId}`);
    }
    candidates.set(artifactAttempt, artifact);
  }

  if (candidates.size === 0) {
    throw new Error(
      `Expected one unexpired, digest-verified ${ARTIFACT_PREFIX}-${options.commit}-1..${runAttempt} in CI run ${runId}`,
    );
  }

  const artifactAttempt = Math.max(...candidates.keys());
  const artifact = candidates.get(artifactAttempt)!;
  const selected: SelectedArtifactsMap = {
    "release-inputs": {
      id: String(artifact.id),
      digest: artifact.digest!,
    },
  };

  if (options.expected !== undefined) {
    assertExpectedMatches(options.expected, selected);
  }

  let destinationParent: string | undefined;
  if (options.destination !== undefined) {
    try {
      await Deno.stat(options.destination);
      throw new Error(`Destination already exists: ${options.destination}`);
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) {
        throw error;
      }
    }
    destinationParent = dirname(options.destination);
    await Deno.mkdir(destinationParent, { recursive: true });
  }

  const stagingDir = await Deno.makeTempDir({
    dir: destinationParent,
    prefix: ".release-inputs-stage-",
  });
  let build: BuildMetadata;
  try {
    const zipPath = `${stagingDir}/artifact.zip`;
    const actualZipDigest = await ghDownloadArtifact(
      options.repository,
      artifact.id,
      zipPath,
    );
    if (actualZipDigest !== artifact.digest) {
      throw new Error(
        `CI artifact SHA-256 mismatch: expected ${artifact.digest}, got ${actualZipDigest}`,
      );
    }

    const listing = await runUnzip(["-Z1", zipPath]);
    validateZipEntryNames(listing.stdout);

    const extractedDir = `${stagingDir}/extracted`;
    await Deno.mkdir(extractedDir, { recursive: true });
    await runUnzip(["-qq", "-d", extractedDir, zipPath]);

    for (const name of EXPECTED_RELEASE_INPUT_FILES) {
      const info = await Deno.lstat(`${extractedDir}/${name}`);
      if (!info.isFile) {
        throw new Error(`Extracted CI artifact entry must be a file: ${name}`);
      }
    }

    const checksumsSha256 = await verifyStagedChecksums(extractedDir);
    const buildJson = JSON.parse(
      await Deno.readTextFile(`${extractedDir}/build.json`),
    ) as unknown;
    build = assertBuildMetadataMatches(buildJson, {
      commit: options.commit,
      version: options.version,
      runId,
      artifactAttempt,
      checksumsSha256,
    });

    if (options.destination !== undefined) {
      if (Deno.build.os !== "windows") {
        for (const name of UNIX_EXECUTABLE_FILES) {
          await Deno.chmod(`${extractedDir}/${name}`, 0o755);
        }
      }
      await Deno.rename(extractedDir, options.destination);
    }
  } finally {
    await Deno.remove(stagingDir, { recursive: true });
  }

  const ciRun = `${runId}/attempts/${runAttempt}`;
  console.log(
    `Verified CI run ${runId} attempt ${runAttempt}, ${ARTIFACT_PREFIX}=${
      selected[ARTIFACT_PREFIX].id
    }@attempt-${artifactAttempt} (${selected[ARTIFACT_PREFIX].digest})`,
  );
  return {
    ciRun,
    runId,
    runAttempt,
    artifactAttempt,
    artifacts: selected,
    build,
  };
}

if (import.meta.main) {
  let destination: string | undefined;
  let expectedFile: string | undefined;
  let resultFile: string | undefined;

  for (let i = 0; i < Deno.args.length; i += 1) {
    const arg = Deno.args[i];
    if (arg === "--out" && Deno.args[i + 1]) {
      destination = Deno.args[++i];
    } else if (arg === "--expected-file" && Deno.args[i + 1]) {
      expectedFile = Deno.args[++i];
    } else if (arg === "--result-file" && Deno.args[i + 1]) {
      resultFile = Deno.args[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const repository = Deno.env.get("GITHUB_REPOSITORY")?.trim() ?? "";
  const repositoryIdRaw = Deno.env.get("GITHUB_REPOSITORY_ID")?.trim() ?? "";
  const commit = Deno.env.get("GITHUB_SHA")?.trim() ?? "";
  const version = Deno.env.get("RELEASE_TAG")?.trim() ?? "";

  if (!/^[1-9][0-9]*$/.test(repositoryIdRaw)) {
    throw new Error("GITHUB_REPOSITORY_ID must be a positive integer.");
  }

  let expected: SelectedArtifactsMap | undefined;
  if (expectedFile) {
    expected = JSON.parse(
      await Deno.readTextFile(expectedFile),
    ) as SelectedArtifactsMap;
  } else if (Deno.env.get("EXPECTED_ARTIFACTS_JSON")) {
    expected = JSON.parse(
      Deno.env.get("EXPECTED_ARTIFACTS_JSON")!,
    ) as SelectedArtifactsMap;
  }

  if (destination !== undefined && expected === undefined) {
    throw new Error(
      "--out requires --expected-file or EXPECTED_ARTIFACTS_JSON.",
    );
  }

  const result = await fetchReleaseInputs({
    repository,
    repositoryId: Number(repositoryIdRaw),
    commit,
    version,
    destination,
    expected,
  });

  if (resultFile) {
    await Deno.mkdir(dirname(resultFile), { recursive: true });
    await Deno.writeTextFile(
      resultFile,
      `${
        JSON.stringify(
          {
            ci_run: result.ciRun,
            artifacts: result.artifacts,
            build: result.build,
          },
          null,
          2,
        )
      }\n`,
    );
  }
}
