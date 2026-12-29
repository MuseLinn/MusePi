# Changelog and Release

Load before editing release notes, versioning, publishing, or committing a user-facing change.

## Changelog ownership

`packages/coding-agent/CHANGELOG.musepi.md` is the canonical changelog and the release source for the GitHub release body and the generated GitHub Pages changelog. Do not create per-package changelog files. It carries a size budget of about 1 MB: older released sections move verbatim to `packages/coding-agent/CHANGELOG.archive.md` via `scripts/changelog-fragments.ts --archive` (also run automatically by `scripts/release.ts`). The archive is never edited otherwise; the Pages generator merges both files so the site history stays complete. The section being tagged must be in the main file at tag time. Before moving sections, run the changelog checks against the main file; moved sections keep their bytes exactly (released sections are immutable, relocation is not an edit).

In-app and npm bundles ship the generated slim file `packages/coding-agent/CHANGELOG.recent.md` (latest 10 releases, generated via `bun run gen:recent-changelog` and verified by `scripts/verify-generated.ts`) rather than the full main changelog. Both the startup what's-new panel and `/changelog full` point users to `https://muselinn.github.io/MusePi/changelog.html` for the complete history.

For PRs and parallel work, add an independent fragment file under `changelog.d/<slug>.md` (see `changelog.d/README.md`) instead of editing `## [Unreleased]` directly:

```markdown
---
category: 新功能 # 新功能 | 改进 | 修复
---

- **中文标题**：面向用户的中文说明。
  - EN: English title: user-facing English description.
```

`scripts/changelog-fragments.ts --check` (wired into `check:tools`) validates fragment frontmatter, bilingual `- EN:` shape, duplicate titles, and voice. During release, `scripts/release.ts` merges and removes all `changelog.d/*.md` fragments into `## [Unreleased]` before promoting the section (direct `## [Unreleased]` edits remain supported during transition).

New entries filed directly under `## [Unreleased]` use one of three category headings in this order:

```markdown
### 新功能
### 改进
### 修复
```

`新功能` is a capability the user did not have; `改进` changes existing behaviour, ergonomics or performance; `修复` restores behaviour that was supposed to work. Categorizing means moving an existing bullet; do not rewrite its title or body to fit a heading. A bullet directly under `## [Unreleased]`, or under any other heading, fails `bun scripts/check-changelog-categories.ts`. Those headings are the only structure release notes have: `release.ts` renames the section in place, so the categories ship as written, and released sections are immutable — never back-fill categories into them.

Consumers recognize both languages: the what's-new cards, the startup summary and the OTA notes read the Chinese `### 新功能` / `### 改进` / `### 修复` headings above as well as the English `### Added` / `### Changed` / `### Fixed` headings older sections already ship with. Author new entries under the Chinese headings; leave a released section's existing English headings untouched.

`scripts/render-release-notes.ts` is the single source of the GitHub release body across desktop, mobile, HarmonyOS, and TUI releases. For stable releases (`X.Y.Z`), `resolveReleaseScope()` rolls up all contiguous trailing `-beta.N` sections back to the previous stable release (deduplicating bold titles while keeping the newest wording, updating summary counts, compare base tag, `--fetch-contributors` base tag, and `--ota-out`); prerelease (`-beta.N`) releases stay incremental. In-app startup What's New (`selectStartupChangelog()` in `packages/coding-agent/src/utils/changelog.ts`) applies the same stable-to-stable rollup so earlier betas are not dropped at `RECENT_CHANGELOG_ENTRY_LIMIT`.

Entries may carry an inline product tag (`[桌面端]`/`[Desktop]`, `[引擎]`/`[Engine]`, `[移动端]`/`[Android]`/`[Mobile]`, `[鸿蒙]`/`[HarmonyOS]`, `[终端]`/`[TUI]`, e.g. `- **[HarmonyOS] 标题**：...`); untagged entries fall back by headline prefix (`鸿蒙` → HarmonyOS, `安卓`/`手机`/`移动端` → Mobile (Android), `TUI`/`终端` → TUI, otherwise Desktop & Engine). `render-release-notes.ts` accepts `--product <all|desktop|mobile|harmony|tui>` (default `all`), `--group-by-product`, and `--allow-missing-section`:
- With `--product all`, releases spanning two or more products (or with `--group-by-product`) render per-product chapters (`## Desktop & Engine`, `## Mobile (Android)`, `## HarmonyOS`, `## TUI`) with `### New Features` / `### Improvements` / `### Bug Fixes` inside each chapter and a matching Chinese `<details>` mirror (`桌面端与引擎` / `移动端 (Android)` / `鸿蒙 (HarmonyOS)` / `终端 (TUI)`); single-product releases keep the flat-category layout.
- With `--product mobile|harmony|desktop|tui`, output includes only that product's entries and its product-specific `### Downloads` table (emitting a minimal maintenance summary when no product-specific entries match, or when `--allow-missing-section` is passed for an independent shell version not yet in `CHANGELOG.musepi.md`).

The GitHub release page omits the duplicated `# MusePi <version>` H1 and renders English-first: `**What's in this release:** ...` summary, categorized English sections (bolding English leads up to 160 chars), optional omitted notice, a collapsible `<details><summary>中文更新日志（本次发布：...）</summary>` block stripped of nested `- EN:` lines, `### Downloads` table below (including the signed Android release APK `MusePi-<ver>-android-arm64.apk` under `mobile-v<ver>` and the HarmonyOS universal unsigned HAP `MusePi-<ver>-harmony-universal-unsigned.hap` under `harmony-v<ver>`), optional `### Contributors` / `### New Contributors` credits and collapsible `Full PR List (N)` (`--fetch-contributors`, configured by `.github/release.yml`, filtering out bot accounts), and a `**Full Changelog**` comparison footer. Under `--max-chars`, trimming drops (1) `Full PR List`, (2) the collapsible Chinese block, and then (3) English entries from the largest category bucket. By default the renderer requires the tag's `## [version]` section and refuses a mismatched tag (`--tag` alone derives the version, and the desktop workflow passes the app package version so a mismatched tag fails the job), so finalize the changelog before tagging instead of publishing another release's notes. The OTA `update-manifest.json` notes come from the same script (`buildUpdateNotes`) keeping the version heading, Chinese `本次发布：` counts line and categorized entries; the update dialog clamps to about 200 characters, so that head must name the release and its category breakdown. The downloads table, contributor credits, PR list and footer links belong to the release page only. The default repository's full-changelog link points to the generated Pages changelog; a custom repository keeps its GitHub blob link.

`scripts/build-site-changelog.ts` renders every released section (main changelog plus `CHANGELOG.archive.md`) through `listReleaseSections` into the ignored `web/changelog.html`; do not commit that output or hand-maintain a second page. The Pages workflow runs the generator before overlaying `web/`. The newest release starts open, all versions use independent native `details` disclosures, and the expand/collapse-all button keeps `aria-expanded` synchronized. Preserve the nested English entries when changing the renderer.

The what's-new panel counts every top-level bullet in a version and turns the first three bold bullets into highlight cards, so the bold title is the card heading and must stay meaningful on its own. Release tooling normalizes section order and formatting.

Every Chinese bullet has exactly one indented `- EN:` child containing the complete English translation on one line. Do not use a trailing language section. Run `bun run check:changelog-i18n` before release.

Titles describe the user-visible result, not the development process. The first three bold titles in document order become what's-new cards, so put user-facing changes before internal maintenance. Do not include reference-repository provenance, parity language, roadmap codes, cut numbers, review narration, or internal decision history. Mechanism, rationale, rollout, and compatibility details may follow in the body.

Internal issue attribution uses `([#123](https://github.com/MuseLinn/MusePi/issues/123))`; external contributions use the corresponding PR and author link.

## Commands and release

- `bun scripts/changelog-fragments.ts --check` validates `changelog.d/*.md` fragments and runs through `check:tools`; `--archive` moves oldest released sections to `CHANGELOG.archive.md` when the main file exceeds 1 MB.
- `bun run gen:recent-changelog` regenerates `packages/coding-agent/CHANGELOG.recent.md` (latest 10 releases for in-app/npm bundling); `scripts/verify-generated.ts` enforces freshness.
- `bun scripts/check-changelog-categories.ts` checks that every `[Unreleased]` entry is filed under the three categories and runs through `check:tools`.
- `bun scripts/check-changelog-voice.ts` checks unreleased titles and runs through `check:tools`.
- `bun run check:changelog-i18n` checks bilingual entry shape.
- `bun scripts/render-release-notes.ts --tag vX.Y.Z` renders the release body and, with `--ota-out`, the OTA notes; `gui-release.yml`, `mobile-release.yml` (`--product mobile`), and `harmony-release.yml` (`--product harmony`) all call it.
- `bun scripts/check-version-coherence.ts [--family <id> --tag <prefix><version>]` checks workspace version families and release surfaces (including `apps/harmony/AppScope/app.json5` `versionName`/`versionCode` for the `harmony-shell` family).
- `bun run release` performs version bump, changelog finalization, commit, tag, publish, and creation of new unreleased sections. A run that carries a release tag always runs every change surface — never narrow a release run by its diff.
- `bun scripts/release.ts tag <tag> [<sha>]` is the way to move a release tag onto a commit already on main (after a fix landed). It refuses unless that commit's own main-push `CI` run completed successfully; do not hand-run `git tag -f` / `git push --force` onto a commit whose CI is red or still running.
- `bun scripts/release-verify.ts <tag>` (or `--latest`) checks a published release against its expected assets, `update-manifest.json`, release body, the CHANGELOG heading and the website fallback on main; `release.ts` runs it after CI passes for a stable product release, and `release-reconcile.yml` runs it weekly and re-dispatches the TUI upload when missing TUI bundle assets are the only gap.

Run release only when the user requests it. Before release, ensure all user-facing changes since the last release are represented and every changelog check passes. Publication jobs must require their validation gate in both `needs` and `if`; a gate that does not block publication is not a release guarantee. A release request is explicit authorization for the script's normal commit/tag/publish flow; it does not authorize unrelated Git operations.

## npm publishing

- `.github/workflows/npm-publish.yml` is the only npm publishing path. It runs on `workflow_run` when `GUI Desktop Release` succeeds on a stable `v<X.Y.Z>` tag (keeping `npm-publish.yml` as the exact OIDC entrypoint filename for both automatic and manual runs), on non-prerelease `release: published` events (`v<X.Y.Z>` for the product line, `tui-v<X.Y.Z>` for the renderer line), or by `workflow_dispatch` with an explicit tag and `dry_run` (default `true`). Mobile releases (`mobile-v*`), `channel-beta` and all pre-releases never publish to npm.
- The workflow calls `scripts/npm-publish.ts --tag <tag>` (locally `bun run publish:npm:dry -- --tag <tag>` or without a tag for the current product version), followed by `scripts/npm-publish.ts --tag <tag> --verify` to confirm registry visibility. The script refuses a pre-release tag, refuses a tag that disagrees with the version family or any selected package manifest, skips `private` packages, skips every `name@version` already present in the registry (`npm view <name>@<version> version`), and automatically pulls in transitive cross-family workspace dependencies (such as `@musepi/pi-tui`) at their own stable manifest versions ahead of their consumers (refusing private or pre-release cross-family dependencies). `@musepi/pi-coding-agent` declares `"musepi": { "dist": "npm" }` so updaters keep npm/bun installs on npm across major bumps. npm's concurrent-publish E409/EPUBLISHCONFLICT response is also skipped. Never bypass these gates or reuse a version to force a republish: published npm versions are immutable.
- The publish set lives in `scripts/npm-publish.ts` in dependency order: public workspace packages, platform native leaves before the `@musepi/pi-natives` core, then `@musepi/pi-coding-agent` and publishable first-party plugins (a plugin is publishable when its `package.json` is not `private` and carries `repository`/`license`; currently `musepi-memory-musemem`). TypeScript packages publish emitted `dist/types` declarations and resolve `catalog:`/`workspace:` through `bun pm pack`; plugins are built with `tsgo -b` and packed with `lib/` plus their declared `musepi.extensions` entries, and the packed manifest must have resolved dependency specs. `scripts/setup-npm-trust.ts` reads the same list when configuring Trusted Publishing. A package's workspace dependencies must be in the publish set ahead of it; `scripts/npm-publish.test.ts` enforces that closure (the native core is expanded into platform leaves at publish time and listed late).
- The tarball install smoke (`scripts/install-tests/run-ci.sh`) packs the workspace dependency closure of `packages/coding-agent` and `packages/client-core` plus every `packages/client/*` subpackage, discovered by `scripts/install-tests/tarball-packages.ts` rather than a hand-maintained list. It reads the packed archive manifests to build the temporary app's `overrides` and direct-add list, so every workspace package resolves from a local tarball instead of the registry (an unpublished package requested there fails with 404).
- `npm publish --access public --provenance` needs GitHub OIDC (`permissions: id-token: write`). Authentication prefers npm Trusted Publishing (`NPM_TRUSTED_PUBLISHING=true`, configured per package for workflow `npm-publish.yml`, no environment) ahead of the fallback `NPM_TOKEN` secret. For a brand-new npm package name, publish its initial version first and run `npm trust github <pkg> --file npm-publish.yml --repo MuseLinn/MusePi --allow-publish --yes` once. When neither auth mode is configured the publish job fails with an explicit error; because this is a separate workflow, other release workflows are unaffected. Never commit tokens or `.npmrc` credentials.
- Local checks: `bun scripts/npm-publish.ts --dry-run [--tag <tag>]` validates the tag/version and prints the plan (publish / already published / private) without building or publishing; `bun test scripts/npm-publish.test.ts` covers version mismatch refusal, private and already-published skips, tag parsing, and the workflow contract.
