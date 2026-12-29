export async function resolveDeployerCode(
  explicitPath?: string,
): Promise<string> {
  if (explicitPath) {
    return await Deno.readTextFile(explicitPath);
  }
  const embeddedUrl = new URL(
    "../../../.release/artifacts/bunny-gitops.js",
    import.meta.url,
  );
  try {
    return await Deno.readTextFile(embeddedUrl);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new Error(
        "Embedded bunny-gitops.js bundle not found; pass --deployer-bundle <path> or run 'deno task build' first.",
      );
    }
    throw error;
  }
}
