import assert from "node:assert/strict";
import {
  BunnyApiClient,
  BunnyApiError,
  createGitOpsHandler,
  extractDeployTag,
  fetchGitHubFile,
  fetchOciArtifact,
  isVersionTag,
  PayloadTooLargeError,
  redactSecrets,
  SeenDeliveries,
  sha256Hex,
  SubrequestBudget,
  verifyGitHubSignature,
} from "../src/core.ts";

const WEBHOOK_SECRET = "test-webhook-secret-value-123456";
const COMMIT_SHA = "a".repeat(40);
const TAG_SHA = "b".repeat(40);

async function signBody(
  body: string,
  secret = WEBHOOK_SECRET,
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return `sha256=${
    Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0"))
      .join("")
  }`;
}

Deno.test("SeenDeliveries deduplicates within TTL and evicts oldest entries", () => {
  let now = 1_000;
  const seen = new SeenDeliveries({
    maxEntries: 2,
    ttlMs: 500,
    now: () => now,
  });
  assert.equal(seen.record("id-1"), true);
  assert.equal(seen.record("ID-1"), false);
  assert.equal(seen.record("id-2"), true);
  assert.equal(seen.record("id-3"), true); // evicts id-1
  assert.equal(seen.record("id-1"), true);
  now = 2_000; // expire all
  assert.equal(seen.record("id-1"), true);
});

Deno.test("verifyGitHubSignature validates HMAC-SHA256 strictly", async () => {
  const body = JSON.stringify({ hello: "world" });
  const valid = await signBody(body);
  assert.equal(await verifyGitHubSignature(body, valid, WEBHOOK_SECRET), true);
  assert.equal(
    await verifyGitHubSignature(body, valid, "wrong-secret-value-123456"),
    false,
  );
  assert.equal(
    await verifyGitHubSignature(body, "sha256=deadbeef", WEBHOOK_SECRET),
    false,
  );
  assert.equal(await verifyGitHubSignature(body, null, WEBHOOK_SECRET), false);
});

Deno.test("isVersionTag and extractDeployTag accept SemVer/CalVer and ignore deleted tags", () => {
  assert.equal(isVersionTag("1.0.0"), true);
  assert.equal(isVersionTag("v2.3.0-rc.1"), true);
  assert.equal(isVersionTag("2026.12.29"), true);
  assert.equal(isVersionTag("2026.12.29.1"), true);
  assert.equal(isVersionTag("feature-branch"), false);

  assert.equal(
    extractDeployTag("push", { ref: "refs/tags/2026.12.29" }),
    "2026.12.29",
  );
  assert.equal(
    extractDeployTag("push", { ref: "refs/tags/2026.12.29", deleted: true }),
    null,
  );
  assert.equal(
    extractDeployTag("push", { ref: "refs/heads/main" }),
    null,
  );
  assert.equal(
    extractDeployTag("release", {
      action: "published",
      release: { tag_name: "1.2.0" },
    }),
    "1.2.0",
  );
  assert.equal(
    extractDeployTag("push", { ref: "refs/tags/deploy-1.0.0" }, "deploy-"),
    "deploy-1.0.0",
  );
  assert.equal(
    extractDeployTag("push", { ref: "refs/tags/1.0.0" }, "deploy-"),
    null,
  );
});

Deno.test("fetchOciArtifact verifies manifest and blob SHA-256 and strips Authorization cross-origin", async () => {
  const blobContent = "console.log('edge');\n";
  const blobBytes = new TextEncoder().encode(blobContent);
  const blobDigest = `sha256:${await sha256Hex(blobBytes)}`;
  const manifestJson = JSON.stringify({
    schemaVersion: 2,
    layers: [{ digest: blobDigest, size: blobBytes.byteLength }],
  });
  const manifestBytes = new TextEncoder().encode(manifestJson);
  const manifestDigest = `sha256:${await sha256Hex(manifestBytes)}`;

  const seenAuthHeaders: Array<{ url: string; auth: string | null }> = [];
  const fetcher = (input: string | URL | Request, init: RequestInit = {}) => {
    const url = input.toString();
    const headers = new Headers(init.headers);
    seenAuthHeaders.push({ url, auth: headers.get("authorization") });

    if (url.startsWith("https://ghcr.io/token?")) {
      return Promise.resolve(Response.json({ token: "pull-tok" }));
    }
    if (url.includes("/manifests/")) {
      return Promise.resolve(new Response(manifestBytes, { status: 200 }));
    }
    if (url.startsWith("https://ghcr.io/v2/")) {
      assert.equal(init.redirect, "manual");
      return Promise.resolve(
        new Response(null, {
          status: 307,
          headers: {
            location: "https://pkg-containers.githubusercontent.com/blob",
          },
        }),
      );
    }
    if (url === "https://pkg-containers.githubusercontent.com/blob") {
      assert.equal(headers.get("authorization"), null);
      assert.equal(init.redirect, "error");
      return Promise.resolve(new Response(blobBytes, { status: 200 }));
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const budget = new SubrequestBudget();
  const result = await fetchOciArtifact(
    {
      artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
      digest: manifestDigest,
    },
    fetcher,
    budget,
  );
  assert.equal(result.content, blobContent);
  assert.equal(result.manifestDigest, manifestDigest);
  assert.equal(result.blobDigest, blobDigest);
  assert.equal(budget.used, 4);
  assert.equal(seenAuthHeaders[3].auth, null);
});

Deno.test("fetchOciArtifact supports relative same-origin GHCR redirects with auth and strips auth on protocol-relative cross-origin redirects", async () => {
  const blobContent = "console.log('relative-redirect');\n";
  const blobBytes = new TextEncoder().encode(blobContent);
  const blobDigest = `sha256:${await sha256Hex(blobBytes)}`;
  const manifestBytes = new TextEncoder().encode(
    JSON.stringify({
      schemaVersion: 2,
      layers: [{ digest: blobDigest, size: blobBytes.byteLength }],
    }),
  );
  const manifestDigest = `sha256:${await sha256Hex(manifestBytes)}`;

  // 1. Same-origin relative redirect preserves Authorization header.
  let sameOriginAuth: string | null = null;
  let sameOriginUrl = "";
  const sameOriginFetcher = (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    const url = input.toString();
    const headers = new Headers(init.headers);
    if (url.startsWith("https://ghcr.io/token?")) {
      return Promise.resolve(Response.json({ token: "pull-tok" }));
    }
    if (url.includes("/manifests/")) {
      return Promise.resolve(new Response(manifestBytes, { status: 200 }));
    }
    if (
      url ===
        `https://ghcr.io/v2/zimme/bunny-edge-scripts-ddns/blobs/${blobDigest}`
    ) {
      return Promise.resolve(
        new Response(null, {
          status: 307,
          headers: {
            location: "/v2/zimme/bunny-edge-scripts-ddns/blobs/cached",
          },
        }),
      );
    }
    if (
      url ===
        "https://ghcr.io/v2/zimme/bunny-edge-scripts-ddns/blobs/cached"
    ) {
      sameOriginUrl = url;
      sameOriginAuth = headers.get("authorization");
      assert.equal(init.redirect, "error");
      return Promise.resolve(new Response(blobBytes, { status: 200 }));
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const sameOriginResult = await fetchOciArtifact(
    {
      artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
      digest: manifestDigest,
    },
    sameOriginFetcher,
    new SubrequestBudget(),
  );
  assert.equal(sameOriginResult.content, blobContent);
  assert.equal(
    sameOriginUrl,
    "https://ghcr.io/v2/zimme/bunny-edge-scripts-ddns/blobs/cached",
  );
  assert.equal(sameOriginAuth, "Bearer pull-tok");

  // 2. Protocol-relative cross-origin redirect strips Authorization header.
  let crossOriginAuth: string | null = "unexpected";
  const crossOriginFetcher = (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    const url = input.toString();
    const headers = new Headers(init.headers);
    if (url.startsWith("https://ghcr.io/token?")) {
      return Promise.resolve(Response.json({ token: "pull-tok" }));
    }
    if (url.includes("/manifests/")) {
      return Promise.resolve(new Response(manifestBytes, { status: 200 }));
    }
    if (url.startsWith("https://ghcr.io/v2/")) {
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: {
            location: "//pkg-containers.githubusercontent.com/blob",
          },
        }),
      );
    }
    if (url === "https://pkg-containers.githubusercontent.com/blob") {
      crossOriginAuth = headers.get("authorization");
      return Promise.resolve(new Response(blobBytes, { status: 200 }));
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const crossOriginResult = await fetchOciArtifact(
    {
      artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
      digest: manifestDigest,
    },
    crossOriginFetcher,
    new SubrequestBudget(),
  );
  assert.equal(crossOriginResult.content, blobContent);
  assert.equal(crossOriginAuth, null);

  // 2b. Non-root-relative Location resolves against current blob URL and preserves auth.
  let relativeSegmentUrl = "";
  let relativeSegmentAuth: string | null = null;
  const relativeSegmentFetcher = (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    const url = input.toString();
    const headers = new Headers(init.headers);
    if (url.startsWith("https://ghcr.io/token?")) {
      return Promise.resolve(Response.json({ token: "pull-tok" }));
    }
    if (url.includes("/manifests/")) {
      return Promise.resolve(new Response(manifestBytes, { status: 200 }));
    }
    if (
      url ===
        `https://ghcr.io/v2/zimme/bunny-edge-scripts-ddns/blobs/${blobDigest}`
    ) {
      return Promise.resolve(
        new Response(null, {
          status: 307,
          headers: { location: "other-blob" },
        }),
      );
    }
    if (
      url ===
        "https://ghcr.io/v2/zimme/bunny-edge-scripts-ddns/blobs/other-blob"
    ) {
      relativeSegmentUrl = url;
      relativeSegmentAuth = headers.get("authorization");
      assert.equal(init.redirect, "error");
      return Promise.resolve(new Response(blobBytes, { status: 200 }));
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const relativeSegmentResult = await fetchOciArtifact(
    {
      artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
      digest: manifestDigest,
    },
    relativeSegmentFetcher,
    new SubrequestBudget(),
  );
  assert.equal(relativeSegmentResult.content, blobContent);
  assert.equal(
    relativeSegmentUrl,
    "https://ghcr.io/v2/zimme/bunny-edge-scripts-ddns/blobs/other-blob",
  );
  assert.equal(relativeSegmentAuth, "Bearer pull-tok");

  // 3. Non-HTTPS redirect is rejected.
  await assert.rejects(
    () =>
      fetchOciArtifact(
        {
          artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
          digest: manifestDigest,
        },
        (input) => {
          const url = input.toString();
          if (url.startsWith("https://ghcr.io/token?")) {
            return Promise.resolve(Response.json({ token: "pull-tok" }));
          }
          if (url.includes("/manifests/")) {
            return Promise.resolve(
              new Response(manifestBytes, { status: 200 }),
            );
          }
          return Promise.resolve(
            new Response(null, {
              status: 302,
              headers: { location: "http://ghcr.io/blob" },
            }),
          );
        },
        new SubrequestBudget(),
      ),
    /must use HTTPS/,
  );
});

Deno.test("fetchGitHubFile rejects dot, dot-dot, empty, and backslash path segments", async () => {
  let fetchedUrl = "";
  const fetcher = (input: string | URL | Request) => {
    fetchedUrl = input.toString();
    return Promise.resolve(
      new Response('{"schema_version":1}', { status: 200 }),
    );
  };

  for (
    const badPath of [
      "",
      "/",
      ".",
      "./bunny-edge-scripts.json",
      "config/./bunny-edge-scripts.json",
      "config/.",
      "..",
      "../secret.json",
      "config/../bunny-edge-scripts.json",
      "config//bunny-edge-scripts.json",
      "config/",
      "config\\bunny-edge-scripts.json",
    ]
  ) {
    await assert.rejects(
      () =>
        fetchGitHubFile(
          "zimme/my-iac",
          COMMIT_SHA,
          badPath,
          fetcher,
          new SubrequestBudget(),
        ),
      /Invalid repository manifest path/,
    );
  }
  assert.equal(fetchedUrl, "");

  const content = await fetchGitHubFile(
    "zimme/my-iac",
    COMMIT_SHA,
    "/deploy/v1..2/bunny-edge-scripts.json",
    fetcher,
    new SubrequestBudget(),
  );
  assert.equal(content, '{"schema_version":1}');
  assert.equal(
    fetchedUrl,
    `https://api.github.com/repos/zimme/my-iac/contents/deploy/v1..2/bunny-edge-scripts.json?ref=${COMMIT_SHA}`,
  );
});

Deno.test("fetchOciArtifact rejects tampered manifest or blob digests", async () => {
  const blobBytes = new TextEncoder().encode("good");
  const blobDigest = `sha256:${await sha256Hex(blobBytes)}`;
  const manifestBytes = new TextEncoder().encode(
    JSON.stringify({
      schemaVersion: 2,
      layers: [{ digest: blobDigest, size: 4 }],
    }),
  );
  const manifestDigest = `sha256:${await sha256Hex(manifestBytes)}`;

  await assert.rejects(
    () =>
      fetchOciArtifact(
        {
          artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
          digest: `sha256:${"0".repeat(64)}`,
        },
        (input) => {
          const url = input.toString();
          if (url.includes("/token?")) {
            return Promise.resolve(
              Response.json({ token: "t" }),
            );
          }
          return Promise.resolve(new Response(manifestBytes, { status: 200 }));
        },
        new SubrequestBudget(),
      ),
    /manifest digest mismatch/,
  );

  await assert.rejects(
    () =>
      fetchOciArtifact(
        {
          artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
          digest: manifestDigest,
        },
        (input) => {
          const url = input.toString();
          if (url.includes("/token?")) {
            return Promise.resolve(
              Response.json({ token: "t" }),
            );
          }
          if (url.includes("/manifests/")) {
            return Promise.resolve(
              new Response(manifestBytes, { status: 200 }),
            );
          }
          return Promise.resolve(new Response("tampered", { status: 200 }));
        },
        new SubrequestBudget(),
      ),
    /blob digest mismatch/,
  );
});

Deno.test("createGitOpsHandler enforces HTTPS, HMAC, replay only after auth, repo, and annotated tag peeling", async () => {
  let fetchedCommit = "";
  let reconciledCount = 0;
  const handler = createGitOpsHandler({
    config: {
      repo: "zimme/my-iac",
      webhookSecret: WEBHOOK_SECRET,
    },
    validateManifest: (raw) => raw as { ok: true },
    reconcile: ({ commitSha }) => {
      reconciledCount += 1;
      assert.equal(commitSha, COMMIT_SHA);
      return Promise.resolve(["done"]);
    },
    fetcher: (input) => {
      const url = input.toString();
      if (url.includes("/git/ref/tags/")) {
        return Promise.resolve(
          Response.json({ object: { type: "tag", sha: TAG_SHA } }),
        );
      }
      if (url.includes(`/git/tags/${TAG_SHA}`)) {
        return Promise.resolve(
          Response.json({ object: { type: "commit", sha: COMMIT_SHA } }),
        );
      }
      if (url.includes("/contents/bunny-edge-scripts.json?ref=")) {
        fetchedCommit = url.split("ref=")[1];
        return Promise.resolve(Response.json({ ok: true }));
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  // HTTP rejected
  const httpRes = await handler(
    new Request("http://gitops.example/webhook", { method: "POST" }),
  );
  assert.equal(httpRes.status, 400);

  // Health check
  const healthRes = await handler(
    new Request("https://gitops.example/healthz"),
  );
  assert.equal(healthRes.status, 200);

  const deliveryId = "11111111-1111-4111-8111-111111111111";
  const body = JSON.stringify({
    action: "published",
    repository: { full_name: "zimme/my-iac" },
    release: { tag_name: "2026.12.29", target_commitish: "main" },
  });

  // Bad signature MUST NOT consume delivery ID
  const badSigRes = await handler(
    new Request("https://gitops.example/webhook", {
      method: "POST",
      headers: {
        "x-github-delivery": deliveryId,
        "x-github-event": "release",
        "x-hub-signature-256": `sha256=${"0".repeat(64)}`,
      },
      body,
    }),
  );
  assert.equal(badSigRes.status, 401);

  // Valid signature succeeds
  const validSig = await signBody(body);
  const okRes = await handler(
    new Request("https://gitops.example/webhook", {
      method: "POST",
      headers: {
        "x-github-delivery": deliveryId,
        "x-github-event": "release",
        "x-hub-signature-256": validSig,
      },
      body,
    }),
  );
  assert.equal(okRes.status, 200);
  assert.equal(fetchedCommit, COMMIT_SHA);
  assert.equal(reconciledCount, 1);

  // Replayed delivery ID rejected with 409
  const replayRes = await handler(
    new Request("https://gitops.example/webhook", {
      method: "POST",
      headers: {
        "x-github-delivery": deliveryId,
        "x-github-event": "release",
        "x-hub-signature-256": validSig,
      },
      body,
    }),
  );
  assert.equal(replayRes.status, 409);

  // Repo mismatch rejected with 403
  const wrongRepoBody = JSON.stringify({
    ref: "refs/tags/2026.12.29",
    after: COMMIT_SHA,
    repository: { full_name: "attacker/evil" },
  });
  const wrongRepoRes = await handler(
    new Request("https://gitops.example/webhook", {
      method: "POST",
      headers: {
        "x-github-delivery": "22222222-2222-4222-8222-222222222222",
        "x-github-event": "push",
        "x-hub-signature-256": await signBody(wrongRepoBody),
      },
      body: wrongRepoBody,
    }),
  );
  assert.equal(wrongRepoRes.status, 403);
});

Deno.test("BunnyApiClient redacts secrets and enforces redirect error", async () => {
  const secretKey = ["bnyscpd", "secret1234567890abcdef"].join("_");
  assert.equal(redactSecrets(`leak ${secretKey}`), "leak [REDACTED]");

  const client = new BunnyApiClient({
    apiKey: secretKey,
    fetcher: (_input, init) => {
      assert.equal(init?.redirect, "error");
      return Promise.resolve(
        new Response(`fail ${secretKey}`, { status: 401 }),
      );
    },
  });

  await assert.rejects(
    () => client.request("GET", "/compute/script/1", new SubrequestBudget()),
    (error: unknown) => {
      assert.equal(error instanceof BunnyApiError, true);
      const apiError = error as BunnyApiError;
      assert.equal(apiError.status, 401);
      assert.equal(apiError.method, "GET");
      assert.equal(apiError.path, "/compute/script/1");
      assert.equal(apiError.message.includes(secretKey), false);
      assert.equal(apiError.message.includes("HTTP 401"), true);
      return true;
    },
  );
});

Deno.test("BunnyApiClient supports custom timeoutMs and bounds response size", async () => {
  const slowClient = new BunnyApiClient({
    apiKey: "test-key",
    fetcher: (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new Error("aborted"));
        });
      }),
  });
  await assert.rejects(() =>
    slowClient.request(
      "GET",
      "/pullzone/loadFreeCertificate?hostname=app.example.com",
      new SubrequestBudget(),
      undefined,
      { timeoutMs: 25 },
    )
  );
  await assert.rejects(
    () =>
      slowClient.request(
        "GET",
        "/compute/script/1",
        new SubrequestBudget(),
        undefined,
        { timeoutMs: 0 },
      ),
    /timeoutMs/,
  );

  const bigClient = new BunnyApiClient({
    apiKey: "test-key",
    fetcher: () => Promise.resolve(new Response("x".repeat(64))),
  });
  await assert.rejects(
    () =>
      bigClient.request(
        "GET",
        "/compute/script/1",
        new SubrequestBudget(),
        undefined,
        { maxResponseBytes: 16 },
      ),
    PayloadTooLargeError,
  );
});

Deno.test("createGitOpsHandler bounds webhook body, merges extra response fields, and resolves annotated tag pushes", async () => {
  let fetchedRef = "";
  const handler = createGitOpsHandler({
    config: {
      repo: "zimme/my-iac",
      webhookSecret: WEBHOOK_SECRET,
      maxWebhookBytes: 256,
    },
    validateManifest: (raw) => raw as { version: string },
    reconcile: ({ manifest }) =>
      Promise.resolve({
        actions: ["reconciled"],
        extra: { version: manifest.version, ok: false },
      }),
    fetcher: (input) => {
      const url = input.toString();
      if (url.includes("/contents/bunny-edge-scripts.json?ref=")) {
        fetchedRef = url.split("ref=")[1];
        return Promise.resolve(Response.json({ version: "1.2.3" }));
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  });

  // Oversized webhook body rejected with 413 before auth/fetch.
  const bigRes = await handler(
    new Request("https://gitops.example/webhook", {
      method: "POST",
      headers: {
        "x-github-delivery": "33333333-3333-4333-8333-333333333333",
        "x-github-event": "push",
        "x-hub-signature-256": `sha256=${"0".repeat(64)}`,
      },
      body: JSON.stringify({ pad: "a".repeat(300) }),
    }),
  );
  assert.equal(bigRes.status, 413);
  assert.equal(fetchedRef, "");

  // Annotated tag push passes tag object SHA directly to /contents?ref=<tagSha>.
  const pushBody = JSON.stringify({
    ref: "refs/tags/2026.12.28",
    after: TAG_SHA,
    repository: { full_name: "zimme/my-iac" },
  });
  const okRes = await handler(
    new Request("https://gitops.example/webhook", {
      method: "POST",
      headers: {
        "x-github-delivery": "44444444-4444-4444-8444-444444444444",
        "x-github-event": "push",
        "x-hub-signature-256": await signBody(pushBody),
      },
      body: pushBody,
    }),
  );
  assert.equal(okRes.status, 200);
  assert.equal(fetchedRef, TAG_SHA);
  const body = await okRes.json() as Record<string, unknown>;
  assert.equal(body.ok, true);
  assert.equal(body.version, "1.2.3");
  assert.equal(body.tag, "2026.12.28");
  assert.equal(body.commitSha, TAG_SHA);
  assert.deepEqual(body.actions, ["reconciled"]);
});

Deno.test("createGitOpsHandler cancels request.body on early 400 and 404 rejections", async () => {
  const handler = createGitOpsHandler({
    config: {
      repo: "zimme/my-iac",
      webhookSecret: WEBHOOK_SECRET,
    },
    validateManifest: (raw) => raw,
    reconcile: () => Promise.resolve([]),
    fetcher: () => {
      throw new Error("fetcher must not be called on early rejections");
    },
  });

  const makeTrackedBody = () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{}"));
      },
      cancel() {
        cancelled = true;
      },
    });
    return {
      body,
      isCancelled: () => cancelled,
    };
  };

  const cases: Array<{
    name: string;
    url: string;
    method: string;
    headers?: Record<string, string>;
    expectedStatus: number;
    expectedError: string;
  }> = [
    {
      name: "non-HTTPS",
      url: "http://gitops.example/webhook",
      method: "POST",
      headers: {
        "x-github-delivery": "55555555-5555-4555-8555-555555555555",
      },
      expectedStatus: 400,
      expectedError: "https required",
    },
    {
      name: "wrong path",
      url: "https://gitops.example/wrong",
      method: "POST",
      headers: {
        "x-github-delivery": "55555555-5555-4555-8555-555555555555",
      },
      expectedStatus: 404,
      expectedError: "not found",
    },
    {
      name: "wrong method",
      url: "https://gitops.example/webhook",
      method: "PUT",
      headers: {
        "x-github-delivery": "55555555-5555-4555-8555-555555555555",
      },
      expectedStatus: 404,
      expectedError: "not found",
    },
    {
      name: "missing x-github-delivery",
      url: "https://gitops.example/webhook",
      method: "POST",
      expectedStatus: 400,
      expectedError: "invalid delivery id",
    },
    {
      name: "invalid x-github-delivery",
      url: "https://gitops.example/webhook",
      method: "POST",
      headers: {
        "x-github-delivery": "not-a-uuid",
      },
      expectedStatus: 400,
      expectedError: "invalid delivery id",
    },
  ];

  for (const testCase of cases) {
    const tracked = makeTrackedBody();
    const res = await handler(
      new Request(testCase.url, {
        method: testCase.method,
        headers: testCase.headers,
        body: tracked.body,
      }),
    );
    assert.equal(
      res.status,
      testCase.expectedStatus,
      `${testCase.name}: unexpected status`,
    );
    assert.deepEqual(
      await res.json(),
      { ok: false, error: testCase.expectedError },
      `${testCase.name}: unexpected body`,
    );
    assert.equal(
      tracked.isCancelled(),
      true,
      `${testCase.name}: request.body should be cancelled`,
    );
  }
});
