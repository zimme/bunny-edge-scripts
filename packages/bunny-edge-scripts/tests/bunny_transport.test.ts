import assert from "node:assert/strict";
import {
  BunnyCliTransport,
  BunnyHttpTransport,
  validateProfile,
} from "../src/bunny_transport.ts";

Deno.test("validateProfile rejects unsafe profile names", () => {
  assert.equal(validateProfile("zimme"), "zimme");
  assert.equal(validateProfile("work-prod_1.0"), "work-prod_1.0");
  assert.throws(() => validateProfile(""));
  assert.throws(() => validateProfile("-p"));
  assert.throws(() => validateProfile("bad profile"));
  assert.throws(() => validateProfile("a/b"));
});

Deno.test("BunnyCliTransport invokes bunny api with profile and redacts error tokens", async () => {
  const secret = ["bnyscpd", "secret1234567890abcd"].join("_");
  let seenArgs: string[] = [];
  const transport = new BunnyCliTransport("zimme", (_cmd, args) => {
    seenArgs = args;
    return Promise.resolve({
      success: true,
      code: 0,
      stdout: JSON.stringify({ Id: 42 }),
      stderr: "",
    });
  });

  const result = await transport.request<{ Id: number }>(
    "POST",
    "/compute/script",
    { Name: "home-ddns" },
  );
  assert.equal(result.Id, 42);
  assert.deepEqual(seenArgs, [
    "api",
    "POST",
    "/compute/script",
    "-p",
    "zimme",
    "-o",
    "json",
    "--body",
    JSON.stringify({ Name: "home-ddns" }),
  ]);

  const failing = new BunnyCliTransport("zimme", () =>
    Promise.resolve({
      success: false,
      code: 1,
      stdout: "",
      stderr: `unauthorized ${secret}`,
    }));
  await assert.rejects(
    () => failing.request("GET", "/dnszone"),
    (error: Error) => {
      assert.equal(error.message.includes(secret), false);
      assert.equal(error.message.includes("[REDACTED]"), true);
      return true;
    },
  );
});

Deno.test("BunnyHttpTransport enforces redirect error and HTTPS", async () => {
  assert.throws(
    () => new BunnyHttpTransport("key", { apiBaseUrl: "http://api.bunny.net" }),
  );
  const transport = new BunnyHttpTransport("key-12345", {
    fetcher: (_input, init) => {
      assert.equal(init?.redirect, "error");
      return Promise.resolve(Response.json({ ok: true }));
    },
  });
  assert.deepEqual(await transport.request("GET", "/dnszone"), { ok: true });
});
