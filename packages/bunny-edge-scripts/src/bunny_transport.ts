import { redactSecrets } from "@zimme/bunny-gitops";

const BUNNY_API_BASE_URL = "https://api.bunny.net";
const PROFILE_RE = /^[A-Za-z0-9._-]{1,64}$/;
const REQUEST_TIMEOUT_MS = 35_000;

export interface BunnyTransport {
  request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T>;
}

export interface CommandRunnerResult {
  success: boolean;
  code: number;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  cmd: string,
  args: string[],
  options?: { stdin?: string },
) => Promise<CommandRunnerResult>;

export async function defaultCommandRunner(
  cmd: string,
  args: string[],
  options: { stdin?: string } = {},
): Promise<CommandRunnerResult> {
  const command = new Deno.Command(cmd, {
    args,
    stdin: options.stdin !== undefined ? "piped" : "null",
    stdout: "piped",
    stderr: "piped",
  });
  const child = command.spawn();
  if (options.stdin !== undefined) {
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(options.stdin));
    await writer.close();
  }
  const output = await child.output();
  return {
    success: output.success,
    code: output.code,
    stdout: new TextDecoder().decode(output.stdout),
    stderr: new TextDecoder().decode(output.stderr),
  };
}

export function validateProfile(profile: string): string {
  if (!profile || profile.startsWith("-") || !PROFILE_RE.test(profile)) {
    throw new Error("Invalid Bunny CLI profile name.");
  }
  return profile;
}

export { redactSecrets };

export class BunnyCliTransport implements BunnyTransport {
  readonly #profile: string;
  readonly #runCommand: CommandRunner;

  constructor(
    profile: string,
    runCommand: CommandRunner = defaultCommandRunner,
  ) {
    this.#profile = validateProfile(profile);
    this.#runCommand = runCommand;
  }

  get profile(): string {
    return this.#profile;
  }

  async request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    if (!path.startsWith("/")) {
      throw new Error("Bunny API path must start with '/'.");
    }
    const args = ["api", method, path, "-p", this.#profile, "-o", "json"];
    if (body !== undefined) {
      args.push("--body", JSON.stringify(body));
    }
    const result = await this.#runCommand("bunny", args);
    if (!result.success) {
      const detail = redactSecrets(
        result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`,
      );
      throw new Error(`bunny api ${method} ${path} failed: ${detail}`);
    }
    const trimmed = result.stdout.trim();
    if (!trimmed) {
      return undefined as T;
    }
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      throw new Error(`bunny api ${method} ${path} returned non-JSON output.`);
    }
  }
}

export class BunnyHttpTransport implements BunnyTransport {
  readonly #apiKey: string;
  readonly #fetcher: typeof fetch;
  readonly #apiBaseUrl: string;

  constructor(
    apiKey: string,
    options: { fetcher?: typeof fetch; apiBaseUrl?: string } = {},
  ) {
    const trimmed = apiKey.trim();
    if (!trimmed || trimmed.length > 4096) {
      throw new Error("The Bunny API key must be 1 to 4096 characters.");
    }
    const base = new URL(options.apiBaseUrl ?? BUNNY_API_BASE_URL);
    if (base.protocol !== "https:" || base.username || base.password) {
      throw new Error("Bunny API base URL must use HTTPS without credentials.");
    }
    this.#apiKey = trimmed;
    this.#fetcher = options.fetcher ?? fetch;
    this.#apiBaseUrl = base.toString().replace(/\/$/, "");
  }

  async request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    if (!path.startsWith("/")) {
      throw new Error("Bunny API path must start with '/'.");
    }
    const headers: Record<string, string> = {
      AccessKey: this.#apiKey,
      Accept: "application/json",
    };
    const init: RequestInit = {
      method,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const response = await this.#fetcher(`${this.#apiBaseUrl}${path}`, init);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(
        redactSecrets(
          `Bunny API ${method} ${path} failed (HTTP ${response.status}).`,
          [this.#apiKey],
        ),
      );
    }
    if (response.status === 204) {
      await response.body?.cancel();
      return undefined as T;
    }
    const trimmed = (await response.text()).trim();
    if (!trimmed) {
      return undefined as T;
    }
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      throw new Error(`Bunny API ${method} ${path} returned invalid JSON.`);
    }
  }
}

export function openBunnyTransport(options: {
  profile?: string;
  apiKey?: string;
  runCommand?: CommandRunner;
  fetcher?: typeof fetch;
}): BunnyTransport {
  if (options.profile) {
    return new BunnyCliTransport(options.profile, options.runCommand);
  }
  const key = options.apiKey ?? Deno.env.get("BUNNY_API_KEY") ??
    Deno.env.get("BUNNYNET_API_KEY");
  if (!key) {
    throw new Error(
      "Provide --bunny-profile <name> or set BUNNY_API_KEY / BUNNYNET_API_KEY.",
    );
  }
  return new BunnyHttpTransport(key, { fetcher: options.fetcher });
}
