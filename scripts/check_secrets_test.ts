import { scanSecrets, SECRET_RULES } from "./check_secrets.ts";

function assertEquals<T>(actual: T, expected: T): void {
  const actualJson = JSON.stringify(actual);
  const expectedJson = JSON.stringify(expected);
  if (actualJson !== expectedJson) {
    throw new Error(`Expected ${expectedJson}, got ${actualJson}`);
  }
}

Deno.test("repository workspace passes secret scan cleanly", async () => {
  const findings = await scanSecrets(".");
  assertEquals(findings, []);
});

Deno.test("detects every planted secret pattern without false positives on npm_config_cache", async () => {
  const tempDir = await Deno.makeTempDir({ prefix: "bunny-secrets-test-" });
  try {
    const cases: Array<{ file: string; content: string; rule: string }> = [
      {
        file: "key.pem",
        content: [
          "-----BEGIN PRIVATE ",
          "KEY-----",
          "\nfake\n",
          "-----END PRIVATE ",
          "KEY-----\n",
        ].join(""),
        rule: "private-key",
      },
      {
        file: "scoped.env",
        content: `${["bnyscpd", "a".repeat(24)].join("_")}\n`,
        rule: "bunny-scoped-key",
      },
      {
        file: "bunny.env",
        content: `${["BUNNY_API", "KEY"].join("_")}=${"k".repeat(24)}\n`,
        rule: "bunny-api-key",
      },
      {
        file: "shared.env",
        content: `${["DDNS_SHARED", "SECRET"].join("_")}=${"s".repeat(24)}\n`,
        rule: "ddns-shared-secret",
      },
      {
        file: "clients.env",
        content: `${["DDNS", "CLIENTS"].join("_")}=[{"username":"home"}]\n`,
        rule: "ddns-clients-json",
      },
      {
        file: "gh.txt",
        content: `${["ghp", "x".repeat(24)].join("_")}\n`,
        rule: "github-token",
      },
      {
        file: "gl.txt",
        content: `${["glpat", "y".repeat(24)].join("-")}\n`,
        rule: "gitlab-token",
      },
      {
        file: "aws-id.txt",
        content: `${["AKIA", "0123456789ABCDEF"].join("")}\n`,
        rule: "aws-access-key-id",
      },
      {
        file: "npm.txt",
        content: `${["npm", "z".repeat(36)].join("_")}\n`,
        rule: "npm-token",
      },
      {
        file: "aws-secret.env",
        content: `${["AWS_SECRET_ACCESS", "KEY"].join("_")}=${
          "w".repeat(24)
        }\n`,
        rule: "aws-secret-access-key",
      },
      {
        file: "webhook.env",
        content: `${["GITHUB_WEBHOOK", "SECRET"].join("_")}=${
          "v".repeat(24)
        }\n`,
        rule: "github-webhook-secret",
      },
      {
        file: "read-token.env",
        content: `${["GITHUB_READ", "TOKEN"].join("_")}=${"t".repeat(24)}\n`,
        rule: "github-read-token",
      },
    ];

    assertEquals(cases.length, SECRET_RULES.length);

    for (const testCase of cases) {
      await Deno.writeTextFile(
        `${tempDir}/${testCase.file}`,
        testCase.content,
      );
    }

    // Benign files and excluded directories must not trigger findings.
    await Deno.writeTextFile(
      `${tempDir}/benign.ts`,
      [
        'const env = { npm_config_cache: ".npm-cache", BUNNY_API_KEY: "",',
        '  GITHUB_WEBHOOK_SECRET: "", GITHUB_READ_TOKEN: "" };',
        "",
      ].join("\n"),
    );
    await Deno.mkdir(`${tempDir}/dist`, { recursive: true });
    await Deno.writeTextFile(
      `${tempDir}/dist/ignored.txt`,
      `${["ghp", "d".repeat(24)].join("_")}\n`,
    );
    await Deno.mkdir(`${tempDir}/examples/sample/generated`, {
      recursive: true,
    });
    await Deno.writeTextFile(
      `${tempDir}/examples/sample/generated/ignored.txt`,
      `${["bnyscpd", "g".repeat(24)].join("_")}\n`,
    );

    const findings = await scanSecrets(tempDir);
    const foundRules = findings.map((finding) => finding.rule).sort();
    const expectedRules = cases.map((testCase) => testCase.rule).sort();
    assertEquals(foundRules, expectedRules);
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});
