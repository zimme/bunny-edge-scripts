import { parse as parseYaml } from "yaml";
import {
  defaultScaffoldOptions,
  scaffoldIacRepo,
} from "../packages/bunny-edge-scripts/src/scaffold.ts";
import { validateIacManifest } from "../packages/bunny-gitops/src/manifest.ts";
import {
  DEFAULT_MUTATION_WITNESSES,
  GITOPS_MUTATION_WITNESSES,
} from "./check_mutations.ts";
import {
  cliVersionSource,
  exampleManifestPath,
  versionManifestPaths,
} from "./release_version.ts";

export interface CheckDocsOptions {
  rootDir?: string;
  verifyExampleSync?: boolean;
  verifyStaleRefs?: boolean;
  verifyVersionParity?: boolean;
  verifyToolchainSync?: boolean;
  verifyWitnessParity?: boolean;
  verifyAgentPaths?: boolean;
}

export interface CheckDocsReport {
  markdownFilesChecked: number;
  linksChecked: number;
  adrsChecked: number;
  rfcsChecked: number;
  experimentsChecked: number;
  errors: string[];
}

const EXCLUDED_DIR_PREFIXES = [
  ".git/",
  ".cspellcache/",
  ".npm-cache/",
  ".release/",
  ".devcontainer/.tmp/",
  "node_modules/",
];

const EXCLUDED_GENERATED_PREFIXES = [
  "packages/bunny-ddns/dist/",
  "packages/bunny-gitops/dist/",
  "packages/bunny-edge-scripts/dist/",
];

const TEXT_EXTENSIONS = new Set([
  ".md",
  ".ts",
  ".js",
  ".mjs",
  ".cjs",
  ".d.ts",
  ".json",
  ".yml",
  ".yaml",
  ".sh",
  ".txt",
  ".conf",
]);

const TEXT_BASENAMES = new Set([
  "Dockerfile",
  "LICENSE",
  "CODEOWNERS",
  ".gitignore",
  ".dockerignore",
  ".env.example",
  ".tool-versions",
]);

const STALE_BRANDING_REGEX = new RegExp(
  ["bunny", "[-_ ]?", "hole"].join(""),
  "i",
);

const STALE_PRE_ADR0004_PATTERNS: readonly RegExp[] = [
  /create-bunny-ddns/,
  /examples\/ddns-edge-script-repo/,
  /\bverify_dts\b/,
  /\bverify_npm_packages\b/,
  /\bbuild_npm_package\b/,
  /\bpublish_packages\b/,
  /\bdeno task provision\b/,
  /jsr\.io\/@zimme/,
  /npmjs\.com\/package\/@zimme/,
  /jsr:@zimme\//,
  /npm:@zimme\//,
];

const STALE_REF_EXEMPT_PREFIXES = [
  "docs/decisions/",
  "docs/rfcs/",
  "docs/experiments/",
];

const ADR_STATUSES = new Set(["draft", "accepted", "deprecated", "superseded"]);
const RFC_STATUSES = new Set([
  "draft",
  "in-progress",
  "implemented",
  "superseded",
]);
const EXPERIMENT_STATUSES = new Set([
  "planned",
  "active",
  "completed",
  "retired",
]);
const REQUIRED_RFC_HEADINGS = [
  "Invariants And Representation",
  "States And Transitions",
  "Effects And Failure Recovery",
  "Evidence",
];

const AGENT_REPO_PATH_RE =
  /^(?:docs|\.agents|packages|scripts|\.github|examples)\/\S*$/;

if (import.meta.main) {
  const report = await checkDocs();
  if (report.errors.length > 0) {
    for (const error of report.errors) {
      console.error(`ERROR: ${error}`);
    }
    Deno.exit(1);
  }
  console.log(
    `Docs and drift checks passed (${report.markdownFilesChecked} markdown files, ${report.linksChecked} links, ${report.adrsChecked} ADRs, ${report.rfcsChecked} RFCs).`,
  );
}

export async function checkDocs(
  options: CheckDocsOptions = {},
): Promise<CheckDocsReport> {
  const rootDir = normalizeRootDir(options.rootDir ?? defaultRootDir());
  const verifyExampleSync = options.verifyExampleSync ?? true;
  const verifyStaleRefs = options.verifyStaleRefs ?? true;
  const verifyVersionParity = options.verifyVersionParity ?? true;
  const verifyToolchainSync = options.verifyToolchainSync ?? true;
  const verifyWitnessParity = options.verifyWitnessParity ?? true;
  const verifyAgentPaths = options.verifyAgentPaths ?? true;
  const errors: string[] = [];

  const allFiles = await listRepoFiles(rootDir);
  const markdownFiles = allFiles.filter((file) => file.endsWith(".md"));

  const headingCache = new Map<string, Set<string>>();
  const getHeadings = async (relativePath: string): Promise<Set<string>> => {
    const cached = headingCache.get(relativePath);
    if (cached) {
      return cached;
    }
    const content = await Deno.readTextFile(joinPath(rootDir, relativePath));
    const slugs = extractMarkdownHeadingSlugs(content);
    headingCache.set(relativePath, slugs);
    return slugs;
  };

  let linksChecked = 0;

  for (const relPath of markdownFiles) {
    const content = await Deno.readTextFile(joinPath(rootDir, relPath));
    checkMarkdownLint(relPath, content, errors);
    linksChecked += await checkMarkdownLinks(
      rootDir,
      relPath,
      content,
      getHeadings,
      errors,
    );
  }

  for (const relPath of allFiles) {
    if (!isTextFile(relPath)) {
      continue;
    }
    const content = await Deno.readTextFile(joinPath(rootDir, relPath));
    if (STALE_BRANDING_REGEX.test(content)) {
      errors.push(`${relPath}: contains stale pre-rename branding reference.`);
    }
  }

  const adrCounts = await checkGovernanceRecords(
    rootDir,
    markdownFiles,
    errors,
  );

  if (verifyExampleSync) {
    await checkExampleTemplateSync(rootDir, errors);
  }

  if (verifyStaleRefs) {
    await checkStalePreAdr0004Refs(rootDir, allFiles, errors);
  }

  if (verifyVersionParity) {
    await checkLockstepVersionParity(rootDir, allFiles, errors);
  }

  if (verifyToolchainSync) {
    await checkToolchainSync(rootDir, errors);
  }

  if (verifyWitnessParity) {
    await checkCorrectnessWitnessParity(rootDir, errors);
  }

  if (verifyAgentPaths) {
    await checkAgentInlineCodePaths(rootDir, markdownFiles, allFiles, errors);
  }

  return {
    markdownFilesChecked: markdownFiles.length,
    linksChecked,
    adrsChecked: adrCounts.adrs,
    rfcsChecked: adrCounts.rfcs,
    experimentsChecked: adrCounts.experiments,
    errors,
  };
}

function checkMarkdownLint(
  relPath: string,
  rawContent: string,
  errors: string[],
): void {
  if (rawContent.includes("\r\n")) {
    errors.push(`${relPath}: uses CRLF line endings instead of LF.`);
  }
  const content = rawContent.replaceAll("\r\n", "\n");
  if (!content.endsWith("\n") || content.endsWith("\n\n")) {
    errors.push(`${relPath}: must end with a single trailing newline.`);
  }
  if (content.includes("\t")) {
    errors.push(`${relPath}: contains hard tab characters.`);
  }
  if (/\n\n\n/.test(content)) {
    errors.push(`${relPath}: contains consecutive blank lines.`);
  }

  const lines = content.split("\n");
  // Ignore the trailing empty string after final newline.
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  for (let index = 0; index < lines.length; index += 1) {
    if (/[ \t]+$/.test(lines[index])) {
      errors.push(`${relPath}:${index + 1}: trailing whitespace.`);
    }
  }

  let openFenceChar: string | null = null;
  let openFenceLength = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (!fenceMatch) {
      continue;
    }
    const marker = fenceMatch[1];
    const info = fenceMatch[2].trim();
    if (openFenceChar === null) {
      openFenceChar = marker[0];
      openFenceLength = marker.length;
      if (!info) {
        errors.push(
          `${relPath}:${
            index + 1
          }: fenced code block must specify a language tag.`,
        );
      }
    } else if (
      marker[0] === openFenceChar &&
      marker.length >= openFenceLength &&
      info === ""
    ) {
      openFenceChar = null;
      openFenceLength = 0;
    }
  }
  if (openFenceChar !== null) {
    errors.push(`${relPath}: unclosed fenced code block.`);
  }

  const stripped = stripInlineCode(stripFencedCodeBlocks(content));
  const strippedLines = stripped.split("\n");
  for (let index = 0; index < strippedLines.length; index += 1) {
    if (strippedLines[index].includes("\u2014")) {
      errors.push(
        `${relPath}:${index + 1}: em dash is disallowed outside code blocks.`,
      );
    }
  }
}

async function checkMarkdownLinks(
  rootDir: string,
  relPath: string,
  rawContent: string,
  getHeadings: (path: string) => Promise<Set<string>>,
  errors: string[],
): Promise<number> {
  const content = rawContent.replaceAll("\r\n", "\n");
  const stripped = stripInlineCode(stripFencedCodeBlocks(content));
  const linkRegex = /!?\[((?:\\.|[^\]])*)\]\(([^)]+)\)/g;
  let count = 0;

  for (const match of stripped.matchAll(linkRegex)) {
    const rawTarget = match[2].trim();
    const target = extractLinkTarget(rawTarget);
    if (!target) {
      continue;
    }
    if (
      /^(?:https?:|mailto:|tel:|data:)/i.test(target)
    ) {
      continue;
    }

    count += 1;
    const lineNum = countLinesBefore(stripped, match.index ?? 0);
    const hashIndex = target.indexOf("#");
    const filePart = hashIndex >= 0 ? target.slice(0, hashIndex) : target;
    const fragment = hashIndex >= 0 ? target.slice(hashIndex + 1) : "";

    let resolvedRelPath: string;
    if (filePart === "") {
      resolvedRelPath = relPath;
    } else {
      const baseDir = dirname(relPath);
      const joined = normalizeRelativePath(
        baseDir === "." ? filePart : `${baseDir}/${filePart}`,
      );
      if (joined === null) {
        errors.push(
          `${relPath}:${lineNum}: link target escapes repository root: ${target}`,
        );
        continue;
      }
      const fullPath = joinPath(rootDir, joined);
      let stat: Deno.FileInfo;
      try {
        stat = await Deno.stat(fullPath);
      } catch {
        errors.push(
          `${relPath}:${lineNum}: broken relative link target "${target}" (missing ${joined}).`,
        );
        continue;
      }
      if (stat.isDirectory) {
        const readmeRel = joined === "." ? "README.md" : `${joined}/README.md`;
        try {
          const readmeStat = await Deno.stat(joinPath(rootDir, readmeRel));
          if (!readmeStat.isFile) {
            errors.push(
              `${relPath}:${lineNum}: directory link "${target}" lacks ${readmeRel}.`,
            );
            continue;
          }
          resolvedRelPath = readmeRel;
        } catch {
          errors.push(
            `${relPath}:${lineNum}: directory link "${target}" lacks ${readmeRel}.`,
          );
          continue;
        }
      } else {
        resolvedRelPath = joined;
      }
    }

    if (fragment) {
      if (!resolvedRelPath.endsWith(".md")) {
        continue;
      }
      const headings = await getHeadings(resolvedRelPath);
      if (!headings.has(fragment)) {
        errors.push(
          `${relPath}:${lineNum}: broken anchor "#${fragment}" in ${resolvedRelPath}.`,
        );
      }
    }
  }

  return count;
}

async function checkGovernanceRecords(
  rootDir: string,
  markdownFiles: string[],
  errors: string[],
): Promise<{ adrs: number; rfcs: number; experiments: number }> {
  const adrFiles = markdownFiles.filter((file) =>
    file.startsWith("docs/decisions/") && file !== "docs/decisions/README.md"
  ).sort();
  const rfcFiles = markdownFiles.filter((file) =>
    file.startsWith("docs/rfcs/") && file !== "docs/rfcs/README.md"
  ).sort();
  const expFiles = markdownFiles.filter((file) =>
    file.startsWith("docs/experiments/") &&
    file !== "docs/experiments/README.md"
  ).sort();

  const knownAdrIds = new Set<string>();
  const adrIndexEntries: Array<{ id: string; file: string; status: string }> =
    [];

  for (const relPath of adrFiles) {
    const base = basename(relPath);
    const nameMatch = base.match(/^ADR-(\d{4})-[a-z0-9-]+\.md$/);
    if (!nameMatch) {
      errors.push(
        `${relPath}: ADR filename must match ADR-NNNN-slug.md.`,
      );
      continue;
    }
    const expectedId = `ADR-${nameMatch[1]}`;
    const content = await Deno.readTextFile(joinPath(rootDir, relPath));
    const fm = parseFrontmatter(relPath, content, errors);
    if (!fm) {
      continue;
    }

    validateCommonMetadata(relPath, expectedId, fm, ADR_STATUSES, errors);
    if (typeof fm.type !== "string" || !fm.type.trim()) {
      errors.push(`${relPath}: frontmatter "type" must be a non-empty string.`);
    }
    if (!Array.isArray(fm.approvers)) {
      errors.push(`${relPath}: frontmatter "approvers" must be an array.`);
    } else if (fm.status === "accepted" && fm.approvers.length === 0) {
      errors.push(
        `${relPath}: accepted ADR must list at least one approver.`,
      );
    }
    if (!Array.isArray(fm.supersedes)) {
      errors.push(`${relPath}: frontmatter "supersedes" must be an array.`);
    }
    if (
      fm.status === "superseded" &&
      (typeof fm["superseded-by"] !== "string" || !fm["superseded-by"].trim())
    ) {
      errors.push(
        `${relPath}: superseded ADR must specify "superseded-by".`,
      );
    }

    checkNoPlaceholders(relPath, content, errors);
    knownAdrIds.add(expectedId);
    if (typeof fm.status === "string") {
      adrIndexEntries.push({
        id: expectedId,
        file: base,
        status: fm.status,
      });
    }
  }

  const rfcIndexEntries: Array<
    { id: string; file: string; status: string; implementsIds: string[] }
  > = [];

  for (const relPath of rfcFiles) {
    const base = basename(relPath);
    const nameMatch = base.match(/^RFC-(\d{4})-[a-z0-9-]+\.md$/);
    if (!nameMatch) {
      errors.push(`${relPath}: RFC filename must match RFC-NNNN-slug.md.`);
      continue;
    }
    const expectedId = `RFC-${nameMatch[1]}`;
    const content = await Deno.readTextFile(joinPath(rootDir, relPath));
    const fm = parseFrontmatter(relPath, content, errors);
    if (!fm) {
      continue;
    }

    validateCommonMetadata(relPath, expectedId, fm, RFC_STATUSES, errors);

    const implementsIds: string[] = [];
    if (!Array.isArray(fm.implements) || fm.implements.length === 0) {
      errors.push(
        `${relPath}: frontmatter "implements" must be a non-empty array of ADR IDs.`,
      );
    } else {
      for (const item of fm.implements) {
        if (typeof item !== "string" || !knownAdrIds.has(item)) {
          errors.push(
            `${relPath}: frontmatter "implements" references unknown ADR "${
              String(item)
            }".`,
          );
        } else {
          implementsIds.push(item);
        }
      }
    }

    const headings = extractMarkdownHeadingTexts(content);
    for (const requiredHeading of REQUIRED_RFC_HEADINGS) {
      if (!headings.includes(requiredHeading)) {
        errors.push(
          `${relPath}: missing required section heading "${requiredHeading}".`,
        );
      }
    }

    checkNoPlaceholders(relPath, content, errors);
    if (typeof fm.status === "string") {
      rfcIndexEntries.push({
        id: expectedId,
        file: base,
        status: fm.status,
        implementsIds,
      });
    }
  }

  const expIndexEntries: Array<{ id: string; file: string; status: string }> =
    [];

  for (const relPath of expFiles) {
    const base = basename(relPath);
    const nameMatch = base.match(/^EXP-(\d{4})-[a-z0-9-]+\.md$/);
    if (!nameMatch) {
      errors.push(
        `${relPath}: experiment filename must match EXP-NNNN-slug.md.`,
      );
      continue;
    }
    const expectedId = `EXP-${nameMatch[1]}`;
    const content = await Deno.readTextFile(joinPath(rootDir, relPath));
    const fm = parseFrontmatter(relPath, content, errors);
    if (!fm) {
      continue;
    }

    validateCommonMetadata(
      relPath,
      expectedId,
      fm,
      EXPERIMENT_STATUSES,
      errors,
    );
    checkNoPlaceholders(relPath, content, errors);
    if (typeof fm.status === "string") {
      expIndexEntries.push({
        id: expectedId,
        file: base,
        status: fm.status,
      });
    }
  }

  await checkAdrIndexSync(rootDir, adrIndexEntries, errors);
  await checkRfcIndexSync(rootDir, rfcIndexEntries, errors);
  await checkExperimentIndexSync(rootDir, expIndexEntries, errors);

  return {
    adrs: adrFiles.length,
    rfcs: rfcFiles.length,
    experiments: expFiles.length,
  };
}

function parseFrontmatter(
  relPath: string,
  content: string,
  errors: string[],
): Record<string, unknown> | null {
  const normalized = content.replaceAll("\r\n", "\n");
  const match = normalized.match(/^---\n([\s\S]+?)\n---\n/);
  if (!match) {
    errors.push(`${relPath}: missing YAML frontmatter block.`);
    return null;
  }
  try {
    const parsed = parseYaml(match[1]);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      errors.push(`${relPath}: YAML frontmatter must be a mapping.`);
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    errors.push(
      `${relPath}: invalid YAML frontmatter: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return null;
  }
}

function validateCommonMetadata(
  relPath: string,
  expectedId: string,
  fm: Record<string, unknown>,
  allowedStatuses: Set<string>,
  errors: string[],
): void {
  if (fm.id !== expectedId) {
    errors.push(
      `${relPath}: frontmatter id "${
        String(fm.id)
      }" must match "${expectedId}".`,
    );
  }
  if (typeof fm.title !== "string" || !fm.title.trim()) {
    errors.push(`${relPath}: frontmatter "title" must be a non-empty string.`);
  }
  if (typeof fm.status !== "string" || !allowedStatuses.has(fm.status)) {
    errors.push(
      `${relPath}: frontmatter "status" must be one of [${
        [...allowedStatuses].join(", ")
      }].`,
    );
  }
  const created = normalizeDateField(fm.created);
  const updated = normalizeDateField(fm.updated);
  if (!created) {
    errors.push(`${relPath}: frontmatter "created" must be YYYY-MM-DD.`);
  }
  if (!updated) {
    errors.push(`${relPath}: frontmatter "updated" must be YYYY-MM-DD.`);
  }
  if (created && updated && updated < created) {
    errors.push(
      `${relPath}: frontmatter "updated" (${updated}) precedes "created" (${created}).`,
    );
  }
  if (!Array.isArray(fm.authors) || fm.authors.length === 0) {
    errors.push(
      `${relPath}: frontmatter "authors" must be a non-empty array.`,
    );
  }
}

function normalizeDateField(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  return null;
}

function checkNoPlaceholders(
  relPath: string,
  rawContent: string,
  errors: string[],
): void {
  const withoutFrontmatter = rawContent
    .replaceAll("\r\n", "\n")
    .replace(/^---\n[\s\S]+?\n---\n/, "");
  const body = stripInlineCode(stripFencedCodeBlocks(withoutFrontmatter));
  if (/\b(?:TODO|TBD|FIXME|XXX)\b/.test(body)) {
    errors.push(`${relPath}: contains unresolved TODO/TBD/FIXME marker.`);
  }
  if (/\bYYYY-MM-DD\b/.test(rawContent)) {
    errors.push(`${relPath}: contains template date placeholder YYYY-MM-DD.`);
  }
  if (/<[A-Za-z][A-Za-z0-9 _-]{1,40}>/.test(body)) {
    errors.push(`${relPath}: contains unresolved <placeholder> token.`);
  }
}

async function checkAdrIndexSync(
  rootDir: string,
  entries: Array<{ id: string; file: string; status: string }>,
  errors: string[],
): Promise<void> {
  const indexPath = "docs/decisions/README.md";
  let content: string;
  try {
    content = await Deno.readTextFile(joinPath(rootDir, indexPath));
  } catch {
    if (entries.length > 0) {
      errors.push(`${indexPath}: missing ADR index README.md.`);
    }
    return;
  }

  const rows = parseIndexRows(content);
  const expectedByFile = new Map(entries.map((entry) => [entry.file, entry]));

  for (const entry of entries) {
    const row = rows.get(entry.file);
    if (!row) {
      errors.push(`${indexPath}: missing index row for ${entry.file}.`);
      continue;
    }
    if (row.id !== entry.id || row.status !== entry.status) {
      errors.push(
        `${indexPath}: index row for ${entry.file} (${row.id}, ${row.status}) does not match frontmatter (${entry.id}, ${entry.status}).`,
      );
    }
  }

  for (const [file] of rows) {
    if (!expectedByFile.has(file)) {
      errors.push(
        `${indexPath}: index lists ${file} which does not exist in docs/decisions/.`,
      );
    }
  }
}

async function checkRfcIndexSync(
  rootDir: string,
  entries: Array<
    { id: string; file: string; status: string; implementsIds: string[] }
  >,
  errors: string[],
): Promise<void> {
  const indexPath = "docs/rfcs/README.md";
  let content: string;
  try {
    content = await Deno.readTextFile(joinPath(rootDir, indexPath));
  } catch {
    if (entries.length > 0) {
      errors.push(`${indexPath}: missing RFC index README.md.`);
    }
    return;
  }

  const rows = parseIndexRows(content);
  const expectedByFile = new Map(entries.map((entry) => [entry.file, entry]));

  for (const entry of entries) {
    const row = rows.get(entry.file);
    if (!row) {
      errors.push(`${indexPath}: missing index row for ${entry.file}.`);
      continue;
    }
    if (row.id !== entry.id || row.status !== entry.status) {
      errors.push(
        `${indexPath}: index row for ${entry.file} (${row.id}, ${row.status}) does not match frontmatter (${entry.id}, ${entry.status}).`,
      );
    }
    for (const adrId of entry.implementsIds) {
      if (!row.rawLine.includes(adrId)) {
        errors.push(
          `${indexPath}: index row for ${entry.file} must reference ${adrId}.`,
        );
      }
    }
  }

  for (const [file] of rows) {
    if (!expectedByFile.has(file)) {
      errors.push(
        `${indexPath}: index lists ${file} which does not exist in docs/rfcs/.`,
      );
    }
  }
}

async function checkExperimentIndexSync(
  rootDir: string,
  entries: Array<{ id: string; file: string; status: string }>,
  errors: string[],
): Promise<void> {
  const indexPath = "docs/experiments/README.md";
  let content: string;
  try {
    content = await Deno.readTextFile(joinPath(rootDir, indexPath));
  } catch {
    if (entries.length > 0) {
      errors.push(`${indexPath}: missing experiments index README.md.`);
    }
    return;
  }

  const rows = parseIndexRows(content);
  const expectedByFile = new Map(entries.map((entry) => [entry.file, entry]));

  for (const entry of entries) {
    const row = rows.get(entry.file);
    if (!row) {
      errors.push(`${indexPath}: missing index row for ${entry.file}.`);
      continue;
    }
    if (row.id !== entry.id || row.status !== entry.status) {
      errors.push(
        `${indexPath}: index row for ${entry.file} (${row.id}, ${row.status}) does not match frontmatter (${entry.id}, ${entry.status}).`,
      );
    }
  }

  for (const [file] of rows) {
    if (!expectedByFile.has(file)) {
      errors.push(
        `${indexPath}: index lists ${file} which does not exist in docs/experiments/.`,
      );
    }
  }
}

function parseIndexRows(
  content: string,
): Map<string, { id: string; status: string; rawLine: string }> {
  const rows = new Map<
    string,
    { id: string; status: string; rawLine: string }
  >();
  for (const line of content.replaceAll("\r\n", "\n").split("\n")) {
    const match = line.match(
      /^\|\s*\[([A-Z]+-\d{4})\]\(([^)]+\.md)\)\s*\|[^|]+\|\s*`([^`]+)`\s*\|/,
    );
    if (!match) {
      continue;
    }
    rows.set(match[2], {
      id: match[1],
      status: match[3],
      rawLine: line,
    });
  }
  return rows;
}

async function checkExampleTemplateSync(
  rootDir: string,
  errors: string[],
): Promise<void> {
  const exampleDir = joinPath(rootDir, "examples/iac-repo");
  try {
    const stat = await Deno.stat(exampleDir);
    if (!stat.isDirectory) {
      errors.push("examples/iac-repo is missing.");
      return;
    }
  } catch {
    errors.push("examples/iac-repo is missing.");
    return;
  }

  let exampleManifest: Record<string, unknown>;
  try {
    const raw = JSON.parse(
      await Deno.readTextFile(joinPath(exampleDir, "bunny-edge-scripts.json")),
    ) as unknown;
    validateIacManifest(raw);
    exampleManifest = raw as Record<string, unknown>;
  } catch (error) {
    errors.push(
      `examples/iac-repo/bunny-edge-scripts.json is invalid: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return;
  }

  const tempDir = await Deno.makeTempDir({ prefix: "bunny-check-docs-" });
  try {
    const scripts = exampleManifest.scripts as Array<{
      version?: string;
      digest?: string;
      variables?: Record<string, string>;
    }>;
    const firstScript = scripts[0] ?? {};
    const vars = firstScript.variables ?? {};
    await scaffoldIacRepo({
      ...defaultScaffoldOptions(),
      directory: tempDir,
      repo: String(exampleManifest.repo),
      allowedHosts: vars.DDNS_ALLOWED_HOSTS ?? "",
      allowedZones: vars.DDNS_ALLOWED_ZONES ?? "",
      zoneIds: vars.DDNS_ZONE_IDS ?? "",
      allowAllHosts: vars.DDNS_ALLOW_ALL_HOSTS === "true",
      ddnsVersion: firstScript.version,
      ddnsDigest: firstScript.digest,
      force: true,
    });

    for (
      const exactFile of [
        "bunny-edge-scripts.json",
        ".github/workflows/check.yml",
        ".github/workflows/check-updates.yml",
        ".gitignore",
        "LICENSE",
        "AGENTS.md",
        ".agents/skills/setup-bunny-edge-scripts/SKILL.md",
        "README.md",
      ]
    ) {
      let exampleContent = "";
      try {
        exampleContent = (await Deno.readTextFile(
          joinPath(exampleDir, exactFile),
        )).replaceAll("\r\n", "\n");
      } catch {
        errors.push(`examples/iac-repo/${exactFile} is missing.`);
        continue;
      }
      const generatedContent = (await Deno.readTextFile(
        joinPath(tempDir, exactFile),
      )).replaceAll("\r\n", "\n");
      if (exampleContent !== generatedContent) {
        errors.push(
          `examples/iac-repo/${exactFile} drifted from bunny-edge-scripts scaffold output.`,
        );
      }
    }
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
}

function isStaleRefScannedFile(relPath: string): boolean {
  if (!isTextFile(relPath)) {
    return false;
  }
  if (
    STALE_REF_EXEMPT_PREFIXES.some((prefix) => relPath.startsWith(prefix)) ||
    relPath.startsWith("scripts/check_docs")
  ) {
    return false;
  }
  return relPath.endsWith(".md") ||
    relPath.startsWith(".agents/skills/") ||
    relPath.startsWith(".github/") ||
    relPath.startsWith("examples/");
}

async function checkStalePreAdr0004Refs(
  rootDir: string,
  allFiles: string[],
  errors: string[],
): Promise<void> {
  for (const relPath of allFiles) {
    if (!isStaleRefScannedFile(relPath)) {
      continue;
    }
    const content = await Deno.readTextFile(joinPath(rootDir, relPath));
    for (const pattern of STALE_PRE_ADR0004_PATTERNS) {
      const match = content.match(pattern);
      if (match) {
        errors.push(
          `${relPath}: contains stale pre-ADR-0004 reference "${match[0]}".`,
        );
      }
    }
  }
}

async function checkLockstepVersionParity(
  rootDir: string,
  allFiles: string[],
  errors: string[],
): Promise<void> {
  const packageManifests = new Set<string>(versionManifestPaths);
  for (const relPath of allFiles) {
    if (/^packages\/[^/]+\/deno\.json$/.test(relPath)) {
      packageManifests.add(relPath);
    }
  }

  const observed: Array<{ source: string; version: string }> = [];

  for (const manifestPath of [...packageManifests].sort()) {
    try {
      const parsed = JSON.parse(
        await Deno.readTextFile(joinPath(rootDir, manifestPath)),
      ) as { version?: unknown };
      if (typeof parsed.version !== "string" || !parsed.version.trim()) {
        errors.push(`${manifestPath}: missing string "version" field.`);
      } else {
        observed.push({ source: manifestPath, version: parsed.version });
      }
    } catch {
      errors.push(`${manifestPath}: missing or invalid package manifest.`);
    }
  }

  try {
    const cliSource = await Deno.readTextFile(
      joinPath(rootDir, cliVersionSource),
    );
    const match = cliSource.match(/export const RELEASE_VERSION = "([^"]+)";/);
    if (!match) {
      errors.push(`${cliVersionSource}: missing RELEASE_VERSION constant.`);
    } else {
      observed.push({ source: cliVersionSource, version: match[1] });
    }
  } catch {
    errors.push(`${cliVersionSource}: missing CLI version source.`);
  }

  try {
    const example = JSON.parse(
      await Deno.readTextFile(joinPath(rootDir, exampleManifestPath)),
    ) as { scripts?: Array<{ name?: string; version?: unknown }> };
    if (!Array.isArray(example.scripts) || example.scripts.length === 0) {
      errors.push(
        `${exampleManifestPath}: missing non-empty scripts array for version parity check.`,
      );
    } else {
      for (const [index, script] of example.scripts.entries()) {
        if (typeof script?.version !== "string" || !script.version.trim()) {
          errors.push(
            `${exampleManifestPath}: script[${index}] missing string "version".`,
          );
        } else {
          observed.push({
            source: `${exampleManifestPath}#scripts[${index}]`,
            version: script.version,
          });
        }
      }
    }
  } catch {
    errors.push(`${exampleManifestPath}: missing or invalid example manifest.`);
  }

  if (observed.length === 0) {
    return;
  }
  const canonical = observed[0].version;
  for (const entry of observed.slice(1)) {
    if (entry.version !== canonical) {
      errors.push(
        `Lockstep version mismatch: ${entry.source} has "${entry.version}" while ${
          observed[0].source
        } has "${canonical}".`,
      );
    }
  }
}

async function checkToolchainSync(
  rootDir: string,
  errors: string[],
): Promise<void> {
  const toolVersions = new Map<string, string>();
  try {
    const content = await Deno.readTextFile(
      joinPath(rootDir, ".tool-versions"),
    );
    for (const line of content.replaceAll("\r\n", "\n").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }
      const match = trimmed.match(/^([a-z0-9_-]+)\s+(\S+)$/);
      if (match) {
        toolVersions.set(match[1], match[2]);
      }
    }
  } catch {
    errors.push(".tool-versions: missing file.");
    return;
  }

  const requiredTools = [
    ["deno", "DENO_VERSION"],
    ["gh", "GH_VERSION"],
    ["copilot", "COPILOT_VERSION"],
    ["oras", "ORAS_VERSION"],
  ] as const;

  for (const [tool] of requiredTools) {
    if (!toolVersions.has(tool)) {
      errors.push(`.tool-versions: missing "${tool}" entry.`);
    }
  }

  try {
    const dockerfile = await Deno.readTextFile(
      joinPath(rootDir, ".devcontainer/Dockerfile"),
    );
    for (const [tool, argName] of requiredTools) {
      const match = dockerfile.match(
        new RegExp(`^\\s*ARG\\s+${argName}=["']?([^\\s"']+)["']?\\s*$`, "m"),
      );
      if (!match) {
        errors.push(`.devcontainer/Dockerfile: missing ARG ${argName}.`);
        continue;
      }
      const expected = toolVersions.get(tool);
      if (expected && match[1] !== expected) {
        errors.push(
          `Toolchain version mismatch: .devcontainer/Dockerfile ${argName}=${
            match[1]
          } does not match .tool-versions ${tool}=${expected}.`,
        );
      }
    }
  } catch {
    errors.push(".devcontainer/Dockerfile: missing file.");
  }

  try {
    const composeRaw = await Deno.readTextFile(
      joinPath(rootDir, ".devcontainer/compose.yaml"),
    );
    const compose = parseYaml(composeRaw) as {
      services?: {
        development?: {
          build?: { args?: Record<string, unknown> };
        };
      };
    };
    const composeDeno = compose?.services?.development?.build?.args
      ?.DENO_VERSION;
    if (composeDeno === undefined || composeDeno === null) {
      errors.push(
        ".devcontainer/compose.yaml: missing services.development.build.args.DENO_VERSION.",
      );
    } else {
      const expectedDeno = toolVersions.get("deno");
      if (expectedDeno && String(composeDeno) !== expectedDeno) {
        errors.push(
          `Toolchain version mismatch: .devcontainer/compose.yaml DENO_VERSION=${
            String(composeDeno)
          } does not match .tool-versions deno=${expectedDeno}.`,
        );
      }
    }
  } catch {
    errors.push(".devcontainer/compose.yaml: missing or invalid YAML.");
  }
}

async function checkCorrectnessWitnessParity(
  rootDir: string,
  errors: string[],
): Promise<void> {
  let content: string;
  try {
    content = await Deno.readTextFile(joinPath(rootDir, "docs/correctness.md"));
  } catch {
    errors.push("docs/correctness.md: missing file.");
    return;
  }

  const expectedDdnsCount =
    `DDNS witnesses (${DEFAULT_MUTATION_WITNESSES.length})`;
  if (!content.includes(expectedDdnsCount)) {
    errors.push(
      `docs/correctness.md: must declare exact count "${expectedDdnsCount}".`,
    );
  }
  const expectedGitopsCount =
    `GitOps witnesses (${GITOPS_MUTATION_WITNESSES.length})`;
  if (!content.includes(expectedGitopsCount)) {
    errors.push(
      `docs/correctness.md: must declare exact count "${expectedGitopsCount}".`,
    );
  }

  for (
    const witness of [
      ...DEFAULT_MUTATION_WITNESSES,
      ...GITOPS_MUTATION_WITNESSES,
    ]
  ) {
    if (!content.includes(`\`${witness.name}\``)) {
      errors.push(
        `docs/correctness.md: missing mutation witness reference \`${witness.name}\`.`,
      );
    }
  }
}

export function extractMarkdownHeadingSlugs(rawContent: string): Set<string> {
  const slugs = new Set<string>();
  const counts = new Map<string, number>();

  for (const headingText of extractMarkdownHeadingTexts(rawContent)) {
    const baseSlug = githubHeadingSlug(headingText);
    if (!baseSlug) {
      continue;
    }
    const seen = counts.get(baseSlug) ?? 0;
    counts.set(baseSlug, seen + 1);
    slugs.add(seen === 0 ? baseSlug : `${baseSlug}-${seen}`);
  }

  return slugs;
}

export function extractMarkdownHeadingTexts(rawContent: string): string[] {
  const stripped = stripFencedCodeBlocks(
    rawContent.replaceAll("\r\n", "\n").replace(/^---\n[\s\S]+?\n---\n/, ""),
  );
  const headings: string[] = [];
  for (const line of stripped.split("\n")) {
    const match = line.match(/^\s{0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/);
    if (match) {
      headings.push(cleanHeadingText(match[1]));
    }
  }
  return headings;
}

function cleanHeadingText(raw: string): string {
  return raw
    .replace(/\[((?:\\.|[^\]])*)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, "$1")
    .trim();
}

export function githubHeadingSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]+/gu, "")
    .replaceAll(" ", "-");
}

function stripFencedCodeBlocks(content: string): string {
  const lines = content.split("\n");
  const out: string[] = [];
  let openChar: string | null = null;
  let openLen = 0;

  for (const line of lines) {
    const match = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (match) {
      const marker = match[1];
      const info = match[2].trim();
      if (openChar === null) {
        openChar = marker[0];
        openLen = marker.length;
        out.push("");
        continue;
      }
      if (marker[0] === openChar && marker.length >= openLen && info === "") {
        openChar = null;
        openLen = 0;
        out.push("");
        continue;
      }
    }
    out.push(openChar === null ? line : "");
  }

  return out.join("\n");
}

function isAgentPathCheckedFile(relPath: string): boolean {
  return relPath === "AGENTS.md" ||
    (relPath.endsWith("/AGENTS.md") && !relPath.startsWith("examples/")) ||
    (relPath.startsWith(".agents/") && relPath.endsWith(".md"));
}

async function checkAgentInlineCodePaths(
  rootDir: string,
  markdownFiles: string[],
  allFiles: string[],
  errors: string[],
): Promise<void> {
  const repoFiles = new Set(allFiles);
  const repoDirs = new Set<string>();
  for (const file of allFiles) {
    let dir = dirname(file);
    while (dir !== ".") {
      repoDirs.add(dir);
      dir = dirname(dir);
    }
  }

  for (const relPath of markdownFiles) {
    if (!isAgentPathCheckedFile(relPath)) {
      continue;
    }
    const rawContent = await Deno.readTextFile(joinPath(rootDir, relPath));
    const stripped = stripFencedCodeBlocks(rawContent.replaceAll("\r\n", "\n"));
    for (const span of extractInlineCodeSpans(stripped)) {
      const candidate = span.text.trim();
      if (!AGENT_REPO_PATH_RE.test(candidate)) {
        continue;
      }
      if (
        candidate.includes("*") ||
        candidate.includes("<") ||
        candidate.includes(">") ||
        candidate.includes("NNNN")
      ) {
        continue;
      }
      const isDirectoryRef = candidate.endsWith("/");
      const normalized = candidate.replace(/\/+$/, "");
      const segments = normalized.split("/");
      if (segments.some((segment) => segment === "." || segment === "..")) {
        errors.push(
          `${relPath}:${span.line}: inline-code path must not contain "." or ".." segments: \`${candidate}\`.`,
        );
        continue;
      }
      if (isDirectoryRef) {
        if (!repoDirs.has(normalized)) {
          errors.push(
            `${relPath}:${span.line}: broken inline-code repository path \`${candidate}\` (missing ${normalized}).`,
          );
        }
      } else if (!repoFiles.has(normalized) && !repoDirs.has(normalized)) {
        errors.push(
          `${relPath}:${span.line}: broken inline-code repository path \`${candidate}\` (missing ${normalized}).`,
        );
      }
    }
  }
}

function extractInlineCodeSpans(
  content: string,
): Array<{ text: string; line: number }> {
  const spans: Array<{ text: string; line: number }> = [];
  let line = 1;
  let index = 0;

  while (index < content.length) {
    if (content[index] === "`") {
      let tickCount = 0;
      while (content[index + tickCount] === "`") {
        tickCount += 1;
      }
      const closer = "`".repeat(tickCount);
      const end = content.indexOf(closer, index + tickCount);
      if (end >= 0) {
        const startLine = line;
        const inner = content.slice(index + tickCount, end);
        spans.push({ text: inner, line: startLine });
        for (let i = 0; i < inner.length; i += 1) {
          if (inner[i] === "\n") {
            line += 1;
          }
        }
        index = end + tickCount;
        continue;
      }
      index += tickCount;
      continue;
    }
    if (content[index] === "\n") {
      line += 1;
    }
    index += 1;
  }

  return spans;
}

function stripInlineCode(content: string): string {
  let result = "";
  let index = 0;
  while (index < content.length) {
    if (content[index] === "`") {
      let tickCount = 0;
      while (content[index + tickCount] === "`") {
        tickCount += 1;
      }
      const closer = "`".repeat(tickCount);
      const end = content.indexOf(closer, index + tickCount);
      if (end >= 0) {
        const inner = content.slice(index, end + tickCount);
        result += inner.replaceAll(/[^\n]/g, " ");
        index = end + tickCount;
        continue;
      }
      result += closer;
      index += tickCount;
      continue;
    }
    result += content[index];
    index += 1;
  }
  return result;
}

function extractLinkTarget(raw: string): string | null {
  if (!raw) {
    return null;
  }
  if (raw.startsWith("<")) {
    const endAngle = raw.indexOf(">");
    return endAngle > 1 ? raw.slice(1, endAngle).trim() : null;
  }
  const spaceIndex = raw.search(/\s/);
  return spaceIndex >= 0 ? raw.slice(0, spaceIndex).trim() : raw;
}

function countLinesBefore(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text[i] === "\n") {
      line += 1;
    }
  }
  return line;
}

function normalizeRelativePath(path: string): string | null {
  const parts: string[] = [];
  for (const segment of path.split("/")) {
    if (!segment || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (parts.length === 0) {
        return null;
      }
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.length === 0 ? "." : parts.join("/");
}

async function listRepoFiles(rootDir: string): Promise<string[]> {
  let hasGit = false;
  try {
    await Deno.stat(joinPath(rootDir, ".git"));
    hasGit = true;
  } catch {
    hasGit = false;
  }

  const candidates = hasGit
    ? await listGitFiles(rootDir)
    : await walkDirectoryFiles(rootDir, "");

  const existing: string[] = [];
  for (const relPath of candidates) {
    if (isExcludedPath(relPath)) {
      continue;
    }
    try {
      const info = await Deno.stat(joinPath(rootDir, relPath));
      if (info.isFile) {
        existing.push(relPath);
      }
    } catch {
      // Skip deleted files still present in git index.
    }
  }
  return [...new Set(existing)].sort();
}

async function listGitFiles(rootDir: string): Promise<string[]> {
  const output = await new Deno.Command("git", {
    args: [
      "-C",
      rootDir,
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
    ],
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!output.success) {
    return walkDirectoryFiles(rootDir, "");
  }
  return new TextDecoder()
    .decode(output.stdout)
    .split("\0")
    .filter(Boolean);
}

async function walkDirectoryFiles(
  rootDir: string,
  relDir: string,
): Promise<string[]> {
  const dirPath = relDir ? joinPath(rootDir, relDir) : rootDir;
  const results: string[] = [];
  for await (const entry of Deno.readDir(dirPath)) {
    const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory) {
      if (isExcludedPath(`${relPath}/`)) {
        continue;
      }
      results.push(...await walkDirectoryFiles(rootDir, relPath));
    } else if (entry.isFile && !isExcludedPath(relPath)) {
      results.push(relPath);
    }
  }
  return results;
}

function isExcludedPath(relPath: string): boolean {
  return EXCLUDED_DIR_PREFIXES.some((prefix) => relPath.startsWith(prefix)) ||
    EXCLUDED_GENERATED_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

function isTextFile(relPath: string): boolean {
  const base = basename(relPath);
  if (TEXT_BASENAMES.has(base) || base.startsWith(".env")) {
    return true;
  }
  for (const ext of TEXT_EXTENSIONS) {
    if (relPath.endsWith(ext)) {
      return true;
    }
  }
  return false;
}

function defaultRootDir(): string {
  return decodeURIComponent(new URL("..", import.meta.url).pathname);
}

function normalizeRootDir(path: string): string {
  return path.endsWith("/") && path.length > 1 ? path.slice(0, -1) : path;
}

function joinPath(...parts: string[]): string {
  return parts.join("/").replaceAll(/\/+/g, "/");
}

function dirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "." : path.slice(0, index);
}

function basename(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? path : path.slice(index + 1);
}
