# Documentation Instructions

This file governs edits to documentation across the repository and applies
alongside the root [`AGENTS.md`](../AGENTS.md).

## One Home Per Fact

Keep each durable fact in one authoritative document and link there from other
documents instead of duplicating rules, schemas, or command tables.

| Document                                                                            | Owns                                                                                                  | Does Not Own                                               |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| [`AGENTS.md`](../AGENTS.md)                                                         | Standing agent rules, skill routing, validation entry points, and repository invariants               | Detailed threat models, worked tutorials, or ADR rationale |
| [`GOVERNANCE.md`](../GOVERNANCE.md)                                                 | Human maintainer authority vs. AI agent autonomy and stop conditions                                  | Package API docs or CI command details                     |
| `docs/AGENTS.md`                                                                    | Documentation ownership boundaries, prose rules, and ADR/RFC/Experiment lifecycles                    | Product security rules or runtime behavior                 |
| [`README.md`](../README.md)                                                         | Repository overview, package catalog, quick-start links, and high-level security summary              | Full env var tables, CLI flag specs, or internal RFCs      |
| [`SECURITY.md`](../SECURITY.md)                                                     | Threat model, vulnerability reporting, client credential boundaries, and operational guidance         | Release procedures or architectural decision history       |
| [`packages/bunny-ddns/README.md`](../packages/bunny-ddns/README.md)                 | Runtime API, environment variables, DynDNS HTTP endpoints, response codes, and `inadyn` setup         | CLI flags or monorepo governance                           |
| [`packages/bunny-gitops/README.md`](../packages/bunny-gitops/README.md)             | GitOps webhook core, OCI pull invariants, and Edge Script reconciler environment variables            | DDNS handler internals or monorepo governance              |
| [`packages/bunny-edge-scripts/README.md`](../packages/bunny-edge-scripts/README.md) | Unified operator CLI commands, `--bunny-profile`, and secret delivery sinks                           | Runtime DynDNS handler internals                           |
| [`docs/correctness.md`](correctness.md)                                             | Correctness contract, boundary validation, functional core vs. HTTP shell, and mutation witness rules | Product quick-starts or release checklists                 |
| [`docs/decisions/`](decisions/README.md)                                            | Durable MADR records (`ADR-NNNN-*.md`) capturing choices and reconsideration criteria                 | Routine bug fixes, task plans, or changelogs               |
| [`docs/rfcs/`](rfcs/README.md)                                                      | Numbered implementation specs (`RFC-NNNN-*.md`) with invariants, states, effects, and evidence        | Speculative ideas without an accepted ADR                  |
| [`docs/experiments/`](experiments/README.md)                                        | Isolated hypothesis-driven probes (`EXP-NNNN-*.md`) and retirement records                            | Production runtime packages or release artifacts           |

## Writing Rules

- **Describe current reality only**: State how the system works today. Do not
  narrate development history, pull request numbers, or phrases such as
  "previously", "now", or "newly added" outside historical ADR/Experiment
  evidence sections.
- **No secrets or generated outputs**: Never commit real Bunny API keys,
  `DDNS_CLIENTS` secrets, tokens, or hand-edited `dist/` or `generated/` files.
- **Automated validation**: `deno fmt` wraps prose at 80 columns;
  `scripts/check_docs.ts` enforces Markdown formatting (LF endings, single
  trailing newline, no hard tabs, no trailing whitespace, no consecutive blank
  lines, language-tagged fenced blocks, no em dashes outside code), relative
  links and heading anchors, inline-code repository paths in `AGENTS.md` and
  `.agents/**`, frontmatter schemas, index synchronization, example drift, stale
  branding, and witness parity; `scripts/check_secrets.ts` scans for leaked
  credentials. Trim prose rules once a deterministic gate covers them, and never
  weaken or remove a gate to make documentation pass.

## Decision Records (`docs/decisions/`)

Create an ADR using [`docs/templates/ADR.md`](templates/ADR.md) when a change
selects among meaningful architectural, security, or tooling alternatives that
future maintainers might revisit. Routine fixes inside existing decisions belong
in commits, tests, and RFC updates.

Lifecycle statuses (`status` in YAML frontmatter):

- `draft`: Under discussion, not yet approved by the human maintainer.
- `accepted`: Approved and active. Never edit an accepted ADR to reverse its
  decision; update `updated` only for factual path or reference accuracy.
- `deprecated`: Retired without a single replacement ADR.
- `superseded`: Replaced by a newer ADR (link both via `supersedes` /
  `superseded-by`).

## RFCs (`docs/rfcs/`)

Create an RFC using [`docs/templates/RFC.md`](templates/RFC.md) for significant
protocol, runtime, or security implementations inside the scope of one or more
accepted ADRs (`implements: [ADR-NNNN]`).

Every RFC must include these required sections:

- `Invariants And Representation`
- `States And Transitions`
- `Effects And Failure Recovery`
- `Evidence`

Lifecycle statuses: `draft`, `in-progress`, `implemented`, `superseded`.

## Experiments (`docs/experiments/`)

Create an experiment record using
[`docs/templates/EXPERIMENT.md`](templates/EXPERIMENT.md) before testing
unproven platform assumptions. Keep experiment code isolated from published
packages and consumer scaffolds, record exact evidence limits, and retire
resolved or disproven probes into an ADR or experiment outcome.
