import { assertReleaseVersion } from "./release_version.ts";
import {
  type VerifiedNpmPackage,
  withVerifiedNpmPackages,
} from "./verify_npm_packages.ts";

export interface PublishPackageSpec {
  directory: string;
  name: string;
}

export interface PublishPackagesDeps {
  versionExists?: (url: string) => Promise<boolean>;
  run?: (command: string, args: string[], cwd?: string) => Promise<void>;
  withPackages?: (
    operation: (packages: VerifiedNpmPackage[]) => Promise<void>,
  ) => Promise<void>;
  mkdir?: (path: string, options?: Deno.MkdirOptions) => Promise<void>;
  copyFile?: (fromPath: string, toPath: string) => Promise<void>;
  log?: (message: string) => void;
}

export const defaultPublishPackages: readonly PublishPackageSpec[] = [
  {
    directory: "packages/bunny-ddns",
    name: "@zimme/bunny-ddns",
  },
  {
    directory: "packages/create-bunny-ddns",
    name: "@zimme/create-bunny-ddns",
  },
];

if (import.meta.main) {
  const version = Deno.env.get("RELEASE_TAG")?.trim();
  if (!version) {
    throw new Error("RELEASE_TAG is required.");
  }
  const artifactsDir = Deno.env.get("RELEASE_ARTIFACTS_DIR")?.trim() ||
    undefined;
  await publishPackages(version, artifactsDir);
}

export async function publishPackages(
  version: string,
  artifactsDir?: string,
  deps: PublishPackagesDeps = {},
): Promise<void> {
  assertReleaseVersion(version);

  const checkVersionExists = deps.versionExists ??
    ((url: string) => versionExists(url));
  const execRun = deps.run ?? run;
  const runWithPackages = deps.withPackages ?? withVerifiedNpmPackages;
  const makeDir = deps.mkdir ?? Deno.mkdir;
  const copy = deps.copyFile ?? Deno.copyFile;
  const log = deps.log ?? console.log;

  const npmPackagesToPublish = new Set<string>();

  for (const packageInfo of defaultPublishPackages) {
    const jsrVersionUrl =
      `https://jsr.io/${packageInfo.name}/${version}_meta.json`;
    if (await checkVersionExists(jsrVersionUrl)) {
      log(`JSR ${packageInfo.name}@${version} already exists; skipping.`);
    } else {
      await execRun("deno", [
        "publish",
        "--config",
        `${packageInfo.directory}/deno.json`,
      ]);
    }

    const npmVersionUrl = `https://registry.npmjs.org/${
      encodeURIComponent(packageInfo.name)
    }/${version}`;
    if (await checkVersionExists(npmVersionUrl)) {
      log(`npm ${packageInfo.name}@${version} already exists; skipping.`);
    } else {
      npmPackagesToPublish.add(packageInfo.name);
    }
  }

  if (npmPackagesToPublish.size > 0) {
    const targetDir = artifactsDir?.trim() || undefined;
    await runWithPackages(async (artifacts) => {
      if (targetDir) {
        await makeDir(targetDir, { recursive: true });
      }
      for (const artifact of artifacts) {
        if (!npmPackagesToPublish.has(artifact.name)) {
          continue;
        }
        if (artifact.version !== version) {
          throw new Error(
            `${artifact.name} artifact version ${artifact.version} does not match release ${version}.`,
          );
        }
        await execRun("npm", ["publish", artifact.path]);
        if (targetDir) {
          const filename = artifact.path.replaceAll("\\", "/").split("/").at(
            -1,
          );
          if (!filename) {
            throw new Error(`Invalid artifact path: ${artifact.path}`);
          }
          await copy(
            artifact.path,
            `${targetDir.replace(/\/+$/, "")}/${filename}`,
          );
        }
      }
    });
  }
}

export async function versionExists(
  url: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const response = await fetcher(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  await response.body?.cancel();
  if (response.status === 404) {
    return false;
  }
  if (!response.ok) {
    throw new Error(
      `Registry version check failed with HTTP ${response.status}: ${url}`,
    );
  }
  return true;
}

async function run(
  command: string,
  args: string[],
  cwd?: string,
): Promise<void> {
  const status = await new Deno.Command(command, {
    args,
    cwd,
    stderr: "inherit",
    stdout: "inherit",
  }).spawn().status;
  if (!status.success) {
    throw new Error(`${command} ${args.join(" ")} failed.`);
  }
}
