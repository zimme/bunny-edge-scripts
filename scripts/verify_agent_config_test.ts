import assert from "node:assert/strict";
import { expectedSkills, verifyAgentConfig } from "./verify_agent_config.ts";

async function copyDir(src: string, dst: string): Promise<void> {
  await Deno.mkdir(dst, { recursive: true });
  for await (const entry of Deno.readDir(src)) {
    const srcPath = `${src}/${entry.name}`;
    const dstPath = `${dst}/${entry.name}`;
    if (entry.isSymlink) {
      const target = await Deno.readLink(srcPath);
      await Deno.symlink(target, dstPath);
    } else if (entry.isDirectory) {
      await copyDir(srcPath, dstPath);
    } else if (entry.isFile) {
      await Deno.copyFile(srcPath, dstPath);
    }
  }
}

async function setupTempWorkspace(): Promise<string> {
  const tempDir = await Deno.makeTempDir({ prefix: "verify-agent-config-" });
  await Deno.copyFile("AGENTS.md", `${tempDir}/AGENTS.md`);
  await Deno.copyFile("SKILLS.md", `${tempDir}/SKILLS.md`);
  await Deno.copyFile("CLAUDE.md", `${tempDir}/CLAUDE.md`);
  await Deno.copyFile("GEMINI.md", `${tempDir}/GEMINI.md`);
  await Deno.mkdir(`${tempDir}/docs`, { recursive: true });
  await Deno.copyFile("docs/AGENTS.md", `${tempDir}/docs/AGENTS.md`);
  await Deno.mkdir(`${tempDir}/.github/workflows`, { recursive: true });
  await Deno.copyFile(
    ".github/copilot-instructions.md",
    `${tempDir}/.github/copilot-instructions.md`,
  );
  await Deno.copyFile(
    ".github/workflows/AGENTS.md",
    `${tempDir}/.github/workflows/AGENTS.md`,
  );
  await copyDir(".agents", `${tempDir}/.agents`);
  await copyDir(".claude", `${tempDir}/.claude`);
  await copyDir(".gemini", `${tempDir}/.gemini`);
  return tempDir;
}

Deno.test("verifyAgentConfig validates the repository configuration and all 8 skills", async () => {
  const count = await verifyAgentConfig(".");
  assert.equal(count, expectedSkills.length);
  assert.equal(count, 8);
  assert.deepEqual([...expectedSkills], [...expectedSkills].sort());
});

Deno.test("verifyAgentConfig rejects missing skill entries in AGENTS.md, SKILLS.md, or invalid .gemini/settings.json", async () => {
  const tempDir = await setupTempWorkspace();
  try {
    assert.equal(await verifyAgentConfig(tempDir), 8);

    const originalAgents = await Deno.readTextFile(`${tempDir}/AGENTS.md`);
    await Deno.writeTextFile(
      `${tempDir}/AGENTS.md`,
      originalAgents.replace("`code-review`", "`removed-skill`"),
    );
    await assert.rejects(
      () => verifyAgentConfig(tempDir),
      /AGENTS\.md must list skill `code-review`/,
    );
    await Deno.writeTextFile(`${tempDir}/AGENTS.md`, originalAgents);

    const originalSkills = await Deno.readTextFile(`${tempDir}/SKILLS.md`);
    await Deno.writeTextFile(
      `${tempDir}/SKILLS.md`,
      originalSkills.replace("`github-actions`", "`removed-skill`"),
    );
    await assert.rejects(
      () => verifyAgentConfig(tempDir),
      /SKILLS\.md must list skill `github-actions`/,
    );
    await Deno.writeTextFile(`${tempDir}/SKILLS.md`, originalSkills);

    await Deno.writeTextFile(
      `${tempDir}/.gemini/settings.json`,
      JSON.stringify({ context: { fileName: ["OTHER.md"] } }),
    );
    await assert.rejects(
      () => verifyAgentConfig(tempDir),
      /\.gemini\/settings\.json must configure context\.fileName/,
    );
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});

Deno.test("verifyAgentConfig enforces exact section parity and canonical links in AGENTS.md and SKILLS.md", async () => {
  const tempDir = await setupTempWorkspace();
  try {
    const originalAgents = await Deno.readTextFile(`${tempDir}/AGENTS.md`);
    const originalSkills = await Deno.readTextFile(`${tempDir}/SKILLS.md`);

    // Mentioning a skill outside ## Skill routing does not satisfy routing table parity.
    await Deno.writeTextFile(
      `${tempDir}/AGENTS.md`,
      originalAgents.replace(
        "| `code-review`",
        "| `unrelated-mention`",
      ) + "\nNote: `code-review` mentioned in prose.\n",
    );
    await assert.rejects(
      () => verifyAgentConfig(tempDir),
      /AGENTS\.md must list skill `code-review` in ## Skill routing/,
    );

    // Extra row in ## Skill routing is rejected.
    await Deno.writeTextFile(
      `${tempDir}/AGENTS.md`,
      `${originalAgents}\n| \`extra-skill\` | Not in .agents/skills |\n`,
    );
    await assert.rejects(
      () => verifyAgentConfig(tempDir),
      /AGENTS\.md ## Skill routing lists unexpected skill `extra-skill`/,
    );

    // Missing canonical link in AGENTS.md is rejected.
    await Deno.writeTextFile(
      `${tempDir}/AGENTS.md`,
      originalAgents.replace("docs/correctness.md", "docs/other.md"),
    );
    await assert.rejects(
      () => verifyAgentConfig(tempDir),
      /AGENTS\.md must link to docs\/correctness\.md/,
    );
    await Deno.writeTextFile(`${tempDir}/AGENTS.md`, originalAgents);

    // Extra bullet in SKILLS.md ## Available skills is rejected.
    await Deno.writeTextFile(
      `${tempDir}/SKILLS.md`,
      originalSkills.replace(
        "## Available skills\n",
        "## Available skills\n\n- `extra-skill`: should fail parity.\n",
      ),
    );
    await assert.rejects(
      () => verifyAgentConfig(tempDir),
      /SKILLS\.md ## Available skills lists unexpected skill `extra-skill`/,
    );
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});
