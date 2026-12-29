import assert from "node:assert/strict";
import { buildOciTargets, publishOciArtifacts } from "./publish_oci.ts";

Deno.test("buildOciTargets lowercases repository names", () => {
  const targets = buildOciTargets(
    "Zimme/Bunny-Edge-Scripts",
    ".release/artifacts",
  );
  assert.equal(targets[0].repository, "ghcr.io/zimme/bunny-edge-scripts-ddns");
  assert.equal(
    targets[1].repository,
    "ghcr.io/zimme/bunny-edge-scripts-gitops",
  );
  assert.equal(
    targets[2].repository,
    "ghcr.io/zimme/bunny-edge-scripts-gitops-core",
  );
});

Deno.test("publishOciArtifacts handles dry-run, skip-existing, and overwrite refusal", async () => {
  const dir = await Deno.makeTempDir({ prefix: "publish-oci-test-" });
  try {
    await Deno.writeTextFile(`${dir}/bunny-ddns.js`, "// ddns\n");
    await Deno.writeTextFile(`${dir}/bunny-gitops.js`, "// gitops\n");
    await Deno.writeTextFile(
      `${dir}/bunny-gitops-core.js`,
      "// gitops-core\n",
    );

    const dry = await publishOciArtifacts({
      version: "1.0.0",
      repository: "zimme/bunny-edge-scripts",
      artifactsDir: dir,
      dryRun: true,
    });
    assert.equal(dry.length, 3);
    assert.equal(dry[0].skipped, true);
    assert.equal(dry[2].name, "gitops-core");

    await assert.rejects(
      () =>
        publishOciArtifacts({
          version: "1.0.0",
          repository: "zimme/bunny-edge-scripts",
          artifactsDir: dir,
          runOras: () =>
            Promise.resolve({
              success: true,
              stdout: JSON.stringify({ digest: `sha256:${"a".repeat(64)}` }),
              stderr: "",
            }),
        }),
      /Refusing to overwrite/,
    );

    const skipped = await publishOciArtifacts({
      version: "1.0.0",
      repository: "zimme/bunny-edge-scripts",
      artifactsDir: dir,
      skipExisting: true,
      runOras: () =>
        Promise.resolve({
          success: true,
          stdout: JSON.stringify({ digest: `sha256:${"a".repeat(64)}` }),
          stderr: "",
        }),
    });
    assert.equal(skipped[0].skipped, true);
    assert.equal(skipped[0].digest, `sha256:${"a".repeat(64)}`);

    const pushedDigest = `sha256:${"b".repeat(64)}`;
    const pushed = await publishOciArtifacts({
      version: "1.0.0",
      repository: "zimme/bunny-edge-scripts",
      artifactsDir: dir,
      runOras: (args) => {
        if (args[0] === "manifest") {
          return Promise.resolve({
            success: false,
            stdout: "",
            stderr: "not found",
          });
        }
        return Promise.resolve({
          success: true,
          stdout: JSON.stringify({ reference: `ghcr.io/test@${pushedDigest}` }),
          stderr: "",
        });
      },
    });
    assert.equal(pushed[0].skipped, false);
    assert.equal(pushed[0].digest, pushedDigest);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
