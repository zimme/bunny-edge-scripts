# Contributing

Thanks for helping keep this small and useful.

## Development

The development environment is pure-Deno and Docker Compose-native (containing
`deno`, `gh`, `copilot`, `oras`, and `shellcheck`).

```sh
sh .devcontainer/initialize.sh
docker compose -f .devcontainer/compose.yaml up --build --detach --wait development
docker compose -f .devcontainer/compose.yaml exec --user vscode development deno task validate
docker compose -f .devcontainer/compose.yaml down
```

Equivalent Deno task aliases:

```sh
deno task devcontainer:up
deno task devcontainer:exec deno task validate
deno task devcontainer:down
```

`deno task validate:fast` runs the fast inner-loop checks. `deno task validate`
is the complete local and CI gate (adding `doctor`, `deno ci`, `commits:check`,
`mutations:check`, `build`, `smoke`, `audit`, and `publish:dry-run`).

## Versioning

This repository uses lockstep
[Compatible Versioning](https://gitlab.com/staltz/comver) (`MAJOR.MINOR.0`),
distributed exclusively via GHCR OCI v1.1 Artifacts and GitHub Releases per
[ADR-0004](docs/decisions/ADR-0004-declarative-iac-gitops-and-ghcr-oci-distribution.md).

Use Conventional Commits. Mark incompatible changes with `!` and a
`BREAKING CHANGE:` footer. Never bypass `.githooks/commit-msg` or
`.githooks/pre-push`, and never hand-edit `CHANGELOG.md`.
