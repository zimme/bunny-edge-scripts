import { constantTimeEqual, isValidRepo } from "@zimme/bunny-gitops";

export interface LoopbackTokenOptions {
  repo: string;
  openBrowser?: boolean;
  timeoutMs?: number;
  onReady?: (url: string) => void;
  writeStderr?: (text: string) => void;
  launchBrowser?: (url: string) => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 300_000;

export function buildFineGrainedPatUrl(repo: string): string {
  if (!isValidRepo(repo)) {
    throw new Error(`Invalid repository identifier: ${repo}`);
  }
  const [owner, name] = repo.split("/");
  const tokenName = `bunny-gitops-${name}`.slice(0, 40);
  const params = new URLSearchParams({
    name: tokenName,
    description: "Read-only Bunny Edge Scripts GitOps config",
    target_name: owner,
    expires_in: "365",
    contents: "read",
  });
  return `https://github.com/settings/personal-access-tokens/new?${params.toString()}`;
}

export function isValidGitHubToken(token: string): boolean {
  const trimmed = token.trim();
  return (
    trimmed.length >= 20 &&
    trimmed.length <= 255 &&
    !/\s/.test(trimmed) &&
    (trimmed.startsWith("github_pat_") || trimmed.startsWith("ghp_"))
  );
}

function randomHex(bytesLength = 32): string {
  const bytes = new Uint8Array(bytesLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function securityHeaders(): HeadersInit {
  return {
    "Cache-Control": "no-store",
    "Content-Type": "text/html; charset=utf-8",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy":
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
  };
}

function renderFormHtml(repo: string, patUrl: string, state: string): string {
  const safeRepo = escapeHtml(repo);
  const safePatUrl = escapeHtml(patUrl);
  const safeState = escapeHtml(state);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Bunny Edge Scripts - GitHub Read Token</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 560px; margin: 48px auto; padding: 0 20px; line-height: 1.5; }
    ol { padding-left: 20px; }
    li { margin-bottom: 8px; }
    input[type="password"] { width: 100%; padding: 10px; font-size: 14px; box-sizing: border-box; margin: 8px 0 16px; }
    button { padding: 10px 16px; font-size: 14px; cursor: pointer; }
  </style>
</head>
<body>
  <h1>GitHub Read Token</h1>
  <p>GitHub cannot pre-select a single repository from the URL, so scope the token manually before generating:</p>
  <ol>
    <li>Click <a href="${safePatUrl}" target="_blank" rel="noreferrer noopener">Open GitHub token page</a> (pre-fills name, description, owner, expiry, and <code>Contents: Read-only</code>).</li>
    <li>Under <strong>Repository access</strong>, switch from <em>All repositories</em> to <strong>Only select repositories</strong> and choose <strong>${safeRepo}</strong>.</li>
    <li>Confirm <strong>Repository permissions → Contents: Read-only</strong>, click <strong>Generate token</strong>, and paste it below.</li>
  </ol>
  <form method="post" action="/submit">
    <input type="hidden" name="state" value="${safeState}">
    <label for="token">Paste fine-grained token (sent directly to Bunny as a write-only secret):</label>
    <input id="token" name="token" type="password" autocomplete="off" required>
    <button type="submit">Save token securely</button>
  </form>
</body>
</html>
`;
}

async function defaultLaunchBrowser(url: string): Promise<void> {
  const cmd = Deno.build.os === "darwin" ? "open" : "xdg-open";
  try {
    const output = await new Deno.Command(cmd, {
      args: [url],
      stdout: "null",
      stderr: "null",
    }).output();
    void output;
  } catch {
    // URL is already printed to stderr for manual opening.
  }
}

function defaultWriteStderr(text: string): void {
  Deno.stderr.writeSync(new TextEncoder().encode(text));
}

export async function captureGitHubTokenViaLoopback(
  options: LoopbackTokenOptions,
): Promise<string> {
  const patUrl = buildFineGrainedPatUrl(options.repo);
  const state = randomHex(32);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const writeStderr = options.writeStderr ?? defaultWriteStderr;
  const launchBrowser = options.launchBrowser ?? defaultLaunchBrowser;
  const shouldOpenBrowser = options.openBrowser !== false;

  let expectedOrigin = "";
  let settled = false;
  let resolveToken!: (token: string) => void;
  let rejectToken!: (error: Error) => void;
  const resultPromise = new Promise<string>((resolve, reject) => {
    resolveToken = resolve;
    rejectToken = reject;
  });

  const controller = new AbortController();
  const timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      rejectToken(new Error("Timed out waiting for GitHub read token."));
      controller.abort();
    }
  }, timeoutMs);

  const server = Deno.serve(
    {
      hostname: "127.0.0.1",
      port: 0,
      signal: controller.signal,
      onListen: ({ port }) => {
        expectedOrigin = `http://127.0.0.1:${port}`;
        writeStderr(
          `Open this local form to provide a read-only GitHub token for ${options.repo}:\n  ${expectedOrigin}\n` +
            `Create token URL:\n  ${patUrl}\n` +
            `Important: on GitHub, select "Only select repositories" -> ${options.repo} (Contents: Read-only) before generating.\n`,
        );
        options.onReady?.(expectedOrigin);
        if (shouldOpenBrowser) {
          void launchBrowser(expectedOrigin);
        }
      },
    },
    async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/") {
        return new Response(renderFormHtml(options.repo, patUrl, state), {
          status: 200,
          headers: securityHeaders(),
        });
      }
      if (request.method === "POST" && url.pathname === "/submit") {
        const origin = request.headers.get("origin");
        if (origin !== expectedOrigin) {
          await request.body?.cancel();
          return new Response("Invalid origin.", {
            status: 400,
            headers: { "Cache-Control": "no-store" },
          });
        }
        const rawBody = await request.text();
        if (rawBody.length > 4096) {
          return new Response("Payload too large.", {
            status: 400,
            headers: { "Cache-Control": "no-store" },
          });
        }
        const form = new URLSearchParams(rawBody);
        const presentedState = form.get("state") ?? "";
        if (!constantTimeEqual(presentedState, state)) {
          return new Response("Invalid CSRF state.", {
            status: 400,
            headers: { "Cache-Control": "no-store" },
          });
        }
        const candidate = (form.get("token") ?? "").trim();
        if (!isValidGitHubToken(candidate)) {
          return new Response(
            "Invalid GitHub token format. Expected github_pat_ or ghp_.",
            {
              status: 400,
              headers: { "Cache-Control": "no-store" },
            },
          );
        }
        if (!settled) {
          settled = true;
          resolveToken(candidate);
          setTimeout(() => controller.abort(), 50);
        }
        return new Response(
          "<!doctype html><html><body><h1>Saved</h1><p>Token captured in memory and will be stored write-only in Bunny. You may close this tab.</p></body></html>",
          {
            status: 200,
            headers: securityHeaders(),
          },
        );
      }
      await request.body?.cancel();
      return new Response("Not found.", {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    },
  );

  try {
    return await resultPromise;
  } finally {
    clearTimeout(timer);
    controller.abort();
    await server.finished.catch(() => {});
  }
}
