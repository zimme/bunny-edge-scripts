---
name: code-review
description: Review pull requests and diffs in bunny-edge-scripts for DDNS security boundaries, Bunny DNS safety, documentation drift, and test gaps.
---

# Code review

Read root `AGENTS.md`, `GOVERNANCE.md`, `docs/correctness.md`, and the diff.
Verify behavior directly against source files and tests rather than relying on
commit or PR summaries. Load a matching domain skill (`change-ddns-behavior`,
`change-bunny-dns-api`, `change-security-configuration`, `change-deployment`,
`github-actions`, or `correctness-design`) when the diff touches that boundary.

## Triage

Order findings by severity and classify each as:

- **Blocking**: Security, authorization, secret-isolation, DNS-mutation,
  correctness, lifecycle, package-compatibility, or documentation-drift defects
  that break an invariant or hide failure behavior.
- **Advisory**: Optional maintainability or clarity improvements that carry no
  correctness or security risk.

Do not repeat checks already guaranteed by `deno task validate` or emit
speculative style comments. Say explicitly when no findings remain and list any
residual test gaps.

## Security And Runtime Checklist

1. **DDNS HTTP and auth boundaries**: Verify HTTPS enforcement, query-credential
   rejection, constant-time Basic Auth against `DDNS_CLIENTS`, legacy secret
   variable rejection, and explicit `myip` / `ip` / `myip6` parameter checks
   (never trusting forwarding headers for DNS updates).
2. **Authorization and zone scope**: Verify deny-over-allow evaluation,
   intersection of global and client policies, `DDNS_ZONE_IDS` strict lookup
   without discovery fallback, and fail-closed `isHostnameAllowed` behavior.
3. **Bunny DNS and Edge Scripting limits**: Verify `redirect: "error"` on every
   Bunny API request, cancellation of unconsumed response bodies, read-phase
   subrequest preflight and `numhost` mapping, write-phase budget reservation,
   and `multiRecordMode: "reject"` safety.
4. **Secret isolation and packaging**: Confirm zero secrets in logs, errors,
   fixtures, examples, or generated output; preserve `SAFE AI HANDOFF` and
   private-terminal boundaries; verify `.d.ts` declaration parity and npm
   artifact allowlists.
5. **Prose and governance checks**: When Markdown or skills change, verify rules
   in `docs/AGENTS.md` (one home per fact, current-reality-only prose, valid
   relative links and heading anchors, and no em dashes outside code blocks).

## Reporting

Report actionable findings with file and line references, severity, and concrete
impact. Include exact commands run and state any check that could not run.
