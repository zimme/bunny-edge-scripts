---
name: change-deployment
description: Modify or review Dev Container, Docker Compose, GitHub Actions, GHCR OCI publishing, GitOps deployment, or release workflows.
---

# Change deployment

1. Identify the boundary being changed: local/CI Dev Container, GHCR OCI v1.1
   artifact publishing, GitHub Release binary/bundle packaging, or consumer
   GitOps IaC template.
2. Keep GitHub workflows thin. The Dockerfile and Compose `development` service
   define the pure-Deno environment (`deno`, `gh`, `copilot`, `oras`,
   `shellcheck`) with no Node/npm/tsc and no Dev Container Features.
3. Preserve exact tool versions in `.tool-versions` and SHA-pinned GitHub
   Actions and container images.
4. Keep `dist/` and `.release/` generated; never hand-edit generated artifacts.
5. Never publish, release, push, or mutate Bunny resources without explicit user
   authorization. Prefer `deno task publish:dry-run` during validation.
6. Preserve ComVer (`X.Y.0`) lockstep versioning across `packages/*/deno.json`,
   `packages/bunny-edge-scripts/src/version.ts`, and
   `examples/iac-repo/bunny-edge-scripts.json`.
7. Run `deno task validate` inside the Dev Container before handoff.
