---
id: RFC-0000
title: "Template RFC Title"
status: draft
created: YYYY-MM-DD
updated: YYYY-MM-DD
authors:
  - { name: "Author", role: agent }
approvers: []
implements:
  - ADR-0000
depends-on: []
validation: []
---

# RFC-0000: Template RFC Title

## Summary

## Motivation

## Technical Design

### Invariants And Representation

State what must always hold, what invalid inputs or configurations are rejected,
and what boundary checks or types enforce those invariants.

### States And Transitions

Specify request, budget, or lifecycle states, guards, permitted and rejected
transitions, and retry or idempotency behavior.

### Effects And Failure Recovery

Identify external I/O, credentials, exact targets, partial mutation failure
modes, response body cleanup, and reconciliation guarantees.

### Evidence

Map each invariant and failure mode to deterministic unit tests, mutation
witnesses, and validation tasks.

## Acceptance Criteria

- [ ] Criteria item

## Validation

```sh
deno task validate
```

## References
