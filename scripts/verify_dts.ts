export type DtsPackageName = "bunny-ddns" | "create-bunny-ddns";

export interface VerifyDtsOptions {
  rootDir?: string;
  packages?: DtsPackageName[];
}

export interface DeclaredExports {
  values: string[];
  types: string[];
}

const DEFAULT_PACKAGES: DtsPackageName[] = [
  "bunny-ddns",
  "create-bunny-ddns",
];

if (import.meta.main) {
  const options = parseCliArgs(Deno.args);
  await verifyPackageDeclarations(options);
}

export async function verifyPackageDeclarations(
  options: VerifyDtsOptions = {},
): Promise<void> {
  const rootDir = options.rootDir ?? defaultRootDir();
  const packages = options.packages && options.packages.length > 0
    ? options.packages
    : DEFAULT_PACKAGES;

  const tempDir = await Deno.makeTempDir({ prefix: "bunny-verify-dts-" });
  try {
    for (const pkg of packages) {
      if (pkg === "bunny-ddns") {
        await verifyBunnyDdnsEdgeScript(rootDir, tempDir);
      } else {
        await verifyCreateBunnyDdns(rootDir, tempDir);
      }
    }
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
}

export function extractDeclaredExports(dtsContent: string): DeclaredExports {
  const values = new Set<string>();
  const types = new Set<string>();

  for (
    const match of dtsContent.matchAll(
      /^export\s+(?:declare\s+)?(?:function|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/gm,
    )
  ) {
    values.add(match[1]);
  }
  for (
    const match of dtsContent.matchAll(
      /^export\s+(?:declare\s+)?(?:type|interface)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/gm,
    )
  ) {
    types.add(match[1]);
  }
  for (
    const match of dtsContent.matchAll(
      /^export\s+(?:declare\s+)?(?:class|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/gm,
    )
  ) {
    values.add(match[1]);
    types.add(match[1]);
  }

  return {
    values: [...values].sort(),
    types: [...types].sort(),
  };
}

async function verifyBunnyDdnsEdgeScript(
  rootDir: string,
  tempDir: string,
): Promise<void> {
  const pkgRoot = joinPath(rootDir, "packages/bunny-ddns/src");
  const workDir = joinPath(tempDir, "bunny-ddns");
  const srcDir = joinPath(workDir, "src");
  const emittedDir = joinPath(workDir, "emitted");
  const handDir = joinPath(workDir, "hand");

  await Deno.mkdir(srcDir, { recursive: true });
  await Deno.mkdir(emittedDir, { recursive: true });
  await Deno.mkdir(handDir, { recursive: true });

  const appJs = await Deno.readTextFile(joinPath(pkgRoot, "app.js"));
  const strippedAppJs = appJs.replace(
    /^\/\/\s*@ts-self-types=.*(?:\r?\n)?/m,
    "",
  );
  if (strippedAppJs === appJs) {
    throw new Error(
      "Expected bunny-ddns/src/app.js to declare @ts-self-types.",
    );
  }
  await Deno.writeTextFile(joinPath(srcDir, "app.js"), strippedAppJs);

  const handDts = await Deno.readTextFile(joinPath(pkgRoot, "app.d.ts"));
  await Deno.writeTextFile(joinPath(handDir, "app.d.ts"), handDts);

  await runTsc([
    "--allowJs",
    "--checkJs",
    "--declaration",
    "--emitDeclarationOnly",
    "--module",
    "esnext",
    "--target",
    "esnext",
    "--lib",
    "esnext,dom",
    "--skipLibCheck",
    "--outDir",
    emittedDir,
    "--rootDir",
    srcDir,
    joinPath(srcDir, "app.js"),
  ]);

  const emittedDts = await Deno.readTextFile(joinPath(emittedDir, "app.d.ts"));
  const verifyFile = joinPath(workDir, "verify_app.ts");
  await Deno.writeTextFile(
    verifyFile,
    buildBidirectionalCheckModule(
      "app.d.ts",
      "./emitted/app.d.ts",
      "./hand/app.d.ts",
      emittedDts,
      handDts,
    ),
  );

  await runTsc([
    "--noEmit",
    "--strict",
    "--skipLibCheck",
    "--module",
    "esnext",
    "--moduleResolution",
    "bundler",
    "--target",
    "esnext",
    "--lib",
    "esnext,dom",
    verifyFile,
  ]);
}

async function verifyCreateBunnyDdns(
  rootDir: string,
  tempDir: string,
): Promise<void> {
  const pkgRoot = joinPath(rootDir, "packages/create-bunny-ddns/src");
  const workDir = joinPath(tempDir, "create-bunny-ddns");
  const srcDir = joinPath(workDir, "src");
  const emittedDir = joinPath(workDir, "emitted");
  const handDir = joinPath(workDir, "hand");

  await Deno.mkdir(srcDir, { recursive: true });
  await Deno.mkdir(emittedDir, { recursive: true });
  await Deno.mkdir(handDir, { recursive: true });

  const denoTypesPath = joinPath(workDir, "deno.d.ts");
  const denoTypes = await commandOutput("deno", ["types"]);
  await Deno.writeTextFile(denoTypesPath, denoTypes);

  for (const file of ["bunny.ts", "main.ts", "mod.ts", "provision.ts"]) {
    await Deno.copyFile(joinPath(pkgRoot, file), joinPath(srcDir, file));
  }

  const modules = ["mod", "main", "provision"] as const;
  for (const name of modules) {
    await Deno.copyFile(
      joinPath(pkgRoot, `${name}.d.ts`),
      joinPath(handDir, `${name}.d.ts`),
    );
  }

  await runTsc([
    "--declaration",
    "--emitDeclarationOnly",
    "--allowImportingTsExtensions",
    "--rewriteRelativeImportExtensions",
    "--module",
    "esnext",
    "--moduleResolution",
    "bundler",
    "--target",
    "esnext",
    "--lib",
    "esnext,dom",
    "--skipLibCheck",
    "--strict",
    "--outDir",
    emittedDir,
    "--rootDir",
    srcDir,
    denoTypesPath,
    joinPath(srcDir, "mod.ts"),
    joinPath(srcDir, "main.ts"),
    joinPath(srcDir, "provision.ts"),
  ]);

  const verifyFiles: string[] = [];
  for (const name of modules) {
    const emittedDts = await Deno.readTextFile(
      joinPath(emittedDir, `${name}.d.ts`),
    );
    const handDts = await Deno.readTextFile(joinPath(handDir, `${name}.d.ts`));
    const verifyFile = joinPath(workDir, `verify_${name}.ts`);
    await Deno.writeTextFile(
      verifyFile,
      buildBidirectionalCheckModule(
        `${name}.d.ts`,
        `./emitted/${name}.d.ts`,
        `./hand/${name}.d.ts`,
        emittedDts,
        handDts,
      ),
    );
    verifyFiles.push(verifyFile);
  }

  await runTsc([
    "--noEmit",
    "--strict",
    "--skipLibCheck",
    "--module",
    "esnext",
    "--moduleResolution",
    "bundler",
    "--target",
    "esnext",
    "--lib",
    "esnext,dom",
    denoTypesPath,
    ...verifyFiles,
  ]);
}

function buildBidirectionalCheckModule(
  label: string,
  emittedImport: string,
  handImport: string,
  emittedDts: string,
  handDts: string,
): string {
  const emittedExports = extractDeclaredExports(emittedDts);
  const handExports = extractDeclaredExports(handDts);

  assertSameExports(
    `${label} value exports`,
    emittedExports.values,
    handExports.values,
  );
  assertSameExports(
    `${label} type exports`,
    emittedExports.types,
    handExports.types,
  );

  const lines = [
    `import type * as Emitted from ${JSON.stringify(emittedImport)};`,
    `import type * as Hand from ${JSON.stringify(handImport)};`,
    "",
    "type AssertMutual<A, B> = [A] extends [B]",
    "  ? ([B] extends [A]",
    "    ? ([keyof A] extends [keyof B]",
    "      ? ([keyof B] extends [keyof A]",
    "        ? true",
    '        : ["KEY_MISMATCH_HAND", keyof A, keyof B])',
    '      : ["KEY_MISMATCH_EMITTED", keyof A, keyof B])',
    '    : ["HAND_NOT_ASSIGNABLE_TO_EMITTED", A, B])',
    '  : ["EMITTED_NOT_ASSIGNABLE_TO_HAND", A, B];',
    "",
    "type AssertExact<A, B> = AssertMutual<A, B> extends true",
    "  ? ((<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2)",
    "    ? true",
    '    : ["NOT_IDENTICAL", A, B])',
    "  : AssertMutual<A, B>;",
    "",
    "const _allValues: AssertMutual<typeof Emitted, typeof Hand> = true;",
    "void _allValues;",
  ];

  for (const name of emittedExports.values) {
    lines.push(
      `const _val_${name}: AssertExact<typeof Emitted.${name}, typeof Hand.${name}> = true;`,
      `void _val_${name};`,
    );
  }

  for (const name of emittedExports.types) {
    lines.push(
      `const _type_${name}: AssertExact<Emitted.${name}, Hand.${name}> = true;`,
      `void _type_${name};`,
    );
  }

  return `${lines.join("\n")}\n`;
}

function assertSameExports(
  label: string,
  expected: string[],
  actual: string[],
): void {
  const missing = expected.filter((name) => !actual.includes(name));
  const extra = actual.filter((name) => !expected.includes(name));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `${label} mismatch. Missing in hand-maintained .d.ts: [${
        missing.join(", ")
      }]. Extra in hand-maintained .d.ts: [${extra.join(", ")}].`,
    );
  }
}

async function runTsc(args: string[]): Promise<void> {
  const output = await new Deno.Command("deno", {
    args: [
      "run",
      "--allow-read",
      "--allow-write",
      "--allow-env",
      "--allow-run",
      "npm:typescript@7.0.2/tsc",
      ...args,
    ],
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!output.success) {
    const stdout = new TextDecoder().decode(output.stdout).trim();
    const stderr = new TextDecoder().decode(output.stderr).trim();
    const details = [stdout, stderr].filter(Boolean).join("\n");
    throw new Error(`TypeScript declaration check failed:\n${details}`);
  }
}

async function commandOutput(command: string, args: string[]): Promise<string> {
  const output = await new Deno.Command(command, {
    args,
    stdout: "piped",
    stderr: "inherit",
  }).output();
  if (!output.success) {
    throw new Error(`${command} ${args.join(" ")} failed.`);
  }
  return new TextDecoder().decode(output.stdout);
}

function parseCliArgs(args: string[]): VerifyDtsOptions {
  let rootDir: string | undefined;
  const packages: DtsPackageName[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--package") {
      const value = args[index + 1];
      if (
        value !== "bunny-ddns" &&
        value !== "create-bunny-ddns"
      ) {
        throw new Error(`Unknown package for verify_dts.ts: ${value}`);
      }
      packages.push(value);
      index += 1;
      continue;
    }
    if (arg === "--root") {
      const value = args[index + 1];
      if (!value) {
        throw new Error("Missing value for --root.");
      }
      rootDir = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return { rootDir, packages };
}

function defaultRootDir(): string {
  const path = decodeURIComponent(new URL("..", import.meta.url).pathname);
  return path.endsWith("/") && path.length > 1 ? path.slice(0, -1) : path;
}

function joinPath(...parts: string[]): string {
  return parts.join("/").replaceAll(/\/+/g, "/");
}
