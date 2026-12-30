# Releasing

`bunny-edge-scripts` uses lockstep
[Compatible Versioning](https://gitlab.com/staltz/comver) (`MAJOR.MINOR.0`). A
pushed signed annotated `MAJOR.MINOR.0` tag (or prerelease `MAJOR.MINOR.0-rc.N`)
is the only release trigger.

Artifacts are published exclusively to:

- **GHCR OCI v1.1 Artifacts**:
  - `ghcr.io/zimme/bunny-edge-scripts-ddns:<version>` (`@sha256:<digest>`)
  - `ghcr.io/zimme/bunny-edge-scripts-gitops:<version>` (`@sha256:<digest>`)
  - `ghcr.io/zimme/bunny-edge-scripts-gitops-core:<version>`
    (`@sha256:<digest>`): standalone plain-ESM Web-Standards core bundle (no
    `@bunny.net/edgescript-sdk` or `node:` imports)
- **GitHub Releases**: prebuilt `.js` bundles (`bunny-ddns.js`,
  `bunny-gitops.js`, `bunny-gitops-core.js`), multi-platform compiled
  `bunny-edge-scripts` CLI binaries (`bunny-edge-scripts` and target-suffixed
  Linux, macOS, and Windows binaries), `SHA256SUMS`, `oci-digests.json`, and
  generated `CHANGELOG.md`.

Both OCI artifacts and release assets receive SLSA build provenance via
`actions/attest`.

## Release Checklist

1. Confirm `main` is current, clean, and passing `CI`, `CodeQL`, `Scorecard`,
   and Dependency Review.
2. Run `deno task release:prepare <version>` (updates lockstep versions across
   all three `packages/*/deno.json`,
   `packages/bunny-edge-scripts/src/version.ts`, and
   `examples/iac-repo/bunny-edge-scripts.json`, then runs `deno task validate`).
3. Commit and merge the release commit to `main` (e.g.
   `git commit -S -am "chore(release): 1.0.0"`), then wait for
   `.github/workflows/ci.yml` on that exact `main` commit to succeed. Pushing to
   `main` validates, builds all target binaries and bundles, writes `build.json`
   via `deno task release:stage-inputs`, and uploads the immutable
   `release-inputs-<sha>-<attempt>` Actions artifact for 30 days.
4. Confirm the GitHub `release` environment requires human review and restricts
   deployments to `*.*.0` and `*.*.0-rc.*` tags.
5. After `CI` passes on `main`, tag and push:

```sh
git fetch origin main
deno task release:tag 1.0.0
git push origin 1.0.0
```

6. Watch `.github/workflows/publish.yml` (promotes verified CI artifacts without
   rebuilding):
   - `prepare` verifies tag shape, ComVer history, manifest parity, and the
     passing `main` CI artifact digest before requesting human review, posting a
     summary to the workflow run.
   - `publish` waits for human approval in the protected `release` environment,
     re-verifies the exact same CI artifact ID and SHA-256 digest (rejecting any
     change since preflight), publishes the already-built OCI artifacts via ORAS
     (`--skip-existing` for retry safety), and attaches SLSA attestations.
   - `github-release` creates the GitHub release with the verified assets,
     `build.json`, `oci-digests.json`, and generated `CHANGELOG.md`.
7. Never move or reuse a release tag. If `release-inputs` expired after 30 days,
   rerun all jobs of `CI` for that `main` commit and wait for success before
   rerunning `publish.yml`. On partial failure after assets are published,
   inspect GHCR and rerun only the failed job.
