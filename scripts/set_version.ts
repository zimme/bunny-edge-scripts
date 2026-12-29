import {
  assertReleaseVersion,
  setManifestVersions,
} from "./release_version.ts";

const version = Deno.args[0]?.trim();
if (!version || Deno.args.length !== 1) {
  throw new Error("Usage: deno task version:set <version>");
}
assertReleaseVersion(version);

await setManifestVersions(version);

console.log(`Set all package and manifest versions to ${version}.`);
