import assert from "node:assert/strict";
import {
  buildFineGrainedPatUrl,
  captureGitHubTokenViaLoopback,
  isValidGitHubToken,
} from "../src/github_token.ts";

Deno.test("buildFineGrainedPatUrl builds scoped read-only GitHub PAT URL", () => {
  const url = new URL(buildFineGrainedPatUrl("zimme/my-iac"));
  assert.equal(url.origin, "https://github.com");
  assert.equal(url.pathname, "/settings/personal-access-tokens/new");
  assert.equal(url.searchParams.get("target_name"), "zimme");
  assert.equal(url.searchParams.get("contents"), "read");
  assert.equal(url.searchParams.get("expires_in"), "365");
  assert.throws(() => buildFineGrainedPatUrl("bad repo"));
});

Deno.test("isValidGitHubToken accepts fine-grained and classic prefixes only", () => {
  const validPat = ["github_pat", "11ABCDEF1234567890abcd"].join("_");
  assert.equal(isValidGitHubToken(validPat), true);
  assert.equal(isValidGitHubToken(`  ${validPat}\n`), true);
  assert.equal(isValidGitHubToken("short"), false);
  assert.equal(isValidGitHubToken("has space in token 1234567890"), false);
  assert.equal(isValidGitHubToken("other_prefix_12345678901234567"), false);
});

Deno.test("captureGitHubTokenViaLoopback enforces origin, CSRF state, token format, and captures safely", async () => {
  const stderrChunks: string[] = [];
  const validToken = ["github_pat", "loopback_test_1234567890ab"].join("_");

  let origin = "";
  const tokenPromise = captureGitHubTokenViaLoopback({
    repo: "zimme/my-iac",
    openBrowser: false,
    timeoutMs: 5_000,
    writeStderr: (text) => stderrChunks.push(text),
    onReady: (url) => {
      origin = url;
    },
  });

  while (!origin) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  const formRes = await fetch(`${origin}/`);
  assert.equal(formRes.status, 200);
  assert.equal(formRes.headers.get("cache-control"), "no-store");
  assert.equal(formRes.headers.get("x-frame-options"), "DENY");
  const html = await formRes.text();
  assert.equal(html.includes("Only select repositories"), true);
  assert.equal(html.includes("zimme/my-iac"), true);
  const stateMatch = html.match(/name="state" value="([0-9a-f]{64})"/);
  assert.ok(stateMatch, "expected hidden CSRF state field");
  const state = stateMatch[1];

  // Wrong Origin rejected
  const badOrigin = await fetch(`${origin}/submit`, {
    method: "POST",
    headers: {
      Origin: "https://evil.example",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ state, token: validToken }),
  });
  assert.equal(badOrigin.status, 400);
  await badOrigin.body?.cancel();

  // Bad CSRF state rejected
  const badState = await fetch(`${origin}/submit`, {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ state: "0".repeat(64), token: validToken }),
  });
  assert.equal(badState.status, 400);
  await badState.body?.cancel();

  // Invalid token rejected
  const badToken = await fetch(`${origin}/submit`, {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ state, token: "not-a-valid-token" }),
  });
  assert.equal(badToken.status, 400);
  await badToken.body?.cancel();

  // Valid submission accepted
  const okRes = await fetch(`${origin}/submit`, {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ state, token: validToken }),
  });
  assert.equal(okRes.status, 200);
  await okRes.body?.cancel();

  const captured = await tokenPromise;
  assert.equal(captured, validToken);
  const stderrText = stderrChunks.join("");
  assert.equal(stderrText.includes(validToken), false);
  assert.equal(stderrText.includes("Only select repositories"), true);
  assert.equal(stderrText.includes("zimme/my-iac"), true);
});
