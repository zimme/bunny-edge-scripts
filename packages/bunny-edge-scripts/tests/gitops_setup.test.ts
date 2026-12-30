import assert from "node:assert/strict";
import type { BunnyTransport } from "../src/bunny_transport.ts";
import {
  applyDeploy,
  extractScriptBaseUrl,
  initialSetup,
  parseGeoZones,
  planDeploy,
  provisionDdnsClient,
  updateGitOps,
} from "../src/gitops_setup.ts";
import { main } from "../src/main.ts";

Deno.test("initialSetup creates target and deployer scripts, mints scoped keys, and hides secrets", async () => {
  const calls: Array<
    { method: string; path: string; body?: Record<string, unknown> }
  > = [];
  let nextId = 100;
  const scopedSecret = ["bnyscpd", "scopedkey1234567890"].join("_");
  const dnsSecret = ["bnyscpd", "dnskey123456789012"].join("_");
  const ghToken = ["github_pat", "setup_test_1234567890abcdef"].join("_");
  let keyCount = 0;

  const transport: BunnyTransport = {
    request<T>(method: string, path: string, body?: unknown): Promise<T> {
      calls.push({ method, path, body: body as Record<string, unknown> });
      if (method === "POST" && path === "/compute/script") {
        const id = nextId++;
        return Promise.resolve({
          Id: id,
          DefaultHostname: `https://script-${id}.bunny.run`,
        } as T);
      }
      if (method === "POST" && path === "/apikey/scoped") {
        keyCount += 1;
        return Promise.resolve({
          Id: `key-${keyCount}`,
          Key: keyCount === 1 ? scopedSecret : dnsSecret,
        } as T);
      }
      return Promise.resolve(undefined as T);
    },
  };

  let hookPayload = "";
  const ghCalls: string[][] = [];
  const result = await initialSetup({
    manifest: {
      schema_version: 1,
      repo: "zimme/my-iac",
      scripts: [
        {
          name: "home-ddns",
          script_id: null,
          artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
          version: "1.0.0",
          digest: `sha256:${"a".repeat(64)}`,
          variables: {
            DDNS_ALLOWED_HOSTS: "home.example.com",
            DDNS_ZONE_IDS: "555",
          },
        },
      ],
    },
    transport,
    deployerCode: "// deployer bundle",
    githubReadToken: ghToken,
    runCommand: (cmd, args, options) => {
      assert.equal(cmd, "gh");
      ghCalls.push(args);
      if (args.includes("--input")) {
        hookPayload = options?.stdin ?? "";
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: "{}",
          stderr: "",
        });
      }
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: JSON.stringify([
          {
            id: 777,
            config: { url: "https://script-101.bunny.run/webhook" },
          },
        ]),
        stderr: "",
      });
    },
  });

  assert.equal(result.managedScripts[0].script_id, 100);
  assert.equal(result.deployerScriptId, 101);
  assert.equal(result.deployerHostname, "https://script-101.bunny.run");
  assert.equal(result.webhookRegistered, true);
  assert.equal(result.safeAiHandoff.includes(scopedSecret), false);
  assert.equal(result.safeAiHandoff.includes(dnsSecret), false);
  assert.equal(result.safeAiHandoff.includes(ghToken), false);

  const createCalls = calls.filter(
    (c) => c.method === "POST" && c.path === "/compute/script",
  );
  assert.equal(createCalls.length, 2);
  for (const call of createCalls) {
    assert.equal(call.body?.ScriptType, 1);
    assert.equal(call.body?.CreateLinkedPullZone, true);
  }

  const ghSecretIndex = calls.findIndex(
    (c) =>
      c.method === "PUT" &&
      c.path === "/compute/script/101/secrets" &&
      c.body?.Name === "GITHUB_READ_TOKEN",
  );
  const publishIndex = calls.findIndex(
    (c) => c.method === "POST" && c.path === "/compute/script/101/publish",
  );
  assert.equal(ghSecretIndex > -1 && ghSecretIndex < publishIndex, true);

  const keyCalls = calls.filter((c) => c.path === "/apikey/scoped");
  assert.equal(keyCalls.length, 2);
  assert.deepEqual(
    (keyCalls[0].body?.Resources as Record<string, string[]>).EdgeScript,
    ["100"],
  );
  assert.deepEqual(
    (keyCalls[1].body?.Resources as Record<string, string[]>).DnsZone,
    ["555"],
  );
  assert.equal(
    hookPayload.includes("https://script-101.bunny.run/webhook"),
    true,
  );
  assert.equal(hookPayload.includes("https://https://"), false);
  assert.deepEqual(ghCalls[1], [
    "api",
    "repos/zimme/my-iac/hooks/777",
    "--method",
    "PATCH",
    "--input",
    "-",
  ]);
});

Deno.test("extractScriptBaseUrl normalizes bare hosts, full URLs, and LinkedPullZones fallback", () => {
  assert.equal(
    extractScriptBaseUrl({
      Id: 1,
      DefaultHostname: "https://edge-1.bunny.run/",
    }),
    "https://edge-1.bunny.run",
  );
  assert.equal(
    extractScriptBaseUrl({
      Id: 2,
      SystemHostname: "edge-2.b-cdn.net",
    }),
    "https://edge-2.b-cdn.net",
  );
  assert.equal(
    extractScriptBaseUrl({
      Id: 3,
      DefaultHostname: null,
      LinkedPullZones: [{ PullZoneName: "edge-pz" }],
    }),
    "https://edge-pz.b-cdn.net",
  );
  assert.equal(extractScriptBaseUrl({ Id: 4 }), null);
});

Deno.test("parseGeoZones validates codes and initialSetup hardens linked Pull Zones", async () => {
  assert.equal(parseGeoZones(undefined), undefined);
  assert.deepEqual(parseGeoZones("EU, us, eu"), ["eu", "us"]);
  assert.throws(() => parseGeoZones(""), /geo-zones/);
  assert.throws(() => parseGeoZones("eu,mars"), /Invalid geo-zone/);

  const pzCalls: Array<{ method: string; path: string; body?: unknown }> = [];
  let nextId = 300;
  const transport: BunnyTransport = {
    request<T>(method: string, path: string, body?: unknown): Promise<T> {
      if (path.startsWith("/pullzone/")) {
        pzCalls.push({ method, path, body });
      }
      if (method === "POST" && path === "/compute/script") {
        const id = nextId++;
        return Promise.resolve({
          Id: id,
          DefaultHostname: `https://script-${id}.bunny.run`,
          LinkedPullZones: [{ Id: id + 1000 }],
        } as T);
      }
      if (method === "GET" && path.startsWith("/pullzone/")) {
        const pzId = path.split("/")[2];
        return Promise.resolve({
          Id: Number(pzId),
          Hostnames: [
            {
              Value: `script-${pzId}.bunny.run`,
              HasCertificate: true,
              ForceSSL: false,
            },
            {
              Value: `script-${pzId}.b-cdn.net`,
              HasCertificate: true,
              ForceSSL: true,
            },
            {
              Value: "pending.example.com",
              HasCertificate: false,
              ForceSSL: false,
            },
          ],
        } as T);
      }
      if (method === "POST" && path === "/apikey/scoped") {
        return Promise.resolve({ Id: "k1", Key: "scoped-key-value" } as T);
      }
      return Promise.resolve(undefined as T);
    },
  };

  await initialSetup({
    manifest: {
      schema_version: 1,
      repo: "zimme/my-iac",
      scripts: [{
        name: "home-ddns",
        script_id: null,
        artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
        version: "1.0.0",
        digest: `sha256:${"a".repeat(64)}`,
        variables: { DDNS_ALLOWED_HOSTS: "home.example.com" },
      }],
    },
    deployerCode: "// deployer",
    geoZones: ["eu"],
    skipWebhook: true,
    transport,
  });

  const policyUpdates = pzCalls.filter(
    (c) => c.method === "POST" && /^\/pullzone\/\d+$/.test(c.path),
  );
  assert.equal(policyUpdates.length, 2);
  for (const call of policyUpdates) {
    const body = call.body as Record<string, unknown>;
    assert.equal(body.EnableTLS1, false);
    assert.equal(body.EnableTLS1_1, false);
    assert.equal(body.EnableSmartCache, false);
    assert.equal(body.OriginRetries, 0);
    assert.equal(body.EnableGeoZoneEU, true);
    assert.equal(body.EnableGeoZoneUS, false);
    assert.equal(body.EnableGeoZoneASIA, false);
    assert.equal(body.EnableGeoZoneSA, false);
    assert.equal(body.EnableGeoZoneAF, false);
  }

  const forceSslCalls = pzCalls.filter((c) => c.path.endsWith("/setForceSSL"));
  assert.deepEqual(forceSslCalls, [
    {
      method: "POST",
      path: "/pullzone/1300/setForceSSL",
      body: { Hostname: "script-1300.bunny.run", ForceSSL: true },
    },
    {
      method: "POST",
      path: "/pullzone/1301/setForceSSL",
      body: { Hostname: "script-1301.bunny.run", ForceSSL: true },
    },
  ]);
});

Deno.test("planDeploy and applyDeploy enforce exact plan_hash matching", async () => {
  const manifest = {
    schema_version: 1 as const,
    repo: "zimme/my-iac",
    scripts: [
      {
        name: "home-ddns",
        script_id: 42,
        artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
        version: "1.0.0",
        digest: `sha256:${"a".repeat(64)}`,
        variables: { DDNS_ALLOWED_HOSTS: "home.example.com" },
      },
    ],
  };

  const publishedNotes: Array<string | undefined> = [];
  const transport: BunnyTransport = {
    request<T>(method: string, path: string, body?: unknown): Promise<T> {
      if (method === "GET" && path === "/compute/script/42") {
        return Promise.resolve({
          Id: 42,
          ScriptVariables: [
            { Id: 9, Name: "OLD_VAR", DefaultValue: "bye" },
          ],
        } as T);
      }
      if (method === "POST" && path === "/compute/script/42/publish") {
        publishedNotes.push((body as { Note?: string } | undefined)?.Note);
      }
      return Promise.resolve(undefined as T);
    },
  };

  const plan = await planDeploy(manifest, transport);
  assert.equal(plan.plan_hash.startsWith("sha256:"), true);
  assert.deepEqual(plan.changes[0].delete_variables, ["OLD_VAR"]);

  await assert.rejects(
    () =>
      applyDeploy({
        manifest,
        expectedPlanHash: `sha256:${"0".repeat(64)}`,
        transport,
      }),
    /Plan hash mismatch/,
  );
  assert.equal(publishedNotes.length, 0);

  await applyDeploy({
    manifest,
    expectedPlanHash: plan.plan_hash,
    transport,
  });
  assert.deepEqual(publishedNotes, ["CLI variable deploy"]);
});

Deno.test("planDeploy sorts variables deterministically and no-op applyDeploy skips publish", async () => {
  const manifestA = {
    schema_version: 1 as const,
    repo: "zimme/my-iac",
    scripts: [
      {
        name: "home-ddns",
        script_id: 42,
        artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
        version: "1.0.0",
        digest: `sha256:${"a".repeat(64)}`,
        variables: {
          Z_VAR: "3",
          A_VAR: "1",
          M_VAR: "2",
        },
      },
    ],
  };
  const manifestB = {
    ...manifestA,
    scripts: [
      {
        ...manifestA.scripts[0],
        variables: {
          M_VAR: "2",
          Z_VAR: "3",
          A_VAR: "1",
        },
      },
    ],
  };

  const calls: string[] = [];
  const transport: BunnyTransport = {
    request<T>(method: string, path: string): Promise<T> {
      calls.push(`${method} ${path}`);
      if (method === "GET" && path === "/compute/script/42") {
        return Promise.resolve({
          Id: 42,
          ScriptVariables: [
            { Id: 1, Name: "A_VAR", DefaultValue: "1" },
            { Id: 2, Name: "M_VAR", DefaultValue: "2" },
            { Id: 3, Name: "Z_VAR", DefaultValue: "3" },
          ],
        } as T);
      }
      return Promise.resolve(undefined as T);
    },
  };

  const emptyVarsTransport: BunnyTransport = {
    request<T>(): Promise<T> {
      return Promise.resolve({ Id: 42, ScriptVariables: [] } as T);
    },
  };
  const sortedPlanA = await planDeploy(manifestA, emptyVarsTransport);
  const sortedPlanB = await planDeploy(manifestB, emptyVarsTransport);
  assert.deepEqual(
    Object.keys(sortedPlanA.changes[0].set_variables),
    ["A_VAR", "M_VAR", "Z_VAR"],
  );
  assert.equal(sortedPlanA.plan_hash, sortedPlanB.plan_hash);

  const noopPlan = await planDeploy(manifestA, transport);
  assert.deepEqual(noopPlan.changes[0].set_variables, {});
  assert.deepEqual(noopPlan.changes[0].delete_variables, []);
  calls.length = 0;

  await applyDeploy({
    manifest: manifestA,
    expectedPlanHash: noopPlan.plan_hash,
    transport,
  });
  // Only the planDeploy GET runs; no PUT/DELETE/publish occurs.
  assert.deepEqual(calls, ["GET /compute/script/42"]);
});

Deno.test("initialSetup preserves -key suffix on 60-char deployerName", async () => {
  let mintedKeyName = "";
  let nextId = 200;
  const transport: BunnyTransport = {
    request<T>(method: string, path: string, body?: unknown): Promise<T> {
      if (method === "POST" && path === "/compute/script") {
        const id = nextId++;
        return Promise.resolve({ Id: id } as T);
      }
      if (method === "POST" && path === "/apikey/scoped") {
        mintedKeyName = String((body as { Name?: string })?.Name ?? "");
        return Promise.resolve({ Id: "k1", Key: "secret-key-value" } as T);
      }
      return Promise.resolve(undefined as T);
    },
  };

  const longDeployerName = "a".repeat(60);
  await initialSetup({
    manifest: {
      schema_version: 1,
      repo: "zimme/my-iac",
      scripts: [
        {
          name: "home-ddns",
          script_id: null,
          artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
          version: "1.0.0",
          digest: `sha256:${"a".repeat(64)}`,
          variables: { DDNS_ALLOWED_HOSTS: "home.example.com" },
        },
      ],
    },
    deployerName: longDeployerName,
    deployerCode: "// code",
    skipWebhook: true,
    transport,
  });

  assert.equal(mintedKeyName.length, 60);
  assert.equal(mintedKeyName, `${"a".repeat(56)}-key`);
});

Deno.test("updateGitOps and provisionDdnsClient and CLI unknown option rejection", async () => {
  const calls: string[] = [];
  const transport: BunnyTransport = {
    request<T>(method: string, path: string): Promise<T> {
      calls.push(`${method} ${path}`);
      return Promise.resolve(undefined as T);
    },
  };

  await updateGitOps({
    deployerScriptId: 101,
    deployerCode: "// new deployer",
    transport,
  });
  assert.deepEqual(calls, [
    "POST /compute/script/101/code",
    "POST /compute/script/101/publish",
  ]);

  const dir = await Deno.makeTempDir({ prefix: "ddns-client-" });
  try {
    const secretFile = `${dir}/router.secret`;
    const delivery = await provisionDdnsClient({
      scriptId: 42,
      username: "router",
      allowedHosts: ["home.example.com"],
      transport,
      sink: { sink: "file", path: secretFile },
    });
    assert.equal(delivery.secretShown, false);
    assert.equal((await Deno.readTextFile(secretFile)).trim().length, 48);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }

  await assert.rejects(() => main(["--unknown-flag"]), /Unknown option/);
});

Deno.test("provisionDdnsClient rejects invalid username, hostname patterns, and secrets", async () => {
  const unusedTransport: BunnyTransport = {
    request() {
      throw new Error("Transport should not be called on invalid inputs.");
    },
  };
  const sink = { sink: "terminal" as const, isTerminal: true, write: () => {} };

  for (const badUsername of ["", "bad user", "user:colon", "a".repeat(129)]) {
    await assert.rejects(
      () =>
        provisionDdnsClient({
          scriptId: 42,
          username: badUsername,
          allowedHosts: ["home.example.com"],
          transport: unusedTransport,
          sink,
        }),
      /username/,
    );
  }

  for (
    const badHost of [
      "localhost",
      "*.com",
      "*foo.example.com",
      "-bad.example.com",
      "bad\nhost.example.com",
    ]
  ) {
    await assert.rejects(
      () =>
        provisionDdnsClient({
          scriptId: 42,
          username: "router",
          allowedHosts: [badHost],
          transport: unusedTransport,
          sink,
        }),
      /DNS pattern/,
    );
    await assert.rejects(
      () =>
        provisionDdnsClient({
          scriptId: 42,
          username: "router",
          allowedZones: [badHost],
          transport: unusedTransport,
          sink,
        }),
      /DNS pattern/,
    );
  }

  for (
    const badSecret of [
      "too-short-secret",
      "has space inside 12345678901234567890",
      "has,comma,inside,12345678901234567890",
      "a".repeat(257),
    ]
  ) {
    await assert.rejects(
      () =>
        provisionDdnsClient({
          scriptId: 42,
          username: "router",
          allowedHosts: ["home.example.com"],
          secret: badSecret,
          transport: unusedTransport,
          sink,
        }),
      /DDNS shared secrets/,
    );
  }

  const validExistingSecret = "existing-client-secret-1234567890123456";
  for (
    const [badExistingJson, expectedError] of [
      ["", /valid JSON array/],
      ["[null, [], 123]", /JSON object/],
      [
        JSON.stringify([{
          sharedSecrets: [validExistingSecret],
          allowedHosts: ["a.example.com"],
        }]),
        /valid username/,
      ],
      [
        JSON.stringify([{
          username: "bad user",
          sharedSecrets: [validExistingSecret],
          allowedHosts: ["a.example.com"],
        }]),
        /valid username/,
      ],
      [
        JSON.stringify([{
          username: "legacy",
          allowedHosts: ["a.example.com"],
        }]),
        /sharedSecrets/,
      ],
      [
        JSON.stringify([{
          username: "legacy",
          sharedSecrets: [],
          allowedHosts: ["a.example.com"],
        }]),
        /sharedSecrets/,
      ],
      [
        JSON.stringify([{
          username: "legacy",
          sharedSecrets: ["short"],
          allowedHosts: ["a.example.com"],
        }]),
        /DDNS shared secrets/,
      ],
      [
        JSON.stringify([
          {
            username: "router",
            sharedSecrets: [validExistingSecret],
            allowedHosts: ["a.example.com"],
          },
          {
            username: "router",
            sharedSecrets: [validExistingSecret],
            allowedHosts: ["b.example.com"],
          },
        ]),
        /duplicate username/,
      ],
      [
        JSON.stringify([{
          username: "legacy",
          sharedSecrets: [validExistingSecret],
          allowedHosts: ["a.example.com"],
          unexpectedField: true,
        }]),
        /unknown field/,
      ],
      [
        JSON.stringify([{
          username: "legacy",
          sharedSecrets: [validExistingSecret],
        }]),
        /allow at least one host or zone/,
      ],
    ] as Array<[string, RegExp]>
  ) {
    await assert.rejects(
      () =>
        provisionDdnsClient({
          scriptId: 42,
          username: "router",
          allowedHosts: ["home.example.com"],
          existingClientsJson: badExistingJson,
          transport: unusedTransport,
          sink,
        }),
      expectedError,
    );
  }
});
