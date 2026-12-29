export interface SecretRule {
  name: string;
  pattern: RegExp;
}

export interface SecretFinding {
  path: string;
  rule: string;
}

const EXCLUDED_SEGMENTS = new Set([
  ".git",
  "dist",
  "node_modules",
  ".cspellcache",
  ".npm-cache",
  ".release",
]);

const EXAMPLE_GENERATED_RE = /^examples\/[^/]+\/generated(?:\/|$)/;

export const SECRET_RULES: readonly SecretRule[] = [
  {
    name: "private-key",
    pattern: new RegExp(
      "-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE " +
        "KEY-----",
    ),
  },
  {
    name: "bunny-scoped-key",
    pattern: /\bbnyscpd_[A-Za-z0-9_-]{16,}/,
  },
  {
    name: "bunny-api-key",
    pattern:
      /\b(?:BUNNY(?:NET)?_API_KEY|BUNNY_ACCESS_KEY)\s*[:=]\s*["']?[A-Za-z0-9_-]{20,}/,
  },
  {
    name: "ddns-shared-secret",
    pattern: /\bDDNS_SHARED_SECRETS?\s*[:=]\s*["']?[A-Za-z0-9_./+=-]{20,}/,
  },
  {
    name: "ddns-clients-json",
    pattern: /\bDDNS_CLIENTS\s*[:=]\s*["']?\s*\[\s*\{/,
  },
  {
    name: "github-token",
    pattern: /\b(?:gh[oprsu]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})/,
  },
  {
    name: "gitlab-token",
    pattern: /\bglpat-[A-Za-z0-9_-]{20,}/,
  },
  {
    name: "aws-access-key-id",
    pattern: /\bAKIA[0-9A-Z]{16}\b/,
  },
  {
    name: "npm-token",
    pattern: /\bnpm_[A-Za-z0-9]{36}\b/,
  },
  {
    name: "aws-secret-access-key",
    pattern: /\bAWS_SECRET_ACCESS_KEY\s*[:=]\s*["']?[A-Za-z0-9/+=]{20,}/,
  },
  {
    name: "github-webhook-secret",
    pattern: /\bGITHUB_WEBHOOK_SECRET\s*[:=]\s*["']?[A-Za-z0-9_./+=-]{16,}/,
  },
  {
    name: "github-read-token",
    pattern: /\bGITHUB_READ_TOKEN\s*[:=]\s*["']?[A-Za-z0-9_./+=-]{16,}/,
  },
];

if (import.meta.main) {
  const targets = Deno.args.length > 0 ? Deno.args : ["."];
  const findings: SecretFinding[] = [];
  for (const target of targets) {
    findings.push(...await scanSecrets(target));
  }
  if (findings.length > 0) {
    for (const finding of findings) {
      console.error(
        `check_secrets: ${finding.path} matched rule "${finding.rule}"`,
      );
    }
    Deno.exit(1);
  }
  console.log("check_secrets: ok");
}

export function scanTextForSecrets(
  filePath: string,
  text: string,
): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const rule of SECRET_RULES) {
    if (rule.pattern.test(text)) {
      findings.push({ path: filePath, rule: rule.name });
    }
  }
  return findings;
}

export async function scanSecrets(targetPath = "."): Promise<SecretFinding[]> {
  const stat = await Deno.lstat(targetPath);
  if (stat.isSymlink) {
    return [];
  }
  if (stat.isFile) {
    return await scanFile(targetPath);
  }

  const findings: SecretFinding[] = [];
  await walkDirectory(targetPath, "", findings);
  return findings;
}

async function walkDirectory(
  rootDir: string,
  relativeDir: string,
  findings: SecretFinding[],
): Promise<void> {
  const currentDir = relativeDir ? joinPath(rootDir, relativeDir) : rootDir;
  const entries: Deno.DirEntry[] = [];
  for await (const entry of Deno.readDir(currentDir)) {
    entries.push(entry);
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (entry.isSymlink) {
      continue;
    }
    const relativePath = relativeDir
      ? `${relativeDir}/${entry.name}`
      : entry.name;
    if (isExcludedPath(relativePath)) {
      continue;
    }
    if (entry.isDirectory) {
      await walkDirectory(rootDir, relativePath, findings);
    } else if (entry.isFile) {
      const displayPath = rootDir === "."
        ? relativePath
        : joinPath(rootDir, relativePath);
      findings.push(...await scanFile(displayPath));
    }
  }
}

async function scanFile(filePath: string): Promise<SecretFinding[]> {
  const bytes = await Deno.readFile(filePath);
  if (bytes.includes(0)) {
    return [];
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  return scanTextForSecrets(filePath, text);
}

export function isExcludedPath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/");
  const segments = normalized.split("/");
  if (segments.some((segment) => EXCLUDED_SEGMENTS.has(segment))) {
    return true;
  }
  if (
    normalized === ".devcontainer/.tmp" ||
    normalized.startsWith(".devcontainer/.tmp/")
  ) {
    return true;
  }
  return EXAMPLE_GENERATED_RE.test(normalized);
}

function joinPath(base: string, child: string): string {
  return `${base.replace(/\/+$/, "")}/${child}`;
}
