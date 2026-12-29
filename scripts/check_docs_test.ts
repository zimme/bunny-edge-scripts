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

Deno.test("repository docs, links, ADRs, RFCs, example sync, and .d.ts pass checkDocs", async () => {
  const report = await checkDocs();
  assertEquals(report.errors, []);
  assertEquals(report.adrsChecked >= 3, true);
  assertEquals(report.rfcsChecked >= 1, true);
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
      verifyDts: false,
      verifyExampleSync: false,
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
      verifyDts: false,
      verifyExampleSync: false,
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
      verifyDts: false,
      verifyExampleSync: false,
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

Deno.test("checkDocs flags example vs generator template drift", async () => {
  const tempDir = await Deno.makeTempDir({ prefix: "check-docs-drift-" });
  try {
    await Deno.mkdir(
      `${tempDir}/examples/ddns-edge-script-repo/.github/workflows`,
      { recursive: true },
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/ddns-edge-script-repo/.github/workflows/deploy.yml`,
      "name: Drifted\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/ddns-edge-script-repo/.tool-versions`,
      "deno 1.0.0\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/ddns-edge-script-repo/LICENSE`,
      "MIT License\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/ddns-edge-script-repo/deno.json`,
      JSON.stringify({
        imports: {
          "@bunny.net/edgescript-sdk": "npm:@bunny.net/edgescript-sdk@0.0.1",
        },
        tasks: { check: "deno check script.ts" },
      }),
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/ddns-edge-script-repo/script.ts`,
      "console.log('drifted');\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/ddns-edge-script-repo/.gitignore`,
      ".env\n",
    );
    await Deno.writeTextFile(
      `${tempDir}/examples/ddns-edge-script-repo/.env.example`,
      "DDNS_SHARED_SECRET=old\nDDNS_ALLOW_ALL_HOSTS=true\n",
    );

    const report = await checkDocs({
      rootDir: tempDir,
      verifyDts: false,
      verifyExampleSync: true,
    });
    const combined = report.errors.join("\n");
    assertStringIncludes(combined, ".github/workflows/deploy.yml drifted");
    assertStringIncludes(combined, ".tool-versions drifted");
    assertStringIncludes(
      combined,
      'import "@bunny.net/edgescript-sdk" drifted',
    );
    assertStringIncludes(combined, "script.ts drifted");
    assertStringIncludes(combined, 'missing required entry "generated/"');
    assertStringIncludes(
      combined,
      "must not contain legacy DDNS_SHARED_SECRET",
    );
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});
