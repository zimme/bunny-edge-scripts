import assert from "node:assert/strict";
import { checkDocs, extractMarkdownHeadingSlugs } from "./check_docs.ts";

function assertEquals<T>(actual: T, expected: T): void {
  assert.deepStrictEqual(actual, expected);
}

function assertStringIncludes(actual: string, expected: string): void {
  assert.ok(
    actual.includes(expected),
    `Expected output to include ${JSON.stringify(expected)}, got:\n${actual}`,
  );
}

Deno.test("repository docs, links, ADRs, RFCs, and example sync pass checkDocs", async () => {
  const report = await checkDocs();
  assertEquals(report.errors, []);
  assertEquals(report.adrsChecked >= 4, true);
  assertEquals(report.rfcsChecked >= 2, true);
  assertEquals(report.markdownFilesChecked >= 15, true);
  assertEquals(report.linksChecked >= 10, true);
});

Deno.test("github-style heading slugs track duplicates and underscores", () => {
  const slugs = extractMarkdownHeadingSlugs(
    [
      "# `DDNS_ZONE_IDS` Setup",
      "",
      "## Summary",
      "",
      "## Summary",
      "",
      "## Use a key scoped to selected DNS zones",
      "",
    ].join("\n"),
  );

  assertEquals(slugs.has("ddns_zone_ids-setup"), true);
  assertEquals(slugs.has("summary"), true);
  assertEquals(slugs.has("summary-1"), true);
  assertEquals(slugs.has("use-a-key-scoped-to-selected-dns-zones"), true);
});

Deno.test("checkDocs flags markdown lint, broken links/anchors, and em dashes outside code", async () => {
  const tempDir = await Deno.makeTempDir({ prefix: "check-docs-lint-" });
  try {
    await Deno.writeTextFile(
      `${tempDir}/README.md`,
      [
        "# Root",
        "",
        "Prose em dash \u2014 disallowed.",
        "",
        "`inline em dash \u2014 allowed`",
        "",
        "```",
        "no language tag",
        "```",
        "",
        "[Broken file](missing.md)",
        "",
        "[Broken anchor](#does-not-exist)",
        "",
        "Valid trailing space? ",
        "",
      ].join("\n"),
    );

    const report = await checkDocs({
      rootDir: tempDir,
      verifyExampleSync: false,
      verifyStaleRefs: false,
      verifyVersionParity: false,
      verifyToolchainSync: false,
      verifyWitnessParity: false,
    });
    const combined = report.errors.join("\n");
    assertStringIncludes(combined, "em dash is disallowed");
    assertStringIncludes(combined, "must specify a language tag");
    assertStringIncludes(combined, "broken relative link target");
    assertStringIncludes(combined, 'broken anchor "#does-not-exist"');
    assertStringIncludes(combined, "trailing whitespace");
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});

Deno.test("checkDocs flags stale pre-rename branding dynamically", async () => {
  const tempDir = await Deno.makeTempDir({ prefix: "check-docs-brand-" });
  try {
    const legacyPhrase = ["Bunny", " ", "Hole"].join("");
    await Deno.writeTextFile(
      `${tempDir}/README.md`,
      `# Root\n\nLegacy ${legacyPhrase} reference.\n`,
    );

    const report = await checkDocs({
      rootDir: tempDir,
      verifyExampleSync: false,
      verifyStaleRefs: false,
      verifyVersionParity: false,
      verifyToolchainSync: false,
      verifyWitnessParity: false,
    });
    assertStringIncludes(
      report.errors.join("\n"),
      "stale pre-rename branding",
    );
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});

Deno.test("checkDocs validates ADR/RFC frontmatter, required sections, and index sync", async () => {
  const tempDir = await Deno.makeTempDir({ prefix: "check-docs-gov-" });
  try {
    await Deno.mkdir(`${tempDir}/docs/decisions`, { recursive: true });
    await Deno.mkdir(`${tempDir}/docs/rfcs`, { recursive: true });
    await Deno.mkdir(`${tempDir}/docs/experiments`, { recursive: true });

    await Deno.writeTextFile(
      `${tempDir}/docs/decisions/README.md`,
      "# ADRs\n\n| ID | Title | Status |\n| --- | --- | --- |\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/docs/decisions/ADR-0001-sample.md`,
      [
        "---",
        "id: ADR-0001",
        'title: "Sample"',
        "status: accepted",
        "type: architecture",
        "created: 2026-12-29",
        "updated: 2026-12-28",
        "authors:",
        '  - { name: "zimme", role: human }',
        "approvers: []",
        "supersedes: []",
        "---",
        "",
        "# ADR-0001: Sample",
        "",
      ].join("\n"),
    );

    await Deno.writeTextFile(
      `${tempDir}/docs/rfcs/README.md`,
      "# RFCs\n\n| ID | Title | Status | Implements |\n| --- | --- | --- | --- |\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/docs/rfcs/RFC-0001-sample.md`,
      [
        "---",
        "id: RFC-0001",
        'title: "Sample RFC"',
        "status: implemented",
        "created: 2026-12-29",
        "updated: 2026-12-29",
        "authors:",
        '  - { name: "agent", role: agent }',
        "implements:",
        "  - ADR-9999",
        "---",
        "",
        "# RFC-0001: Sample RFC",
        "",
        "TODO fill in sections.",
        "",
      ].join("\n"),
    );

    await Deno.writeTextFile(
      `${tempDir}/docs/experiments/README.md`,
      "# Experiments\n",
    );

    const report = await checkDocs({
      rootDir: tempDir,
      verifyExampleSync: false,
      verifyStaleRefs: false,
      verifyVersionParity: false,
      verifyToolchainSync: false,
      verifyWitnessParity: false,
    });
    const combined = report.errors.join("\n");
    assertStringIncludes(combined, 'precedes "created"');
    assertStringIncludes(combined, "must list at least one approver");
    assertStringIncludes(combined, "missing index row for ADR-0001-sample.md");
    assertStringIncludes(combined, 'references unknown ADR "ADR-9999"');
    assertStringIncludes(
      combined,
      'missing required section heading "Invariants And Representation"',
    );
    assertStringIncludes(combined, "unresolved TODO/TBD/FIXME marker");
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});

Deno.test("checkDocs flags example vs generator template drift across all 6 files", async () => {
  const tempDir = await Deno.makeTempDir({ prefix: "check-docs-drift-" });
  try {
    await Deno.mkdir(
      `${tempDir}/examples/iac-repo/.github/workflows`,
      { recursive: true },
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/iac-repo/bunny-edge-scripts.json`,
      JSON.stringify({
        schema_version: 1,
        repo: "zimme/my-iac",
        scripts: [{
          name: "home-ddns",
          script_id: null,
          artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
          version: "1.0.0",
          digest: `sha256:${"0".repeat(64)}`,
          variables: {
            DDNS_ALLOW_ALL_HOSTS: "false",
            DDNS_ALLOWED_HOSTS: "home.example.com",
            DDNS_ZONE_IDS: "123456",
          },
        }],
      }),
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/iac-repo/.github/workflows/check.yml`,
      "name: Drifted\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/iac-repo/.github/workflows/check-updates.yml`,
      "name: Drifted Updates\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/iac-repo/.gitignore`,
      ".env\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/iac-repo/AGENTS.md`,
      "# AGENTS.md\n\nDrifted.\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/iac-repo/README.md`,
      "# Drifted README\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/iac-repo/LICENSE`,
      "MIT License\n",
    );

    const report = await checkDocs({
      rootDir: tempDir,
      verifyExampleSync: true,
      verifyStaleRefs: false,
      verifyVersionParity: false,
      verifyToolchainSync: false,
      verifyWitnessParity: false,
    });
    const combined = report.errors.join("\n");
    assertStringIncludes(combined, "bunny-edge-scripts.json drifted");
    assertStringIncludes(combined, ".github/workflows/check.yml drifted");
    assertStringIncludes(
      combined,
      ".github/workflows/check-updates.yml drifted",
    );
    assertStringIncludes(combined, ".gitignore drifted");
    assertStringIncludes(combined, "AGENTS.md drifted");
    assertStringIncludes(combined, "README.md drifted");
    assertStringIncludes(combined, "LICENSE drifted");
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});

Deno.test("checkDocs flags stale pre-ADR-0004 references in active files while exempting historical records", async () => {
  const tempDir = await Deno.makeTempDir({ prefix: "check-docs-stale-" });
  try {
    await Deno.mkdir(`${tempDir}/.agents/skills/sample`, { recursive: true });
    await Deno.mkdir(`${tempDir}/docs/decisions`, { recursive: true });
    await Deno.writeTextFile(
      `${tempDir}/docs/decisions/README.md`,
      "# ADRs\n\n| ID | Title | Status |\n| --- | --- | --- |\n| [ADR-0001](ADR-0001-hist.md) | Historical | `accepted` |\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/docs/decisions/ADR-0001-hist.md`,
      [
        "---",
        "id: ADR-0001",
        'title: "Historical"',
        "status: accepted",
        "type: architecture",
        "created: 2026-12-29",
        "updated: 2026-12-29",
        "authors:",
        '  - { name: "zimme", role: human }',
        "approvers:",
        '  - { name: "zimme", role: human }',
        "supersedes: []",
        "---",
        "",
        "# ADR-0001: Historical",
        "",
        "Mentions `create-bunny-ddns` and `deno task provision` historically.",
        "",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${tempDir}/README.md`,
      "# Root\n\nUse `deno add jsr:@zimme/bunny-ddns` or `npm:@zimme/bunny-ddns`.\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/.agents/skills/sample/SKILL.md`,
      "# Sample\n\nRun `deno task provision` and `verify_dts`.\n",
    );

    const report = await checkDocs({
      rootDir: tempDir,
      verifyExampleSync: false,
      verifyStaleRefs: true,
      verifyVersionParity: false,
      verifyToolchainSync: false,
      verifyWitnessParity: false,
    });
    const combined = report.errors.join("\n");
    assertStringIncludes(
      combined,
      'README.md: contains stale pre-ADR-0004 reference "jsr:@zimme/"',
    );
    assertStringIncludes(
      combined,
      'README.md: contains stale pre-ADR-0004 reference "npm:@zimme/"',
    );
    assertStringIncludes(
      combined,
      'SKILL.md: contains stale pre-ADR-0004 reference "deno task provision"',
    );
    assertStringIncludes(
      combined,
      'SKILL.md: contains stale pre-ADR-0004 reference "verify_dts"',
    );
    assertEquals(combined.includes("ADR-0001-hist.md"), false);
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});

Deno.test("checkDocs flags lockstep version mismatches across packages, CLI source, and example manifest", async () => {
  const tempDir = await Deno.makeTempDir({ prefix: "check-docs-versions-" });
  try {
    for (const pkg of ["bunny-ddns", "bunny-gitops", "bunny-edge-scripts"]) {
      await Deno.mkdir(`${tempDir}/packages/${pkg}`, { recursive: true });
      await Deno.writeTextFile(
        `${tempDir}/packages/${pkg}/deno.json`,
        JSON.stringify({ version: pkg === "bunny-gitops" ? "1.1.0" : "1.0.0" }),
      );
    }
    await Deno.mkdir(`${tempDir}/packages/bunny-edge-scripts/src`, {
      recursive: true,
    });
    await Deno.writeTextFile(
      `${tempDir}/packages/bunny-edge-scripts/src/version.ts`,
      'export const RELEASE_VERSION = "0.9.0";\n',
    );
    await Deno.mkdir(`${tempDir}/examples/iac-repo`, { recursive: true });
    await Deno.writeTextFile(
      `${tempDir}/examples/iac-repo/bunny-edge-scripts.json`,
      JSON.stringify({
        scripts: [
          { name: "ddns", version: "1.0.0" },
          { name: "gitops", version: "0.8.0" },
        ],
      }),
    );

    const report = await checkDocs({
      rootDir: tempDir,
      verifyExampleSync: false,
      verifyStaleRefs: false,
      verifyVersionParity: true,
      verifyToolchainSync: false,
      verifyWitnessParity: false,
    });
    const combined = report.errors.join("\n");
    assertStringIncludes(combined, "packages/bunny-gitops/deno.json");
    assertStringIncludes(
      combined,
      "packages/bunny-edge-scripts/src/version.ts",
    );
    assertStringIncludes(
      combined,
      "examples/iac-repo/bunny-edge-scripts.json#scripts[1]",
    );
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});

Deno.test("checkDocs flags .tool-versions vs Dockerfile and compose.yaml drift", async () => {
  const tempDir = await Deno.makeTempDir({ prefix: "check-docs-toolchain-" });
  try {
    await Deno.mkdir(`${tempDir}/.devcontainer`, { recursive: true });
    await Deno.writeTextFile(
      `${tempDir}/.tool-versions`,
      "deno 2.9.3\ngh 2.96.0\ncopilot 1.0.72\noras 1.5.0\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/.devcontainer/Dockerfile`,
      [
        "ARG DENO_VERSION=2.9.3",
        "ARG GH_VERSION=2.95.0",
        "ARG COPILOT_VERSION=1.0.72",
        "ARG ORAS_VERSION=1.5.0",
        "",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${tempDir}/.devcontainer/compose.yaml`,
      [
        "services:",
        "  development:",
        "    build:",
        "      args:",
        '        DENO_VERSION: "2.9.2"',
        "",
      ].join("\n"),
    );

    const report = await checkDocs({
      rootDir: tempDir,
      verifyExampleSync: false,
      verifyStaleRefs: false,
      verifyVersionParity: false,
      verifyToolchainSync: true,
      verifyWitnessParity: false,
    });
    const combined = report.errors.join("\n");
    assertStringIncludes(
      combined,
      ".devcontainer/Dockerfile GH_VERSION=2.95.0",
    );
    assertStringIncludes(
      combined,
      ".devcontainer/compose.yaml DENO_VERSION=2.9.2",
    );
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});

Deno.test("checkDocs flags docs/correctness.md witness count and missing witness IDs", async () => {
  const tempDir = await Deno.makeTempDir({ prefix: "check-docs-witnesses-" });
  try {
    await Deno.mkdir(`${tempDir}/docs`, { recursive: true });
    await Deno.writeTextFile(
      `${tempDir}/docs/correctness.md`,
      [
        "# Correctness Contract",
        "",
        "DDNS witnesses (9):",
        "",
        "- `https-enforcement`",
        "",
        "GitOps witnesses (7):",
        "",
        "- `gitops-hmac-signature`",
        "",
      ].join("\n"),
    );

    const report = await checkDocs({
      rootDir: tempDir,
      verifyExampleSync: false,
      verifyStaleRefs: false,
      verifyVersionParity: false,
      verifyToolchainSync: false,
      verifyWitnessParity: true,
    });
    const combined = report.errors.join("\n");
    assertStringIncludes(
      combined,
      'must declare exact count "DDNS witnesses (10)"',
    );
    assertStringIncludes(
      combined,
      'must declare exact count "GitOps witnesses (8)"',
    );
    assertStringIncludes(
      combined,
      "missing mutation witness reference `query-credentials`",
    );
    assertStringIncludes(
      combined,
      "missing mutation witness reference `gitops-replay-rejection`",
    );
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});

Deno.test("checkDocs flags broken, traversal, file-slash, excluded, and wrong-case inline-code paths in AGENTS and .agents", async () => {
  const tempDir = await Deno.makeTempDir({ prefix: "check-docs-agent-bad-" });
  try {
    await Deno.mkdir(`${tempDir}/docs`, { recursive: true });
    await Deno.mkdir(`${tempDir}/.github/workflows`, { recursive: true });
    await Deno.mkdir(`${tempDir}/.agents/skills/sample`, { recursive: true });
    await Deno.mkdir(`${tempDir}/packages/bunny-ddns/dist`, {
      recursive: true,
    });

    await Deno.writeTextFile(`${tempDir}/README.md`, "# Root\n");
    await Deno.writeTextFile(`${tempDir}/docs/correctness.md`, "# Contract\n");
    await Deno.writeTextFile(
      `${tempDir}/packages/bunny-ddns/dist/main.js`,
      "// generated\n",
    );

    await Deno.writeTextFile(
      `${tempDir}/AGENTS.md`,
      [
        "# AGENTS.md",
        "",
        "Missing file `docs/missing-root.md`.",
        "Traversal `docs/../README.md`, `docs/./correctness.md`, and `docs/../../outside.md`.",
        "File with trailing slash `docs/correctness.md/`.",
        "Excluded generated `packages/bunny-ddns/dist/main.js`.",
        "Wrong case `docs/Correctness.md`.",
        "",
      ].join("\n"),
    );

    await Deno.writeTextFile(
      `${tempDir}/docs/AGENTS.md`,
      "# Docs Agents\n\nMissing `scripts/missing_doc_check.ts`.\n",
    );

    await Deno.writeTextFile(
      `${tempDir}/.github/workflows/AGENTS.md`,
      "# Workflow Agents\n\nMissing `.github/workflows/missing.yml`.\n",
    );

    await Deno.writeTextFile(
      `${tempDir}/.agents/skills/sample/SKILL.md`,
      "# Skill\n\nMissing `examples/missing/file.json`.\n",
    );

    const report = await checkDocs({
      rootDir: tempDir,
      verifyExampleSync: false,
      verifyStaleRefs: false,
      verifyVersionParity: false,
      verifyToolchainSync: false,
      verifyWitnessParity: false,
      verifyAgentPaths: true,
    });
    const combined = report.errors.join("\n");
    assertStringIncludes(
      combined,
      "AGENTS.md:3: broken inline-code repository path `docs/missing-root.md` (missing docs/missing-root.md).",
    );
    assertStringIncludes(
      combined,
      'AGENTS.md:4: inline-code path must not contain "." or ".." segments: `docs/../README.md`.',
    );
    assertStringIncludes(
      combined,
      'AGENTS.md:4: inline-code path must not contain "." or ".." segments: `docs/./correctness.md`.',
    );
    assertStringIncludes(
      combined,
      'AGENTS.md:4: inline-code path must not contain "." or ".." segments: `docs/../../outside.md`.',
    );
    assertStringIncludes(
      combined,
      "AGENTS.md:5: broken inline-code repository path `docs/correctness.md/` (missing docs/correctness.md).",
    );
    assertStringIncludes(
      combined,
      "AGENTS.md:6: broken inline-code repository path `packages/bunny-ddns/dist/main.js` (missing packages/bunny-ddns/dist/main.js).",
    );
    assertStringIncludes(
      combined,
      "AGENTS.md:7: broken inline-code repository path `docs/Correctness.md` (missing docs/Correctness.md).",
    );
    assertStringIncludes(
      combined,
      "docs/AGENTS.md:3: broken inline-code repository path `scripts/missing_doc_check.ts` (missing scripts/missing_doc_check.ts).",
    );
    assertStringIncludes(
      combined,
      ".github/workflows/AGENTS.md:3: broken inline-code repository path `.github/workflows/missing.yml` (missing .github/workflows/missing.yml).",
    );
    assertStringIncludes(
      combined,
      ".agents/skills/sample/SKILL.md:3: broken inline-code repository path `examples/missing/file.json` (missing examples/missing/file.json).",
    );
    assertEquals(report.errors.length, 10);
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});

Deno.test("checkDocs accepts valid agent paths, globs, fenced blocks, examples/iac-repo/AGENTS.md, and tracks multiline span line numbers", async () => {
  const tempDir = await Deno.makeTempDir({ prefix: "check-docs-agent-ok-" });
  try {
    await Deno.mkdir(`${tempDir}/docs`, { recursive: true });
    await Deno.mkdir(`${tempDir}/packages/bunny-gitops`, { recursive: true });
    await Deno.mkdir(`${tempDir}/.agents/skills/sample`, { recursive: true });
    await Deno.mkdir(`${tempDir}/examples/iac-repo`, { recursive: true });

    await Deno.writeTextFile(`${tempDir}/docs/correctness.md`, "# Contract\n");
    await Deno.writeTextFile(
      `${tempDir}/packages/bunny-gitops/mod.ts`,
      "export {};\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/.agents/skills/sample/SKILL.md`,
      [
        "# Sample Skill",
        "",
        "Valid file `docs/correctness.md` and dirs `packages/bunny-gitops/` and `.agents/skills/`.",
        "Valid templates `packages/*/dist/`, `scripts/check_*.ts`, `docs/decisions/ADR-NNNN-*.md`, `docs/<topic>.md`.",
        "",
        "```sh",
        "cat docs/nonexistent-in-fence.md",
        "```",
        "",
      ].join("\n"),
    );

    await Deno.writeTextFile(
      `${tempDir}/examples/iac-repo/AGENTS.md`,
      "# Example Consumer Agents\n\nIgnores `docs/consumer-only.md`.\n",
    );

    await Deno.writeTextFile(
      `${tempDir}/AGENTS.md`,
      [
        "# AGENTS.md",
        "",
        "Check `docs/correctness.md`, `packages/bunny-gitops/`, `.agents/skills/`.",
        "Patterns `packages/*/dist/`, `scripts/check_*.ts`, `docs/decisions/ADR-NNNN-*.md`, `docs/<topic>.md`.",
        "",
        "```sh",
        "cat docs/nonexistent.md",
        "```",
        "",
        "Multiline span `first line",
        "second line`.",
        "Broken after multiline `docs/after-multiline.md`.",
        "",
      ].join("\n"),
    );

    const report = await checkDocs({
      rootDir: tempDir,
      verifyExampleSync: false,
      verifyStaleRefs: false,
      verifyVersionParity: false,
      verifyToolchainSync: false,
      verifyWitnessParity: false,
      verifyAgentPaths: true,
    });
    assertEquals(report.errors, [
      "AGENTS.md:12: broken inline-code repository path `docs/after-multiline.md` (missing docs/after-multiline.md).",
    ]);
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});
