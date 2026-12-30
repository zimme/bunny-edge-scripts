import assert from "node:assert/strict";
import { validateIacManifest } from "@zimme/bunny-gitops";
import {
  buildManifestJson,
  defaultScaffoldOptions,
  scaffoldIacRepo,
} from "../src/scaffold.ts";

Deno.test("scaffoldIacRepo dry-run returns declarative IaC files and valid manifest", async () => {
  const result = await scaffoldIacRepo({
    ...defaultScaffoldOptions(),
    repo: "zimme/my-bunny-iac",
    allowedHosts: "home.example.com",
    zoneIds: "12345",
    dryRun: true,
  });
  assert.deepEqual(result.files, [
    "bunny-edge-scripts.json",
    ".github/workflows/check.yml",
    ".github/workflows/check-updates.yml",
    ".gitignore",
    "AGENTS.md",
    ".agents/skills/setup-bunny-edge-scripts/SKILL.md",
    "README.md",
    "LICENSE",
  ]);

  const parsed = validateIacManifest(
    JSON.parse(
      buildManifestJson({
        ...defaultScaffoldOptions(),
        repo: "zimme/my-bunny-iac",
        allowedHosts: "HOME.EXAMPLE.COM.",
        zoneIds: "12345,12345",
      }),
    ),
  );
  assert.equal(
    parsed.scripts[0].variables.DDNS_ALLOWED_HOSTS,
    "home.example.com",
  );
  assert.equal(parsed.scripts[0].variables.DDNS_ZONE_IDS, "12345");
  assert.equal(parsed.scripts[0].script_id, null);
});

Deno.test("scaffoldIacRepo rejects conflicting scope and symlinked outputs", async () => {
  assert.throws(() =>
    buildManifestJson({
      ...defaultScaffoldOptions(),
      allowAllHosts: true,
      allowedHosts: "home.example.com",
    })
  );
  assert.throws(() =>
    buildManifestJson({
      ...defaultScaffoldOptions(),
      allowAllHosts: false,
      allowedHosts: "",
      allowedZones: "",
    })
  );

  const dir = await Deno.makeTempDir({ prefix: "scaffold-symlink-" });
  try {
    const target = `${dir}/project`;
    const external = `${dir}/outside.md`;
    await Deno.mkdir(target);
    await Deno.writeTextFile(external, "keep");
    await Deno.symlink(external, `${target}/README.md`);
    await assert.rejects(
      () =>
        scaffoldIacRepo({
          ...defaultScaffoldOptions(),
          directory: target,
          force: true,
        }),
      /symlink/,
    );
    assert.equal(await Deno.readTextFile(external), "keep");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("scaffoldIacRepo README and AGENTS match examples/iac-repo and omit required --deployer-bundle", async () => {
  const dir = await Deno.makeTempDir({ prefix: "scaffold-readme-" });
  try {
    await scaffoldIacRepo({
      ...defaultScaffoldOptions(),
      directory: dir,
      repo: "zimme/my-bunny-edge-scripts",
      allowedHosts: "home.example.com",
      zoneIds: "123456",
      ddnsVersion: "0.0.0",
    });

    const generatedReadme = await Deno.readTextFile(`${dir}/README.md`);
    assert.equal(generatedReadme.includes("--deployer-bundle"), false);
    assert.equal(generatedReadme.includes("--public-repo"), true);
    assert.equal(generatedReadme.includes("--repo "), false);

    const exampleReadmeUrl = new URL(
      "../../../examples/iac-repo/README.md",
      import.meta.url,
    );
    const exampleReadme = await Deno.readTextFile(exampleReadmeUrl);
    assert.equal(generatedReadme, exampleReadme);

    const generatedAgents = await Deno.readTextFile(`${dir}/AGENTS.md`);
    const exampleAgentsUrl = new URL(
      "../../../examples/iac-repo/AGENTS.md",
      import.meta.url,
    );
    const exampleAgents = await Deno.readTextFile(exampleAgentsUrl);
    assert.equal(generatedAgents, exampleAgents);

    const generatedSkill = await Deno.readTextFile(
      `${dir}/.agents/skills/setup-bunny-edge-scripts/SKILL.md`,
    );
    const exampleSkillUrl = new URL(
      "../../../examples/iac-repo/.agents/skills/setup-bunny-edge-scripts/SKILL.md",
      import.meta.url,
    );
    const exampleSkill = await Deno.readTextFile(exampleSkillUrl);
    assert.equal(generatedSkill, exampleSkill);

    for (const wf of ["check.yml", "check-updates.yml"]) {
      const generatedWf = await Deno.readTextFile(
        `${dir}/.github/workflows/${wf}`,
      );
      const exampleWfUrl = new URL(
        `../../../examples/iac-repo/.github/workflows/${wf}`,
        import.meta.url,
      );
      const exampleWf = await Deno.readTextFile(exampleWfUrl);
      assert.equal(generatedWf, exampleWf);
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
