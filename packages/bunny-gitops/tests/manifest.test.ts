import assert from "node:assert/strict";
import {
  isForbiddenSecretVariableName,
  validateIacManifest,
} from "../src/manifest.ts";

const VALID_DIGEST = `sha256:${"a".repeat(64)}`;

function validManifest(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: 1,
    repo: "zimme/my-bunny-iac",
    scripts: [
      {
        name: "home-ddns",
        script_id: 42,
        artifact: "ghcr.io/zimme/bunny-edge-scripts-ddns",
        version: "1.0.0",
        digest: VALID_DIGEST,
        variables: {
          DDNS_ALLOWED_HOSTS: "home.example.com",
          DDNS_ALLOW_ALL_HOSTS: "false",
        },
      },
    ],
    ...overrides,
  };
}

Deno.test("validateIacManifest accepts a valid manifest", () => {
  const parsed = validateIacManifest(validManifest());
  assert.equal(parsed.schema_version, 1);
  assert.equal(parsed.scripts[0].name, "home-ddns");
  assert.equal(parsed.scripts[0].script_id, 42);
});

Deno.test("validateIacManifest accepts full SemVer versions and rejects invalid strings", () => {
  for (const version of ["1.0.0", "1.2.3", "1.0.0-rc.40", "0.1.2-alpha.1"]) {
    const parsed = validateIacManifest(
      validManifest({
        scripts: [{ ...validManifest().scripts[0], version }],
      }),
    );
    assert.equal(parsed.scripts[0].version, version);
  }
  for (const version of ["v1.0.0", "latest", "1.2"]) {
    assert.throws(
      () =>
        validateIacManifest(
          validManifest({
            scripts: [{ ...validManifest().scripts[0], version }],
          }),
        ),
      /SemVer/,
    );
  }
});

Deno.test("validateIacManifest rejects secret variable names", () => {
  for (
    const secretName of [
      "BUNNY_API_KEY",
      "BUNNY_ACCESS_KEY",
      "DDNS_CLIENTS",
      "DDNS_SHARED_SECRET",
      "GITHUB_WEBHOOK_SECRET",
      "GITHUB_READ_TOKEN",
      "CUSTOM_API_KEY",
      "MY_PASSWORD",
      "UPSTREAM_TOKEN",
      "PRIVATE_KEY",
      "SSH_PRIVATE_KEY",
      "PASSPHRASE",
      "KEY_PASSPHRASE",
      "CREDENTIAL",
      "AWS_CREDENTIAL",
      "CREDENTIALS",
      "SERVICE_CREDENTIALS",
      "MY_SECRETS",
      "MY_TOKENS",
      "MY_PASSWORDS",
      "MY_API_KEYS",
      "MY_ACCESS_KEYS",
      "MY_PRIVATE_KEYS",
      "MY_PASSPHRASES",
    ]
  ) {
    assert.equal(isForbiddenSecretVariableName(secretName), true);
    assert.throws(
      () =>
        validateIacManifest(
          validManifest({
            scripts: [
              {
                ...validManifest().scripts[0],
                variables: { [secretName]: "should-never-be-in-git" },
              },
            ],
          }),
        ),
      /not allowed in bunny-edge-scripts\.json/,
    );
  }
  assert.equal(isForbiddenSecretVariableName("PUBLIC_KEY"), false);
  assert.equal(isForbiddenSecretVariableName("DDNS_ALLOWED_HOSTS"), false);
});

Deno.test("validateIacManifest validates tag_prefix, hostname, dns_zone_id, and manage_dns", () => {
  const valid = validateIacManifest(
    validManifest({
      tag_prefix: "edge/v1.",
      scripts: [
        {
          ...validManifest().scripts[0],
          hostname: "ddns.home.example.com",
          dns_zone_id: 12345,
          manage_dns: true,
        },
      ],
    }),
  );
  assert.equal(valid.tag_prefix, "edge/v1.");
  assert.equal(valid.scripts[0].hostname, "ddns.home.example.com");
  assert.equal(valid.scripts[0].dns_zone_id, 12345);
  assert.equal(valid.scripts[0].manage_dns, true);

  for (const tagPrefix of ["bad prefix", "tag:1", "a".repeat(33), 42]) {
    assert.throws(
      () => validateIacManifest(validManifest({ tag_prefix: tagPrefix })),
      /tag_prefix/,
    );
  }

  for (
    const hostname of [
      "",
      "localhost",
      "-bad.example.com",
      "bad-.example.com",
      "bad host.example.com",
      `${"a".repeat(250)}.com`,
      123,
    ]
  ) {
    assert.throws(
      () =>
        validateIacManifest(
          validManifest({
            scripts: [{ ...validManifest().scripts[0], hostname }],
          }),
        ),
      /hostname/,
    );
  }

  for (const dnsZoneId of [0, -5, 1.5, "12345", null]) {
    assert.throws(
      () =>
        validateIacManifest(
          validManifest({
            scripts: [{
              ...validManifest().scripts[0],
              dns_zone_id: dnsZoneId,
            }],
          }),
        ),
      /dns_zone_id/,
    );
  }

  for (const manageDns of ["true", 1, null]) {
    assert.throws(
      () =>
        validateIacManifest(
          validManifest({
            scripts: [{ ...validManifest().scripts[0], manage_dns: manageDns }],
          }),
        ),
      /manage_dns/,
    );
  }
});

Deno.test("validateIacManifest rejects unknown fields, bad digests, non-ghcr artifacts, and duplicates", () => {
  assert.throws(
    () => validateIacManifest({ ...validManifest(), extra: true }),
    /Unknown manifest field/,
  );
  assert.throws(
    () =>
      validateIacManifest(
        validManifest({
          scripts: [{ ...validManifest().scripts[0], digest: "sha256:short" }],
        }),
      ),
    /digest/,
  );
  assert.throws(
    () =>
      validateIacManifest(
        validManifest({
          scripts: [
            {
              ...validManifest().scripts[0],
              artifact: "docker.io/zimme/bunny-ddns",
            },
          ],
        }),
      ),
    /artifact/,
  );
  assert.throws(
    () =>
      validateIacManifest(
        validManifest({
          scripts: [
            validManifest().scripts[0],
            { ...validManifest().scripts[0], name: "other-name" },
          ],
        }),
      ),
    /Duplicate script_id/,
  );
});
