import {
  ConventionalChangelog,
  type Flags,
  runProgram,
} from "conventional-changelog";
import createConventionalCommitsPreset from "conventional-changelog-conventionalcommits";
import {
  curateReleaseWriterTransform,
  type ReleaseCommit,
} from "./release_notes.ts";
import {
  assertReleaseVersion,
  findLatestReleaseVersion,
} from "./release_version.ts";

export function findPreviousReleaseTag(
  mergedTags: Iterable<string>,
  currentTag: string,
): string | undefined {
  return findLatestReleaseVersion(mergedTags, currentTag);
}

if (import.meta.main) {
  const tag = Deno.env.get("RELEASE_TAG")?.trim();
  const dryRun = Deno.args.length === 1 && Deno.args[0] === "--dry-run";
  if (Deno.args.length > (dryRun ? 1 : 0)) {
    throw new Error("Usage: create_github_release.ts [--dry-run]");
  }
  if (!tag) {
    throw new Error("RELEASE_TAG is required.");
  }
  assertReleaseVersion(tag);
  if (!dryRun && !Deno.env.get("GH_TOKEN")) {
    throw new Error("GH_TOKEN is required.");
  }

  const tagCommit = await commandOutput("git", [
    "rev-parse",
    "--verify",
    `refs/tags/${tag}^{commit}`,
  ]);
  const headCommit = await commandOutput("git", ["rev-parse", "HEAD"]);
  if (tagCommit !== headCommit) {
    throw new Error(`Release tag ${tag} does not point to HEAD.`);
  }

  const mergedTags = (await commandOutput("git", [
    "tag",
    "--merged",
    tag,
  ])).split("\n").filter(Boolean);
  const previousTag = findPreviousReleaseTag(mergedTags, tag);

  await Deno.mkdir(".release", { recursive: true });
  const notesPath = ".release/RELEASE_NOTES.md";
  const changelogPath = ".release/CHANGELOG.md";
  await generateChangelog(notesPath, {
    from: previousTag,
    releaseCount: 0,
    to: tag,
  });
  await generateChangelog(changelogPath, { releaseCount: 0 });

  if (dryRun) {
    console.log(`Generated ${notesPath} and ${changelogPath}.`);
    Deno.exit(0);
  }

  const assets = [`${changelogPath}#CHANGELOG.md`];
  try {
    for await (const entry of Deno.readDir(".release/artifacts")) {
      if (entry.isFile) {
        assets.push(`.release/artifacts/${entry.name}`);
      }
    }
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) {
      throw error;
    }
  }

  const args = [
    "release",
    "create",
    tag,
    "--verify-tag",
    "--title",
    tag,
    "--notes-file",
    notesPath,
    ...assets,
  ];
  args.push(tag.includes("-") ? "--prerelease" : "--latest");

  const status = await new Deno.Command("gh", {
    args,
    stderr: "inherit",
    stdout: "inherit",
  }).spawn().status;
  if (!status.success) {
    throw new Error("GitHub release creation failed.");
  }
}

async function generateChangelog(
  outputPath: string,
  flags: Flags,
): Promise<void> {
  const generator = await createChangelogGenerator();
  await runProgram(generator, {
    ...flags,
    infile: "",
    outfile: outputPath,
  });
  if (!(await Deno.readTextFile(outputPath)).trim()) {
    throw new Error("Conventional Changelog produced empty release notes.");
  }
}

type WriterTransform = (
  commit: ReleaseCommit,
  context: unknown,
) => unknown;

interface CuratedPreset {
  writer?: {
    transform?: WriterTransform;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

async function createChangelogGenerator(): Promise<ConventionalChangelog> {
  const preset = await createConventionalCommitsPreset() as CuratedPreset;
  const transform = preset.writer?.transform;
  if (!preset.writer || !transform) {
    throw new Error("Conventional Commits preset has no writer transform.");
  }
  preset.writer.transform = curateReleaseWriterTransform(transform);

  return new ConventionalChangelog(Deno.cwd()).config(
    preset as Parameters<ConventionalChangelog["config"]>[0],
  );
}

async function commandOutput(command: string, args: string[]): Promise<string> {
  const output = await new Deno.Command(command, {
    args,
    stderr: "inherit",
    stdout: "piped",
  }).output();
  if (!output.success) {
    throw new Error(`${command} ${args.join(" ")} failed.`);
  }
  return new TextDecoder().decode(output.stdout).trim();
}
