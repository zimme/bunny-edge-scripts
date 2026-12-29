# Agent Skills

Project-specific Agent Skills live in `.agents/skills/`. Each skill contains the
focused workflow and OpenAI interface metadata used by compatible coding agents.
`AGENTS.md` remains the canonical repository-wide instruction source.

## Available skills

- `change-bunny-dns-api`: Bunny zone discovery, record matching, mutation
  payloads, pagination, and subrequest budgets.
- `change-ddns-behavior`: DDNS parsing, authentication, hostnames, addresses,
  response codes, and record update behavior.
- `change-deployment`: Dev Containers, Docker Compose, GHCR OCI artifact
  publishing, release workflows, and GitOps deployment.
- `change-security-configuration`: environment configuration that affects
  authorization, scoping, secrets, and transport trust.
- `code-review`: review pull requests and diffs for security, correctness,
  documentation drift, and test gaps.
- `correctness-design`: design and verify trust-boundary invariants, state
  transitions, subrequest budgets, and mutation witnesses.
- `github-actions`: maintain and review GitHub Actions workflows, OpenSSF
  Scorecard, and release pipeline security.
- `setup-bunny-edge-scripts`: scaffold, validate, bootstrap, and upgrade a
  declarative multi-script Bunny Edge Scripts IaC repository.

Load only the skill relevant to the current task. Validate the catalog and its
Claude, Gemini, and Copilot compatibility shims with:

```sh
deno task agents:check
```
