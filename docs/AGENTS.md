# Documentation Instructions

This file governs edits to documentation across the repository and applies
alongside the root [`AGENTS.md`](../AGENTS.md).

## One Home Per Fact

Keep each durable fact in one authoritative document and link there from other
documents instead of duplicating rules, schemas, or command tables.

| Document                                                                          | Owns                                                                                                  | Does Not Own                                               |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| [`AGENTS.md`](../AGENTS.md)                                                       | Standing agent rules, skill routing, validation entry points, and repository invariants               | Detailed threat models, worked tutorials, or ADR rationale |
| [`GOVERNANCE.md`](../GOVERNANCE.md)                                               | Human maintainer authority vs. AI agent autonomy and stop conditions                                  | Package API docs or CI command details                     |
| `docs/AGENTS.md`                                                                  | Documentation ownership boundaries, prose rules, and ADR/RFC/Experiment lifecycles                    | Product security rules or runtime behavior                 |
| [`README.md`](../README.md)                                                       | Repository overview, package catalog, quick-start links, and high-level security summary              | Full env var tables, CLI flag specs, or internal RFCs      |
| [`SECURITY.md`](../SECURITY.md)                                                   | Threat model, vulnerability reporting, client credential boundaries, and operational guidance         | Release procedures or architectural decision history       |
| [`packages/bunny-ddns/README.md`](../packages/bunny-ddns/README.md)               | Runtime API, environment variables, DynDNS HTTP endpoints, response codes, and `inadyn` setup         | Scaffold CLI flags or monorepo governance                  |
| [`packages/create-bunny-ddns/README.md`](../packages/create-bunny-ddns/README.md) | Generator CLI flags, programmatic API, deployment modes, and private provisioning instructions        | Runtime DynDNS handler internals                           |
| [`docs/correctness.md`](correctness.md)                                           | Correctness contract, boundary validation, functional core vs. HTTP shell, and mutation witness rules | Product quick-starts or release checklists                 |
| [`docs/decisions/`](decisions/README.md)                                          | Durable MADR records (`ADR-NNNN-*.md`) capturing choices and reconsideration criteria                 | Routine bug fixes, task plans, or changelogs               |
| [`docs/rfcs/`](rfcs/README.md)                                                    | Numbered implementation specs (`RFC-NNNN-*.md`) with invariants, states, effects, and evidence        | Speculative ideas without an accepted ADR                  |
| [`docs/experiments/`](experiments/README.md)                                      | Isolated hypothesis-driven probes (`EXP-NNNN-*.md`) and retirement records                            | Production runtime packages or release artifacts           |

## Writing Rules

- **Describe current reality only**: State how the system works today. Do not
  narrate development history, pull request numbers, or phrases such as
  "previously", "now", or "newly added" outside historical ADR/Experiment
  evidence sections.
- **No em dashes in prose**: Use colons, commas, parentheses, or separate
  sentences instead of em dashes (`—`) outside fenced code blocks and inline
  code.
- **Valid relative links and anchors**: Link to files using relative paths and
  verify `#heading-anchor` fragments match real headings. Directory links
  resolve to that directory's `README.md`.
- **No secrets or generated outputs**: Never commit real Bunny API keys,
  `DDNS_CLIENTS` secrets, tokens, or hand-edited `dist/` or `generated/` files.
- **Formatting and linting**: Wrap prose at 80 columns (`deno fmt`), use
  language tags on every fenced code block, avoid hard tabs and trailing
  whitespace, and end every file with a single trailing newline.
- **Automated validation**: `scripts/check_docs.ts` enforces formatting rules,
  links, heading anchors, frontmatter schemas, index synchronization, example
  drift, `.d.ts` declaration sync, and stale branding checks.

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
