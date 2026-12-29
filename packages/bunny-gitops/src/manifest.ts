import {
  isValidGhcrArtifact,
  isValidRepo,
  isValidSha256Digest,
} from "./core.ts";

/** Declarative configuration for a single managed Bunny Edge Script. */
export interface ManagedScriptSpec {
  /** DNS-safe script slug used for identification and Bunny script naming. */
  name: string;
  /** Assigned Bunny Edge Script ID, or `null` before `--initial-setup`. */
  script_id: number | null;
  /** GHCR OCI artifact repository reference (`ghcr.io/<owner>/<name>`). */
  artifact: string;
  /** Expected SemVer artifact version. */
  version: string;
  /** Immutable OCI manifest digest (`sha256:<64-hex>`). */
  digest: string;
  /** Non-secret Edge Script environment variables to converge on Bunny. */
  variables: Record<string, string>;
  /** Optional custom FQDN attached to the script's Bunny pull zone. */
  hostname?: string;
  /** Optional Bunny DNS zone ID used when `manage_dns` is enabled. */
  dns_zone_id?: number;
  /** Whether CLI setup should manage a DNS record for `hostname`. */
  manage_dns?: boolean;
}

/** Validated schema v1 declarative IaC manifest (`bunny-edge-scripts.json`). */
export interface IacManifest {
  /** Manifest schema version (must be `1`). */
  schema_version: 1;
  /** GitHub repository (`owner/repo`) that owns this manifest. */
  repo: string;
  /** Optional deploy tag prefix filter (otherwise SemVer/CalVer tags match). */
  tag_prefix?: string;
  /** Non-empty list of managed Bunny Edge Scripts. */
  scripts: ManagedScriptSpec[];
}

const TOP_LEVEL_KEYS = new Set([
  "schema_version",
  "repo",
  "tag_prefix",
  "scripts",
]);
const SCRIPT_KEYS = new Set([
  "name",
  "script_id",
  "artifact",
  "version",
  "digest",
  "variables",
  "hostname",
  "dns_zone_id",
  "manage_dns",
]);
const SCRIPT_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SEMVER_RE =
  /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$/;
const VAR_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SECRET_VAR_NAMES = new Set([
  "BUNNY_API_KEY",
  "BUNNY_ACCESS_KEY",
  "DDNS_CLIENTS",
  "DDNS_SHARED_SECRET",
  "DDNS_SHARED_SECRETS",
  "GITHUB_WEBHOOK_SECRET",
  "GITHUB_READ_TOKEN",
]);
const SECRET_VAR_SUFFIX_RE =
  /(?:^|_)(?:SECRETS?|TOKENS?|PASSWORDS?|API_KEYS?|ACCESS_KEYS?|PRIVATE_KEYS?|PASSPHRASES?|CREDENTIALS?)$/;

function isFqdn(hostname: unknown): hostname is string {
  if (
    typeof hostname !== "string" || hostname.length === 0 ||
    hostname.length > 253
  ) {
    return false;
  }
  const labels = hostname.toLowerCase().split(".");
  if (labels.length < 2) {
    return false;
  }
  return labels.every(
    (label) =>
      label.length >= 1 &&
      label.length <= 63 &&
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
  );
}

/** Returns `true` if `name` is a secret variable that must not be stored in `bunny-edge-scripts.json`. */
export function isForbiddenSecretVariableName(name: string): boolean {
  const upper = name.toUpperCase();
  return SECRET_VAR_NAMES.has(upper) || SECRET_VAR_SUFFIX_RE.test(upper);
}

/** Parses and strictly validates an untrusted `bunny-edge-scripts.json` manifest object. */
export function validateIacManifest(raw: unknown): IacManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("bunny-edge-scripts.json must be a JSON object.");
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      throw new Error(`Unknown manifest field: ${key}`);
    }
  }
  if (obj.schema_version !== 1) {
    throw new Error("manifest schema_version must be 1.");
  }
  if (!isValidRepo(obj.repo)) {
    throw new Error("manifest repo must be a valid owner/repo value.");
  }
  if (obj.tag_prefix !== undefined) {
    if (
      typeof obj.tag_prefix !== "string" ||
      obj.tag_prefix.length > 32 ||
      !/^[A-Za-z0-9._/-]*$/.test(obj.tag_prefix)
    ) {
      throw new Error("manifest tag_prefix contains invalid characters.");
    }
  }
  if (!Array.isArray(obj.scripts) || obj.scripts.length === 0) {
    throw new Error("manifest scripts must be a non-empty array.");
  }

  const seenNames = new Set<string>();
  const seenIds = new Set<number>();
  const scripts: ManagedScriptSpec[] = obj.scripts.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`scripts[${index}] must be an object.`);
    }
    const item = entry as Record<string, unknown>;
    for (const key of Object.keys(item)) {
      if (!SCRIPT_KEYS.has(key)) {
        throw new Error(`Unknown field in scripts[${index}]: ${key}`);
      }
    }
    if (typeof item.name !== "string" || !SCRIPT_NAME_RE.test(item.name)) {
      throw new Error(
        `scripts[${index}].name must be a lowercase DNS-safe slug.`,
      );
    }
    if (seenNames.has(item.name)) {
      throw new Error(`Duplicate script name: ${item.name}`);
    }
    seenNames.add(item.name);

    let scriptId: number | null = null;
    if (item.script_id !== null && item.script_id !== undefined) {
      if (
        !Number.isSafeInteger(item.script_id) || (item.script_id as number) <= 0
      ) {
        throw new Error(
          `scripts[${index}].script_id must be a positive integer or null.`,
        );
      }
      scriptId = item.script_id as number;
      if (seenIds.has(scriptId)) {
        throw new Error(`Duplicate script_id: ${scriptId}`);
      }
      seenIds.add(scriptId);
    }

    if (!isValidGhcrArtifact(item.artifact)) {
      throw new Error(
        `scripts[${index}].artifact must be a valid ghcr.io/owner/name reference.`,
      );
    }
    if (typeof item.version !== "string" || !SEMVER_RE.test(item.version)) {
      throw new Error(
        `scripts[${index}].version must be SemVer X.Y.Z or X.Y.Z-prerelease.`,
      );
    }
    if (!isValidSha256Digest(item.digest)) {
      throw new Error(
        `scripts[${index}].digest must be sha256:<64-hex>.`,
      );
    }

    const rawVars = item.variables ?? {};
    if (!rawVars || typeof rawVars !== "object" || Array.isArray(rawVars)) {
      throw new Error(`scripts[${index}].variables must be an object.`);
    }
    const variables: Record<string, string> = {};
    for (
      const [varName, varValue] of Object.entries(
        rawVars as Record<string, unknown>,
      )
    ) {
      if (!VAR_NAME_RE.test(varName)) {
        throw new Error(
          `Invalid variable name "${varName}" in scripts[${index}].`,
        );
      }
      if (isForbiddenSecretVariableName(varName)) {
        throw new Error(
          `Secret variable "${varName}" is not allowed in bunny-edge-scripts.json; store secrets in Bunny.`,
        );
      }
      if (typeof varValue !== "string" || varValue.length > 4096) {
        throw new Error(
          `Variable "${varName}" in scripts[${index}] must be a string up to 4096 chars.`,
        );
      }
      variables[varName] = varValue;
    }

    if (item.hostname !== undefined && !isFqdn(item.hostname)) {
      throw new Error(`scripts[${index}].hostname must be a valid FQDN.`);
    }
    if (
      item.dns_zone_id !== undefined &&
      (!Number.isSafeInteger(item.dns_zone_id) ||
        (item.dns_zone_id as number) <= 0)
    ) {
      throw new Error(
        `scripts[${index}].dns_zone_id must be a positive integer.`,
      );
    }
    if (item.manage_dns !== undefined && typeof item.manage_dns !== "boolean") {
      throw new Error(`scripts[${index}].manage_dns must be a boolean.`);
    }

    return {
      name: item.name,
      script_id: scriptId,
      artifact: item.artifact,
      version: item.version,
      digest: item.digest,
      variables,
      ...(item.hostname !== undefined
        ? { hostname: item.hostname as string }
        : {}),
      ...(item.dns_zone_id !== undefined
        ? { dns_zone_id: item.dns_zone_id as number }
        : {}),
      ...(item.manage_dns !== undefined
        ? { manage_dns: item.manage_dns as boolean }
        : {}),
    };
  });

  return {
    schema_version: 1,
    repo: obj.repo,
    ...(obj.tag_prefix !== undefined
      ? { tag_prefix: obj.tag_prefix as string }
      : {}),
    scripts,
  };
}
