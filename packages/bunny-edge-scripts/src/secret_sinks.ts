import {
  type CommandRunner,
  defaultCommandRunner,
  redactSecrets,
} from "./bunny_transport.ts";

export type SecretSinkKind =
  | "file"
  | "ssh"
  | "pass"
  | "op"
  | "keychain"
  | "terminal";

export interface SecretDeliveryResult {
  client: string;
  sink: SecretSinkKind;
  destination: string;
  secretShown: false;
}

export type SinkTargetOptions =
  | {
    sink: "file";
    path: string;
  }
  | {
    sink: "ssh";
    host: string;
    remotePath: string;
    runCommand?: CommandRunner;
  }
  | {
    sink: "pass" | "op" | "keychain";
    entry: string;
    runCommand?: CommandRunner;
  }
  | {
    sink: "terminal";
    isTerminal?: boolean;
    write?: (text: string) => void;
  };

export type DeliverSecretOptions = SinkTargetOptions & {
  client: string;
  secret: string;
};

// cspell:disable
const SECRET_ALPHABET =
  "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!#$%&()*+-./:;=?@_~";
// cspell:enable
const SSH_HOST_RE = /^[A-Za-z0-9._@-]{1,128}$/;
const REMOTE_PATH_RE = /^\/[A-Za-z0-9._/-]{1,256}$/;
const PM_ENTRY_RE = /^[A-Za-z0-9._:/-]{1,128}$/;

export function generateClientSecret(length = 48): string {
  if (!Number.isSafeInteger(length) || length < 32 || length > 256) {
    throw new Error("Client secret length must be between 32 and 256.");
  }
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let secret = "";
  for (const byte of bytes) {
    secret += SECRET_ALPHABET[byte % SECRET_ALPHABET.length];
  }
  return secret;
}

const DARWIN_ROOT_SYMLINKS = new Map<string, readonly string[]>([
  ["/var", ["private/var", "/private/var"]],
  ["/tmp", ["private/tmp", "/private/tmp"]],
  ["/etc", ["private/etc", "/private/etc"]],
]);

async function isAllowedDarwinRootSymlink(path: string): Promise<boolean> {
  if (Deno.build.os !== "darwin") {
    return false;
  }
  const expectedTargets = DARWIN_ROOT_SYMLINKS.get(path);
  if (!expectedTargets) {
    return false;
  }
  try {
    const target = await Deno.readLink(path);
    return expectedTargets.includes(target);
  } catch {
    return false;
  }
}

export async function assertNoSymlinkPath(
  path: string,
  action: "read file" | "write secret",
): Promise<void> {
  if (
    !path || path.includes("\0") || path.trim() !== path || path.endsWith("/")
  ) {
    throw new Error(
      "File path must be non-empty, trimmed, and not a directory.",
    );
  }
  const segments = path.split("/").filter((s) => s.length > 0 && s !== ".");
  if (segments.length === 0) {
    throw new Error(
      "File path must be non-empty, trimmed, and not a directory.",
    );
  }
  const isAbsolute = path.startsWith("/");
  let current = isAbsolute ? "" : ".";
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    const isLeaf = i === segments.length - 1;
    current = current === "" ? `/${segment}` : `${current}/${segment}`;
    try {
      const info = await Deno.lstat(current);
      if (info.isSymlink) {
        if (!isLeaf && await isAllowedDarwinRootSymlink(current)) {
          continue;
        }
        throw new Error(
          `Refusing to ${action} through symlink "${current}".`,
        );
      }
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) {
        throw error;
      }
    }
  }
}

export async function readSafeTextFile(path: string): Promise<string> {
  await assertNoSymlinkPath(path, "read file");
  return await Deno.readTextFile(path);
}

export async function writeSecretFile(
  path: string,
  secret: string,
): Promise<void> {
  await assertNoSymlinkPath(path, "write secret");
  const parent = path.includes("/")
    ? path.slice(0, path.lastIndexOf("/")) || "/"
    : ".";
  await Deno.mkdir(parent, { recursive: true });
  await Deno.writeTextFile(path, `${secret}\n`, { mode: 0o600 });
  try {
    await Deno.chmod(path, 0o600);
  } catch {
    // chmod is unsupported on Windows.
  }
}

export function validateSshDestination(host: string, remotePath: string): void {
  if (!SSH_HOST_RE.test(host) || host.startsWith("-")) {
    throw new Error("Invalid SSH host specification.");
  }
  if (
    !REMOTE_PATH_RE.test(remotePath) ||
    remotePath.includes("..") ||
    remotePath.endsWith("/")
  ) {
    throw new Error(
      "Remote secret path must be an absolute path without '..' or shell metacharacters.",
    );
  }
}

export async function writeSecretViaSsh(options: {
  host: string;
  remotePath: string;
  secret: string;
  runCommand?: CommandRunner;
}): Promise<void> {
  validateSshDestination(options.host, options.remotePath);
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const remoteCmd =
    `[ ! -L '${options.remotePath}' ] && umask 077 && cat > '${options.remotePath}' && chmod 600 '${options.remotePath}'`;
  const result = await runCommand(
    "ssh",
    ["-T", "--", options.host, remoteCmd],
    { stdin: `${options.secret}\n` },
  );
  if (!result.success) {
    throw new Error(
      `SSH secret delivery failed (exit ${result.code}): ${
        redactSecrets(result.stderr.trim(), [options.secret])
      }`,
    );
  }
}

export function validatePasswordManagerEntry(entry: string): void {
  if (
    !PM_ENTRY_RE.test(entry) ||
    entry.startsWith("-") ||
    entry.includes("..")
  ) {
    throw new Error("Invalid password-manager entry name.");
  }
}

export async function writeSecretToPasswordManager(options: {
  tool: "pass" | "op" | "keychain";
  entry: string;
  secret: string;
  runCommand?: CommandRunner;
}): Promise<void> {
  validatePasswordManagerEntry(options.entry);
  const runCommand = options.runCommand ?? defaultCommandRunner;

  let cmd: string;
  let args: string[];
  let stdin: string;
  const secretsToRedact = [options.secret];

  if (options.tool === "pass") {
    cmd = "pass";
    args = ["insert", "--force", "--multiline", options.entry];
    stdin = `${options.secret}\n`;
  } else if (options.tool === "op") {
    cmd = "op";
    args = [
      "item",
      "create",
      "--category=password",
      `--title=${options.entry}`,
      "-",
    ];
    stdin = JSON.stringify({
      title: options.entry,
      category: "PASSWORD",
      fields: [{ id: "password", value: options.secret }],
    });
  } else {
    const hexSecret = Array.from(
      new TextEncoder().encode(options.secret),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    secretsToRedact.push(hexSecret);
    cmd = "security";
    args = ["-i"];
    stdin =
      `add-generic-password -U -s bunny-edge-scripts -a ${options.entry} -X ${hexSecret}\n`;
  }

  const result = await runCommand(cmd, args, stdin ? { stdin } : {});
  if (!result.success) {
    throw new Error(
      `Password manager delivery (${options.tool}) failed (exit ${result.code}): ${
        redactSecrets(result.stderr.trim(), secretsToRedact)
      }`,
    );
  }
}

export async function deliverClientSecret(
  options: DeliverSecretOptions,
): Promise<SecretDeliveryResult> {
  if (options.sink === "file") {
    await writeSecretFile(options.path, options.secret);
    return {
      client: options.client,
      sink: "file",
      destination: options.path,
      secretShown: false,
    };
  }
  if (options.sink === "ssh") {
    await writeSecretViaSsh(options);
    return {
      client: options.client,
      sink: "ssh",
      destination: `${options.host}:${options.remotePath}`,
      secretShown: false,
    };
  }
  if (options.sink === "terminal") {
    const isTerminal = options.isTerminal ??
      (Deno.stdin.isTerminal() && Deno.stdout.isTerminal());
    if (!isTerminal) {
      throw new Error(
        "Terminal reveal sink requires an interactive private terminal.",
      );
    }
    const write = options.write ?? ((text: string) => console.log(text));
    write(
      `DDNS client secret for "${options.client}" (copy to your client, then clear terminal):\n${options.secret}\n`,
    );
    return {
      client: options.client,
      sink: "terminal",
      destination: "private-terminal",
      secretShown: false,
    };
  }

  await writeSecretToPasswordManager({
    tool: options.sink,
    entry: options.entry,
    secret: options.secret,
    runCommand: options.runCommand,
  });
  return {
    client: options.client,
    sink: options.sink,
    destination: `${options.sink}:${options.entry}`,
    secretShown: false,
  };
}
