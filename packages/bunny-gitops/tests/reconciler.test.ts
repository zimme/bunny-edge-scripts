import assert from "node:assert/strict";
import {
  BunnyApiClient,
  sha256Hex,
  SubrequestBudget,
  SubrequestBudgetExhaustedError,
} from "../src/core.ts";
import {
  createEdgeScriptsGitOpsHandler,
  MANAGED_DIGEST_VAR,
  readGitOpsConfigFromEnv,
  reconcileEdgeScripts,
} from "../src/reconciler.ts";

const webhookSecret = "a-very-long-secret-value";

Deno.test("readGitOpsConfigFromEnv rejects self script in allow-list", () => {
  assert.throws(
    () =>
      readGitOpsConfigFromEnv({
        get: (name) =>
          ({
            BUNNY_API_KEY: "test-key",
            GITHUB_WEBHOOK_SECRET: webhookSecret,
            GITOPS_REPO: "zimme/my-iac",
            GITOPS_SELF_SCRIPT_ID: "99",
            GITOPS_ALLOWED_SCRIPT_IDS: "42,99",
          })[name],
      }),
    /GITOPS_SELF_SCRIPT_ID/,
  );
});

Deno.test("reconcileEdgeScripts blocks self-modification and unallowed script IDs", async () => {
  const config = readGitOpsConfigFromEnv({
    get: (name) =>
      ({
        BUNNY_API_KEY: "test-key",
        GITHUB_WEBHOOK_SECRET: webhookSecret,
        GITOPS_REPO: "zimme/my-iac",
        GITOPS_SELF_SCRIPT_ID: "99",
        GITOPS_ALLOWED_SCRIPT_IDS: "42",
      })[name],
  });
  let apiCalled = false;
  const fetcher = () => {
    apiCalled = true;
    return Promise.resolve(new Response());
  };
  const bunnyClient = new BunnyApiClient({ apiKey: "test-key", fetcher });

  await assert.rejects(
    () =>
      reconcileEdgeScripts({
        manifest: {
          schema_version: 1,
          repo: "zimme/my-iac",
          scripts: [
            {
              name: "self",
              script_id: 99,
              artifact: "ghcr.io/zimme/bunny-edge-scripts-gitops",
              version: "1.0.0",
              digest: `sha256:${"a".repeat(64)}`,
              variables: {},
            },
          ],
        },
        config,
        bunnyClient,
        fetcher,
        budget: new SubrequestBudget(),
        tag: "2026.12.29",
      }),
    /self-modify/,
  );
  assert.equal(apiCalled, false);

  await assert.rejects(
    () =>
      reconcileEdgeScripts({
        manifest: {
          schema_version: 1,
          repo: "zimme/my-iac",
          scripts: [
            {
              name: "other",
              script_id: 77,
              artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
              version: "1.0.0",
              digest: `sha256:${"a".repeat(64)}`,
              variables: {},
            },
          ],
        },
        config,
        bunnyClient,
        fetcher,
        budget: new SubrequestBudget(),
        tag: "2026.12.29",
      }),
    /GITOPS_ALLOWED_SCRIPT_IDS/,
  );
  assert.equal(apiCalled, false);
});

Deno.test("reconcileEdgeScripts pulls verified OCI bundle, updates code, converges variables, and publishes", async () => {
  const bundleCode = "export const ok = true;\n";
  const blobBytes = new TextEncoder().encode(bundleCode);
  const blobDigest = `sha256:${await sha256Hex(blobBytes)}`;
  const manifestBytes = new TextEncoder().encode(
    JSON.stringify({
      schemaVersion: 2,
      layers: [{ digest: blobDigest, size: blobBytes.byteLength }],
    }),
  );
  const manifestDigest = `sha256:${await sha256Hex(manifestBytes)}`;

  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  const fetcher = (input: string | URL | Request, init: RequestInit = {}) => {
    const url = input.toString();
    const method = init.method ?? "GET";
    const body = typeof init.body === "string"
      ? JSON.parse(init.body)
      : undefined;
    calls.push({ method, url, body });

    if (url.startsWith("https://ghcr.io/token?")) {
      return Promise.resolve(Response.json({ token: "tok" }));
    }
    if (url.includes("/manifests/")) {
      return Promise.resolve(new Response(manifestBytes, { status: 200 }));
    }
    if (url.includes("/blobs/")) {
      return Promise.resolve(new Response(blobBytes, { status: 200 }));
    }
    if (method === "GET" && url.endsWith("/compute/script/42")) {
      return Promise.resolve(
        Response.json({
          Id: 42,
          Name: "home-ddns",
          EdgeScriptVariables: [
            {
              Id: 1,
              Name: "DDNS_ALLOWED_HOSTS",
              DefaultValue: "old.example.com",
            },
            { Id: 2, Name: "OBSOLETE_VAR", DefaultValue: "remove-me" },
            { Id: 3, Name: "UNCHANGED_VAR", DefaultValue: "keep" },
          ],
        }),
      );
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  };

  const config = readGitOpsConfigFromEnv({
    get: (name) =>
      ({
        BUNNY_API_KEY: "test-key",
        GITHUB_WEBHOOK_SECRET: webhookSecret,
        GITOPS_REPO: "zimme/my-iac",
        GITOPS_SELF_SCRIPT_ID: "99",
        GITOPS_ALLOWED_SCRIPT_IDS: "42",
      })[name],
  });
  const bunnyClient = new BunnyApiClient({ apiKey: "test-key", fetcher });

  const actions = await reconcileEdgeScripts({
    manifest: {
      schema_version: 1,
      repo: "zimme/my-iac",
      scripts: [
        {
          name: "home-ddns",
          script_id: 42,
          artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
          version: "1.0.0",
          digest: manifestDigest,
          variables: {
            DDNS_ALLOWED_HOSTS: "home.example.com",
            UNCHANGED_VAR: "keep",
          },
        },
      ],
    },
    config,
    bunnyClient,
    fetcher,
    budget: new SubrequestBudget(),
    tag: "2026.12.29",
  });

  assert.equal(actions.length, 5);
  const bunnyCalls = calls.filter((call) =>
    call.url.startsWith("https://api.bunny.net")
  );
  assert.deepEqual(
    bunnyCalls.map((call) => `${call.method} ${new URL(call.url).pathname}`),
    [
      "GET /compute/script/42",
      "POST /compute/script/42/code",
      "PUT /compute/script/42/variables",
      "PUT /compute/script/42/variables",
      "DELETE /compute/script/42/variables/2",
      "POST /compute/script/42/publish",
    ],
  );
  assert.deepEqual(bunnyCalls[1].body, { Code: bundleCode });
  assert.deepEqual(bunnyCalls[2].body, {
    Name: "DDNS_ALLOWED_HOSTS",
    Required: false,
    DefaultValue: "home.example.com",
  });
  assert.deepEqual(bunnyCalls[3].body, {
    Name: MANAGED_DIGEST_VAR,
    Required: false,
    DefaultValue: manifestDigest,
  });
});

Deno.test("reconcileEdgeScripts skips unchanged scripts and code uploads for variable-only diffs", async () => {
  const digest = `sha256:${"a".repeat(64)}`;
  const config = readGitOpsConfigFromEnv({
    get: (name) =>
      ({
        BUNNY_API_KEY: "test-key",
        GITHUB_WEBHOOK_SECRET: webhookSecret,
        GITOPS_REPO: "zimme/my-iac",
        GITOPS_SELF_SCRIPT_ID: "99",
        GITOPS_ALLOWED_SCRIPT_IDS: "42",
      })[name],
  });

  // Fully converged script: 1 subrequest, no OCI fetch, no /code, no /publish.
  const unchangedCalls: string[] = [];
  const unchangedFetcher = (input: string | URL | Request) => {
    const url = input.toString();
    unchangedCalls.push(url);
    return Promise.resolve(
      Response.json({
        Id: 42,
        EdgeScriptVariables: [
          { Id: 1, Name: "DDNS_ALLOWED_HOSTS", DefaultValue: "home.example" },
          { Id: 2, Name: MANAGED_DIGEST_VAR, DefaultValue: digest },
        ],
      }),
    );
  };
  const unchangedBudget = new SubrequestBudget();
  const unchangedActions = await reconcileEdgeScripts({
    manifest: {
      schema_version: 1,
      repo: "zimme/my-iac",
      scripts: [{
        name: "home-ddns",
        script_id: 42,
        artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
        version: "1.2.3",
        digest,
        variables: { DDNS_ALLOWED_HOSTS: "home.example" },
      }],
    },
    config,
    bunnyClient: new BunnyApiClient({
      apiKey: "test-key",
      fetcher: unchangedFetcher,
    }),
    fetcher: unchangedFetcher,
    budget: unchangedBudget,
    tag: "2026.12.29",
  });
  assert.deepEqual(unchangedActions, ["unchanged home-ddns (42)"]);
  assert.equal(unchangedCalls.length, 1);
  assert.equal(unchangedBudget.used, 1);

  // Variable-only diff: skips OCI fetch and /code upload, updates var, publishes.
  const varOnlyCalls: Array<{ method: string; url: string }> = [];
  const varOnlyFetcher = (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    const url = input.toString();
    const method = init.method ?? "GET";
    varOnlyCalls.push({ method, url });
    if (method === "GET") {
      return Promise.resolve(
        Response.json({
          Id: 42,
          EdgeScriptVariables: [
            { Id: 1, Name: "DDNS_ALLOWED_HOSTS", DefaultValue: "old.example" },
            { Id: 2, Name: MANAGED_DIGEST_VAR, DefaultValue: digest },
          ],
        }),
      );
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  };
  const varOnlyActions = await reconcileEdgeScripts({
    manifest: {
      schema_version: 1,
      repo: "zimme/my-iac",
      scripts: [{
        name: "home-ddns",
        script_id: 42,
        artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
        version: "1.2.3",
        digest,
        variables: { DDNS_ALLOWED_HOSTS: "new.example" },
      }],
    },
    config,
    bunnyClient: new BunnyApiClient({
      apiKey: "test-key",
      fetcher: varOnlyFetcher,
    }),
    fetcher: varOnlyFetcher,
    budget: new SubrequestBudget(),
    tag: "2026.12.29",
  });
  assert.deepEqual(
    varOnlyCalls.map((c) => `${c.method} ${new URL(c.url).pathname}`),
    [
      "GET /compute/script/42",
      "PUT /compute/script/42/variables",
      "POST /compute/script/42/publish",
    ],
  );
  assert.equal(varOnlyActions.length, 2);
});

Deno.test("reconcileEdgeScripts preflights exact variable subrequests before writes", async () => {
  const digest = `sha256:${"b".repeat(64)}`;
  const config = readGitOpsConfigFromEnv({
    get: (name) =>
      ({
        BUNNY_API_KEY: "test-key",
        GITHUB_WEBHOOK_SECRET: webhookSecret,
        GITOPS_REPO: "zimme/my-iac",
        GITOPS_SELF_SCRIPT_ID: "99",
        GITOPS_ALLOWED_SCRIPT_IDS: "42",
      })[name],
  });

  const calls: string[] = [];
  const fetcher = (input: string | URL | Request, init: RequestInit = {}) => {
    calls.push(`${init.method ?? "GET"} ${input.toString()}`);
    return Promise.resolve(
      Response.json({ Id: 42, EdgeScriptVariables: [] }),
    );
  };

  // Needs 1 GET + 5 (OCI+code) + 4 var PUTs + 1 publish = 11 subrequests; give 10.
  await assert.rejects(
    () =>
      reconcileEdgeScripts({
        manifest: {
          schema_version: 1,
          repo: "zimme/my-iac",
          scripts: [{
            name: "home-ddns",
            script_id: 42,
            artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
            version: "1.2.3",
            digest,
            variables: { VAR_A: "1", VAR_B: "2", VAR_C: "3" },
          }],
        },
        config,
        bunnyClient: new BunnyApiClient({ apiKey: "test-key", fetcher }),
        fetcher,
        budget: new SubrequestBudget(10),
        tag: "2026.12.29",
      }),
    SubrequestBudgetExhaustedError,
  );
  assert.deepEqual(calls, ["GET https://api.bunny.net/compute/script/42"]);
});

Deno.test("reconcileEdgeScripts rejects null script_id and createEdgeScriptsGitOpsHandler handles ScriptVariables fallback", async () => {
  const digest = `sha256:${"c".repeat(64)}`;
  const config = readGitOpsConfigFromEnv({
    get: (name) =>
      ({
        BUNNY_API_KEY: "test-key",
        GITHUB_WEBHOOK_SECRET: webhookSecret,
        GITOPS_REPO: "zimme/my-iac",
        GITOPS_SELF_SCRIPT_ID: "99",
        GITOPS_ALLOWED_SCRIPT_IDS: "42",
      })[name],
  });
  const noopFetcher = () => Promise.resolve(new Response());

  await assert.rejects(
    () =>
      reconcileEdgeScripts({
        manifest: {
          schema_version: 1,
          repo: "zimme/my-iac",
          scripts: [{
            name: "pending-setup",
            script_id: null,
            artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
            version: "1.0.0",
            digest,
            variables: {},
          }],
        },
        config,
        bunnyClient: new BunnyApiClient({
          apiKey: "test-key",
          fetcher: noopFetcher,
        }),
        fetcher: noopFetcher,
        budget: new SubrequestBudget(),
        tag: "1.0.0",
      }),
    /run --initial-setup first/,
  );

  const commitSha = "d".repeat(40);
  const manifestJson = JSON.stringify({
    schema_version: 1,
    repo: "zimme/my-iac",
    scripts: [{
      name: "home-ddns",
      script_id: 42,
      artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
      version: "1.0.0",
      digest,
      variables: { DDNS_ALLOWED_HOSTS: "home.example.com" },
    }],
  });

  const handler = createEdgeScriptsGitOpsHandler({
    config,
    fetcher: (input) => {
      const url = input.toString();
      if (url.includes("/contents/bunny-edge-scripts.json?ref=")) {
        return Promise.resolve(new Response(manifestJson, { status: 200 }));
      }
      if (url.endsWith("/compute/script/42")) {
        return Promise.resolve(
          Response.json({
            Id: 42,
            ScriptVariables: [
              {
                Id: 1,
                Name: "DDNS_ALLOWED_HOSTS",
                DefaultValue: "home.example.com",
              },
              { Id: 2, Name: MANAGED_DIGEST_VAR, DefaultValue: digest },
            ],
          }),
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  });

  const payload = JSON.stringify({
    ref: "refs/tags/1.0.0",
    after: commitSha,
    repository: { full_name: "zimme/my-iac" },
  });
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(config.webhookSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  const signature = `sha256=${
    Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0"))
      .join("")
  }`;

  const response = await handler(
    new Request("https://gitops.example/webhook", {
      method: "POST",
      headers: {
        "x-github-delivery": "55555555-5555-4555-8555-555555555555",
        "x-github-event": "push",
        "x-hub-signature-256": signature,
      },
      body: payload,
    }),
  );
  assert.equal(response.status, 200);
  const body = await response.json() as Record<string, unknown>;
  assert.deepEqual(body.actions, ["unchanged home-ddns (42)"]);
});
