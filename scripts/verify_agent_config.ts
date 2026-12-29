import { parse } from "yaml";

export const expectedSkills = [
  "change-bunny-dns-api",
  "change-ddns-behavior",
  "change-deployment",
  "change-security-configuration",
  "code-review",
  "correctness-design",
  "github-actions",
  "setup-bunny-edge-scripts",
] as const;

const expectedSkillsSet = new Set<string>(expectedSkills);

if (import.meta.main) {
  const count = await verifyAgentConfig();
  console.log(`Agent configuration is valid (${count} skills).`);
}

export async function verifyAgentConfig(rootDir = "."): Promise<number> {
  const join = (rel: string): string =>
    rootDir === "." ? rel : `${rootDir.replace(/\/+$/, "")}/${rel}`;

  const imports = new Map([
    ["CLAUDE.md", "@AGENTS.md"],
    ["GEMINI.md", "@./AGENTS.md"],
  ]);

  for (const [path, expected] of imports) {
    const actual = (await Deno.readTextFile(join(path))).trim();
    if (actual !== expected) {
      throw new Error(`${path} must contain only ${expected}`);
    }
  }

  const copilotInstructions = await Deno.readTextFile(
    join(".github/copilot-instructions.md"),
  );
  if (!copilotInstructions.includes("`AGENTS.md`")) {
    throw new Error(
      "Copilot instructions must identify AGENTS.md as canonical",
    );
  }

  for (
    const scopedAgents of [
      "docs/AGENTS.md",
      ".github/workflows/AGENTS.md",
    ]
  ) {
    const content = await Deno.readTextFile(join(scopedAgents));
    if (!content.includes("AGENTS.md")) {
      throw new Error(`${scopedAgents} must reference root AGENTS.md`);
    }
  }

  const geminiSettingsRaw = await Deno.readTextFile(
    join(".gemini/settings.json"),
  );
  const geminiSettings = JSON.parse(geminiSettingsRaw) as {
    context?: { fileName?: unknown };
  };
  const fileNames = geminiSettings.context?.fileName;
  if (!Array.isArray(fileNames) || !fileNames.includes("AGENTS.md")) {
    throw new Error(
      '.gemini/settings.json must configure context.fileName including "AGENTS.md"',
    );
  }

  for (
    const [path, target] of [
      [".claude/skills", "../.agents/skills"],
      [".gemini/skills", "../.agents/skills"],
    ]
  ) {
    const info = await Deno.lstat(join(path));
    if (!info.isSymlink || await Deno.readLink(join(path)) !== target) {
      throw new Error(`${path} must link to ${target}`);
    }
  }

  const actualSkills: string[] = [];
  for await (const entry of Deno.readDir(join(".agents/skills"))) {
    if (entry.isDirectory) actualSkills.push(entry.name);
  }
  actualSkills.sort();

  if (actualSkills.join("\n") !== expectedSkills.join("\n")) {
    throw new Error(
      `Unexpected Agent Skills:\n${actualSkills.join("\n")}`,
    );
  }

  const rootAgents = await Deno.readTextFile(join("AGENTS.md"));
  const skillsIndex = await Deno.readTextFile(join("SKILLS.md"));

  for (
    const canonicalLink of [
      "GOVERNANCE.md",
      "docs/AGENTS.md",
      ".github/workflows/AGENTS.md",
      "docs/correctness.md",
    ]
  ) {
    const linkPattern = new RegExp(
      `\\[[^\\]]+\\]\\((?:\\.\\/)?${escapeRegExp(canonicalLink)}(?:#[^)]+)?\\)`,
    );
    if (!linkPattern.test(rootAgents)) {
      throw new Error(`AGENTS.md must link to ${canonicalLink}`);
    }
  }

  const agentsRoutingSkills = parseAgentsSkillRouting(rootAgents);
  const skillsIndexEntries = parseSkillsIndex(skillsIndex);

  for (const name of actualSkills) {
    const path = `.agents/skills/${name}/SKILL.md`;
    const source = await Deno.readTextFile(join(path));
    const frontmatter = source.match(/^---\n([\s\S]+?)\n---\n/);
    if (!frontmatter) throw new Error(`${path} has no YAML frontmatter`);

    const metadata = parse(frontmatter[1]) as Record<string, unknown>;
    if (metadata.name !== name) {
      throw new Error(
        `${path} declares name ${metadata.name}; expected ${name}`,
      );
    }
    const description = metadata.description;
    if (typeof description !== "string" || description.length > 1024) {
      throw new Error(
        `${path} needs a description of at most 1024 characters`,
      );
    }
    const unsupported = Object.keys(metadata).filter((key) =>
      !["name", "description", "license"].includes(key)
    );
    if (unsupported.length > 0) {
      throw new Error(
        `${path} has unsupported metadata: ${unsupported.join(", ")}`,
      );
    }

    const openaiPath = `.agents/skills/${name}/agents/openai.yaml`;
    const openai = parse(await Deno.readTextFile(join(openaiPath))) as {
      interface?: Record<string, unknown>;
    };
    const ui = openai.interface;
    if (!ui || typeof ui.display_name !== "string") {
      throw new Error(`${openaiPath} needs interface.display_name`);
    }
    if (
      typeof ui.short_description !== "string" ||
      ui.short_description.length < 25 ||
      ui.short_description.length > 64
    ) {
      throw new Error(
        `${openaiPath} needs a 25-64 character short_description`,
      );
    }
    if (
      typeof ui.default_prompt !== "string" ||
      !ui.default_prompt.includes(`$${name}`)
    ) {
      throw new Error(
        `${openaiPath} default_prompt must mention $${name}`,
      );
    }

    if (!agentsRoutingSkills.has(name)) {
      throw new Error(
        `AGENTS.md must list skill \`${name}\` in ## Skill routing`,
      );
    }
    if (!skillsIndexEntries.has(name)) {
      throw new Error(
        `SKILLS.md must list skill \`${name}\` in ## Available skills`,
      );
    }
  }

  for (const extra of agentsRoutingSkills) {
    if (!expectedSkillsSet.has(extra)) {
      throw new Error(
        `AGENTS.md ## Skill routing lists unexpected skill \`${extra}\``,
      );
    }
  }
  for (const extra of skillsIndexEntries) {
    if (!expectedSkillsSet.has(extra)) {
      throw new Error(
        `SKILLS.md ## Available skills lists unexpected skill \`${extra}\``,
      );
    }
  }

  return actualSkills.length;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractMarkdownSection(content: string, heading: string): string {
  const lines = content.replaceAll("\r\n", "\n").split("\n");
  const headingPattern = new RegExp(`^##\\s+${escapeRegExp(heading)}\\s*$`);
  const startIndex = lines.findIndex((line) => headingPattern.test(line));
  if (startIndex < 0) {
    throw new Error(`Missing ## ${heading} section`);
  }
  const sectionLines: string[] = [];
  for (let index = startIndex + 1; index < lines.length; index += 1) {
    if (/^##(?:\s|$)/.test(lines[index])) {
      break;
    }
    sectionLines.push(lines[index]);
  }
  return sectionLines.join("\n");
}

export function parseAgentsSkillRouting(agentsContent: string): Set<string> {
  let section: string;
  try {
    section = extractMarkdownSection(agentsContent, "Skill routing");
  } catch {
    throw new Error("AGENTS.md must contain a ## Skill routing section");
  }
  const skills = new Set<string>();
  let seenSeparator = false;
  for (const line of section.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) {
      continue;
    }
    if (!seenSeparator) {
      if (/^\|\s*-+/.test(trimmed)) {
        seenSeparator = true;
      }
      continue;
    }
    const match = trimmed.match(/^\|\s*`([^`]+)`\s*\|/);
    if (!match) {
      throw new Error(
        `AGENTS.md ## Skill routing has invalid skill table row: ${trimmed}`,
      );
    }
    const skill = match[1].trim();
    if (skills.has(skill)) {
      throw new Error(
        `AGENTS.md ## Skill routing lists duplicate skill \`${skill}\``,
      );
    }
    skills.add(skill);
  }
  if (!seenSeparator) {
    throw new Error(
      "AGENTS.md ## Skill routing must contain a Markdown table",
    );
  }
  return skills;
}

export function parseSkillsIndex(skillsContent: string): Set<string> {
  let section: string;
  try {
    section = extractMarkdownSection(skillsContent, "Available skills");
  } catch {
    throw new Error("SKILLS.md must contain a ## Available skills section");
  }
  const skills = new Set<string>();
  for (const line of section.split("\n")) {
    const match = line.match(/^-\s+`([^`]+)`(?:\s*:|\s*$)/);
    if (!match) {
      continue;
    }
    const skill = match[1].trim();
    if (skills.has(skill)) {
      throw new Error(
        `SKILLS.md ## Available skills lists duplicate skill \`${skill}\``,
      );
    }
    skills.add(skill);
  }
  return skills;
}
