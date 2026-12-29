import {
  parseRefUpdates,
  type PrePushRunner,
  verifyPushedCommitMessages,
  verifyPushedReleaseTags,
} from "./pre_push.ts";
import {
  cliVersionSource,
  exampleManifestPath,
  versionManifestPaths,
} from "./release_version.ts";

const ZERO_OID = "0".repeat(40);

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

function makeManifestShowMap(version: string): Map<string, string> {
  const files = new Map<string, string>(
    versionManifestPaths.map((path) => [
      path,
      JSON.stringify({ version }),
    ]),
  );
  files.set(
    cliVersionSource,
    `export const RELEASE_VERSION = "${version}";`,
  );
  files.set(
    exampleManifestPath,
    JSON.stringify({
      scripts: [{ version }],
    }),
  );
  return files;
}

Deno.test("verifyPushedCommitMessages validates branch updates and skips deletions", async () => {
  const denoCalls: string[][] = [];
  const gitCalls: string[][] = [];
  const runner: PrePushRunner = {
    gitOutput(args) {
      gitCalls.push(args);
      if (args[0] === "merge-base") {
        return Promise.resolve("base-oid-123");
      }
      return Promise.reject(
        new Error(`Unexpected git command: ${args.join(" ")}`),
      );
    },
    runDeno(args) {
      denoCalls.push(args);
      return Promise.resolve();
    },
  };

  const updates = parseRefUpdates([
    `refs/heads/feat new-oid refs/heads/feat ${ZERO_OID}`,
    `refs/heads/main local-oid refs/heads/main remote-oid`,
    `refs/heads/old ${ZERO_OID} refs/heads/old old-oid`,
    `refs/tags/1.0.0 tag-oid refs/tags/1.0.0 ${ZERO_OID}`,
  ].join("\n"));

  await verifyPushedCommitMessages(updates, "origin", runner);

  if (
    gitCalls.length !== 1 ||
    gitCalls[0].join(" ") !== "merge-base new-oid refs/remotes/origin/main"
  ) {
    throw new Error(`Unexpected git calls: ${JSON.stringify(gitCalls)}`);
  }
  if (denoCalls.length !== 2) {
    throw new Error(`Expected 2 commitlint calls, got ${denoCalls.length}`);
  }
  if (
    !denoCalls[0].includes("--node-modules-dir=auto") ||
    !denoCalls[1].includes("--node-modules-dir=auto")
  ) {
    throw new Error(
      `Expected --node-modules-dir=auto in commitlint calls: ${
        JSON.stringify(denoCalls)
      }`,
    );
  }
  if (
    !denoCalls[0].includes("base-oid-123") ||
    !denoCalls[1].includes("remote-oid")
  ) {
    throw new Error(
      `Unexpected commitlint ranges: ${JSON.stringify(denoCalls)}`,
    );
  }
});

Deno.test("verifyPushedReleaseTags supports combined main and release-tag push", async () => {
  const files = makeManifestShowMap("1.0.0");
  const isAncestorCalls: string[][] = [];
  const verifiedTags: string[][] = [];
  const revParseCalls: string[][] = [];

  const runner: PrePushRunner = {
    gitOutput(args) {
      if (args[0] === "rev-parse") {
        revParseCalls.push(args);
        if (args[1] === "refs/tags/1.0.0^{commit}") {
          return Promise.resolve("commit-main-new");
        }
      }
      if (args[0] === "cat-file" && args[1] === "-t") {
        return Promise.resolve("tag");
      }
      if (args[0] === "tag") {
        return Promise.resolve("1.0.0");
      }
      if (args[0] === "log") {
        return Promise.resolve("feat!: initial public release\0");
      }
      if (args[0] === "show") {
        const path = args[1].split(":").slice(1).join(":");
        const content = files.get(path);
        if (content !== undefined) {
          return Promise.resolve(content);
        }
      }
      return Promise.reject(
        new Error(`Unexpected gitOutput: ${args.join(" ")}`),
      );
    },
    gitSucceeds(args) {
      isAncestorCalls.push(args);
      return Promise.resolve(
        args.join(" ") ===
          "merge-base --is-ancestor commit-main-new commit-main-new",
      );
    },
    runGit(args) {
      verifiedTags.push(args);
      return Promise.resolve();
    },
  };

  const updates = parseRefUpdates([
    "refs/heads/main commit-main-new refs/heads/main commit-main-old",
    `refs/tags/1.0.0 tag-oid-100 refs/tags/1.0.0 ${ZERO_OID}`,
  ].join("\n"));

  await verifyPushedReleaseTags(updates, "origin", runner);

  if (revParseCalls.some((args) => args.includes("refs/remotes/origin/main"))) {
    throw new Error("Should use pushed main OID instead of stale remote main.");
  }
  if (isAncestorCalls.length !== 1 || verifiedTags.length !== 1) {
    throw new Error("Expected tag verification and ancestry check to run.");
  }
});

Deno.test("verifyPushedReleaseTags rejects tags pointing off main", async () => {
  const runner: PrePushRunner = {
    gitOutput(args) {
      if (args[0] === "rev-parse" && args[1] === "--verify") {
        return Promise.resolve("remote-main-oid");
      }
      if (args[0] === "cat-file") {
        return Promise.resolve("tag");
      }
      if (args[0] === "rev-parse") {
        return Promise.resolve("off-main-commit");
      }
      return Promise.reject(
        new Error(`Unexpected gitOutput: ${args.join(" ")}`),
      );
    },
    gitSucceeds() {
      return Promise.resolve(false);
    },
    runGit() {
      return Promise.resolve();
    },
  };

  const updates = parseRefUpdates(
    `refs/tags/1.0.0 tag-oid refs/tags/1.0.0 ${ZERO_OID}\n`,
  );

  await assertThrowsAsync(
    () => verifyPushedReleaseTags(updates, "origin", runner),
    "must point to a commit already on the pushed main branch",
  );
});

Deno.test("verifyPushedReleaseTags rejects lightweight or unsigned release tags", async () => {
  const lightweightRunner: PrePushRunner = {
    gitOutput(args) {
      if (args[0] === "rev-parse" && args[1] === "--verify") {
        return Promise.resolve("remote-main-oid");
      }
      if (args[0] === "cat-file") {
        return Promise.resolve("commit");
      }
      return Promise.reject(
        new Error(`Unexpected gitOutput: ${args.join(" ")}`),
      );
    },
  };

  const updates = parseRefUpdates(
    `refs/tags/1.0.0 commit-oid refs/tags/1.0.0 ${ZERO_OID}\n`,
  );

  await assertThrowsAsync(
    () => verifyPushedReleaseTags(updates, "origin", lightweightRunner),
    "must be signed and annotated",
  );

  const unsignedRunner: PrePushRunner = {
    gitOutput(args) {
      if (args[0] === "rev-parse" && args[1] === "--verify") {
        return Promise.resolve("remote-main-oid");
      }
      if (args[0] === "cat-file") {
        return Promise.resolve("tag");
      }
      return Promise.reject(
        new Error(`Unexpected gitOutput: ${args.join(" ")}`),
      );
    },
    runGit() {
      return Promise.reject(
        new Error("git verify-tag refs/tags/1.0.0 failed."),
      );
    },
  };

  await assertThrowsAsync(
    () => verifyPushedReleaseTags(updates, "origin", unsignedRunner),
    "verify-tag",
  );
});

Deno.test("verifyPushedReleaseTags ignores non-release tags and tag deletions", async () => {
  let invoked = false;
  const runner: PrePushRunner = {
    gitOutput() {
      invoked = true;
      return Promise.resolve("");
    },
  };

  const updates = parseRefUpdates([
    `refs/tags/notes tag-oid refs/tags/notes ${ZERO_OID}`,
    `refs/tags/1.0.0 ${ZERO_OID} refs/tags/1.0.0 old-tag-oid`,
  ].join("\n"));

  await verifyPushedReleaseTags(updates, "origin", runner);
  if (invoked) {
    throw new Error("Expected non-release and deleted tags to be skipped.");
  }
});
