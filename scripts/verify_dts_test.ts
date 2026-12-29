import {
  extractDeclaredExports,
  verifyPackageDeclarations,
} from "./verify_dts.ts";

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

async function copyDir(source: string, target: string): Promise<void> {
  await Deno.mkdir(target, { recursive: true });
  for await (const entry of Deno.readDir(source)) {
    const srcPath = `${source}/${entry.name}`;
    const dstPath = `${target}/${entry.name}`;
    if (entry.isDirectory) {
      await copyDir(srcPath, dstPath);
    } else if (entry.isFile) {
      await Deno.copyFile(srcPath, dstPath);
    }
  }
}

Deno.test("extractDeclaredExports collects exported values and types", () => {
  const parsed = extractDeclaredExports([
    "export const A = 0;",
    "export declare function fn(): void;",
    "export type Foo = string;",
    "export interface Bar { x: number }",
  ].join("\n"));

  if (
    parsed.values.join(",") !== "A,fn" ||
    parsed.types.join(",") !== "Bar,Foo"
  ) {
    throw new Error(`Unexpected exports: ${JSON.stringify(parsed)}`);
  }
});

Deno.test("verifyPackageDeclarations passes for both repository packages", async () => {
  await verifyPackageDeclarations();
});

Deno.test("verifyPackageDeclarations rejects drifted bunny-ddns app.d.ts", async () => {
  const root = await Deno.makeTempDir({ prefix: "bunny-dts-drift-" });
  try {
    await copyDir(
      "packages/bunny-ddns/src",
      `${root}/packages/bunny-ddns/src`,
    );
    const appDtsPath = `${root}/packages/bunny-ddns/src/app.d.ts`;
    const original = await Deno.readTextFile(appDtsPath);
    const drifted = original.replace("  maxMutations: number;\n", "");
    if (drifted === original) {
      throw new Error(
        "Test setup failed to remove maxMutations from app.d.ts.",
      );
    }
    await Deno.writeTextFile(appDtsPath, drifted);

    await assertThrowsAsync(
      () =>
        verifyPackageDeclarations({
          rootDir: root,
          packages: ["bunny-ddns"],
        }),
      "TypeScript declaration check failed",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("verifyPackageDeclarations rejects drifted create-bunny-ddns provision.d.ts", async () => {
  const root = await Deno.makeTempDir({ prefix: "create-dts-drift-" });
  try {
    await copyDir(
      "packages/create-bunny-ddns/src",
      `${root}/packages/create-bunny-ddns/src`,
    );
    const provisionDtsPath =
      `${root}/packages/create-bunny-ddns/src/provision.d.ts`;
    const original = await Deno.readTextFile(provisionDtsPath);
    const drifted = original.replace("  zoneIds?: string;\n", "");
    if (drifted === original) {
      throw new Error(
        "Test setup failed to remove zoneIds from provision.d.ts.",
      );
    }
    await Deno.writeTextFile(provisionDtsPath, drifted);

    await assertThrowsAsync(
      () =>
        verifyPackageDeclarations({
          rootDir: root,
          packages: ["create-bunny-ddns"],
        }),
      "TypeScript declaration check failed",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
