# Implementation Proposals (RFCs)

RFCs specify non-trivial runtime, protocol, and tooling contracts derived from
accepted ADRs in [`docs/decisions/`](../decisions/README.md) and map every
invariant to verification evidence.

## Index

| ID                                                         | Title                                                           | Status        | Implements |
| ---------------------------------------------------------- | --------------------------------------------------------------- | ------------- | ---------- |
| [RFC-0001](RFC-0001-ddns-http-and-bunny-dns-contract.md)   | DDNS HTTP Request, Subrequest Budget, And Bunny DNS Contract    | `implemented` | `ADR-0001` |
| [RFC-0002](RFC-0002-gitops-oci-and-declarative-iac-cli.md) | Pull-Based GitOps, GHCR OCI Artifacts, And Unified Operator CLI | `implemented` | `ADR-0004` |

`scripts/check_docs.ts` validates RFC filenames, frontmatter, required sections,
ADR references, and this index table.
