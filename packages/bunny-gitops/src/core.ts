/** Fetch-compatible HTTP client function used for outbound requests. */
export type Fetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/** Minimal environment-variable reader compatible with Deno and Bunny Edge Scripting. */
export interface EnvReader {
  /** Returns the environment variable value for `name`, or `undefined` if unset. */
  get(name: string): string | undefined;
}

/** Configuration options for {@link SeenDeliveries} replay protection. */
export interface SeenDeliveriesOptions {
  /** Maximum number of delivery IDs retained in memory. */
  maxEntries?: number;
  /** Time-to-live in milliseconds before a recorded delivery ID expires. */
  ttlMs?: number;
  /** Clock source returning current epoch milliseconds (defaults to `Date.now`). */
  now?: () => number;
}

/** Core configuration required by the GitHub webhook and OCI GitOps handler. */
export interface GitOpsCoreConfig {
  /** Allowed GitHub repository in `owner/repo` form. */
  repo: string;
  /** Shared HMAC-SHA256 webhook secret (`X-Hub-Signature-256`). */
  webhookSecret: string;
  /** Optional GitHub token for private repositories and GHCR packages. */
  githubReadToken?: string;
  /** Path to the manifest JSON file within the repository. */
  manifestPath?: string;
  /** Optional tag prefix filter; when omitted, SemVer/CalVer tags are matched. */
  tagPrefix?: string;
  /** Allow plain HTTP webhook URLs for local testing only. */
  allowInsecureHttp?: boolean;
  /** Override base URL for the Bunny API (defaults to `https://api.bunny.net`). */
  apiBaseUrl?: string;
  /** Maximum accepted webhook body size in bytes. */
  maxWebhookBytes?: number;
}

/** Outcome returned by a custom GitOps `reconcile` callback. */
export type ReconcileResult =
  | string[]
  | {
    actions: string[];
    extra?: Record<string, unknown>;
  };

/** Per-request options for {@link BunnyApiClient.request}. */
export interface BunnyApiRequestOptions {
  /** Request timeout in milliseconds (1 to 60000). */
  timeoutMs?: number;
  /** Maximum response body size in bytes. */
  maxResponseBytes?: number;
}

/** Options accepted by {@link createGitOpsHandler}. */
export interface GitOpsHandlerOptions<TManifest> {
  /** Core GitOps webhook, repository, and transport configuration. */
  config: GitOpsCoreConfig;
  /** Parser and validator for the fetched manifest JSON payload. */
  validateManifest: (raw: unknown) => TManifest;
  /** Callback invoked with the validated manifest and subrequest budget. */
  reconcile: (context: {
    manifest: TManifest;
    tag: string;
    commitSha: string;
    fetcher: Fetcher;
    budget: SubrequestBudget;
  }) => Promise<ReconcileResult>;
  /** Custom `fetch` implementation (defaults to `globalThis.fetch`). */
  fetcher?: Fetcher;
  /** Custom replay-tracking store (defaults to an in-memory {@link SeenDeliveries}). */
  seenDeliveries?: SeenDeliveries;
}

/** Parameters for fetching and verifying a single-layer GHCR OCI v1.1 artifact. */
export interface FetchOciArtifactOptions {
  /** GHCR repository reference (`ghcr.io/<owner>/<name>`). */
  artifact: string;
  /** Expected OCI manifest digest (`sha256:<64-hex>`). */
  digest: string;
  /** Optional GitHub token used for GHCR pull token exchange. */
  token?: string;
  /** Maximum allowed OCI manifest size in bytes. */
  maxManifestBytes?: number;
  /** Maximum allowed OCI artifact blob size in bytes. */
  maxBlobBytes?: number;
}

/** Verified OCI manifest and blob payload returned by {@link fetchOciArtifact}. */
export interface OciArtifactResult {
  /** Verified OCI manifest digest (`sha256:<64-hex>`). */
  manifestDigest: string;
  /** Verified OCI layer blob digest (`sha256:<64-hex>`). */
  blobDigest: string;
  /** Decoded UTF-8 artifact bundle content. */
  content: string;
}

const DEFAULT_BUNNY_API_BASE_URL = "https://api.bunny.net";
const DEFAULT_MANIFEST_PATH = "bunny-edge-scripts.json";
const DEFAULT_MAX_MANIFEST_BYTES = 128 * 1024;
const DEFAULT_MAX_BLOB_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_WEBHOOK_BYTES = 1024 * 1024;
const DEFAULT_MAX_API_RESPONSE_BYTES = 1024 * 1024;
const BUNNY_SUBREQUEST_LIMIT = 50;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_REQUEST_TIMEOUT_MS = 60_000;

const SHA40_RE = /^[0-9a-f]{40}$/;
const ZERO_SHA = "0".repeat(40);
const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GHCR_ARTIFACT_RE = /^ghcr\.io\/([a-z0-9._-]+\/[a-z0-9._-]+)$/;
const SEMVER_TAG_RE =
  /^v?(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const CALVER_TAG_RE =
  /^v?20[0-9]{2}[.-](?:0?[1-9]|1[0-2])(?:[.-](?:0?[1-9]|[12][0-9]|3[01]))?(?:[.-][0-9A-Za-z-]+)?$/;
const REDACT_TOKEN_RE =
  /\b(?:bnyscpd_|github_pat_|ghp_|gho_|ghs_|ghu_|ghr_)[A-Za-z0-9_-]{8,}\b/g;

/** Error thrown when an operation would exceed Bunny's Edge Script subrequest limit. */
export class SubrequestBudgetExhaustedError extends Error {
  /** Creates a new {@link SubrequestBudgetExhaustedError}. */
  constructor(message = "Bunny Edge Script subrequest budget exhausted.") {
    super(message);
    this.name = "SubrequestBudgetExhaustedError";
  }
}

/** Error thrown when an HTTP request or response exceeds its configured byte limit. */
export class PayloadTooLargeError extends Error {
  /** Creates a new {@link PayloadTooLargeError}. */
  constructor(message: string) {
    super(message);
    this.name = "PayloadTooLargeError";
  }
}

/** Error thrown when a Bunny API request returns a non-2xx HTTP status. */
export class BunnyApiError extends Error {
  /** HTTP status code returned by the Bunny API. */
  readonly status: number;
  /** HTTP method of the failed Bunny API request. */
  readonly method: string;
  /** Request path of the failed Bunny API request. */
  readonly path: string;

  /** Creates a new {@link BunnyApiError} with HTTP status and request metadata. */
  constructor(message: string, status: number, method: string, path: string) {
    super(message);
    this.name = "BunnyApiError";
    this.status = status;
    this.method = method;
    this.path = path;
  }
}

/** Tracks Bunny Edge Scripting's per-invocation outbound subrequest limit. */
export class SubrequestBudget {
  #used = 0;
  readonly #limit: number;

  /** Creates a budget tracker capped at `limit` subrequests (default `50`). */
  constructor(limit = BUNNY_SUBREQUEST_LIMIT) {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new Error("Subrequest budget limit must be a positive integer.");
    }
    this.#limit = limit;
  }

  /** Number of subrequests consumed so far. */
  get used(): number {
    return this.#used;
  }

  /** Number of subrequests remaining before exhaustion. */
  get remaining(): number {
    return this.#limit - this.#used;
  }

  /** Consumes `count` subrequests or throws {@link SubrequestBudgetExhaustedError}. */
  consume(count = 1): void {
    if (!Number.isSafeInteger(count) || count < 1) {
      throw new Error("Subrequest consume count must be a positive integer.");
    }
    if (this.remaining < count) {
      throw new SubrequestBudgetExhaustedError();
    }
    this.#used += count;
  }
}

/** Bounded, TTL-expiring store for GitHub webhook delivery ID replay rejection. */
export class SeenDeliveries {
  readonly #maxEntries: number;
  readonly #ttlMs: number;
  readonly #now: () => number;
  readonly #entries = new Map<string, number>();

  /** Creates a replay-protection cache with configurable capacity and TTL. */
  constructor(options: SeenDeliveriesOptions = {}) {
    this.#maxEntries = options.maxEntries ?? 512;
    this.#ttlMs = options.ttlMs ?? 3_600_000;
    this.#now = options.now ?? (() => Date.now());
  }

  /** Records `deliveryId` if unseen and unexpired; returns `false` on replay. */
  record(deliveryId: string): boolean {
    const now = this.#now();
    for (const [key, expiresAt] of this.#entries) {
      if (expiresAt <= now) {
        this.#entries.delete(key);
      }
    }
    const normalized = deliveryId.trim().toLowerCase();
    if (!normalized || this.#entries.has(normalized)) {
      return false;
    }
    while (this.#entries.size >= this.#maxEntries) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
    this.#entries.set(normalized, now + this.#ttlMs);
    return true;
  }
}

/** Returns `true` when `value` is a non-zero lowercase 40-hex Git SHA. */
export function isValidCommitSha(value: unknown): value is string {
  return typeof value === "string" && SHA40_RE.test(value) &&
    value !== ZERO_SHA;
}

/** Returns `true` when `value` is a valid GitHub `owner/repo` identifier. */
export function isValidRepo(value: unknown): value is string {
  if (typeof value !== "string" || !REPO_RE.test(value)) {
    return false;
  }
  const [owner, name] = value.split("/");
  return owner !== "." && owner !== ".." && name !== "." && name !== "..";
}

/** Returns `true` when `value` is a lowercase `sha256:<64-hex>` digest string. */
export function isValidSha256Digest(value: unknown): value is string {
  return typeof value === "string" && SHA256_DIGEST_RE.test(value);
}

/** Returns `true` when `value` is a valid `ghcr.io/<owner>/<name>` artifact reference. */
export function isValidGhcrArtifact(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const match = value.match(GHCR_ARTIFACT_RE);
  if (!match) {
    return false;
  }
  const [owner, name] = match[1].split("/");
  return owner !== "." && owner !== ".." && name !== "." && name !== "..";
}

/** Returns `true` when `tag` matches accepted SemVer or CalVer tag syntax. */
export function isVersionTag(tag: unknown): tag is string {
  return typeof tag === "string" &&
    (SEMVER_TAG_RE.test(tag) || CALVER_TAG_RE.test(tag));
}

/** Redacts token-shaped patterns and explicit secrets from error strings. */
export function redactSecrets(
  input: string,
  extraSecrets: readonly string[] = [],
): string {
  let out = input.replaceAll(REDACT_TOKEN_RE, "[REDACTED]");
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6) {
      out = out.replaceAll(secret, "[REDACTED]");
    }
  }
  if (out.length > 300) {
    out = `${out.slice(0, 300)}...`;
  }
  return out;
}

/** Computes lowercase hexadecimal SHA-256 digest of `data`. */
export async function sha256Hex(data: Uint8Array): Promise<string> {
  const bytes = new Uint8Array(data.byteLength);
  bytes.set(data);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Performs constant-time comparison of two UTF-8 strings. */
export function constantTimeEqual(left: string, right: string): boolean {
  const encoder = new TextEncoder();
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  const length = Math.max(leftBytes.length, rightBytes.length);
  let diff = leftBytes.length ^ rightBytes.length;
  for (let i = 0; i < length; i += 1) {
    diff |= (leftBytes[i] ?? 0) ^ (rightBytes[i] ?? 0);
  }
  return diff === 0;
}

/** Verifies GitHub's `X-Hub-Signature-256` HMAC-SHA256 webhook signature. */
export async function verifyGitHubSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
): Promise<boolean> {
  if (!secret || !signatureHeader || !signatureHeader.startsWith("sha256=")) {
    return false;
  }
  const presented = signatureHeader.slice("sha256=".length);
  if (!/^[0-9a-f]{64}$/i.test(presented)) {
    return false;
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(rawBody),
  );
  const expected = Array.from(
    new Uint8Array(signature),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  return constantTimeEqual(expected, presented.toLowerCase());
}

/** Extracts the deployable tag name from a GitHub `push` or `release` webhook payload. */
export function extractDeployTag(
  event: string,
  payload: unknown,
  tagPrefix = "",
): string | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const record = payload as Record<string, unknown>;
  let tag: string | null = null;

  if (event === "push") {
    if (record.deleted === true) {
      return null;
    }
    if (typeof record.ref === "string" && record.ref.startsWith("refs/tags/")) {
      tag = record.ref.slice("refs/tags/".length);
    }
  } else if (event === "release" && record.action === "published") {
    const release = record.release as Record<string, unknown> | undefined;
    if (typeof release?.tag_name === "string") {
      tag = release.tag_name;
    }
  }

  if (!tag) {
    return null;
  }
  if (tagPrefix.length > 0) {
    return tag.startsWith(tagPrefix) ? tag : null;
  }
  return isVersionTag(tag) ? tag : null;
}

async function readBoundedBytes(
  message: Pick<Response, "headers" | "body">,
  maxBytes: number,
  label: string,
): Promise<Uint8Array> {
  const contentLength = message.headers.get("content-length");
  if (contentLength && /^\d+$/.test(contentLength)) {
    if (Number(contentLength) > maxBytes) {
      await message.body?.cancel();
      throw new PayloadTooLargeError(
        `${label} exceeds maximum allowed size of ${maxBytes} bytes.`,
      );
    }
  }

  if (!message.body) {
    return new Uint8Array(0);
  }
  const reader = message.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new PayloadTooLargeError(
          `${label} exceeds maximum allowed size of ${maxBytes} bytes.`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function githubJsonRequest(
  url: string,
  fetcher: Fetcher,
  budget: SubrequestBudget,
  token?: string,
): Promise<Record<string, unknown>> {
  budget.consume();
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "bunny-gitops",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const response = await fetcher(url, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`GitHub API request failed (HTTP ${response.status}).`);
  }
  const bytes = await readBoundedBytes(
    response,
    DEFAULT_MAX_MANIFEST_BYTES,
    "GitHub API response",
  );
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("GitHub API returned an invalid JSON object.");
  }
  return parsed as Record<string, unknown>;
}

/** Resolves the immutable 40-hex commit or annotated-tag SHA for a GitHub deploy event. */
export async function resolveCommitSha(
  event: string,
  payload: unknown,
  tag: string,
  repo: string,
  fetcher: Fetcher,
  budget: SubrequestBudget,
  token?: string,
): Promise<string> {
  if (!isValidRepo(repo)) {
    throw new Error("Invalid repository identifier.");
  }
  const record = (payload && typeof payload === "object")
    ? payload as Record<string, unknown>
    : {};

  if (event === "push") {
    if (!isValidCommitSha(record.after)) {
      throw new Error("Push payload is missing a valid 40-hex commit SHA.");
    }
    // For annotated tag pushes, GitHub sets payload.after to the annotated tag
    // object SHA; GitHub's /contents?ref=<sha> endpoint resolves both tag and
    // commit SHAs directly without an extra subrequest.
    return record.after;
  }

  if (event === "release") {
    const release = record.release as Record<string, unknown> | undefined;
    if (isValidCommitSha(release?.target_commitish)) {
      return release.target_commitish;
    }
    const refData = await githubJsonRequest(
      `https://api.github.com/repos/${repo}/git/ref/tags/${
        encodeURIComponent(tag)
      }`,
      fetcher,
      budget,
      token,
    );
    const refObj = refData.object as Record<string, unknown> | undefined;
    if (refObj?.type === "commit" && isValidCommitSha(refObj.sha)) {
      return refObj.sha;
    }
    if (refObj?.type === "tag" && isValidCommitSha(refObj.sha)) {
      const tagData = await githubJsonRequest(
        `https://api.github.com/repos/${repo}/git/tags/${refObj.sha}`,
        fetcher,
        budget,
        token,
      );
      const tagObj = tagData.object as Record<string, unknown> | undefined;
      if (tagObj?.type === "commit" && isValidCommitSha(tagObj.sha)) {
        return tagObj.sha;
      }
    }
    throw new Error("Unable to resolve release commit SHA.");
  }

  throw new Error(`Unsupported GitHub deploy event: ${event}`);
}

/** Fetches a repository file at an immutable 40-hex SHA with bounded response reading. */
export async function fetchGitHubFile(
  repo: string,
  commitSha: string,
  path: string,
  fetcher: Fetcher,
  budget: SubrequestBudget,
  token?: string,
  maxBytes = DEFAULT_MAX_MANIFEST_BYTES,
): Promise<string> {
  if (!isValidRepo(repo)) {
    throw new Error("Invalid repository identifier.");
  }
  if (!isValidCommitSha(commitSha)) {
    throw new Error("Manifest ref must be a non-zero 40-hex commit SHA.");
  }
  const normalizedPath = path.replace(/^\/+/, "");
  if (
    !normalizedPath ||
    normalizedPath.includes("\\") ||
    normalizedPath.split("/").some((s) => s === "" || s === "." || s === "..")
  ) {
    throw new Error("Invalid repository manifest path.");
  }

  budget.consume();
  const headers: Record<string, string> = {
    Accept: "application/vnd.github.raw+json",
    "User-Agent": "bunny-gitops",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const encodedPath = normalizedPath.split("/").map(encodeURIComponent).join(
    "/",
  );
  const response = await fetcher(
    `https://api.github.com/repos/${repo}/contents/${encodedPath}?ref=${commitSha}`,
    {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(
      `Failed to fetch ${normalizedPath} at ${commitSha} (HTTP ${response.status}).`,
    );
  }
  const bytes = await readBoundedBytes(response, maxBytes, normalizedPath);
  return new TextDecoder().decode(bytes);
}

/** Fetches a single-layer GHCR OCI v1.1 artifact by immutable digest and verifies manifest and blob SHA-256 hashes. */
export async function fetchOciArtifact(
  options: FetchOciArtifactOptions,
  fetcher: Fetcher,
  budget: SubrequestBudget,
): Promise<OciArtifactResult> {
  if (!isValidGhcrArtifact(options.artifact)) {
    throw new Error(
      `Artifact must be a valid ghcr.io repository reference: ${options.artifact}`,
    );
  }
  if (!isValidSha256Digest(options.digest)) {
    throw new Error(
      `Artifact digest must be sha256:<64-hex>: ${options.digest}`,
    );
  }

  const maxManifestBytes = options.maxManifestBytes ??
    DEFAULT_MAX_MANIFEST_BYTES;
  const maxBlobBytes = options.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES;
  const repository = options.artifact.slice("ghcr.io/".length);
  const expectedManifestHex = options.digest.slice("sha256:".length);

  // 1. Acquire a short-lived GHCR pull token (anonymous for public packages).
  budget.consume();
  const tokenHeaders: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "bunny-gitops",
  };
  if (options.token) {
    tokenHeaders.Authorization = `Basic ${
      btoa(`x-access-token:${options.token}`)
    }`;
  }
  const tokenUrl = `https://ghcr.io/token?service=ghcr.io&scope=${
    encodeURIComponent(`repository:${repository}:pull`)
  }`;
  const tokenResponse = await fetcher(tokenUrl, {
    headers: tokenHeaders,
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!tokenResponse.ok) {
    await tokenResponse.body?.cancel();
    throw new Error(
      `GHCR token request failed (HTTP ${tokenResponse.status}).`,
    );
  }
  const tokenBody = JSON.parse(
    new TextDecoder().decode(
      await readBoundedBytes(tokenResponse, 64 * 1024, "GHCR token response"),
    ),
  ) as Record<string, unknown>;
  const pullToken = typeof tokenBody.token === "string" ? tokenBody.token : "";
  if (!pullToken) {
    throw new Error("GHCR token response did not include a pull token.");
  }

  // 2. Fetch OCI manifest by immutable digest and verify SHA-256 of raw bytes.
  budget.consume();
  const manifestResponse = await fetcher(
    `https://ghcr.io/v2/${repository}/manifests/${options.digest}`,
    {
      headers: {
        Authorization: `Bearer ${pullToken}`,
        Accept: "application/vnd.oci.image.manifest.v1+json",
        "User-Agent": "bunny-gitops",
      },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  if (!manifestResponse.ok) {
    await manifestResponse.body?.cancel();
    throw new Error(
      `GHCR manifest fetch failed (HTTP ${manifestResponse.status}).`,
    );
  }
  const manifestBytes = await readBoundedBytes(
    manifestResponse,
    maxManifestBytes,
    "OCI manifest",
  );
  const actualManifestHex = await sha256Hex(manifestBytes);
  if (!constantTimeEqual(actualManifestHex, expectedManifestHex)) {
    throw new Error(
      `OCI manifest digest mismatch: expected ${options.digest}, got sha256:${actualManifestHex}.`,
    );
  }

  const manifest = JSON.parse(
    new TextDecoder().decode(manifestBytes),
  ) as Record<string, unknown>;
  const layers = manifest.layers;
  if (!Array.isArray(layers) || layers.length !== 1) {
    throw new Error("OCI artifact manifest must contain exactly one layer.");
  }
  const layer = layers[0] as Record<string, unknown>;
  const blobDigest = layer.digest;
  if (!isValidSha256Digest(blobDigest)) {
    throw new Error("OCI artifact layer digest must be sha256:<64-hex>.");
  }
  if (typeof layer.size === "number" && layer.size > maxBlobBytes) {
    throw new Error(
      `OCI artifact layer size ${layer.size} exceeds maximum ${maxBlobBytes} bytes.`,
    );
  }

  // 3. Fetch blob with manual redirect handling so Authorization is stripped cross-origin.
  budget.consume();
  const blobUrl = `https://ghcr.io/v2/${repository}/blobs/${blobDigest}`;
  let blobResponse = await fetcher(
    blobUrl,
    {
      headers: {
        Authorization: `Bearer ${pullToken}`,
        "User-Agent": "bunny-gitops",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  if (
    blobResponse.status === 301 ||
    blobResponse.status === 302 ||
    blobResponse.status === 303 ||
    blobResponse.status === 307 ||
    blobResponse.status === 308
  ) {
    const location = blobResponse.headers.get("location");
    await blobResponse.body?.cancel();
    if (!location) {
      throw new Error("GHCR blob redirect missing Location header.");
    }
    const redirectUrl = new URL(location, blobUrl);
    if (redirectUrl.protocol !== "https:") {
      throw new Error("GHCR blob redirect must use HTTPS.");
    }
    budget.consume();
    const followHeaders: Record<string, string> = {
      "User-Agent": "bunny-gitops",
    };
    if (redirectUrl.origin === "https://ghcr.io") {
      followHeaders.Authorization = `Bearer ${pullToken}`;
    }
    blobResponse = await fetcher(redirectUrl.toString(), {
      headers: followHeaders,
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }

  if (!blobResponse.ok) {
    await blobResponse.body?.cancel();
    throw new Error(`GHCR blob fetch failed (HTTP ${blobResponse.status}).`);
  }
  const blobBytes = await readBoundedBytes(
    blobResponse,
    maxBlobBytes,
    "OCI blob",
  );
  const expectedBlobHex = blobDigest.slice("sha256:".length);
  const actualBlobHex = await sha256Hex(blobBytes);
  if (!constantTimeEqual(actualBlobHex, expectedBlobHex)) {
    throw new Error(
      `OCI blob digest mismatch: expected ${blobDigest}, got sha256:${actualBlobHex}.`,
    );
  }

  return {
    manifestDigest: options.digest,
    blobDigest,
    content: new TextDecoder().decode(blobBytes),
  };
}

/** Fail-closed Bunny HTTP API client with secret redaction, bounded responses, and `redirect: "error"`. */
export class BunnyApiClient {
  readonly #apiKey: string;
  readonly #apiBaseUrl: string;
  readonly #fetcher: Fetcher;

  /** Creates a new {@link BunnyApiClient} bound to the configured Bunny API base URL and key. */
  constructor(options: {
    apiKey: string;
    apiBaseUrl?: string;
    allowInsecureHttp?: boolean;
    fetcher: Fetcher;
  }) {
    if (!options.apiKey || options.apiKey.trim() === "") {
      throw new Error("BUNNY_API_KEY is required.");
    }
    const baseUrl = new URL(options.apiBaseUrl ?? DEFAULT_BUNNY_API_BASE_URL);
    if (
      baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash
    ) {
      throw new Error(
        "Bunny API base URL cannot contain credentials, query, or fragment.",
      );
    }
    if (
      baseUrl.protocol !== "https:" &&
      !(options.allowInsecureHttp && baseUrl.protocol === "http:")
    ) {
      throw new Error("Bunny API base URL must use HTTPS.");
    }
    this.#apiKey = options.apiKey;
    this.#apiBaseUrl = baseUrl.toString().replace(/\/$/, "");
    this.#fetcher = options.fetcher;
  }

  /** Sends an authenticated Bunny API request, bounding response bytes and enforcing `redirect: "error"`. */
  async request<T = unknown>(
    method: string,
    path: string,
    budget: SubrequestBudget,
    body?: unknown,
    options?: BunnyApiRequestOptions,
  ): Promise<T> {
    if (!path.startsWith("/")) {
      throw new Error("Bunny API path must start with '/'.");
    }
    const timeoutMs = options?.timeoutMs ?? REQUEST_TIMEOUT_MS;
    if (
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 ||
      timeoutMs > MAX_REQUEST_TIMEOUT_MS
    ) {
      throw new Error(
        `Bunny API timeoutMs must be an integer between 1 and ${MAX_REQUEST_TIMEOUT_MS}.`,
      );
    }
    const maxResponseBytes = options?.maxResponseBytes ??
      DEFAULT_MAX_API_RESPONSE_BYTES;
    if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1) {
      throw new Error(
        "Bunny API maxResponseBytes must be a positive safe integer.",
      );
    }
    budget.consume();
    const headers: Record<string, string> = {
      AccessKey: this.#apiKey,
      Accept: "application/json",
    };
    const init: RequestInit = {
      method,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    const response = await this.#fetcher(`${this.#apiBaseUrl}${path}`, init);
    if (!response.ok) {
      await response.body?.cancel();
      throw new BunnyApiError(
        redactSecrets(
          `Bunny API ${method} ${path} failed (HTTP ${response.status}).`,
          [this.#apiKey],
        ),
        response.status,
        method,
        path,
      );
    }
    if (response.status === 204) {
      await response.body?.cancel();
      return undefined as T;
    }
    const bytes = await readBoundedBytes(
      response,
      maxResponseBytes,
      `Bunny API ${method} ${path} response`,
    );
    const text = new TextDecoder().decode(bytes).trim();
    if (!text) {
      return undefined as T;
    }
    return JSON.parse(text) as T;
  }
}

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

/** Creates a fail-closed GitHub webhook handler for pull-based GitOps deployments. */
export function createGitOpsHandler<TManifest>(
  options: GitOpsHandlerOptions<TManifest>,
): (request: Request) => Promise<Response> {
  const { config, validateManifest, reconcile } = options;
  if (!isValidRepo(config.repo)) {
    throw new Error("GITOPS_REPO must be a valid owner/repo value.");
  }
  if (!config.webhookSecret || config.webhookSecret.length < 16) {
    throw new Error("GITHUB_WEBHOOK_SECRET must be at least 16 characters.");
  }
  const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
  const seenDeliveries = options.seenDeliveries ?? new SeenDeliveries();
  const manifestPath = config.manifestPath ?? DEFAULT_MANIFEST_PATH;
  const tagPrefix = config.tagPrefix ?? "";
  const maxWebhookBytes = config.maxWebhookBytes ?? DEFAULT_MAX_WEBHOOK_BYTES;
  if (!Number.isSafeInteger(maxWebhookBytes) || maxWebhookBytes < 1) {
    throw new Error("maxWebhookBytes must be a positive safe integer.");
  }

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (!config.allowInsecureHttp && url.protocol !== "https:") {
      await request.body?.cancel();
      return jsonResponse(400, { ok: false, error: "https required" });
    }
    if (request.method === "GET" && url.pathname === "/healthz") {
      return jsonResponse(200, { ok: true });
    }
    if (request.method !== "POST" || url.pathname !== "/webhook") {
      await request.body?.cancel();
      return jsonResponse(404, { ok: false, error: "not found" });
    }

    const deliveryId = request.headers.get("x-github-delivery");
    if (!deliveryId || !UUID_RE.test(deliveryId)) {
      await request.body?.cancel();
      return jsonResponse(400, { ok: false, error: "invalid delivery id" });
    }

    let rawBody: string;
    try {
      const bodyBytes = await readBoundedBytes(
        request,
        maxWebhookBytes,
        "Webhook payload",
      );
      rawBody = new TextDecoder().decode(bodyBytes);
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        return jsonResponse(413, { ok: false, error: "payload too large" });
      }
      throw error;
    }
    const signature = request.headers.get("x-hub-signature-256");
    if (
      !(await verifyGitHubSignature(rawBody, signature, config.webhookSecret))
    ) {
      return jsonResponse(401, { ok: false, error: "invalid signature" });
    }

    if (!seenDeliveries.record(deliveryId)) {
      return jsonResponse(409, { ok: false, error: "replay" });
    }

    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return jsonResponse(400, { ok: false, error: "invalid json" });
      }
      payload = parsed as Record<string, unknown>;
    } catch {
      return jsonResponse(400, { ok: false, error: "invalid json" });
    }

    const repository = payload.repository as
      | Record<string, unknown>
      | undefined;
    if (repository?.full_name !== config.repo) {
      return jsonResponse(403, { ok: false, error: "repository mismatch" });
    }

    const event = request.headers.get("x-github-event") ?? "";
    const tag = extractDeployTag(event, payload, tagPrefix);
    if (!tag) {
      return jsonResponse(200, { ok: true, ignored: true });
    }

    if (event === "push" && !isValidCommitSha(payload.after)) {
      return jsonResponse(400, { ok: false, error: "invalid commit sha" });
    }

    const budget = new SubrequestBudget();
    try {
      const commitSha = await resolveCommitSha(
        event,
        payload,
        tag,
        config.repo,
        fetcher,
        budget,
        config.githubReadToken,
      );
      const rawManifestText = await fetchGitHubFile(
        config.repo,
        commitSha,
        manifestPath,
        fetcher,
        budget,
        config.githubReadToken,
      );
      const manifest = validateManifest(JSON.parse(rawManifestText));
      const outcome = await reconcile({
        manifest,
        tag,
        commitSha,
        fetcher,
        budget,
      });
      const actions = Array.isArray(outcome) ? outcome : outcome.actions;
      const extra = Array.isArray(outcome) ? undefined : outcome.extra;
      return jsonResponse(200, {
        ...(extra ?? {}),
        ok: true,
        tag,
        commitSha,
        actions,
      });
    } catch (error) {
      const message = error instanceof Error
        ? redactSecrets(error.message, [
          config.webhookSecret,
          config.githubReadToken ?? "",
        ])
        : "reconciliation failed";
      const status = error instanceof SubrequestBudgetExhaustedError
        ? 503
        : 500;
      return jsonResponse(status, { ok: false, error: message });
    }
  };
}
