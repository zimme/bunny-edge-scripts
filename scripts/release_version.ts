export const packageDirectories = [
  "packages/bunny-ddns",
  "packages/bunny-gitops",
  "packages/bunny-edge-scripts",
] as const;

export const versionManifestPaths = [
  ...packageDirectories.map((directory) => `${directory}/deno.json`),
] as const;

export const cliVersionSource = "packages/bunny-edge-scripts/src/version.ts";
export const exampleManifestPath = "examples/iac-repo/bunny-edge-scripts.json";

const COMPATIBLE_VERSION_PATTERN =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0(?:-(?:(?:0|[1-9]\d*)|(?:\d*[a-z-][0-9a-z-]*))(?:\.(?:(?:0|[1-9]\d*)|(?:\d*[a-z-][0-9a-z-]*)))*)?$/i;

interface ParsedReleaseVersion {
  major: bigint;
  minor: bigint;
  prerelease?: string;
}

export function assertReleaseVersion(value: string): void {
  if (!COMPATIBLE_VERSION_PATTERN.test(value)) {
    throw new Error(
      `Release version must be ComVer X.Y.0 without a leading "v" or build metadata: ${value}`,
    );
  }
}

export function findLatestReleaseVersion(
  versions: Iterable<string>,
  exclude?: string,
): string | undefined {
  let latest: string | undefined;
  for (const version of versions) {
    if (version === exclude) continue;
    try {
      assertReleaseVersion(version);
    } catch {
      continue;
    }
    if (!latest || compareReleaseVersions(latest, version) < 0) {
      latest = version;
    }
  }
  return latest;
}

export function hasBreakingChange(commitMessages: Iterable<string>): boolean {
  for (const message of commitMessages) {
    if (
      /^[a-z][a-z0-9-]*(?:\([^\r\n)]+\))?!:/m.test(message) ||
      /^BREAKING(?: |-)CHANGE:\s*\S/im.test(message)
    ) {
      return true;
    }
  }
  return false;
}

export function assertComVerBump(
  previous: string | undefined,
  next: string,
  commitMessages: Iterable<string>,
): void {
  assertReleaseVersion(next);
  const nextVersion = parseReleaseVersion(next);
  if (nextVersion.major === 0n && nextVersion.minor === 0n) {
    throw new Error("0.0.0 is an unreleased source version, not a release.");
  }

  if (previous === undefined) {
    assertReleaseCore(nextVersion, 1n, 0n, "The first release");
    return;
  }

  assertReleaseVersion(previous);
  if (compareReleaseVersions(previous, next) >= 0) {
    throw new Error(`Release ${next} must be newer than ${previous}.`);
  }

  const previousVersion = parseReleaseVersion(previous);
  if (
    previousVersion.prerelease !== undefined &&
    previousVersion.major === nextVersion.major &&
    previousVersion.minor === nextVersion.minor
  ) {
    return;
  }

  const breaking = hasBreakingChange(commitMessages);
  const expectedMajor = breaking
    ? previousVersion.major + 1n
    : previousVersion.major;
  const expectedMinor = breaking ? 0n : previousVersion.minor + 1n;
  assertReleaseCore(
    nextVersion,
    expectedMajor,
    expectedMinor,
    breaking ? "A breaking release" : "A backwards-compatible release",
  );
}

export async function assertComVerHistory(
  next: string,
  ref: string,
  gitOutput: (args: string[]) => Promise<string>,
): Promise<void> {
  const tags = (await gitOutput(["tag", "--merged", ref, "--list"]))
    .split("\n")
    .filter(Boolean);
  const previous = findLatestReleaseVersion(tags, next);
  const range = previous ? `${previous}..${ref}` : ref;
  const messages = (await gitOutput(["log", "--format=%B%x00", range]))
    .split("\0")
    .map((message) => message.trim())
    .filter(Boolean);
  assertComVerBump(previous, next, messages);
}

export function compareReleaseVersions(left: string, right: string): number {
  assertReleaseVersion(left);
  assertReleaseVersion(right);
  const [leftCore, leftPre] = left.split("-", 2);
  const [rightCore, rightPre] = right.split("-", 2);
  const leftParts = leftCore.split(".").map(BigInt);
  const rightParts = rightCore.split(".").map(BigInt);
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) {
      return leftParts[index] < rightParts[index] ? -1 : 1;
    }
  }
  if (leftPre === undefined || rightPre === undefined) {
    return leftPre === rightPre ? 0 : leftPre === undefined ? 1 : -1;
  }
  const leftIdentifiers = leftPre.split(".");
  const rightIdentifiers = rightPre.split(".");
  const length = Math.max(leftIdentifiers.length, rightIdentifiers.length);
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = leftIdentifiers[index];
    const rightIdentifier = rightIdentifiers[index];
    if (leftIdentifier === undefined || rightIdentifier === undefined) {
      return leftIdentifier === rightIdentifier
        ? 0
        : leftIdentifier === undefined
        ? -1
        : 1;
    }
    if (leftIdentifier === rightIdentifier) continue;
    const leftNumeric = /^\d+$/.test(leftIdentifier);
    const rightNumeric = /^\d+$/.test(rightIdentifier);
    if (leftNumeric && rightNumeric) {
      return BigInt(leftIdentifier) < BigInt(rightIdentifier) ? -1 : 1;
    }
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return leftIdentifier < rightIdentifier ? -1 : 1;
  }
  return 0;
}

function parseReleaseVersion(value: string): ParsedReleaseVersion {
  assertReleaseVersion(value);
  const [core, prerelease] = value.split("-", 2);
  const [major, minor] = core.split(".");
  return {
    major: BigInt(major),
    minor: BigInt(minor),
    prerelease,
  };
}

function assertReleaseCore(
  actual: ParsedReleaseVersion,
  expectedMajor: bigint,
  expectedMinor: bigint,
  label: string,
): void {
  if (actual.major !== expectedMajor || actual.minor !== expectedMinor) {
    throw new Error(
      `${label} must use ${expectedMajor}.${expectedMinor}.0, got ${actual.major}.${actual.minor}.0.`,
    );
  }
}

export async function assertManifestVersions(
  version: string,
  readTextFile: (path: string) => Promise<string> = Deno.readTextFile,
): Promise<void> {
  for (const manifest of versionManifestPaths) {
    const value = JSON.parse(await readTextFile(manifest)) as {
      version?: string;
    };
    if (value.version !== version) {
      throw new Error(`${manifest} version must equal release tag ${version}.`);
    }
  }

  const cliSource = await readTextFile(cliVersionSource);
  if (!cliSource.includes(`export const RELEASE_VERSION = "${version}";`)) {
    throw new Error(
      `${cliVersionSource} RELEASE_VERSION must equal ${version}.`,
    );
  }

  const example = JSON.parse(await readTextFile(exampleManifestPath)) as {
    scripts?: Array<{ name?: string; version?: string }>;
  };
  if (!Array.isArray(example.scripts) || example.scripts.length === 0) {
    throw new Error(`${exampleManifestPath} must define at least one script.`);
  }
  for (const [index, script] of example.scripts.entries()) {
    if (script?.version !== version) {
      throw new Error(
        `${exampleManifestPath} script version at index ${index} (${
          script?.name ?? "unnamed"
        }) must equal ${version}.`,
      );
    }
  }
}

export async function setManifestVersions(version: string): Promise<void> {
  for (const manifest of versionManifestPaths) {
    const value = JSON.parse(await Deno.readTextFile(manifest)) as Record<
      string,
      unknown
    >;
    value.version = version;
    await Deno.writeTextFile(manifest, `${JSON.stringify(value, null, 2)}\n`);
  }

  const cliSource = await Deno.readTextFile(cliVersionSource);
  const nextCliSource = cliSource.replace(
    /export const RELEASE_VERSION = "[^"]+";/,
    `export const RELEASE_VERSION = "${version}";`,
  );
  if (nextCliSource === cliSource && !cliSource.includes(`"${version}"`)) {
    throw new Error(
      `${cliVersionSource} does not contain RELEASE_VERSION.`,
    );
  }
  await Deno.writeTextFile(cliVersionSource, nextCliSource);

  const example = JSON.parse(
    await Deno.readTextFile(exampleManifestPath),
  ) as {
    scripts: Array<{ version: string }>;
  };
  for (const script of example.scripts) {
    script.version = version;
  }
  await Deno.writeTextFile(
    exampleManifestPath,
    `${JSON.stringify(example, null, 2)}\n`,
  );
}
