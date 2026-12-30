import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const INSTALL_SH = new URL("./install.sh", import.meta.url).pathname;
const INSTALL_PS1 = new URL("./install.ps1", import.meta.url).pathname;
const ASSET = "bunny-edge-scripts-x86_64-unknown-linux-gnu";

function sha256Hex(content: Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

interface MockEnvResult {
  workDir: string;
  installDir: string;
  curlLog: string;
  ghLog: string;
  runInstall: (extraEnv?: Record<string, string>) => Promise<{
    success: boolean;
    stdout: string;
    stderr: string;
  }>;
  cleanup: () => Promise<void>;
}

async function setupMockInstallerEnv(options: {
  binaryBytes?: Uint8Array;
  checksumsContent?: string;
  unameOs?: string;
  unameArch?: string;
  ghExitCode?: number;
} = {}): Promise<MockEnvResult> {
  const workDir = await Deno.makeTempDir({ prefix: "install-sh-test-" });
  const binDir = `${workDir}/mock-bin`;
  const fixturesDir = `${workDir}/fixtures`;
  const installDir = `${workDir}/install`;
  const curlLog = `${workDir}/curl.log`;
  const ghLog = `${workDir}/gh.log`;
  await Deno.mkdir(binDir, { recursive: true });
  await Deno.mkdir(fixturesDir, { recursive: true });

  const binaryBytes = options.binaryBytes ??
    new TextEncoder().encode("#!/bin/sh\necho bunny-edge-scripts mock\n");
  await Deno.writeFile(`${fixturesDir}/${ASSET}`, binaryBytes);
  const checksumsContent = options.checksumsContent ??
    `${sha256Hex(binaryBytes)}  ${ASSET}\n`;
  await Deno.writeTextFile(`${fixturesDir}/SHA256SUMS`, checksumsContent);

  const mockUname = `#!/bin/sh
if [ "$1" = "-s" ]; then echo "${options.unameOs ?? "Linux"}"; exit 0; fi
if [ "$1" = "-m" ]; then echo "${options.unameArch ?? "x86_64"}"; exit 0; fi
exit 1
`;
  const mockCurl = `#!/bin/sh
url=""
out=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
printf '%s\\n' "$url" >> "${curlLog}"
name="\${url##*/}"
if [ -f "${fixturesDir}/$name" ]; then
  cp "${fixturesDir}/$name" "$out"
  exit 0
fi
echo "mock curl: missing $name" >&2
exit 22
`;
  const mockGh = `#!/bin/sh
printf '%s\\n' "$*" >> "${ghLog}"
exit ${options.ghExitCode ?? 0}
`;

  for (
    const [name, script] of [
      ["uname", mockUname],
      ["curl", mockCurl],
      ["gh", mockGh],
    ] as const
  ) {
    const path = `${binDir}/${name}`;
    await Deno.writeTextFile(path, script);
    await Deno.chmod(path, 0o755);
  }

  return {
    workDir,
    installDir,
    curlLog,
    ghLog,
    async runInstall(extraEnv = {}) {
      const output = await new Deno.Command("sh", {
        args: [INSTALL_SH],
        env: {
          PATH: `${binDir}:${Deno.env.get("PATH") ?? "/usr/bin:/bin"}`,
          HOME: workDir,
          BUNNY_EDGE_SCRIPTS_INSTALL_DIR: installDir,
          ...extraEnv,
        },
        stdout: "piped",
        stderr: "piped",
      }).output();
      return {
        success: output.success,
        stdout: new TextDecoder().decode(output.stdout),
        stderr: new TextDecoder().decode(output.stderr),
      };
    },
    cleanup: () => Deno.remove(workDir, { recursive: true }),
  };
}

Deno.test("install.sh installs verified binary for latest and pinned versions", async () => {
  const latestEnv = await setupMockInstallerEnv();
  try {
    const res = await latestEnv.runInstall();
    assert.equal(res.success, true, res.stderr);
    const urls = (await Deno.readTextFile(latestEnv.curlLog)).trim().split(
      "\n",
    );
    assert.equal(
      urls[0],
      `https://github.com/zimme/bunny-edge-scripts/releases/latest/download/${ASSET}`,
    );
    assert.equal(
      urls[1],
      "https://github.com/zimme/bunny-edge-scripts/releases/latest/download/SHA256SUMS",
    );
    const installedPath = `${latestEnv.installDir}/bunny-edge-scripts`;
    const stat = await Deno.stat(installedPath);
    assert.equal((stat.mode! & 0o111) !== 0, true);
  } finally {
    await latestEnv.cleanup();
  }

  const pinnedEnv = await setupMockInstallerEnv();
  try {
    const res = await pinnedEnv.runInstall({
      BUNNY_EDGE_SCRIPTS_VERSION: "1.0.0-rc.5",
    });
    assert.equal(res.success, true, res.stderr);
    const urls = (await Deno.readTextFile(pinnedEnv.curlLog)).trim().split(
      "\n",
    );
    assert.equal(
      urls[0],
      `https://github.com/zimme/bunny-edge-scripts/releases/download/1.0.0-rc.5/${ASSET}`,
    );
  } finally {
    await pinnedEnv.cleanup();
  }
});

Deno.test("install.sh enforces attestation verification when requested", async () => {
  const okEnv = await setupMockInstallerEnv({ ghExitCode: 0 });
  try {
    const res = await okEnv.runInstall({
      BUNNY_EDGE_SCRIPTS_VERIFY_ATTESTATION: "1",
    });
    assert.equal(res.success, true, res.stderr);
    const ghArgs = await Deno.readTextFile(okEnv.ghLog);
    assert.match(
      ghArgs,
      /^attestation verify .+ --repo zimme\/bunny-edge-scripts\n$/,
    );
  } finally {
    await okEnv.cleanup();
  }

  const failEnv = await setupMockInstallerEnv({ ghExitCode: 1 });
  try {
    const res = await failEnv.runInstall({
      BUNNY_EDGE_SCRIPTS_VERIFY_ATTESTATION: "1",
    });
    assert.equal(res.success, false);
    await assert.rejects(
      () => Deno.stat(`${failEnv.installDir}/bunny-edge-scripts`),
      Deno.errors.NotFound,
    );
  } finally {
    await failEnv.cleanup();
  }
});

Deno.test("install.sh rejects checksum mismatch, missing entry, and unsupported platform", async () => {
  const badHashEnv = await setupMockInstallerEnv({
    checksumsContent: `${"0".repeat(64)}  ${ASSET}\n`,
  });
  try {
    const res = await badHashEnv.runInstall();
    assert.equal(res.success, false);
    assert.match(res.stderr, /Checksum mismatch/);
    await assert.rejects(
      () => Deno.stat(`${badHashEnv.installDir}/bunny-edge-scripts`),
      Deno.errors.NotFound,
    );
  } finally {
    await badHashEnv.cleanup();
  }

  const missingEntryEnv = await setupMockInstallerEnv({
    checksumsContent: `${"a".repeat(64)}  other-binary\n`,
  });
  try {
    const res = await missingEntryEnv.runInstall();
    assert.equal(res.success, false);
    assert.match(res.stderr, /does not contain an entry/);
    await assert.rejects(
      () => Deno.stat(`${missingEntryEnv.installDir}/bunny-edge-scripts`),
      Deno.errors.NotFound,
    );
  } finally {
    await missingEntryEnv.cleanup();
  }

  const badOsEnv = await setupMockInstallerEnv({
    unameOs: "FreeBSD",
    unameArch: "x86_64",
  });
  try {
    const res = await badOsEnv.runInstall();
    assert.equal(res.success, false);
    assert.match(res.stderr, /Unsupported platform/);
  } finally {
    await badOsEnv.cleanup();
  }
});

Deno.test("install.ps1 preserves required verification contract and balanced braces", async () => {
  const source = await Deno.readTextFile(INSTALL_PS1);
  let depth = 0;
  for (const ch of source) {
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    assert.equal(depth >= 0, true, "unbalanced closing brace in install.ps1");
  }
  assert.equal(depth, 0, "unbalanced opening brace in install.ps1");

  for (
    const required of [
      '$ErrorActionPreference = "Stop"',
      "bunny-edge-scripts-x86_64-pc-windows-msvc.exe",
      "SHA256SUMS",
      "Get-FileHash -Path $BinPath -Algorithm SHA256",
      "gh attestation verify",
      "BUNNY_EDGE_SCRIPTS_VERSION",
    ]
  ) {
    assert.equal(
      source.includes(required),
      true,
      `install.ps1 missing required snippet: ${required}`,
    );
  }
});
