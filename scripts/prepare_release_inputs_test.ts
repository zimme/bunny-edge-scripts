import assert from "node:assert/strict";
import { writeChecksums } from "./build_release_artifacts.ts";
import {
  EXPECTED_BUILT_FILES,
  readLockstepPackageVersion,
  stageReleaseInputs,
  verifyStagedChecksums,
} from "./prepare_release_inputs.ts";

const VALID_COMMIT = "a".repeat(40);

async function createValidArtifactsDir(dir: string): Promise<void> {
  for (const name of EXPECTED_BUILT_FILES) {
    await Deno.writeTextFile(`${dir}/${name}`, `content:${name}\n`);
  }
  await writeChecksums(dir, [...EXPECTED_BUILT_FILES]);
}

Deno.test("stageReleaseInputs verifies checksums and writes build.json", async () => {
  const dir = await Deno.makeTempDir({ prefix: "stage-inputs-ok-" });
  try {
    await createValidArtifactsDir(dir);
    const metadata = await stageReleaseInputs({
      artifactsDir: dir,
      commit: VALID_COMMIT,
      version: "1.0.0-rc.4",
      runId: 123456,
      runAttempt: 2,
    });
    assert.equal(metadata.commit, VALID_COMMIT);
    assert.equal(metadata.version, "1.0.0-rc.4");
    assert.equal(metadata.run_id, 123456);
    assert.equal(metadata.run_attempt, 2);
    assert.match(metadata.checksums_sha256, /^sha256:[0-9a-f]{64}$/);

    const written = JSON.parse(await Deno.readTextFile(`${dir}/build.json`));
    assert.deepEqual(written, metadata);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("verifyStagedChecksums rejects mismatched checksum, missing file, and symlinks", async () => {
  const dir = await Deno.makeTempDir({ prefix: "stage-inputs-bad-" });
  try {
    await createValidArtifactsDir(dir);
    await Deno.writeTextFile(`${dir}/bunny-ddns.js`, "tampered\n");
    await assert.rejects(
      () => verifyStagedChecksums(dir),
      /SHA256SUMS mismatch/,
    );

    await Deno.remove(`${dir}/bunny-gitops.js`);
    await assert.rejects(
      () => verifyStagedChecksums(dir),
      /Missing required release input file: bunny-gitops\.js/,
    );

    await Deno.writeTextFile(`${dir}/real-file.js`, "real\n");
    await Deno.symlink(`${dir}/real-file.js`, `${dir}/bunny-gitops.js`);
    await assert.rejects(
      () => verifyStagedChecksums(dir),
      /must be a regular file: bunny-gitops\.js/,
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("stageReleaseInputs rejects invalid commit, run_id, and run_attempt", async () => {
  const dir = await Deno.makeTempDir({ prefix: "stage-inputs-args-" });
  try {
    await createValidArtifactsDir(dir);
    await assert.rejects(
      () =>
        stageReleaseInputs({
          artifactsDir: dir,
          commit: "not-a-sha",
          version: "1.0.0",
          runId: 1,
          runAttempt: 1,
        }),
      /Invalid commit SHA/,
    );
    await assert.rejects(
      () =>
        stageReleaseInputs({
          artifactsDir: dir,
          commit: VALID_COMMIT,
          version: "1.0.0",
          runId: 0,
          runAttempt: 1,
        }),
      /run_id must be a positive safe integer/,
    );
    await assert.rejects(
      () =>
        stageReleaseInputs({
          artifactsDir: dir,
          commit: VALID_COMMIT,
          version: "1.0.0",
          runId: 1,
          runAttempt: -1,
        }),
      /run_attempt must be a positive safe integer/,
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("stageReleaseInputs rejects stray files in artifactsDir", async () => {
  const dir = await Deno.makeTempDir({ prefix: "stage-inputs-stray-" });
  try {
    await createValidArtifactsDir(dir);
    await Deno.writeTextFile(`${dir}/oci-digests.json`, "{}\n");
    await assert.rejects(
      () =>
        stageReleaseInputs({
          artifactsDir: dir,
          commit: VALID_COMMIT,
          version: "1.0.0-rc.5",
          runId: 123456,
          runAttempt: 1,
        }),
      /unexpected: oci-digests\.json/,
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("readLockstepPackageVersion reads matching workspace versions", async () => {
  const version = await readLockstepPackageVersion(".");
  assert.ok(version.length > 0);
});
