import { findPreviousReleaseTag } from "./create_github_release.ts";

function assertEqual<T>(actual: T, expected: T): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

Deno.test("findPreviousReleaseTag prefers stable 1.0.0 over 1.0.0-rc.1", () => {
  assertEqual(
    findPreviousReleaseTag(["1.0.0-rc.1", "1.0.0"], "1.1.0"),
    "1.0.0",
  );
});

Deno.test("findPreviousReleaseTag orders prereleases semantically and excludes currentTag", () => {
  assertEqual(
    findPreviousReleaseTag(
      ["1.0.0", "2.0.0-rc.1", "2.0.0-rc.2", "2.0.0"],
      "2.0.0",
    ),
    "2.0.0-rc.2",
  );
  assertEqual(
    findPreviousReleaseTag(
      ["1.0.0", "2.0.0-rc.1", "2.0.0-rc.2"],
      "2.0.0-rc.2",
    ),
    "2.0.0-rc.1",
  );
});

Deno.test("findPreviousReleaseTag ignores invalid or non-ComVer tags", () => {
  assertEqual(
    findPreviousReleaseTag(["v1.0.0", "1.0.1", "latest", "1.0.0"], "1.0.0"),
    undefined,
  );
  assertEqual(
    findPreviousReleaseTag(["v2.0.0", "1.0.0", "1.0.1"], "1.1.0"),
    "1.0.0",
  );
});
