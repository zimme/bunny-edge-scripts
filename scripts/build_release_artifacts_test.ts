import assert from "node:assert/strict";
import {
  buildReleaseArtifacts,
  compileAllowRunList,
  RELEASE_TARGETS,
  targetBinaryName,
  verifyCoreBundle,
  writeChecksums,
} from "./build_release_artifacts.ts";

const CORE_EXPORTS = [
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

function validCoreStub(extra = ""): string {
  const exports = CORE_EXPORTS.map((name) => `export function ${name}() {}`)
    .join("\n");
  return `${exports}\n${extra}\n`;
}

Deno.test("writeChecksums emits sorted SHA256SUMS and artifacts.json", async () => {
  const dir = await Deno.makeTempDir({ prefix: "build-artifacts-test-" });
  try {
    await Deno.writeTextFile(`${dir}/b.js`, "export const b = 2;\n");
    await Deno.writeTextFile(`${dir}/a.js`, "export const a = 1;\n");
    const manifest = await writeChecksums(dir, ["b.js", "a.js"]);
    assert.deepEqual(
      manifest.artifacts.map((a) => a.name),
      ["a.js", "b.js"],
    );
    const sums = (await Deno.readTextFile(`${dir}/SHA256SUMS`)).trim().split(
      "\n",
    );
    assert.equal(sums.length, 2);
    assert.equal(sums[0].endsWith("  a.js"), true);
    assert.equal(sums[1].endsWith("  b.js"), true);
    assert.equal(manifest.artifacts[0].sha256.startsWith("sha256:"), true);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("RELEASE_TARGETS and targetBinaryName match installer expectations", () => {
  assert.deepEqual([...RELEASE_TARGETS], [
    "x86_64-unknown-linux-gnu",
    "aarch64-unknown-linux-gnu",
    "aarch64-apple-darwin",
    "x86_64-pc-windows-msvc",
  ]);
  assert.equal(targetBinaryName(), "bunny-edge-scripts");
  assert.equal(
    targetBinaryName("x86_64-unknown-linux-gnu"),
    "bunny-edge-scripts-x86_64-unknown-linux-gnu",
  );
  assert.equal(
    targetBinaryName("x86_64-pc-windows-msvc"),
    "bunny-edge-scripts-x86_64-pc-windows-msvc.exe",
  );
  assert.equal(
    compileAllowRunList("aarch64-apple-darwin"),
    "bunny,gh,ssh,pass,op,security,open",
  );
  assert.equal(
    compileAllowRunList("x86_64-unknown-linux-gnu"),
    "bunny,gh,ssh,pass,op,xdg-open",
  );
  assert.equal(
    compileAllowRunList("x86_64-pc-windows-msvc"),
    "bunny,gh,ssh,op",
  );
});

Deno.test("buildReleaseArtifacts --all-targets compiles host + all targets and preserves oci-digests.json", async () => {
  const dir = await Deno.makeTempDir({ prefix: "build-all-targets-" });
  try {
    const existingDigests = JSON.stringify({
      version: "1.0.0",
      artifacts: [{ name: "ddns", digest: `sha256:${"a".repeat(64)}` }],
    });
    await Deno.writeTextFile(`${dir}/oci-digests.json`, existingDigests);

    const commands: string[][] = [];
    const smoked: string[] = [];
    const verified: string[] = [];

    const manifest = await buildReleaseArtifacts({
      outDir: dir,
      allTargets: true,
      runDeno: async (args) => {
        commands.push(args);
        const outIdx = args.indexOf("-o");
        const outPath = args[outIdx + 1];
        await Deno.writeTextFile(outPath, `// stub for ${args[0]}\n`);
      },
      runSmoke: (binaryPath) => {
        smoked.push(binaryPath);
        return Promise.resolve();
      },
      verifyCore: (bundlePath) => {
        verified.push(bundlePath);
        return Promise.resolve();
      },
    });

    assert.equal(commands.length, 3 + 1 + RELEASE_TARGETS.length);
    assert.deepEqual(smoked, [`${dir}/bunny-edge-scripts`]);
    assert.deepEqual(verified, [`${dir}/bunny-gitops-core.js`]);

    const expectedNames = [
      "bunny-ddns.js",
      "bunny-edge-scripts",
      "bunny-edge-scripts-aarch64-apple-darwin",
      "bunny-edge-scripts-aarch64-unknown-linux-gnu",
      "bunny-edge-scripts-x86_64-pc-windows-msvc.exe",
      "bunny-edge-scripts-x86_64-unknown-linux-gnu",
      "bunny-gitops-core.js",
      "bunny-gitops.js",
    ];
    assert.deepEqual(
      manifest.artifacts.map((a) => a.name),
      expectedNames,
    );

    const preserved = await Deno.readTextFile(`${dir}/oci-digests.json`);
    assert.equal(preserved, existingDigests);

    const sums = await Deno.readTextFile(`${dir}/SHA256SUMS`);
    for (const name of expectedNames) {
      assert.equal(sums.includes(`  ${name}`), true);
    }
    assert.equal(sums.includes("oci-digests.json"), false);

    await assert.rejects(
      () =>
        buildReleaseArtifacts({
          outDir: dir,
          target: "x86_64-unknown-linux-gnu",
          allTargets: true,
        }),
      /Cannot combine --target and --all-targets/,
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("verifyCoreBundle accepts a pure Web-Standards ESM bundle with all exports", async () => {
  const dir = await Deno.makeTempDir({ prefix: "verify-core-ok-" });
  try {
    const bundlePath = `${dir}/core.js`;
    await Deno.writeTextFile(
      bundlePath,
      validCoreStub(
        'export const digest = typeof crypto?.subtle?.digest === "function";',
      ),
    );
    await verifyCoreBundle(bundlePath);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("verifyCoreBundle rejects SDK, node:, Deno runtime globals, and missing exports", async () => {
  const dir = await Deno.makeTempDir({ prefix: "verify-core-bad-" });
  try {
    const rejectedCases: Array<{
      label: string;
      source: string;
      pattern: RegExp;
    }> = [
      {
        label: "@bunny.net/edgescript-sdk import",
        source: validCoreStub('import "@bunny.net/edgescript-sdk";'),
        pattern: /must not import @bunny\.net\/edgescript-sdk/,
      },
      {
        label: "node: builtin reference",
        source: validCoreStub('import "node:crypto";'),
        pattern: /must not reference node: builtins/,
      },
      {
        label: "Deno. property access",
        source: validCoreStub('const x = Deno.env.get("X");'),
        pattern: /must not reference Deno runtime globals/,
      },
      {
        label: "Deno?. optional property access",
        source: validCoreStub('const x = Deno?.env.get("X");'),
        pattern: /must not reference Deno runtime globals/,
      },
      {
        label: "Deno['env'] bracket access",
        source: validCoreStub('const x = Deno["env"];'),
        pattern: /must not reference Deno runtime globals/,
      },
      {
        label: "Deno?.['env'] optional bracket access",
        source: validCoreStub('const x = Deno?.["env"];'),
        pattern: /must not reference Deno runtime globals/,
      },
      {
        label: "globalThis.Deno?.env access",
        source: validCoreStub("const x = globalThis.Deno?.env;"),
        pattern: /must not reference Deno runtime globals/,
      },
      {
        label: "globalThis?.Deno access",
        source: validCoreStub("const x = globalThis?.Deno;"),
        pattern: /must not reference Deno runtime globals/,
      },
      {
        label: 'globalThis["Deno"] bracket access',
        source: validCoreStub('const x = globalThis["Deno"];'),
        pattern: /must not reference Deno runtime globals/,
      },
      {
        label: 'globalThis?.["Deno"] optional bracket access',
        source: validCoreStub('const x = globalThis?.["Deno"];'),
        pattern: /must not reference Deno runtime globals/,
      },
      {
        label: "missing required export",
        source: CORE_EXPORTS.slice(0, -1)
          .map((name) => `export function ${name}() {}`)
          .join("\n"),
        pattern: /is missing expected exported function "sha256Hex"/,
      },
    ];

    for (const [index, testCase] of rejectedCases.entries()) {
      const bundlePath = `${dir}/bad-${index}.js`;
      await Deno.writeTextFile(bundlePath, testCase.source);
      await assert.rejects(
        () => verifyCoreBundle(bundlePath),
        testCase.pattern,
        `Expected rejection for ${testCase.label}`,
      );
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("packages/bunny-gitops/src/core.ts remains free of SDK, node:, and Deno runtime globals", async () => {
  const source = await Deno.readTextFile("packages/bunny-gitops/src/core.ts");
  assert.equal(source.includes("@bunny.net/edgescript-sdk"), false);
  assert.equal(source.includes("node:"), false);
  assert.equal(/\bDeno\s*(?:\?\s*)?(?:\.|\[)/.test(source), false);
  assert.equal(/\bglobalThis\s*(?:\?\s*)?\.\s*Deno\b/.test(source), false);
  assert.equal(
    /\bglobalThis\s*(?:\?\s*\.\s*)?\[\s*["']Deno["']\s*\]/.test(source),
    false,
  );
});
