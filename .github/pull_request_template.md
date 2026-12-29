## Summary

Describe the behavior change, linked ADR/RFC (if applicable), and why it is
needed.

## Verification

- [ ] PR title follows Conventional Commits (`feat`, `fix`, `docs`, etc.; `!`
      for incompatible changes)
- [ ] `deno task validate` passes inside the Dev Container
- [ ] Behavior tests and mutation witnesses cover changed security/runtime
      guards (see `docs/correctness.md`)
- [ ] Applicable docs (`README.md`, package docs, `SECURITY.md`, ADRs/RFCs)
      match current reality (`docs/AGENTS.md`)

## Security And Boundary Notes

Call out any changes to authentication, authorization scope, hostname/zone
rules, DNS record mutation behavior, workflow pinning/permissions, or secret
handling.
