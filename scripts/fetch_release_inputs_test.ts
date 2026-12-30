import assert from "node:assert/strict";
import { writeChecksums } from "./build_release_artifacts.ts";
import {
  fetchReleaseInputs,
  type SelectedArtifactsMap,
} from "./fetch_release_inputs.ts";
import {
  EXPECTED_BUILT_FILES,
  sha256FileHex,
  stageReleaseInputs,
  UNIX_EXECUTABLE_FILES,
} from "./prepare_release_inputs.ts";

const REPO = "zimme/bunny-edge-scripts";
const REPO_ID = 424242;
const COMMIT = "b".repeat(40);
const VERSION = "1.0.0-rc.4";
const RUN_ID = 9001;
const RUN_ATTEMPT = 2;

async function buildFixtureZip(
  zipPath: string,
  options: {
    commit?: string;
    version?: string;
    runId?: number;
    runAttempt?: number;
    tamperAfterChecksum?: boolean;
    tamperBuildChecksums?: boolean;
    extraFile?: string;
    omitFile?: string;
  } = {},
): Promise<string> {
  const dir = await Deno.makeTempDir({ prefix: "fetch-inputs-fixture-" });
  try {
    for (const name of EXPECTED_BUILT_FILES) {
      await Deno.writeTextFile(`${dir}/${name}`, `fixture:${name}\n`);
    }
    await writeChecksums(dir, [...EXPECTED_BUILT_FILES]);
    await stageReleaseInputs({
      artifactsDir: dir,
      commit: options.commit ?? COMMIT,
      version: options.version ?? VERSION,
      runId: options.runId ?? RUN_ID,
      runAttempt: options.runAttempt ?? 1,
    });
    if (options.tamperBuildChecksums) {
      const build = JSON.parse(await Deno.readTextFile(`${dir}/build.json`));
      build.checksums_sha256 = `sha256:${"0".repeat(64)}`;
      await Deno.writeTextFile(`${dir}/build.json`, JSON.stringify(build));
    }
    if (options.tamperAfterChecksum) {
      await Deno.writeTextFile(`${dir}/bunny-ddns.js`, "tampered!\n");
    }
    if (options.extraFile) {
      await Deno.writeTextFile(`${dir}/${options.extraFile}`, "extra\n");
    }
    if (options.omitFile) {
      await Deno.remove(`${dir}/${options.omitFile}`);
    }

    const entryNames: string[] = [];
    for await (const entry of Deno.readDir(dir)) {
      entryNames.push(entry.name);
    }
    entryNames.sort();
    const zipOut = await new Deno.Command("zip", {
      args: ["-q", zipPath, ...entryNames],
      cwd: dir,
      stdout: "piped",
      stderr: "piped",
    }).output();
    if (!zipOut.success) {
      throw new Error(`zip failed: ${new TextDecoder().decode(zipOut.stderr)}`);
    }
    return `sha256:${await sha256FileHex(zipPath)}`;
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

function makeRun(overrides: Record<string, unknown> = {}) {
  return {
    id: RUN_ID,
    event: "push",
    head_branch: "main",
    head_sha: COMMIT,
    status: "completed",
    conclusion: "success",
    path: ".github/workflows/ci.yml@refs/heads/main",
    run_attempt: RUN_ATTEMPT,
    repository: { id: REPO_ID },
    head_repository: { id: REPO_ID },
    ...overrides,
  };
}

function makeArtifact(
  id: number,
  name: string,
  digest: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    name,
    expired: false,
    digest,
    workflow_run: {
      id: RUN_ID,
      repository_id: REPO_ID,
      head_repository_id: REPO_ID,
      head_branch: "main",
      head_sha: COMMIT,
    },
    ...overrides,
  };
}

function copyZipRunner(sourceZip: string, overrideDigest?: string) {
  return async (_repo: string, _id: number, destZip: string) => {
    await Deno.copyFile(sourceZip, destZip);
    return overrideDigest ?? `sha256:${await sha256FileHex(destZip)}`;
  };
}

Deno.test("fetchReleaseInputs verifies preflight, selects highest attempt <= run_attempt, and extracts executables", async () => {
  const work = await Deno.makeTempDir({ prefix: "fetch-inputs-ok-" });
  try {
    const zip1 = `${work}/a1.zip`;
    const zip2 = `${work}/a2.zip`;
    const digest1 = await buildFixtureZip(zip1, { runAttempt: 1 });
    const digest2 = await buildFixtureZip(zip2, { runAttempt: 2 });

    const runs = [
      makeRun({ id: 9999, head_branch: "feature" }),
      makeRun({ id: 9998, event: "pull_request" }),
      makeRun({ id: 9997, conclusion: "failure" }),
      makeRun({ id: 9996, path: ".github/workflows/other.yml" }),
      makeRun({ id: 9995, head_repository: { id: 1 } }),
      makeRun({ id: RUN_ID }),
    ];
    const artifacts = [
      makeArtifact(101, `release-inputs-${COMMIT}-1`, digest1),
      makeArtifact(102, `release-inputs-${COMMIT}-2`, digest2),
    ];

    const preflight = await fetchReleaseInputs({
      repository: REPO,
      repositoryId: REPO_ID,
      commit: COMMIT,
      version: VERSION,
      ghApiJson: (_path, field) =>
        Promise.resolve(field === "workflow_runs" ? runs : artifacts),
      ghDownloadArtifact: copyZipRunner(zip2),
    });

    assert.equal(preflight.ciRun, `${RUN_ID}/attempts/${RUN_ATTEMPT}`);
    assert.equal(preflight.artifactAttempt, 2);
    assert.deepEqual(preflight.artifacts, {
      "release-inputs": { id: "102", digest: digest2 },
    });

    const dest = `${work}/extracted-out`;
    const extracted = await fetchReleaseInputs({
      repository: REPO,
      repositoryId: REPO_ID,
      commit: COMMIT,
      version: VERSION,
      destination: dest,
      expected: preflight.artifacts,
      ghApiJson: (_path, field) =>
        Promise.resolve(field === "workflow_runs" ? runs : artifacts),
      ghDownloadArtifact: copyZipRunner(zip2),
    });
    assert.equal(extracted.build.run_attempt, 2);
    for (const name of UNIX_EXECUTABLE_FILES) {
      const info = await Deno.stat(`${dest}/${name}`);
      assert.equal((info.mode! & 0o111) !== 0, true, `${name} should be exec`);
    }

    await assert.rejects(
      () =>
        fetchReleaseInputs({
          repository: REPO,
          repositoryId: REPO_ID,
          commit: COMMIT,
          version: VERSION,
          destination: dest,
          expected: preflight.artifacts,
          ghApiJson: (_path, field) =>
            Promise.resolve(field === "workflow_runs" ? runs : artifacts),
          ghDownloadArtifact: copyZipRunner(zip2),
        }),
      /Destination already exists/,
    );
  } finally {
    await Deno.remove(work, { recursive: true });
  }
});

Deno.test("fetchReleaseInputs rejects invalid runs, attempts, digests, duplicates, and expected mismatch", async () => {
  const work = await Deno.makeTempDir({ prefix: "fetch-inputs-rules-" });
  try {
    const zip = `${work}/ok.zip`;
    const digest = await buildFixtureZip(zip, { runAttempt: 1 });
    const goodRuns = [makeRun({ run_attempt: 1 })];

    await assert.rejects(
      () =>
        fetchReleaseInputs({
          repository: REPO,
          repositoryId: REPO_ID,
          commit: COMMIT,
          version: VERSION,
          ghApiJson: (_p, field) =>
            Promise.resolve(
              field === "workflow_runs"
                ? [makeRun({ head_branch: "dev" })]
                : [],
            ),
          ghDownloadArtifact: copyZipRunner(zip),
        }),
      /No successful main CI push/,
    );

    await assert.rejects(
      () =>
        fetchReleaseInputs({
          repository: REPO,
          repositoryId: REPO_ID,
          commit: COMMIT,
          version: VERSION,
          ghApiJson: (_p, field) =>
            Promise.resolve(
              field === "workflow_runs"
                ? goodRuns
                : [makeArtifact(1, `release-inputs-${COMMIT}-0`, digest)],
            ),
          ghDownloadArtifact: copyZipRunner(zip),
        }),
      /attempt 0/,
    );

    await assert.rejects(
      () =>
        fetchReleaseInputs({
          repository: REPO,
          repositoryId: REPO_ID,
          commit: COMMIT,
          version: VERSION,
          ghApiJson: (_p, field) =>
            Promise.resolve(
              field === "workflow_runs"
                ? goodRuns
                : [makeArtifact(1, `release-inputs-${COMMIT}-2`, digest)],
            ),
          ghDownloadArtifact: copyZipRunner(zip),
        }),
      /future attempt 2/,
    );

    await assert.rejects(
      () =>
        fetchReleaseInputs({
          repository: REPO,
          repositoryId: REPO_ID,
          commit: COMMIT,
          version: VERSION,
          ghApiJson: (_p, field) =>
            Promise.resolve(
              field === "workflow_runs" ? goodRuns : [
                makeArtifact(1, `release-inputs-${COMMIT}-1`, digest, {
                  expired: true,
                }),
              ],
            ),
          ghDownloadArtifact: copyZipRunner(zip),
        }),
      /Expected one unexpired/,
    );

    await assert.rejects(
      () =>
        fetchReleaseInputs({
          repository: REPO,
          repositoryId: REPO_ID,
          commit: COMMIT,
          version: VERSION,
          ghApiJson: (_p, field) =>
            Promise.resolve(
              field === "workflow_runs"
                ? goodRuns
                : [makeArtifact(1, `release-inputs-${COMMIT}-1`, "bad")],
            ),
          ghDownloadArtifact: copyZipRunner(zip),
        }),
      /digest-verified/,
    );

    await assert.rejects(
      () =>
        fetchReleaseInputs({
          repository: REPO,
          repositoryId: REPO_ID,
          commit: COMMIT,
          version: VERSION,
          ghApiJson: (_p, field) =>
            Promise.resolve(
              field === "workflow_runs" ? goodRuns : [
                makeArtifact(1, `release-inputs-${COMMIT}-1`, digest),
                makeArtifact(2, `release-inputs-${COMMIT}-1`, digest),
              ],
            ),
          ghDownloadArtifact: copyZipRunner(zip),
        }),
      /Duplicate unexpired/,
    );

    const wrongExpected: SelectedArtifactsMap = {
      "release-inputs": { id: "999", digest },
    };
    await assert.rejects(
      () =>
        fetchReleaseInputs({
          repository: REPO,
          repositoryId: REPO_ID,
          commit: COMMIT,
          version: VERSION,
          expected: wrongExpected,
          ghApiJson: (_p, field) =>
            Promise.resolve(
              field === "workflow_runs"
                ? goodRuns
                : [makeArtifact(1, `release-inputs-${COMMIT}-1`, digest)],
            ),
          ghDownloadArtifact: copyZipRunner(zip),
        }),
      /changed since release preflight/,
    );

    await assert.rejects(
      () =>
        fetchReleaseInputs({
          repository: REPO,
          repositoryId: REPO_ID,
          commit: COMMIT,
          version: VERSION,
          ghApiJson: (_p, field) =>
            Promise.resolve(
              field === "workflow_runs"
                ? goodRuns
                : [makeArtifact(1, `release-inputs-${COMMIT}-1`, digest)],
            ),
          ghDownloadArtifact: copyZipRunner(zip, `sha256:${"c".repeat(64)}`),
        }),
      /CI artifact SHA-256 mismatch/,
    );
  } finally {
    await Deno.remove(work, { recursive: true });
  }
});

Deno.test("fetchReleaseInputs rejects tampered contents, extra/missing entries, path traversal, and build.json mismatch", async () => {
  const work = await Deno.makeTempDir({ prefix: "fetch-inputs-zip-" });
  try {
    const goodRuns = [makeRun({ run_attempt: 1 })];
    const runWithZip = (zipPath: string, digest: string) =>
      fetchReleaseInputs({
        repository: REPO,
        repositoryId: REPO_ID,
        commit: COMMIT,
        version: VERSION,
        ghApiJson: (_p, field) =>
          Promise.resolve(
            field === "workflow_runs"
              ? goodRuns
              : [makeArtifact(1, `release-inputs-${COMMIT}-1`, digest)],
          ),
        ghDownloadArtifact: copyZipRunner(zipPath),
      });

    const tamperedZip = `${work}/tampered.zip`;
    const tamperedDigest = await buildFixtureZip(tamperedZip, {
      tamperAfterChecksum: true,
    });
    await assert.rejects(
      () => runWithZip(tamperedZip, tamperedDigest),
      /SHA256SUMS mismatch/,
    );

    const extraZip = `${work}/extra.zip`;
    const extraDigest = await buildFixtureZip(extraZip, {
      extraFile: "sneaky.txt",
    });
    await assert.rejects(
      () => runWithZip(extraZip, extraDigest),
      /Unexpected CI artifact contents/,
    );

    const missingZip = `${work}/missing.zip`;
    const missingDigest = await buildFixtureZip(missingZip, {
      omitFile: "bunny-ddns.js",
    });
    await assert.rejects(
      () => runWithZip(missingZip, missingDigest),
      /Unexpected CI artifact contents/,
    );

    const badBuildZip = `${work}/bad-build.zip`;
    const badBuildDigest = await buildFixtureZip(badBuildZip, {
      version: "2.0.0",
    });
    await assert.rejects(
      () => runWithZip(badBuildZip, badBuildDigest),
      /CI build metadata does not match/,
    );

    const badChecksumsZip = `${work}/bad-sums.zip`;
    const badChecksumsDigest = await buildFixtureZip(badChecksumsZip, {
      tamperBuildChecksums: true,
    });
    await assert.rejects(
      () => runWithZip(badChecksumsZip, badChecksumsDigest),
      /CI build metadata does not match/,
    );

    const traversalZip = `${work}/traversal.zip`;
    const traversalDigest = await buildFixtureZip(traversalZip);
    await assert.rejects(
      () =>
        fetchReleaseInputs({
          repository: REPO,
          repositoryId: REPO_ID,
          commit: COMMIT,
          version: VERSION,
          ghApiJson: (_p, field) =>
            Promise.resolve(
              field === "workflow_runs" ? goodRuns : [
                makeArtifact(1, `release-inputs-${COMMIT}-1`, traversalDigest),
              ],
            ),
          ghDownloadArtifact: copyZipRunner(traversalZip),
          runUnzip: () => Promise.resolve({ stdout: "../evil\n" }),
        }),
      /Unexpected CI artifact path entry/,
    );
  } finally {
    await Deno.remove(work, { recursive: true });
  }
});
