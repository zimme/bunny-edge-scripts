# Review Checklist

- Confirm `bunny-edge-scripts.json` contains zero secret variable names.
- Confirm every artifact reference is `ghcr.io/...` with an exact `sha256:`
  digest.
- Confirm `GITOPS_SELF_SCRIPT_ID` is absent from `GITOPS_ALLOWED_SCRIPT_IDS`.
- Confirm scoped Bunny keys are restricted to exact `EdgeScript` or `DnsZone`
  IDs.
- Confirm the generated `check.yml` workflow pins actions to 40-hex SHAs, sets
  `persist-credentials: false`, and receives zero secrets.
- Confirm DDNS client secrets are delivered only through fixed non-echoing sinks
  and never appear in chat, logs, or shell arguments.
