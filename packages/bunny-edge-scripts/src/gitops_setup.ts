import {
  type IacManifest,
  MANAGED_DIGEST_VAR,
  sha256Hex,
  validateIacManifest,
} from "@zimme/bunny-gitops";
import {
  type BunnyTransport,
  type CommandRunner,
  defaultCommandRunner,
} from "./bunny_transport.ts";
import {
  deliverClientSecret,
  type DeliverSecretOptions,
  generateClientSecret,
  type SecretDeliveryResult,
  type SinkTargetOptions,
} from "./secret_sinks.ts";
import { isValidGitHubToken } from "./github_token.ts";

interface LinkedPullZoneResponse {
  Id?: number;
  PullZoneName?: string | null;
  DefaultHostname?: string | null;
}

export interface EdgeScriptResponse {
  Id: number;
  Name?: string;
  DefaultHostname?: string | null;
  SystemHostname?: string | null;
  LinkedPullZones?: LinkedPullZoneResponse[] | null;
  EdgeScriptVariables?:
    | Array<{ Id?: number; Name: string; DefaultValue?: string | null }>
    | null;
  ScriptVariables?:
    | Array<{ Id?: number; Name: string; DefaultValue?: string | null }>
    | null;
}

/** Extracts the normalized HTTPS base URL for a Bunny Edge Script without double-prefixing. */
export function extractScriptBaseUrl(
  script: EdgeScriptResponse | undefined,
): string | null {
  const candidates = [
    script?.DefaultHostname,
    script?.SystemHostname,
    script?.LinkedPullZones?.[0]?.DefaultHostname,
  ];
  for (const raw of candidates) {
    const trimmed = raw?.trim().replace(/\/+$/, "");
    if (!trimmed) continue;
    return trimmed.startsWith("https://") || trimmed.startsWith("http://")
      ? trimmed
      : `https://${trimmed}`;
  }
  const pzName = script?.LinkedPullZones?.[0]?.PullZoneName?.trim().replace(
    /\/+$/,
    "",
  );
  if (pzName) {
    if (pzName.startsWith("https://") || pzName.startsWith("http://")) {
      return pzName;
    }
    return pzName.includes(".")
      ? `https://${pzName}`
      : `https://${pzName}.b-cdn.net`;
  }
  return null;
}

interface ScopedKeyResponse {
  Id?: string | number;
  id?: string | number;
  Key?: string;
  key?: string;
  ApiKey?: string;
  apiKey?: string;
  Token?: string;
  token?: string;
}

export interface InitialSetupResult {
  repo: string;
  deployerScriptId: number;
  deployerHostname: string | null;
  managedScripts: Array<
    { name: string; script_id: number; hostname: string | null }
  >;
  scopedKeyId: string | null;
  webhookRegistered: boolean;
  safeAiHandoff: string;
}

export interface DeployPlan {
  plan_hash: string;
  repo: string;
  changes: Array<{
    name: string;
    script_id: number;
    version: string;
    digest: string;
    set_variables: Record<string, string>;
    delete_variables: string[];
  }>;
}

function randomHex(bytesLength = 32): string {
  const bytes = new Uint8Array(bytesLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function mintScopedKey(
  transport: BunnyTransport,
  options: {
    name: string;
    description: string;
    permissions: string[];
    resources: Record<string, string[]>;
  },
): Promise<{ id: string | null; secret: string }> {
  const resp = await transport.request<ScopedKeyResponse>(
    "POST",
    "/apikey/scoped",
    {
      Name: options.name,
      Description: options.description,
      Permissions: options.permissions,
      Resources: options.resources,
    },
  );
  const rawId = resp?.Id ?? resp?.id;
  const id = rawId !== undefined && rawId !== null ? String(rawId) : null;
  const secret = resp?.Key ?? resp?.key ?? resp?.ApiKey ?? resp?.apiKey ??
    resp?.Token ?? resp?.token ?? "";
  if (!secret) {
    throw new Error("Bunny POST /apikey/scoped did not return a scoped key.");
  }
  return { id, secret };
}

async function createEdgeScript(
  transport: BunnyTransport,
  name: string,
  code: string | null,
): Promise<EdgeScriptResponse> {
  const script = await transport.request<EdgeScriptResponse>(
    "POST",
    "/compute/script",
    {
      Name: name,
      Code: code,
      ScriptType: 1,
      CreateLinkedPullZone: true,
    },
  );
  if (!Number.isSafeInteger(script?.Id) || script.Id <= 0) {
    throw new Error(`Bunny returned an invalid Edge Script ID for "${name}".`);
  }
  return script;
}

async function upsertVariable(
  transport: BunnyTransport,
  scriptId: number,
  name: string,
  value: string,
): Promise<void> {
  await transport.request("PUT", `/compute/script/${scriptId}/variables`, {
    Name: name,
    Required: false,
    DefaultValue: value,
  });
}

async function upsertSecret(
  transport: BunnyTransport,
  scriptId: number,
  name: string,
  secret: string,
): Promise<void> {
  await transport.request("PUT", `/compute/script/${scriptId}/secrets`, {
    Name: name,
    Secret: secret,
  });
}

export type GeoZoneCode = "eu" | "us" | "asia" | "sa" | "af";

const VALID_GEO_ZONES = new Set<GeoZoneCode>(["eu", "us", "asia", "sa", "af"]);

/** Parses a comma-separated list of Bunny Pull Zone geo-zone codes (`eu,us,asia,sa,af`). */
export function parseGeoZones(
  raw: string | undefined,
): GeoZoneCode[] | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(
      "geo-zones must be a non-empty comma-separated list from: eu, us, asia, sa, af.",
    );
  }
  const zones: GeoZoneCode[] = [];
  for (const part of trimmed.split(",")) {
    const code = part.trim().toLowerCase() as GeoZoneCode;
    if (!VALID_GEO_ZONES.has(code)) {
      throw new Error(
        `Invalid geo-zone "${part.trim()}"; expected one of: eu, us, asia, sa, af.`,
      );
    }
    if (!zones.includes(code)) {
      zones.push(code);
    }
  }
  return zones;
}

interface PullZoneHostnameResponse {
  Value?: string | null;
  HasCertificate?: boolean;
  ForceSSL?: boolean;
}

interface PullZoneResponse {
  Id?: number;
  Hostnames?: PullZoneHostnameResponse[] | null;
}

async function hardenLinkedPullZone(
  transport: BunnyTransport,
  pullZoneId: number,
  geoZones?: GeoZoneCode[],
): Promise<void> {
  const policy: Record<string, unknown> = {
    EnableTLS1: false,
    EnableTLS1_1: false,
    EnableSmartCache: false,
    CacheErrorResponses: false,
    OriginRetries: 0,
    OriginRetryConnectionTimeout: false,
    OriginRetry5XXResponses: false,
    OriginRetryResponseTimeout: false,
    CacheControlMaxAgeOverride: 0,
    CacheControlPublicMaxAgeOverride: 0,
    EnableCacheSlice: false,
    IgnoreQueryStrings: false,
  };
  if (geoZones) {
    const enabled = new Set(geoZones);
    policy.EnableGeoZoneEU = enabled.has("eu");
    policy.EnableGeoZoneUS = enabled.has("us");
    policy.EnableGeoZoneASIA = enabled.has("asia");
    policy.EnableGeoZoneSA = enabled.has("sa");
    policy.EnableGeoZoneAF = enabled.has("af");
  }
  await transport.request("POST", `/pullzone/${pullZoneId}`, policy);
  const details = await transport.request<PullZoneResponse>(
    "GET",
    `/pullzone/${pullZoneId}`,
  );
  for (const entry of details?.Hostnames ?? []) {
    if (
      entry?.Value && entry.HasCertificate === true && entry.ForceSSL !== true
    ) {
      await transport.request("POST", `/pullzone/${pullZoneId}/setForceSSL`, {
        Hostname: entry.Value,
        ForceSSL: true,
      });
    }
  }
}

export async function initialSetup(options: {
  manifest: IacManifest;
  transport: BunnyTransport;
  deployerCode: string;
  deployerName?: string;
  githubReadToken?: string;
  geoZones?: GeoZoneCode[];
  skipWebhook?: boolean;
  runCommand?: CommandRunner;
}): Promise<InitialSetupResult> {
  const manifest = validateIacManifest(options.manifest);
  const { transport } = options;
  const runCommand = options.runCommand ?? defaultCommandRunner;

  const trimmedGitHubToken = options.githubReadToken?.trim();
  if (trimmedGitHubToken && !isValidGitHubToken(trimmedGitHubToken)) {
    throw new Error(
      "GITHUB_READ_TOKEN must be a valid github_pat_ or ghp_ token (20-255 chars, no whitespace).",
    );
  }

  const managedScripts: Array<{
    name: string;
    script_id: number;
    hostname: string | null;
  }> = [];

  for (const spec of manifest.scripts) {
    if (spec.script_id !== null) {
      const existing = await transport.request<EdgeScriptResponse>(
        "GET",
        `/compute/script/${spec.script_id}`,
      );
      managedScripts.push({
        name: spec.name,
        script_id: spec.script_id,
        hostname: extractScriptBaseUrl(existing),
      });
    } else {
      const created = await createEdgeScript(transport, spec.name, null);
      const linkedPzId = created.LinkedPullZones?.[0]?.Id;
      if (
        typeof linkedPzId === "number" && Number.isSafeInteger(linkedPzId) &&
        linkedPzId > 0
      ) {
        await hardenLinkedPullZone(transport, linkedPzId, options.geoZones);
      }
      managedScripts.push({
        name: spec.name,
        script_id: created.Id,
        hostname: extractScriptBaseUrl(created),
      });
    }
  }

  const deployerName = options.deployerName ??
    `bunny-gitops-${manifest.repo.replaceAll("/", "-")}`.slice(0, 60);
  const deployer = await createEdgeScript(
    transport,
    deployerName,
    options.deployerCode,
  );
  const deployerPzId = deployer.LinkedPullZones?.[0]?.Id;
  if (
    typeof deployerPzId === "number" && Number.isSafeInteger(deployerPzId) &&
    deployerPzId > 0
  ) {
    await hardenLinkedPullZone(transport, deployerPzId, options.geoZones);
  }
  const deployerHostname = extractScriptBaseUrl(deployer);

  const allowedIds = managedScripts.map((s) => s.script_id);
  const scopedKey = await mintScopedKey(transport, {
    name: `${deployerName.slice(0, 56)}-key`,
    description: "Least-privilege GitOps Edge Script reconciler key",
    permissions: ["EdgeScript.Read", "EdgeScript.Update"],
    resources: { EdgeScript: allowedIds.map(String) },
  });

  const webhookSecret = randomHex(32);

  await upsertVariable(transport, deployer.Id, "GITOPS_REPO", manifest.repo);
  await upsertVariable(
    transport,
    deployer.Id,
    "GITOPS_ALLOWED_SCRIPT_IDS",
    allowedIds.join(","),
  );
  await upsertVariable(
    transport,
    deployer.Id,
    "GITOPS_SELF_SCRIPT_ID",
    String(deployer.Id),
  );
  if (manifest.tag_prefix) {
    await upsertVariable(
      transport,
      deployer.Id,
      "GITOPS_TAG_PREFIX",
      manifest.tag_prefix,
    );
  }
  await upsertSecret(transport, deployer.Id, "BUNNY_API_KEY", scopedKey.secret);
  await upsertSecret(
    transport,
    deployer.Id,
    "GITHUB_WEBHOOK_SECRET",
    webhookSecret,
  );
  if (trimmedGitHubToken) {
    await upsertSecret(
      transport,
      deployer.Id,
      "GITHUB_READ_TOKEN",
      trimmedGitHubToken,
    );
  }
  await transport.request("POST", `/compute/script/${deployer.Id}/publish`, {
    Note: "Initial GitOps deployer setup",
  });

  // Mint optional zone-scoped runtime keys for DDNS scripts declaring DDNS_ZONE_IDS.
  for (let i = 0; i < manifest.scripts.length; i += 1) {
    const spec = manifest.scripts[i];
    const target = managedScripts[i];
    const zoneIdsRaw = spec.variables.DDNS_ZONE_IDS;
    if (!zoneIdsRaw) continue;
    const zoneIds = zoneIdsRaw.split(",").map((v) => v.trim()).filter(Boolean);
    if (zoneIds.length === 0) continue;
    const dnsKey = await mintScopedKey(transport, {
      name: `${spec.name.slice(0, 52)}-dns-key`,
      description: `Zone-scoped DDNS runtime key for ${spec.name}`,
      permissions: ["DnsZone.Read", "DnsZone.Update"],
      resources: { DnsZone: zoneIds },
    });
    await upsertSecret(
      transport,
      target.script_id,
      "BUNNY_API_KEY",
      dnsKey.secret,
    );
  }

  let webhookRegistered = false;
  if (!options.skipWebhook && deployerHostname) {
    const webhookUrl = `${deployerHostname}/webhook`;
    let existingHookId: number | undefined;
    const listRes = await runCommand("gh", [
      "api",
      `repos/${manifest.repo}/hooks`,
    ]);
    if (listRes.success && listRes.stdout.trim()) {
      try {
        const hooks = JSON.parse(listRes.stdout) as unknown;
        if (Array.isArray(hooks)) {
          for (const hook of hooks) {
            const record = hook as {
              id?: unknown;
              config?: { url?: unknown };
            };
            if (
              record?.config?.url === webhookUrl &&
              typeof record.id === "number" &&
              Number.isSafeInteger(record.id)
            ) {
              existingHookId = record.id;
              break;
            }
          }
        }
      } catch {
        // Ignore invalid hook listing and fall back to POST.
      }
    }

    const payload = JSON.stringify(
      existingHookId !== undefined
        ? {
          active: true,
          events: ["push", "release"],
          config: {
            url: webhookUrl,
            content_type: "json",
            secret: webhookSecret,
            insecure_ssl: "0",
          },
        }
        : {
          name: "web",
          active: true,
          events: ["push", "release"],
          config: {
            url: webhookUrl,
            content_type: "json",
            secret: webhookSecret,
            insecure_ssl: "0",
          },
        },
    );
    const hookRes = await runCommand(
      "gh",
      [
        "api",
        existingHookId !== undefined
          ? `repos/${manifest.repo}/hooks/${existingHookId}`
          : `repos/${manifest.repo}/hooks`,
        "--method",
        existingHookId !== undefined ? "PATCH" : "POST",
        "--input",
        "-",
      ],
      { stdin: payload },
    );
    if (!hookRes.success) {
      throw new Error(
        `Failed to register GitHub webhook for ${manifest.repo} (exit ${hookRes.code}).`,
      );
    }
    webhookRegistered = true;
  }

  const handoffLines = [
    "--- BEGIN SAFE AI HANDOFF ---",
    `GitOps repo: ${manifest.repo}`,
    `Deployer script ID: ${deployer.Id}`,
    `Deployer hostname: ${deployerHostname ?? "not returned"}`,
    `Managed scripts: ${
      managedScripts.map((s) => `${s.name}=${s.script_id}`).join(", ")
    }`,
    `Scoped key ID: ${scopedKey.id ?? "not returned"}`,
    `Webhook registered: ${webhookRegistered}`,
    "Secrets: stored write-only in Bunny (values not shown)",
    "--- END SAFE AI HANDOFF ---",
  ];

  return {
    repo: manifest.repo,
    deployerScriptId: deployer.Id,
    deployerHostname,
    managedScripts,
    scopedKeyId: scopedKey.id,
    webhookRegistered,
    safeAiHandoff: handoffLines.join("\n"),
  };
}

export async function planDeploy(
  manifest: IacManifest,
  transport: BunnyTransport,
): Promise<DeployPlan> {
  const validated = validateIacManifest(manifest);
  const changes: DeployPlan["changes"] = [];

  for (const spec of validated.scripts) {
    if (spec.script_id === null) {
      throw new Error(
        `Script "${spec.name}" has script_id: null; run --initial-setup first.`,
      );
    }
    const details = await transport.request<EdgeScriptResponse>(
      "GET",
      `/compute/script/${spec.script_id}`,
    );
    const existing = new Map<string, string | null | undefined>();
    for (
      const v of details?.EdgeScriptVariables ?? details?.ScriptVariables ?? []
    ) {
      existing.set(v.Name, v.DefaultValue);
    }
    const setVariables: Record<string, string> = {};
    const sortedVars = Object.entries(spec.variables).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    for (const [key, value] of sortedVars) {
      if (existing.get(key) !== value) {
        setVariables[key] = value;
      }
    }
    const deleteVariables = [...existing.keys()]
      .filter((key) =>
        key !== MANAGED_DIGEST_VAR && !Object.hasOwn(spec.variables, key)
      )
      .sort();

    changes.push({
      name: spec.name,
      script_id: spec.script_id,
      version: spec.version,
      digest: spec.digest,
      set_variables: setVariables,
      delete_variables: deleteVariables,
    });
  }

  const canonical = JSON.stringify({ repo: validated.repo, changes });
  const hash = await sha256Hex(new TextEncoder().encode(canonical));
  return {
    plan_hash: `sha256:${hash}`,
    repo: validated.repo,
    changes,
  };
}

export async function applyDeploy(options: {
  manifest: IacManifest;
  expectedPlanHash: string;
  transport: BunnyTransport;
}): Promise<DeployPlan> {
  const plan = await planDeploy(options.manifest, options.transport);
  if (plan.plan_hash !== options.expectedPlanHash) {
    throw new Error(
      `Plan hash mismatch: expected ${options.expectedPlanHash}, live plan is ${plan.plan_hash}. Re-run --plan.`,
    );
  }
  for (const change of plan.changes) {
    if (
      Object.keys(change.set_variables).length === 0 &&
      change.delete_variables.length === 0
    ) {
      continue;
    }
    const details = await options.transport.request<EdgeScriptResponse>(
      "GET",
      `/compute/script/${change.script_id}`,
    );
    const varIds = new Map<string, number>();
    for (
      const v of details?.EdgeScriptVariables ?? details?.ScriptVariables ?? []
    ) {
      if (v.Id !== undefined) varIds.set(v.Name, v.Id);
    }
    for (const [name, value] of Object.entries(change.set_variables)) {
      await upsertVariable(options.transport, change.script_id, name, value);
    }
    for (const name of change.delete_variables) {
      const id = varIds.get(name);
      if (id !== undefined) {
        await options.transport.request(
          "DELETE",
          `/compute/script/${change.script_id}/variables/${id}`,
        );
      }
    }
    await options.transport.request(
      "POST",
      `/compute/script/${change.script_id}/publish`,
      { Note: "CLI variable deploy" },
    );
  }
  return plan;
}

export async function updateGitOps(options: {
  deployerScriptId: number;
  deployerCode: string;
  transport: BunnyTransport;
}): Promise<{ deployerScriptId: number; updated: true }> {
  await options.transport.request(
    "POST",
    `/compute/script/${options.deployerScriptId}/code`,
    { Code: options.deployerCode },
  );
  await options.transport.request(
    "POST",
    `/compute/script/${options.deployerScriptId}/publish`,
    { Note: "Update GitOps deployer script code" },
  );
  return { deployerScriptId: options.deployerScriptId, updated: true };
}

export async function setGitHubToken(options: {
  deployerScriptId: number;
  token: string;
  transport: BunnyTransport;
}): Promise<{ deployerScriptId: number; githubTokenUpdated: true }> {
  const trimmed = options.token.trim();
  if (!trimmed) {
    throw new Error("GitHub read token cannot be empty.");
  }
  await upsertSecret(
    options.transport,
    options.deployerScriptId,
    "GITHUB_READ_TOKEN",
    trimmed,
  );
  return {
    deployerScriptId: options.deployerScriptId,
    githubTokenUpdated: true,
  };
}

const DDNS_USERNAME_RE = /^[A-Za-z0-9._@+-]{1,128}$/;
const ALLOWED_DDNS_CLIENT_FIELDS = new Set([
  "username",
  "sharedSecrets",
  "allowAllHosts",
  "allowedHosts",
  "deniedHosts",
  "allowedZones",
  "deniedZones",
]);

function validateDdnsPatternList(name: string, patterns: string[]): string[] {
  const normalized: string[] = [];
  for (const raw of patterns) {
    if (typeof raw !== "string" || /[\r\n]/.test(raw)) {
      throw new Error(`${name} contains an invalid DNS pattern.`);
    }
    const value = raw.trim().replace(/\.$/, "").toLowerCase();
    const wildcard = value.startsWith("*.");
    const host = wildcard ? value.slice(2) : value;
    if (
      !host.includes(".") ||
      host.length > 253 ||
      value.includes("*") !== wildcard
    ) {
      throw new Error(`${name} contains an invalid DNS pattern: ${raw}`);
    }
    const labels = host.split(".");
    if (
      !labels.every((label) =>
        label.length >= 1 &&
        label.length <= 63 &&
        /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
      )
    ) {
      throw new Error(`${name} contains an invalid DNS pattern: ${raw}`);
    }
    normalized.push(wildcard ? `*.${host}` : host);
  }
  return normalized;
}

function validateDdnsClientSecret(secret: unknown): void {
  if (
    typeof secret !== "string" ||
    secret.length < 32 ||
    secret.length > 256 ||
    !/^[\x21-\x7E]+$/.test(secret) ||
    secret.includes(",")
  ) {
    throw new Error(
      "DDNS shared secrets must be 32 to 256 printable ASCII characters without whitespace or commas.",
    );
  }
}

export function validateExistingClientsJson(
  raw: string,
): Array<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("existingClientsJson must be a valid JSON array.");
  }
  if (!Array.isArray(parsed)) {
    throw new Error("existingClientsJson must be a valid JSON array.");
  }

  const seenUsernames = new Set<string>();
  const validated: Array<Record<string, unknown>> = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(
        "Each existing DDNS client entry must be a JSON object.",
      );
    }
    const record = entry as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (!ALLOWED_DDNS_CLIENT_FIELDS.has(key)) {
        throw new Error(
          `Existing DDNS client entry contains unknown field "${key}".`,
        );
      }
    }
    if (
      typeof record.username !== "string" ||
      !DDNS_USERNAME_RE.test(record.username)
    ) {
      throw new Error(
        "Each existing DDNS client entry requires a valid username.",
      );
    }
    if (seenUsernames.has(record.username)) {
      throw new Error(
        `Existing DDNS clients contain duplicate username "${record.username}".`,
      );
    }
    seenUsernames.add(record.username);

    if (
      !Array.isArray(record.sharedSecrets) ||
      record.sharedSecrets.length === 0
    ) {
      throw new Error(
        `Existing DDNS client "${record.username}" requires a non-empty sharedSecrets array.`,
      );
    }
    for (const secret of record.sharedSecrets) {
      validateDdnsClientSecret(secret);
    }

    if (
      record.allowAllHosts !== undefined &&
      typeof record.allowAllHosts !== "boolean"
    ) {
      throw new Error(
        `Existing DDNS client "${record.username}" allowAllHosts must be a boolean.`,
      );
    }

    const readPatternArray = (field: string): string[] => {
      const value = record[field];
      if (value === undefined) return [];
      if (!Array.isArray(value)) {
        throw new Error(
          `Existing DDNS client "${record.username}" ${field} must be an array.`,
        );
      }
      return validateDdnsPatternList(
        field,
        value as string[],
      );
    };

    const allowedHosts = readPatternArray("allowedHosts");
    readPatternArray("deniedHosts");
    const allowedZones = readPatternArray("allowedZones");
    readPatternArray("deniedZones");

    const allowAll = record.allowAllHosts === true;
    if (!allowAll && allowedHosts.length === 0 && allowedZones.length === 0) {
      throw new Error(
        `Existing DDNS client "${record.username}" must allow at least one host or zone or set allowAllHosts=true.`,
      );
    }
    if (allowAll && (allowedHosts.length > 0 || allowedZones.length > 0)) {
      throw new Error(
        `Existing DDNS client "${record.username}" cannot combine allowAllHosts=true with allow-lists.`,
      );
    }

    validated.push(record);
  }
  return validated;
}

export async function provisionDdnsClient(options: {
  scriptId: number;
  username: string;
  allowedHosts?: string[];
  allowedZones?: string[];
  allowAllHosts?: boolean;
  existingClientsJson?: string;
  transport: BunnyTransport;
  sink: SinkTargetOptions;
  secret?: string;
}): Promise<SecretDeliveryResult> {
  if (
    typeof options.username !== "string" ||
    !DDNS_USERNAME_RE.test(options.username)
  ) {
    throw new Error(
      "DDNS client username must be 1 to 128 Basic Auth-safe characters.",
    );
  }
  const secret = options.secret ?? generateClientSecret();
  validateDdnsClientSecret(secret);
  const allowedHosts = validateDdnsPatternList(
    "allowedHosts",
    options.allowedHosts ?? [],
  );
  const allowedZones = validateDdnsPatternList(
    "allowedZones",
    options.allowedZones ?? [],
  );
  const allowAllHosts = options.allowAllHosts === true;
  if (
    !allowAllHosts && allowedHosts.length === 0 && allowedZones.length === 0
  ) {
    throw new Error(
      "Set allowedHosts, allowedZones, or allowAllHosts=true for the DDNS client.",
    );
  }
  if (allowAllHosts && (allowedHosts.length > 0 || allowedZones.length > 0)) {
    throw new Error("allowAllHosts cannot be combined with allow-lists.");
  }

  let clients: Array<Record<string, unknown>> = [];
  if (options.existingClientsJson !== undefined) {
    if (!options.existingClientsJson.trim()) {
      throw new Error("existingClientsJson must be a valid JSON array.");
    }
    clients = validateExistingClientsJson(options.existingClientsJson).filter(
      (entry) => entry.username !== options.username,
    );
  }

  const clientEntry: Record<string, unknown> = {
    username: options.username,
    sharedSecrets: [secret],
  };
  if (allowedHosts.length > 0) clientEntry.allowedHosts = allowedHosts;
  if (allowedZones.length > 0) clientEntry.allowedZones = allowedZones;
  if (allowAllHosts) clientEntry.allowAllHosts = true;
  clients.push(clientEntry);

  await upsertSecret(
    options.transport,
    options.scriptId,
    "DDNS_CLIENTS",
    JSON.stringify(clients),
  );

  return await deliverClientSecret({
    ...options.sink,
    client: options.username,
    secret,
  } as DeliverSecretOptions);
}
