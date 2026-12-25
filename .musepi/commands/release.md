# Release

Release all packages at specified version.

## Arguments

`$ARGUMENTS`: semver version, e.g. `0.7.5`, or `major`/`minor`/`patch`.

## Version

- Last release: latest git tag (`vX.Y.Z`); confirm it matches the `@musepi/*` catalog entries in root `package.json` and `packages/*/package.json`.
- No version: review commits since last tag; choose major/minor/patch; bump.
- `major`/`minor`/`patch`: bump last tag — major `X+1.0.0`; minor `X.(Y+1).0`; patch `X.Y.Z+1`.

## Run

```bash
bun scripts/release.ts $ARGUMENTS
```

Script automatically:
1. Pre-flight: on `main`; clean working dir; requested version greater than the latest `v*` tag.
2. Update every published `package.json` version plus the release-artifact packages `@musepi/desktop-app`, `@musepi/client-core`, `@musepi/mobile`; other private packages keep their version.
3. Regenerate lockfiles.
4. Update CHANGELOGs: `[Unreleased] → [version] - date`.
5. Run `bun run check`.
6. Commit `chore: bump version to <version>` and tag `v<version>`.
7. Push branch and tag atomically to origin.
8. Watch CI until all workflows pass.

## CI failures

CI failure → script exits with error and prints the retry recipe. Commit the fix on `main`, push, wait for the commit's main-push `CI` run to complete successfully, then move the tag with `scripts/release.ts tag`:

```bash
VERSION=<resolved release version, e.g. 0.7.6>
git commit -m "chore: bump version to $VERSION" -m "<what was fixed>"
git push origin main
# Wait until main-push CI for this commit succeeds, then:
bun scripts/release.ts tag v$VERSION
bun scripts/release.ts watch
```

Never hand-run `git tag -f` / `git push --force` onto a commit whose CI is red or still running; `scripts/release.ts tag` enforces that the commit's own main-push `CI` run completed successfully (see `.agents/rules/release.md`). Keep the `chore: bump version to <version>` subject: CI's `concurrency` block recognizes a release run by that subject and gives it a per-sha, never-cancel group. `watch` re-watches CI for the current commit until all checks pass.
