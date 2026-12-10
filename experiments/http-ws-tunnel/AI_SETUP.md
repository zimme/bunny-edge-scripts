# AI Setup Runbook for the Bunny Rendezvous Probe

Use this runbook to prepare a small, temporary GitHub repository for one
Standalone Edge Script. The script sends a fixed-size echo challenge over a
connector WebSocket. The script has no local origin or HTTP forwarding.
[Probe behavior and protocol](README.md) describe the application limits.

## Prepare a separate repository

Use Git, a POSIX shell, and the Deno version in the source repository's
`.tool-versions`. Local monorepo checks use the Compose development container.
For the later hosted test, the user needs a Bunny account with Edge Scripting,
access to authorize Bunny's GitHub app for the test repository, and a private
terminal with Deno and curl. Use Bunny's assigned test hostname and its HTTPS
certificate for the experiment.

Agree on the test repository owner, name, visibility (prefer private), and
deployment branch before publishing the prepared source. From a checkout at a
reviewed upstream commit containing this runbook, export the probe to a new
sibling directory. The archive uses committed files, including the isolated
lockfile, and records the full source commit for repeatable refreshes.

<!-- cspell:ignore mktemp -->

```sh
(
  set -eu
  revision=$(git rev-parse --verify HEAD^{commit})
  probe_tree="$revision:experiments/http-ws-tunnel"
  git cat-file -e "$revision:experiments/http-ws-tunnel/edge/standalone.ts"
  archive=$(mktemp)
  trap 'rm -f "$archive"' 0
  git archive --format=tar --output="$archive" "$probe_tree"
  mkdir ../bunny-rendezvous-probe-test
  tar -xf "$archive" -C ../bunny-rendezvous-probe-test
  git show "$revision:LICENSE" > ../bunny-rendezvous-probe-test/LICENSE
  git show "$revision:.tool-versions" |
    awk '$1 == "deno"' > ../bunny-rendezvous-probe-test/.tool-versions
  printf 'https://github.com/zimme/bunny-edge-scripts/tree/%s/experiments/http-ws-tunnel\n' \
    "$revision" > ../bunny-rendezvous-probe-test/SOURCE
)
```

From that new directory, run the following without runtime credentials. Review
the tracked files and commit the source, lockfile, license, and provenance.
`generated/` is ignored and produced at build time. Push only to the agreed test
repository and branch. Refresh from another reviewed commit in a fresh directory
and review the resulting source and lockfile diff.

```sh
deno install --frozen
deno task check
deno task test
deno task build
```

## Human checkpoint for Bunny Git integration

Stop here for human deployment. Connecting an existing repository can write a
GitHub Actions workflow and trigger a live deployment immediately. The user
creates a fresh Standalone script, authorizes the GitHub app for the test
repository, chooses **Existing Repository**, and selects the prepared source
branch. Confirm the generated workflow uses a Deno version compatible with the
one recorded in the test repository and the settings below.
[Bunny GitHub integration](https://bunny.net/docs/scripting/github-integration)

| Git integration setting | Value                   |
| ----------------------- | ----------------------- |
| Project root            | Repository root         |
| Install command         | `deno install --frozen` |
| Build command           | `deno task build`       |
| Entry file              | `generated/script.ts`   |

In the Bunny dashboard, open the Standalone script's linked test Pull Zone and
enable **WebSockets** under **General** before starting the connector.
[Bunny WebSocket setup](https://bunny.net/docs/scripting/websockets#enabling-websockets)

Set `TUNNEL_PROBE_HOSTNAME` as a Bunny Environment Variable using the assigned
hostname only, without scheme, port, or path. Use this same public hostname in
both client URLs below. In Bunny Environment Secrets, set two fresh independent
random values with 32–256 URL-safe characters each (for example, two separately
generated 64-character hexadecimal strings).

| Bunny Environment Secret       | Role                                 |
| ------------------------------ | ------------------------------------ |
| `TUNNEL_PROBE_CONNECTOR_TOKEN` | `GET /__probe/connect` via WebSocket |
| `TUNNEL_PROBE_VIEWER_TOKEN`    | `GET /__probe` via HTTPS             |

Keep runtime tokens in Bunny and in the user's private client environment. Keep
them out of source, GitHub, command arguments, URLs, logs, screenshots, chat,
and agent-controlled terminals. Each client needs only its own token. If Bunny's
integration configures deployment credentials for GitHub Actions, those
authorize deployment only. Once the configuration is in place, confirm the
intended revision is active before testing. A script without valid configuration
fails closed.
[Bunny Environment Secrets](https://bunny.net/docs/scripting/secrets)

## Bounded hosted test in private terminals

Set the public `TUNNEL_PROBE_HOSTNAME` in each terminal. Supply each role's
token via the user's private environment with shell tracing off. Run from the
prepared repository. Never reuse DDNS or production credentials.

1. With the connector stopped, send a body-free HTTPS `GET /__probe` without
   authorization and expect `401`. Then use the viewer command below. Expect a
   probe-generated `503` with `No connector in this isolate`.
2. Run the connector for up to seven minutes overall. Stop if it cannot register
   within one minute. Record registration time, `isolateId`, and `sessionId`;
   the connector prints only public registration metadata.

   ```sh
   deno run --allow-net="$TUNNEL_PROBE_HOSTNAME:443" \
     --allow-env=TUNNEL_PROBE_CONNECTOR_TOKEN connector/main.ts \
     "wss://$TUNNEL_PROBE_HOSTNAME/__probe/connect"
   ```

3. From the same network, then optionally from one other known network, send up
   to five sequential viewer requests per network, at least two seconds apart.
   Record UTC times, status, body size, and `x-probe-request-id`,
   `x-probe-isolate-id`, and `x-probe-session-id` when present. Compare IDs with
   connector registrations. The command passes the header on standard input and
   reports response metadata without printing the body. For a `503`, the user
   can inspect the reason privately by printing the body on that request (remove
   `--output /dev/null`).

   ```sh
   printf 'Authorization: Bearer %s\n' "${TUNNEL_PROBE_VIEWER_TOKEN:?}" |
     curl --disable --silent --show-error --max-time 8 \
       --header @- --dump-header - --output /dev/null \
       --write-out 'status=%{http_code} bytes=%{size_download}\n' \
       "https://$TUNNEL_PROBE_HOSTNAME/__probe"
   ```

4. If the connector stays registered, check for a new session near five minutes
   after the first registration. Run up to five more sequential viewer requests
   after rotation. An earlier registration change is evidence of a reconnect;
   record its time separately. Press Ctrl-C by the overall deadline. After 30
   seconds, send one final authenticated viewer request with the connector off
   and expect a probe-generated `503`. A `503` from the last registered instance
   confirms that instance no longer has the connector. If the request reaches a
   different instance, record cleanup as unobserved.

A `200` with 32 bytes and matching instance and session IDs demonstrates hosted
echo for that sampled request. A probe-generated `503` saying
`No connector in this isolate` during an active registration is a routing miss
when the instance IDs differ; the same ID can occur while a session is opening
or closing. If all samples miss, registration may have succeeded but hosted
rendezvous is unobserved. Repeated successful samples still give no affinity
guarantee, including within a single region.

Missing registration, an unexpected `401` or `421` on an authenticated request,
a `504`, or a `200` with wrong length or IDs is a failure for that step.
Classify `429` as capacity and distinguish platform errors from probe responses
using the probe headers and reason. Record mixed results, including an
unobserved rotation or cleanup, and stop at the request and time bounds.

## Safe AI handoff and teardown

Share only the following non-secret fields. Use status or counts when any
diagnostic contains sensitive material. Leave raw logs, headers other than the
listed probe IDs, response bodies, and credentials in the private environment.

```text
SAFE AI HANDOFF
Repository and branch:
Source and deployed commits:
Public test hostname:
Setup and deployment status:
Registration, rotation and stop times (UTC), instance and session IDs:
Viewer results by network label: UTC, status, byte count, probe IDs, outcome:
Teardown status:
```

The user stops all connectors, removes the temporary script and its secrets or
disables its deployment and removes the secrets, and removes the Bunny
integration's access and deployment credentials for the test repository. If the
linked Pull Zone remains, disable WebSockets there if enabled for this test.
Clear the client credentials from the private environment. Confirm the temporary
endpoint no longer serves the probe. Retain the sanitized results and source
commit for comparison.
