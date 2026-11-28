# ADR: Version lines, and the release gate that holds them

- Status: accepted

## English

## 51. Five version lines, and the gate that names the drift

**Contract:** a manifest's version belongs to exactly one named line. `scripts/version-families.ts` is the only place that says which lines exist, which manifests each one contains, which member a lockstep line follows, which tag prefix a release cuts, which outside surfaces that release writes, and whether the line is releasable. The bump script and the gate both read it, so they cannot disagree about the set.

| Line | Members | Releasable | Tag | Surfaces a release writes |
| --- | --- | --- | --- | --- |
| `product` | `packages/*` (except `packages/tui`), `packages/client/*`, bundled plugins, `apps/desktop` | yes | `v<version>` | Rust workspace, napi sentinel, website fallback, changelog |
| `mobile` | `apps/mobile` | yes | `mobile-v<version>` | Android `versionName` / `versionCode` |
| `tui` | `packages/tui` | yes | `tui-v<version>` | none |
| `tooling` | `tools/*` | no | — | — |
| `harmony-shell` | `apps/harmony` | no | — | — |

**Why the product line stays lockstep, and where it stops.** The desktop shell injects its own version into the daemon it spawns (`apps/desktop/electron/daemon.cjs` passes `MUSEPI_VERSION` = `apps/desktop/package.json`'s version), and `shouldRestartDaemon` restarts a daemon whose version differs from the GUI's. Two numbers that must be equal, or the pair restarts each other forever. That, plus the OTA manifest and installer names being keyed to one number, is the whole contract — and it is a contract about **the shell and the engine**, not about every app in the repository.

**Why mobile and the terminal renderer are their own lines.** Neither has a version relationship with the desktop app:

- The Capacitor shell declares no `@musepi/*` dependency; `apps/mobile/scripts/prepare-web-assets.mjs` copies `packages/client-core/dist` into the app's `webDir`. It reads `update-manifest.json` only to show release notes, and Capgo drives the install. Its real version is Android's `versionName`/`versionCode` pair, which is what an installed app and the store report.
- `@musepi/pi-tui` is a library the engine imports. A library's version is not contractually equal to its consumer's; elsewhere in the ecosystem it never is.

Tying them to the product line meant every client change renumbered and republished three artefacts, and every mobile change forced a desktop release. That is a policy cost with no contract behind it.

**Why the release glob was the defect.** `scripts/release.ts` carried its own glob list and a `private` filter. Bundled plugins live at `packages/coding-agent/src/plugins/*/*`, which no `packages/*` pattern reaches, and both that directory and `packages/client/*` are private while still being bundled into the shipped renderer — so the filter skipped them too. The result was eighty manifests frozen at `0.7.7` across fourteen releases while the app moved to `0.7.9`, and the plugin list shows those numbers to the user.

**Why the anchor is explicit, and why every manifest has one owner.** The bulk of the product line is bundled plugins, so a bump that skips their nested glob leaves them in the majority; any rule that converges on the largest group would drag the shipped app backwards. The anchor names the member that represents the line. Separately, `packages/*` reaches `packages/tui`, so a family that selects a directory tree lists what it hands over (`excludes`), and the gate refuses a manifest claimed by two lines — the split's first attempt put `packages/tui` in both, and whichever release ran renumbered it away from the other.

**Why the tag is checked against the line.** Artefact names come from the manifest while download URLs, the OTA feed and the comparison link come from the tag. A tag naming another version ships a build whose own `app.getVersion()` disagrees with the feed it is offered by, and the updater reports an update that never goes away. Each line verifies its own tag before building anything (`gui-release.yml` and `mobile-release.yml` both run `version_gate` first), and the mobile gate additionally cross-checks `versionName` in `build.gradle`, because that file — not the manifest — is what the APK reports.

**Not copied from the reference repositories.** dsh splits publication into independent families because its vendored framework advances on upstream's schedule and its native packages need a separate toolchain and per-architecture builders. MusePi has no vendored framework and one native toolchain, so those lines would add release surface with no owner. What does carry over is dsh's actual lesson: a family states its own version baseline, tag prefix, publish set and ordering, and the release tool branches on the family rather than on inline conditionals. KiroCrew passes the version into reusable workflows as an input, which matters when one release fans out into nightly and tagged builds of the same artefacts; MusePi builds each surface once per tag, so the manifest already is that input.

## 中文

## 51. 五条版本线，以及点名漂移的门禁

**契约：**一个 manifest 的版本**只**属于一条具名版本线。`scripts/version-families.ts` 是唯一说明「有哪些线、每条线包含哪些 manifest、lockstep 线跟随哪个成员、发版切什么 tag 前缀、发版还写哪些外部表面、该线是否可发布」的地方。bump 脚本与门禁都读它，因此二者不可能对集合产生分歧。

| 版本线 | 成员 | 可发布 | tag | 发版写入的外部表面 |
| --- | --- | --- | --- | --- |
| `product` | `packages/*`（除 `packages/tui`）、`packages/client/*`、bundled 插件、`apps/desktop` | 是 | `v<version>` | Rust workspace、napi sentinel、站点兜底版本、changelog |
| `mobile` | `apps/mobile` | 是 | `mobile-v<version>` | Android `versionName` / `versionCode` |
| `tui` | `packages/tui` | 是 | `tui-v<version>` | 无 |
| `tooling` | `tools/*` | 否 | — | — |
| `harmony-shell` | `apps/harmony` | 否 | — | — |

**产品线为什么保持 lockstep，以及它到哪儿为止。** 桌面外壳会把自己 `package.json` 的版本注入它拉起的 daemon（`apps/desktop/electron/daemon.cjs` 传 `MUSEPI_VERSION`），而 `shouldRestartDaemon` 会重启版本与 GUI 不一致的 daemon。两个必须相等的数字，否则彼此无限重启。再加上 OTA manifest 与安装包文件名都挂在同一个数字上，这就是全部契约——而它是**外壳与引擎之间**的契约，不是「仓库里每个 app」的契约。

**移动端与终端渲染器为什么各自成线。** 两者与桌面应用都没有版本关系：

- Capacitor 外壳没有声明任何 `@musepi/*` 依赖；`apps/mobile/scripts/prepare-web-assets.mjs` 把 `packages/client-core/dist` 拷进应用的 `webDir`。它读 `update-manifest.json` 只为展示发布说明，安装由 Capgo 驱动。它真正的版本是 Android 的 `versionName`/`versionCode` 对——已安装应用与商店报的就是它。
- `@musepi/pi-tui` 是引擎 import 的库。库的版本从不与消费者的版本约定相等；别处生态里也从不如此。

把它们绑在产品线上，意味着每次客户端改动都要给三套产物改号并重新发布，每次移动端改动都逼出一次桌面发布。这是没有契约支撑的政策成本。

**发版用的 glob 才是缺陷所在。** `scripts/release.ts` 自带一份 glob 和一个 `private` 过滤。bundled 插件位于 `packages/coding-agent/src/plugins/*/*`，任何 `packages/*` 模式都够不到；而该目录与 `packages/client/*` 虽然 private，却被打进出货的渲染层——于是过滤器也跳过了它们。结果是十四个版本里八十个 manifest 冻在 `0.7.7`，而应用已经走到 `0.7.9`，插件列表还把这些数字展示给用户。

**锚点为什么必须显式，以及每个 manifest 为什么只能有一个归属。** 产品线里占比最大的是 bundled 插件，跳过嵌套 glob 的那次 bump 会让插件成为多数；任何「向最大群体收敛」的规则都会把出货的应用拖回旧版本。锚点指明代表该线的那个成员。另外，`packages/*` 会够到 `packages/tui`，因此选择整棵目录树的族必须列出自己交还出去的成员（`excludes`），门禁也拒绝被两条线同时认领的 manifest——拆分的第一版正是让 `packages/tui` 同时属于两条线，谁发版谁就把它改到对方的版本上。

**tag 为什么要与线对齐校验。** 产物名来自 manifest，而下载 URL、OTA feed 与对比链接来自 tag。指向别的版本的 tag 会产出「自身 `app.getVersion()` 与提供它的 feed 不一致」的构建，更新器表现为永不消失的更新提示。每条线在构建任何东西之前校验自己的 tag（`gui-release.yml` 与 `mobile-release.yml` 都先跑 `version_gate`），移动端还额外交叉校验 `build.gradle` 里的 `versionName`——因为 APK 报的是它，不是 manifest。

**没有照搬参考仓库的部分。** dsh 把发布拆成独立族，因为它的 vendored 框架跟随上游节奏、native 包需要独立工具链与逐架构构建。MusePi 没有 vendored 框架、只有一条 native 工具链，凭空造这些线只会增加无人负责的发版面。真正被继承的是 dsh 的实质教训：一个族自带版本基线、tag 前缀、发布集合与顺序，发布工具按族分派，而不是在脚本里堆内联条件。KiroCrew 把版本作为输入传给 reusable workflow，这在一次发版分叉成 nightly 与 tag 两批同产物构建时有用；MusePi 每种产物对每个 tag 只构建一次，manifest 本身就是那个输入。
