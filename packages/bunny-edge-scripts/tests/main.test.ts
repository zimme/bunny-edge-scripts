import assert from "node:assert/strict";
import type { BunnyTransport } from "../src/bunny_transport.ts";
import { helpText, main } from "../src/main.ts";

Deno.test("main --provision-ddns-client --existing-clients-file preserves prior clients", async () => {
  const dir = await Deno.makeTempDir({ prefix: "main-existing-clients-" });
  try {
    const existingFile = `${dir}/existing-clients.json`;
    const secretFile = `${dir}/new-client.secret`;
    const priorClient = {
      username: "legacy-router",
      sharedSecrets: ["prior-secret-value-12345678901234567890"],
      allowedHosts: ["legacy.example.com"],
    };
    await Deno.writeTextFile(
      existingFile,
      JSON.stringify([priorClient, {
        username: "new-router",
        sharedSecrets: ["old-secret-that-should-be-replaced-123456"],
        allowedHosts: ["old.example.com"],
      }]),
    );

    let capturedBody: Record<string, unknown> | undefined;
    const mockTransport: BunnyTransport = {
      request<T>(method: string, path: string, body?: unknown): Promise<T> {
        assert.equal(method, "PUT");
        assert.equal(path, "/compute/script/42/secrets");
        capturedBody = body as Record<string, unknown>;
        return Promise.resolve(undefined as T);
      },
    };

    await main(
      [
        "--provision-ddns-client",
        "--script-id",
        "42",
        "--username",
        "new-router",
        "--allowed-hosts",
        "new.example.com",
        "--sink",
        "file",
        "--secret-file",
        secretFile,
        "--existing-clients-file",
        existingFile,
      ],
      { openTransport: () => mockTransport },
    );

    assert.equal(capturedBody?.Name, "DDNS_CLIENTS");
    const clients = JSON.parse(String(capturedBody?.Secret)) as Array<
      Record<string, unknown>
    >;
    assert.equal(clients.length, 2);
    assert.deepEqual(clients[0], priorClient);
    assert.equal(clients[1].username, "new-router");
    assert.deepEqual(clients[1].allowedHosts, ["new.example.com"]);
    const writtenSecret = (await Deno.readTextFile(secretFile)).trim();
    assert.deepEqual(clients[1].sharedSecrets, [writtenSecret]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("main --provision-ddns-client --existing-clients-file rejects symlinks and invalid JSON", async () => {
  const dir = await Deno.makeTempDir({ prefix: "main-clients-symlink-" });
  try {
    const realFile = `${dir}/real.json`;
    await Deno.writeTextFile(realFile, "[]");

    const leafLink = `${dir}/leaf-link.json`;
    await Deno.symlink(realFile, leafLink);

    const realSubdir = `${dir}/real-sub`;
    await Deno.mkdir(realSubdir);
    await Deno.writeTextFile(`${realSubdir}/clients.json`, "[]");
    const dirLink = `${dir}/dir-link`;
    await Deno.symlink(realSubdir, dirLink);

    const badJsonFile = `${dir}/bad.json`;
    await Deno.writeTextFile(badJsonFile, "{not-json");

    const objectJsonFile = `${dir}/object.json`;
    await Deno.writeTextFile(objectJsonFile, '{"username":"a"}');

    const nonObjectArrayFile = `${dir}/non-object-elements.json`;
    await Deno.writeTextFile(nonObjectArrayFile, "[null, [], 123]");

    const duplicateUsernameFile = `${dir}/duplicate-username.json`;
    await Deno.writeTextFile(
      duplicateUsernameFile,
      JSON.stringify([
        {
          username: "dup",
          sharedSecrets: ["prior-secret-value-12345678901234567890"],
          allowedHosts: ["a.example.com"],
        },
        {
          username: "dup",
          sharedSecrets: ["other-secret-value-12345678901234567890"],
          allowedHosts: ["b.example.com"],
        },
      ]),
    );

    const unusedTransport: BunnyTransport = {
      request() {
        throw new Error("Transport should not be called on invalid input.");
      },
    };

    const secretFile = `${dir}/unused.secret`;
    for (
      const [badPath, expectedError] of [
        [leafLink, /symlink/],
        [`${dirLink}/clients.json`, /symlink/],
        [badJsonFile, /valid JSON array/],
        [objectJsonFile, /valid JSON array/],
        [nonObjectArrayFile, /JSON object/],
        [duplicateUsernameFile, /duplicate username/],
      ] as Array<[string, RegExp]>
    ) {
      await assert.rejects(
        () =>
          main(
            [
              "--provision-ddns-client",
              "--script-id",
              "42",
              "--username",
              "router",
              "--allowed-hosts",
              "home.example.com",
              "--sink",
              "file",
              "--secret-file",
              secretFile,
              "--existing-clients-file",
              badPath,
            ],
            { openTransport: () => unusedTransport },
          ),
        expectedError,
      );
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("helpText CLI flags match packages/bunny-edge-scripts/README.md", async () => {
  const readme = await Deno.readTextFile(
    new URL("../README.md", import.meta.url),
  );
  const helpFlags = new Set(helpText().match(/--[a-z][a-z0-9-]*/g) ?? []);
  assert.equal(helpFlags.size > 0, true);
  for (const flag of helpFlags) {
    assert.equal(
      readme.includes(flag),
      true,
      `Expected packages/bunny-edge-scripts/README.md to document CLI flag ${flag}`,
    );
  }
});
