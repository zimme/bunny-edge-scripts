export interface MutationWitness {
  name: string;
  file: string;
  testFile: string;
  testFilter: string;
  target: string;
  replacement: string;
}

export interface CheckMutationsOptions {
  packageDir?: string;
  witnesses?: readonly MutationWitness[];
  verifyBaseline?: boolean;
  runDenoTest?: (
    cwd: string,
    args: string[],
  ) => Promise<{ success: boolean; output: string }>;
}

export interface MutationResult {
  name: string;
  killed: boolean;
}

export const DEFAULT_MUTATION_WITNESSES: readonly MutationWitness[] = [
  {
    name: "https-enforcement",
    file: "src/app.js",
    testFile: "tests/app.test.ts",
    testFilter: "requires HTTPS unless local insecure mode is enabled",
    target: [
      "function isSecureRequest(_request, url, config) {",
      "  if (config.allowInsecureHttp) {",
      "    return true;",
      "  }",
      "",
      '  return url.protocol === "https:";',
      "}",
    ].join("\n"),
    replacement: [
      "function isSecureRequest(_request, url, config) {",
      "  if (config.allowInsecureHttp) {",
      "    return true;",
      "  }",
      "",
      "  void url;",
      "  return true;",
      "}",
    ].join("\n"),
  },
  {
    name: "query-credentials",
    file: "src/app.js",
    testFile: "tests/app.test.ts",
    testFilter: "rejects query-string credentials",
    target: [
      "function hasQueryCredentials(url) {",
      '  const credentialKeys = ["user", "username", "password", "pass", "token"];',
      "  return [...url.searchParams.keys()].some((key) =>",
      "    credentialKeys.includes(key.toLowerCase())",
      "  );",
      "}",
    ].join("\n"),
    replacement: [
      "function hasQueryCredentials(url) {",
      "  void url;",
      "  return false;",
      "}",
    ].join("\n"),
  },
  {
    name: "deny-over-allow",
    file: "src/app.js",
    testFile: "tests/app.test.ts",
    testFilter: "deny lists win over allow lists",
    target: [
      "  if (matchesAny(hostname, config.deniedHosts)) {",
      "    return false;",
      "  }",
    ].join("\n"),
    replacement: [
      "  if (false && matchesAny(hostname, config.deniedHosts)) {",
      "    return false;",
      "  }",
    ].join("\n"),
  },
  {
    name: "fail-closed-is-hostname-allowed",
    file: "src/app.js",
    testFile: "tests/app.test.ts",
    testFilter:
      "isHostnameAllowed fails closed when allow-lists are empty without allowAllHosts",
    target: [
      "  if (",
      "    config.allowedHosts.length === 0 &&",
      "    config.allowedZones.length === 0 &&",
      "    config.allowAllHosts !== true",
      "  ) {",
      "    return false;",
      "  }",
    ].join("\n"),
    replacement: [
      "  if (false) {",
      "    return false;",
      "  }",
    ].join("\n"),
  },
  {
    name: "constant-time-client-secret",
    file: "src/app.js",
    testFile: "tests/clients.test.ts",
    testFilter:
      "authenticates the exact client username and secret without legacy fallback",
    target: [
      "  return client?.sharedSecrets.some((secret) =>",
      "      constantTimeEqual(credentials.password, secret)",
      "    )",
      "    ? client",
      "    : undefined;",
    ].join("\n"),
    replacement: [
      "  return client?.sharedSecrets.some(() => true)",
      "    ? client",
      "    : undefined;",
    ].join("\n"),
  },
  {
    name: "write-phase-subrequest-budget",
    file: "src/app.js",
    testFile: "tests/app.test.ts",
    testFilter: "reserves the remaining Bunny subrequest budget before writes",
    target: [
      "  if (",
      "    mutationCount > config.maxMutations ||",
      "    mutationCount > budget.remaining",
      "  ) {",
      '    return ddnsResponse([{ code: "numhost" }]);',
      "  }",
    ].join("\n"),
    replacement: [
      "  if (",
      "    mutationCount > config.maxMutations",
      "  ) {",
      '    return ddnsResponse([{ code: "numhost" }]);',
      "  }",
    ].join("\n"),
  },
  {
    name: "read-phase-subrequest-preflight",
    file: "src/app.js",
    testFile: "tests/app.test.ts",
    testFilter:
      "checks read-phase subrequest budget before fetching zone records",
    target: [
      "    if (selectedZones.size * addresses.values.length > budget.remaining) {",
      '      return ddnsResponse([{ code: "numhost" }]);',
      "    }",
    ].join("\n"),
    replacement: [
      "    if (false) {",
      '      return ddnsResponse([{ code: "numhost" }]);',
      "    }",
    ].join("\n"),
  },
  {
    name: "read-phase-exhaustion-numhost",
    file: "src/app.js",
    testFile: "tests/app.test.ts",
    testFilter:
      "returns numhost without writing when read-phase pagination exhausts subrequest budget",
    target: [
      "  } catch (error) {",
      "    if (error instanceof SubrequestBudgetExhaustedError) {",
      '      return ddnsResponse([{ code: "numhost" }]);',
      "    }",
      "    throw error;",
      "  }",
    ].join("\n"),
    replacement: [
      "  } catch (error) {",
      "    if (false) {",
      '      return ddnsResponse([{ code: "numhost" }]);',
      "    }",
      "    throw error;",
      "  }",
    ].join("\n"),
  },
  {
    name: "myip6-ipv4-rejection",
    file: "src/app.js",
    testFile: "tests/app.test.ts",
    testFilter:
      "validates myip6, ip alias, conflicts, and wildcard apex non-matching",
    target: [
      '  const myip6 = url.searchParams.get("myip6");',
      "  if (myip6) {",
      "    const address = classifyIpAddress(myip6);",
      "    if (!address || address.type !== DNS_RECORD_TYPE_AAAA) {",
      '      return { kind: "error", code: "badip" };',
      "    }",
      "    addresses.push(address);",
      "  }",
    ].join("\n"),
    replacement: [
      '  const myip6 = url.searchParams.get("myip6");',
      "  if (myip6) {",
      "    const address = classifyIpAddress(myip6);",
      "    if (!address) {",
      '      return { kind: "error", code: "badip" };',
      "    }",
      "    addresses.push(address);",
      "  }",
    ].join("\n"),
  },
  {
    name: "bunny-api-redirect-error",
    file: "src/app.js",
    testFile: "tests/app.test.ts",
    testFilter:
      "passes redirect error on every Bunny DNS request and cancels unconsumed bodies",
    target: [
      "  #fetch(url, init = {}) {",
      "    return this.#fetcher(url, {",
      "      ...init,",
      '      redirect: "error",',
      "    });",
      "  }",
    ].join("\n"),
    replacement: [
      "  #fetch(url, init = {}) {",
      "    return this.#fetcher(url, {",
      "      ...init,",
      "    });",
      "  }",
    ].join("\n"),
  },
];

export const GITOPS_MUTATION_WITNESSES: readonly MutationWitness[] = [
  {
    name: "gitops-hmac-signature",
    file: "src/core.ts",
    testFile: "tests/core.test.ts",
    testFilter: "verifyGitHubSignature validates HMAC-SHA256 strictly",
    target: "  return constantTimeEqual(expected, presented.toLowerCase());",
    replacement: "  void expected; void presented; return true;",
  },
  {
    name: "gitops-replay-rejection",
    file: "src/core.ts",
    testFile: "tests/core.test.ts",
    testFilter:
      "createGitOpsHandler enforces HTTPS, HMAC, replay only after auth, repo, and annotated tag peeling",
    target:
      '    if (!seenDeliveries.record(deliveryId)) {\n      return jsonResponse(409, { ok: false, error: "replay" });\n    }',
    replacement:
      '    if (false && !seenDeliveries.record(deliveryId)) {\n      return jsonResponse(409, { ok: false, error: "replay" });\n    }',
  },
  {
    name: "gitops-repo-allowlist",
    file: "src/core.ts",
    testFile: "tests/core.test.ts",
    testFilter:
      "createGitOpsHandler enforces HTTPS, HMAC, replay only after auth, repo, and annotated tag peeling",
    target:
      '    if (repository?.full_name !== config.repo) {\n      return jsonResponse(403, { ok: false, error: "repository mismatch" });\n    }',
    replacement:
      '    if (false && repository?.full_name !== config.repo) {\n      return jsonResponse(403, { ok: false, error: "repository mismatch" });\n    }',
  },
  {
    name: "gitops-oci-manifest-digest",
    file: "src/core.ts",
    testFile: "tests/core.test.ts",
    testFilter: "fetchOciArtifact rejects tampered manifest or blob digests",
    target:
      "  if (!constantTimeEqual(actualManifestHex, expectedManifestHex)) {",
    replacement:
      "  if (false && !constantTimeEqual(actualManifestHex, expectedManifestHex)) {",
  },
  {
    name: "gitops-oci-blob-digest",
    file: "src/core.ts",
    testFile: "tests/core.test.ts",
    testFilter: "fetchOciArtifact rejects tampered manifest or blob digests",
    target: "  if (!constantTimeEqual(actualBlobHex, expectedBlobHex)) {",
    replacement:
      "  if (false && !constantTimeEqual(actualBlobHex, expectedBlobHex)) {",
  },
  {
    name: "gitops-self-modification-guard",
    file: "src/reconciler.ts",
    testFile: "tests/reconciler.test.ts",
    testFilter:
      "reconcileEdgeScripts blocks self-modification and unallowed script IDs",
    target: "    if (script.script_id === config.selfScriptId) {",
    replacement: "    if (false && script.script_id === config.selfScriptId) {",
  },
  {
    name: "gitops-webhook-body-bound",
    file: "src/core.ts",
    testFile: "tests/core.test.ts",
    testFilter:
      "createGitOpsHandler bounds webhook body, merges extra response fields, and resolves annotated tag pushes",
    target:
      '      if (error instanceof PayloadTooLargeError) {\n        return jsonResponse(413, { ok: false, error: "payload too large" });\n      }',
    replacement:
      '      if (false && error instanceof PayloadTooLargeError) {\n        return jsonResponse(413, { ok: false, error: "payload too large" });\n      }',
  },
  {
    name: "gitops-reconciler-budget-preflight",
    file: "src/reconciler.ts",
    testFile: "tests/reconciler.test.ts",
    testFilter:
      "reconcileEdgeScripts preflights exact variable subrequests before writes",
    target: "  if (totalPlannedSubrequests > budget.remaining) {",
    replacement: "  if (false && totalPlannedSubrequests > budget.remaining) {",
  },
];

if (import.meta.main) {
  const ddnsResults = await checkMutations();
  const gitopsResults = await checkMutations({
    packageDir: "packages/bunny-gitops",
    witnesses: GITOPS_MUTATION_WITNESSES,
  });
  console.log(
    `All ${
      ddnsResults.length + gitopsResults.length
    } security mutation witnesses killed as expected.`,
  );
}

export async function checkMutations(
  options: CheckMutationsOptions = {},
): Promise<MutationResult[]> {
  const packageDir = options.packageDir ?? "packages/bunny-ddns";
  const witnesses = options.witnesses ?? DEFAULT_MUTATION_WITNESSES;
  const verifyBaseline = options.verifyBaseline ?? true;
  const runTest = options.runDenoTest ?? defaultRunDenoTest;

  if (witnesses.length === 0) {
    throw new Error("At least one mutation witness must be configured.");
  }

  const tempDir = await Deno.makeTempDir({ prefix: "bunny-mutations-" });
  try {
    await copyPackageSources(packageDir, tempDir);

    if (verifyBaseline) {
      const testFiles = [
        ...new Set(witnesses.map((witness) => witness.testFile)),
      ].sort();
      const baseline = await runTest(tempDir, [
        "test",
        "--allow-net=none",
        ...testFiles,
      ]);
      if (!baseline.success) {
        throw new Error(
          `Baseline tests in ${packageDir} failed before mutation:\n${baseline.output}`,
        );
      }
    }

    const originalCache = new Map<string, string>();
    const results: MutationResult[] = [];

    for (const witness of witnesses) {
      const targetPath = `${tempDir}/${witness.file}`;
      let original = originalCache.get(witness.file);
      if (original === undefined) {
        original = await Deno.readTextFile(targetPath);
        originalCache.set(witness.file, original);
      }

      const mutated = applyUniqueMutation(
        witness.name,
        witness.file,
        original,
        witness.target,
        witness.replacement,
      );

      await Deno.writeTextFile(targetPath, mutated);
      try {
        const result = await runTest(tempDir, [
          "test",
          "--allow-net=none",
          "--filter",
          witness.testFilter,
          witness.testFile,
        ]);
        if (result.success) {
          throw new Error(
            `Mutation witness "${witness.name}" survived: targeted test "${witness.testFilter}" in ${witness.testFile} still passed.`,
          );
        }
        results.push({ name: witness.name, killed: true });
      } finally {
        await Deno.writeTextFile(targetPath, original);
      }
    }

    return results;
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
}

export function applyUniqueMutation(
  witnessName: string,
  file: string,
  source: string,
  target: string,
  replacement: string,
): string {
  const parts = source.split(target);
  const occurrences = parts.length - 1;
  if (occurrences === 0) {
    throw new Error(
      `Mutation witness "${witnessName}" target snippet not found in ${file}.`,
    );
  }
  if (occurrences > 1) {
    throw new Error(
      `Mutation witness "${witnessName}" target snippet matched ${occurrences} times in ${file}; expected 1.`,
    );
  }
  return parts.join(replacement);
}

async function copyPackageSources(
  packageDir: string,
  destDir: string,
): Promise<void> {
  await Deno.copyFile(`${packageDir}/deno.json`, `${destDir}/deno.json`);
  await copyDirRecursive(`${packageDir}/src`, `${destDir}/src`);
  await copyDirRecursive(`${packageDir}/tests`, `${destDir}/tests`);
}

async function copyDirRecursive(src: string, dst: string): Promise<void> {
  await Deno.mkdir(dst, { recursive: true });
  for await (const entry of Deno.readDir(src)) {
    const srcPath = `${src}/${entry.name}`;
    const dstPath = `${dst}/${entry.name}`;
    if (entry.isDirectory) {
      await copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile) {
      await Deno.copyFile(srcPath, dstPath);
    }
  }
}

async function defaultRunDenoTest(
  cwd: string,
  args: string[],
): Promise<{ success: boolean; output: string }> {
  const output = await new Deno.Command("deno", {
    args,
    cwd,
    stdout: "piped",
    stderr: "piped",
  }).output();
  const stdout = new TextDecoder().decode(output.stdout);
  const stderr = new TextDecoder().decode(output.stderr);
  return {
    success: output.success,
    output: [stdout, stderr].filter(Boolean).join("\n"),
  };
}
