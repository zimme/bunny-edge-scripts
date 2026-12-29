import { parse as parseYaml } from "yaml";
import {
  defaultOptions,
  scaffoldProject,
} from "../packages/create-bunny-ddns/src/mod.ts";

const PINNED_USES_RE =
  /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*@[0-9a-f]{40}$/;
const IMAGE_DIGEST_RE = /@sha256:[0-9a-f]{64}$/i;
const SECRET_CONTEXT_RE = /\bsecrets\s*(?:\.|\[)|\btojson\s*\(\s*secrets\s*\)/i;

const DEFAULT_WORKFLOW_DIRS = [
  ".github/workflows",
  "examples/ddns-edge-script-repo/.github/workflows",
];

const FIXTURE_DIR = "scripts/fixtures/workflows";

if (import.meta.main) {
  if (Deno.args.length > 0) {
    await checkWorkflowTargets(Deno.args);
  } else {
    await checkAllWorkflows();
  }
  console.log("check_workflows: ok");
}

export async function checkAllWorkflows(): Promise<void> {
  const violations: string[] = [];

  for (const dir of DEFAULT_WORKFLOW_DIRS) {
    const files = await collectWorkflowFiles(dir);
    if (files.length === 0) {
      violations.push(`${dir}: no workflow files found`);
      continue;
    }
    for (const file of files) {
      violations.push(...await checkWorkflowFile(file));
    }
  }

  violations.push(...await checkGeneratedDeployWorkflow());

  if (violations.length > 0) {
    throw new Error(
      `Workflow policy violations:\n${violations.join("\n")}`,
    );
  }

  await verifyNegativeFixtures();
}

export async function checkWorkflowTargets(
  targets: readonly string[],
): Promise<void> {
  const violations: string[] = [];
  for (const target of targets) {
    const stat = await Deno.stat(target);
    if (stat.isDirectory) {
      const files = await collectWorkflowFiles(target);
      for (const file of files) {
        violations.push(...await checkWorkflowFile(file));
      }
    } else {
      violations.push(...await checkWorkflowFile(target));
    }
  }
  if (violations.length > 0) {
    throw new Error(
      `Workflow policy violations:\n${violations.join("\n")}`,
    );
  }
}

export async function checkGeneratedDeployWorkflow(): Promise<string[]> {
  const tempDir = await Deno.makeTempDir({ prefix: "bunny-workflow-check-" });
  try {
    await scaffoldProject({
      ...defaultOptions(),
      directory: tempDir,
      deployMode: "github-action",
      installDependencies: false,
      force: true,
    });
    const content = await Deno.readTextFile(
      `${tempDir}/.github/workflows/deploy.yml`,
    );
    return checkWorkflowContent(
      "generated:.github/workflows/deploy.yml",
      content,
    );
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
}

export async function verifyNegativeFixtures(
  fixtureDir = FIXTURE_DIR,
): Promise<void> {
  const files = await collectWorkflowFiles(fixtureDir);
  if (files.length === 0) {
    throw new Error(`No workflow test fixtures found in ${fixtureDir}`);
  }
  for (const file of files) {
    const content = await Deno.readTextFile(file);
    const expectLine = content
      .split(/\r?\n/)
      .find((line) => line.startsWith("# expect: "));
    if (!expectLine) {
      throw new Error(`${file}: missing '# expect: <substring>' header`);
    }
    const expected = expectLine.slice("# expect: ".length).trim();
    if (!expected) {
      throw new Error(`${file}: empty '# expect:' expectation`);
    }
    const violations = checkWorkflowContent(file, content);
    if (violations.length === 0) {
      throw new Error(
        `${file}: negative workflow fixture was unexpectedly accepted`,
      );
    }
    if (!violations.some((violation) => violation.includes(expected))) {
      throw new Error(
        `${file}: failed for wrong reason.\nExpected substring: ${expected}\nActual:\n${
          violations.join("\n")
        }`,
      );
    }
  }
}

export async function checkWorkflowFile(filePath: string): Promise<string[]> {
  const content = await Deno.readTextFile(filePath);
  return checkWorkflowContent(filePath, content);
}

export function checkWorkflowContent(
  filePath: string,
  content: string,
): string[] {
  let doc: unknown;
  try {
    doc = parseYaml(content);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [`${filePath}: invalid YAML: ${message}`];
  }

  if (!isRecord(doc)) {
    return [`${filePath}: workflow must be a YAML mapping`];
  }

  const violations: string[] = [];
  const hasTopPermissions = "permissions" in doc &&
    doc.permissions !== undefined && doc.permissions !== null;

  if (doc.permissions === "write-all") {
    violations.push(`${filePath}: workflow requests write-all permissions`);
  }

  const triggers = extractTriggers(doc);
  const hasPullRequestTarget = triggers.includes("pull_request_target");
  const hasPullRequest = triggers.includes("pull_request");

  if (hasPullRequestTarget) {
    violations.push(`${filePath}: pull_request_target is not allowed`);
  }

  if (hasPullRequest || hasPullRequestTarget) {
    if (hasSecretExpression(doc)) {
      violations.push(`${filePath}: pull request workflow references secrets`);
    }
    checkPullRequestPermissions(
      filePath,
      doc.permissions,
      "workflow",
      violations,
    );
  }

  const jobs = doc.jobs;
  if (!isRecord(jobs) || Object.keys(jobs).length === 0) {
    violations.push(`${filePath}: missing jobs mapping`);
    return violations;
  }

  for (const [jobId, jobValue] of Object.entries(jobs)) {
    if (!isRecord(jobValue)) {
      violations.push(`${filePath}: job '${jobId}' must be a mapping`);
      continue;
    }

    const jobHasPermissions = "permissions" in jobValue &&
      jobValue.permissions !== undefined && jobValue.permissions !== null;

    if (jobValue.permissions === "write-all") {
      violations.push(
        `${filePath}: job '${jobId}' requests write-all permissions`,
      );
    }

    if (!hasTopPermissions && !jobHasPermissions) {
      violations.push(
        `${filePath}: missing permissions block (job '${jobId}')`,
      );
    }

    if (hasPullRequest || hasPullRequestTarget) {
      if (
        jobValue.secrets === "inherit" ||
        (isRecord(jobValue.secrets) && Object.keys(jobValue.secrets).length > 0)
      ) {
        violations.push(
          `${filePath}: pull request workflow job '${jobId}' references secrets`,
        );
      }
      if (
        typeof jobValue.if === "string" &&
        expressionReferencesSecrets(jobValue.if)
      ) {
        violations.push(
          `${filePath}: pull request workflow job '${jobId}' if condition references secrets`,
        );
      }
      checkPullRequestPermissions(
        filePath,
        jobValue.permissions,
        `job '${jobId}'`,
        violations,
      );
    }

    if (typeof jobValue.uses === "string") {
      checkUsesReference(filePath, jobValue.uses, violations);
    }

    checkContainerField(filePath, jobValue.container, violations);
    if (isRecord(jobValue.services)) {
      for (const service of Object.values(jobValue.services)) {
        checkContainerField(filePath, service, violations);
      }
    }

    if (Array.isArray(jobValue.steps)) {
      for (const step of jobValue.steps) {
        if (!isRecord(step)) {
          violations.push(`${filePath}: step in '${jobId}' must be a mapping`);
          continue;
        }
        if (
          (hasPullRequest || hasPullRequestTarget) &&
          typeof step.if === "string" &&
          expressionReferencesSecrets(step.if)
        ) {
          violations.push(
            `${filePath}: pull request workflow step in '${jobId}' if condition references secrets`,
          );
        }
        if (typeof step.uses === "string") {
          const uses = step.uses.trim();
          checkUsesReference(filePath, uses, violations);
          if (isCheckoutAction(uses)) {
            const persistCredentials = isRecord(step.with)
              ? step.with["persist-credentials"]
              : undefined;
            if (persistCredentials !== false) {
              violations.push(
                `${filePath}: actions/checkout step must set with.persist-credentials: false`,
              );
            }
          }
        }
        if (typeof step.run === "string" && step.run.includes("${{")) {
          violations.push(
            `${filePath}: run block interpolates \${{ }} directly; pass values via env:`,
          );
        }
      }
    }
  }

  return violations;
}

function checkUsesReference(
  filePath: string,
  rawUses: string,
  violations: string[],
): void {
  const uses = rawUses.trim();
  if (uses.startsWith("./")) {
    return;
  }
  if (uses.toLowerCase().startsWith("docker://")) {
    violations.push(`${filePath}: docker:// action is not allowed: ${uses}`);
    return;
  }
  if (!PINNED_USES_RE.test(uses)) {
    violations.push(
      `${filePath}: action not pinned to a full commit SHA: ${uses}`,
    );
  }
}

function isCheckoutAction(uses: string): boolean {
  const normalized = uses.trim().toLowerCase();
  return normalized === "actions/checkout" ||
    normalized.startsWith("actions/checkout@") ||
    normalized.startsWith("actions/checkout/");
}

function checkContainerField(
  filePath: string,
  value: unknown,
  violations: string[],
): void {
  if (typeof value === "string") {
    checkImageReference(filePath, value, violations);
    return;
  }
  if (isRecord(value) && typeof value.image === "string") {
    checkImageReference(filePath, value.image, violations);
  }
}

function checkImageReference(
  filePath: string,
  rawImage: string,
  violations: string[],
): void {
  const image = rawImage.trim();
  if (!image) {
    violations.push(`${filePath}: empty container/image reference`);
    return;
  }
  if (image.includes("${{")) {
    return;
  }
  if (!IMAGE_DIGEST_RE.test(image)) {
    violations.push(
      `${filePath}: container/image reference without @sha256 digest: ${image}`,
    );
  }
}

function checkPullRequestPermissions(
  filePath: string,
  permissions: unknown,
  scopeLabel: string,
  violations: string[],
): void {
  if (permissions === undefined || permissions === null) {
    return;
  }
  if (permissions === "write-all") {
    violations.push(
      `${filePath}: pull request workflow (${scopeLabel}) requests write permission (write-all)`,
    );
    return;
  }
  if (!isRecord(permissions)) {
    return;
  }
  for (const [scope, level] of Object.entries(permissions)) {
    if (level !== "write") {
      continue;
    }
    if (scope === "id-token") {
      violations.push(
        `${filePath}: pull request workflow (${scopeLabel}) requests id-token: write`,
      );
    } else if (scope !== "security-events") {
      violations.push(
        `${filePath}: pull request workflow (${scopeLabel}) requests write permission (${scope}: write)`,
      );
    }
  }
}

function extractTriggers(doc: Record<string, unknown>): string[] {
  const onValue = "on" in doc ? doc.on : doc["true"];
  if (typeof onValue === "string") {
    return [onValue];
  }
  if (Array.isArray(onValue)) {
    return onValue.filter((item): item is string => typeof item === "string");
  }
  if (isRecord(onValue)) {
    return Object.keys(onValue);
  }
  return [];
}

function hasSecretExpression(value: unknown): boolean {
  if (typeof value === "string") {
    return extractGitHubExpressions(value).some(expressionReferencesSecrets);
  }
  if (Array.isArray(value)) {
    return value.some(hasSecretExpression);
  }
  if (isRecord(value)) {
    return Object.values(value).some(hasSecretExpression);
  }
  return false;
}

function extractGitHubExpressions(text: string): string[] {
  const expressions: string[] = [];
  let index = 0;

  while (index < text.length) {
    const start = text.indexOf("${{", index);
    if (start === -1) {
      break;
    }
    let pos = start + 3;
    let inString = false;
    let closed = false;

    while (pos < text.length) {
      const ch = text[pos];
      if (inString) {
        if (ch === "'") {
          if (text[pos + 1] === "'") {
            pos += 2;
            continue;
          }
          inString = false;
        }
        pos += 1;
        continue;
      }

      if (ch === "'") {
        inString = true;
        pos += 1;
        continue;
      }
      if (ch === "}" && text[pos + 1] === "}") {
        expressions.push(text.slice(start + 3, pos));
        index = pos + 2;
        closed = true;
        break;
      }
      pos += 1;
    }

    if (!closed) {
      expressions.push(text.slice(start + 3));
      break;
    }
  }

  return expressions;
}

function expressionReferencesSecrets(expression: string): boolean {
  return SECRET_CONTEXT_RE.test(stripSingleQuotedLiterals(expression));
}

function stripSingleQuotedLiterals(expression: string): string {
  let result = "";
  let inString = false;

  for (let i = 0; i < expression.length; i += 1) {
    const ch = expression[i];
    if (inString) {
      if (ch === "'") {
        if (expression[i + 1] === "'") {
          i += 1;
          continue;
        }
        inString = false;
      }
      continue;
    }
    if (ch === "'") {
      inString = true;
      continue;
    }
    result += ch;
  }

  return result;
}

async function collectWorkflowFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  for await (const entry of Deno.readDir(directory)) {
    if (
      entry.isFile &&
      (entry.name.endsWith(".yml") || entry.name.endsWith(".yaml"))
    ) {
      files.push(`${directory}/${entry.name}`);
    }
  }
  files.sort();
  return files;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
