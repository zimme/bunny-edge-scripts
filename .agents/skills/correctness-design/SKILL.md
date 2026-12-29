---
name: correctness-design
description: Design and verify trust-boundary invariants, state transitions, subrequest budgets, partial-effect safety, and mutation witnesses before changing runtime or generator code.
---

# Correctness Design

Read `GOVERNANCE.md`, `docs/correctness.md`, and the governing ADR or RFC under
`docs/decisions/` and `docs/rfcs/` before modifying runtime, generator, or
validation-script boundaries.

1. **Confirm ADR and RFC scope**: Verify the proposed change stays within
   accepted ADRs. Author or update an RFC under `docs/rfcs/` (including
   `Invariants And Representation`, `States And Transitions`,
   `Effects And Failure Recovery`, and `Evidence`) when changing protocol or
   security contracts.
2. **Validate at trust boundaries**: Parse untrusted environment variables, HTTP
   request inputs, Bunny API JSON payloads, and CLI flags into explicit
   validated representations. Fail closed on blank, malformed, or ambiguous
   inputs without leaking secret material in error messages.
3. **Separate planning from I/O**: Keep zone selection, hostname authorization,
   and DNS record planning pure before issuing Bunny API writes. Enforce
   `redirect: "error"` and cancel unconsumed response bodies on every HTTP call.
4. **Budget and partial-effect safety**: Preflight read and write subrequest
   counts against Bunny's 50-subrequest ceiling (`numhost` before any write).
   Preserve idempotent drift reconciliation when partial write failures return
   `911`.
5. **Pair tests with mutation witnesses**: Add boundary and failure tests in
   `packages/*/tests/` or `scripts/*_test.ts`. Whenever adding, relocating, or
   changing a critical DDNS security guard, update `scripts/check_mutations.ts`
   so a disabled guard fails a targeted witness test.
6. **Verify end-to-end**: Run focused tests, `deno task mutations:check`, and
   `deno task validate` inside the Dev Container, reporting exact observed
   results and residual risks.
