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
   `git commit -S -am "chore(release): 1.0.0"`).
4. After merging:

```sh
git fetch origin main
deno task release:tag 1.0.0
git push origin 1.0.0
```

5. Watch `.github/workflows/publish.yml`:
   - `prepare` verifies tag shape, ComVer history, and manifest parity before
     entering the protected `release` environment.
   - `publish` runs full validation, builds bundles and CLI binaries, pushes OCI
     artifacts via ORAS (`--skip-existing` for retry safety), and attaches SLSA
     attestations.
   - `github-release` creates the GitHub release with attached artifacts and
     generated `CHANGELOG.md`.
6. Never move or reuse a release tag. On partial failure, inspect GHCR and rerun
   the failed job.
