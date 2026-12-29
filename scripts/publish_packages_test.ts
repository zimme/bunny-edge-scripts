import { publishPackages, versionExists } from "./publish_packages.ts";
import type { VerifiedNpmPackage } from "./verify_npm_packages.ts";

function assertThrowsAsync(
  callback: () => Promise<unknown>,
  expectedSubstring: string,
): Promise<void> {
  return callback().then(
    () => {
      throw new Error("Expected promise to reject.");
    },
    (error) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes(expectedSubstring)) {
        throw new Error(
          `Expected error containing ${
            JSON.stringify(expectedSubstring)
          }, got ${JSON.stringify(message)}`,
        );
      }
    },
  );
}

Deno.test("publishPackages skips already published versions and avoids npm packaging on retry", async () => {
  const runs: Array<{ command: string; args: string[] }> = [];
  let withPackagesCalled = false;
  let mkdirCalled = false;
  const logs: string[] = [];

  await publishPackages("1.0.0", ".release/artifacts", {
    versionExists: () => Promise.resolve(true),
    run(command, args) {
      runs.push({ command, args });
      return Promise.resolve();
    },
    withPackages() {
      withPackagesCalled = true;
      return Promise.resolve();
    },
    mkdir() {
      mkdirCalled = true;
      return Promise.resolve();
    },
    log(message) {
      logs.push(message);
    },
  });

  if (runs.length !== 0 || withPackagesCalled || mkdirCalled) {
    throw new Error(
      "Expected all publish and staging work to be skipped on retry.",
    );
  }
  if (logs.length !== 4) {
    throw new Error(`Expected 4 skip log entries, got ${logs.length}`);
  }
});

Deno.test("publishPackages publishes missing versions and stages verified tarballs", async () => {
  const runs: Array<{ command: string; args: string[] }> = [];
  const copied: Array<{ from: string; to: string }> = [];
  let createdDir: string | undefined;

  const artifacts: VerifiedNpmPackage[] = [
    {
      name: "@zimme/bunny-ddns",
      path: "/tmp/pack/zimme-bunny-ddns-1.0.0.tgz",
      version: "1.0.0",
    },
    {
      name: "@zimme/create-bunny-ddns",
      path: "/tmp/pack/zimme-create-bunny-ddns-1.0.0.tgz",
      version: "1.0.0",
    },
  ];

  await publishPackages("1.0.0", ".release/artifacts/", {
    versionExists(url) {
      return Promise.resolve(
        url.includes("create-bunny-ddns") && url.includes("jsr.io"),
      );
    },
    run(command, args) {
      runs.push({ command, args });
      return Promise.resolve();
    },
    async withPackages(op) {
      await op(artifacts);
    },
    mkdir(path) {
      createdDir = path;
      return Promise.resolve();
    },
    copyFile(from, to) {
      copied.push({ from, to });
      return Promise.resolve();
    },
    log() {},
  });

  if (createdDir !== ".release/artifacts/") {
    throw new Error(`Unexpected artifacts dir: ${createdDir}`);
  }
  if (runs.length !== 3) {
    throw new Error(`Expected 1 jsr + 2 npm publish calls, got ${runs.length}`);
  }
  if (
    copied.length !== 2 ||
    copied[0].to !==
      ".release/artifacts/zimme-bunny-ddns-1.0.0.tgz" ||
    copied[1].to !== ".release/artifacts/zimme-create-bunny-ddns-1.0.0.tgz"
  ) {
    throw new Error(`Unexpected staged artifacts: ${JSON.stringify(copied)}`);
  }
});

Deno.test("publishPackages rejects mismatched artifact versions", async () => {
  await assertThrowsAsync(
    () =>
      publishPackages("1.0.0", undefined, {
        versionExists: () => Promise.resolve(false),
        run: () => Promise.resolve(),
        async withPackages(op) {
          await op([{
            name: "@zimme/bunny-ddns",
            path: "/tmp/pack/bad.tgz",
            version: "1.1.0",
          }]);
        },
        log() {},
      }),
    "artifact version 1.1.0 does not match release 1.0.0",
  );
});

Deno.test("versionExists rejects non-404 HTTP error statuses", async () => {
  const missing = await versionExists(
    "https://registry.npmjs.org/example/1.0.0",
    () => Promise.resolve(new Response(null, { status: 404 })),
  );
  if (missing !== false) {
    throw new Error("Expected 404 to return false.");
  }

  const present = await versionExists(
    "https://registry.npmjs.org/example/1.0.0",
    () => Promise.resolve(new Response("{}", { status: 200 })),
  );
  if (present !== true) {
    throw new Error("Expected 200 to return true.");
  }

  await assertThrowsAsync(
    () =>
      versionExists(
        "https://registry.npmjs.org/example/1.0.0",
        () => Promise.resolve(new Response("bad gateway", { status: 502 })),
      ),
    "HTTP 502",
  );
});
