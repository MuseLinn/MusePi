# ADR: Version lines, and the release gate that holds them

- Status: accepted

## English

## 51. Three version lines instead of one, and a gate that names the drift

**Contract:** a manifest's version belongs to a named line. `scripts/version-families.ts` is the only place that says which lines exist, which manifests each one contains, which member a lockstep line follows, and whether a release advances it. The bump script and the gate both read it, so they cannot disagree about the set.

- **`product`** — `packages/*`, `packages/client/*`, `packages/coding-agent/src/plugins/*/*`, `apps/desktop`, `apps/mobile`. One version, released together, anchored on `packages/coding-agent/package.json`.
- **`tooling`** — `tools/*`. Never published, never shipped; it does not move with the product.
- **`harmony-shell`** — `apps/harmony`. Packaged by its own toolchain, ships on its own cadence.

**Why the product line stays lockstep.** Its members are not independent libraries a consumer resolves one at a time; they are one artefact set. The desktop shell and the daemon compare versions at runtime (`shouldRestartDaemon` in `apps/desktop/src/lib/daemon-version.ts` restarts a daemon whose version differs from the GUI's), the OTA manifest is keyed by one version, and the installer names every file after it. Split those and the first symptom is a daemon restart loop or an update prompt that never clears.

**Why the release glob was the defect.** `scripts/release.ts` carried its own glob list and a `private` filter. Bundled plugins live at `packages/coding-agent/src/plugins/*/*`, which no `packages/*` pattern reaches, and both that directory and `packages/client/*` are private while still being bundled into the shipped renderer — so the filter skipped them too. The result was eighty manifests frozen at `0.7.7` across fourteen releases while the app moved to `0.7.9`, and the plugin list shows those numbers to the user.

**Why the anchor is explicit.** The bulk of the product family is bundled plugins, so a bump that skips their nested glob leaves them in the majority. Any rule that converges on the largest group would then drag the shipped app backwards. The anchor names the member that represents the product; `check-version-coherence.test.ts` pins that behaviour.

**Why the tag is checked too.** Artefact names come from the manifest while download URLs, the OTA feed and the comparison link come from the tag. A tag naming another version therefore ships a build whose own `app.getVersion()` disagrees with the feed it is offered by, which the updater reports as an update that never goes away. `check-version-coherence.ts --tag v<version>` refuses that, and `gui-release.yml` runs it as `version_gate` before anything is built; `package_desktop`, `package_mobile` and `publish` all depend on it.

**Not copied from the reference repositories.** dsh splits publication into independent families because its vendored framework advances on upstream's schedule and its native packages need a separate toolchain and per-architecture builders; MusePi has neither, and inventing those lines would add release surface with no owner. KiroCrew passes the version into reusable workflows as an input, which matters when one release fans out into nightly and tagged builds of the same artefacts; MusePi builds each surface exactly once per tag, so the manifest already is that input. What does carry over is the invariant both keep: one version per artefact set, checked rather than assumed.

## 中文

## 51. 三条版本线取代一条，并用门禁点名漂移

**契约：**一个 manifest 的版本属于某条具名版本线。`scripts/version-families.ts` 是唯一说明「有哪些线、每条线包含哪些 manifest、lockstep 线跟随哪个成员、发版是否推进它」的地方。bump 脚本与门禁都读它，因此二者不可能对集合产生分歧。

- **`product`** —— `packages/*`、`packages/client/*`、`packages/coding-agent/src/plugins/*/*`、`apps/desktop`、`apps/mobile`。同一个版本、同一批发版，锚点是 `packages/coding-agent/package.json`。
- **`tooling`** —— `tools/*`。从不发布、从不出货，不随产品移动。
- **`harmony-shell`** —— `apps/harmony`。由自己的工具链打包，按自己的节奏发布。

**产品线为什么保持 lockstep。** 它的成员不是消费者逐个解析的独立库，而是一套产物。桌面外壳与 daemon 会在运行时比较版本（`apps/desktop/src/lib/daemon-version.ts` 的 `shouldRestartDaemon` 会重启版本与 GUI 不一致的 daemon），OTA manifest 只有一个版本键，安装包的文件名全部由它派生。把它们拆开，第一个症状就是 daemon 重启循环或永远消不掉的更新提示。

**发版用的 glob 才是缺陷所在。** `scripts/release.ts` 自带一份 glob 和一个 `private` 过滤。bundled 插件位于 `packages/coding-agent/src/plugins/*/*`，任何 `packages/*` 模式都够不到；而该目录与 `packages/client/*` 虽然 private，却被打进出货的渲染层——于是过滤器也跳过了它们。结果是十四个版本里八十个 manifest 冻在 `0.7.7`，而应用已经走到 `0.7.9`，插件列表还把这些数字展示给用户。

**锚点为什么必须显式。** 产品族里占比最大的是 bundled 插件，因此跳过嵌套 glob 的那次 bump 会让插件成为多数。任何「向最大群体收敛」的规则都会把出货的应用拖回旧版本。锚点指明代表产品的那个成员，`check-version-coherence.test.ts` 锁住这条行为。

**tag 为什么也要校验。** 产物名来自 manifest，而下载 URL、OTA feed 与对比链接来自 tag。因此一个指向别的版本的 tag，会产出「自身 `app.getVersion()` 与提供它的 feed 不一致」的构建，更新器将其表现为永不消失的更新提示。`check-version-coherence.ts --tag v<version>` 拒绝这种情形，`gui-release.yml` 在构建任何东西之前以 `version_gate` 运行它；`package_desktop`、`package_mobile` 与 `publish` 都依赖它。

**没有照搬参考仓库的部分。** dsh 把发布拆成独立族，因为它的 vendored 框架跟随上游节奏、native 包需要独立工具链与逐架构构建；MusePi 两者都没有，凭空造出这些线只会增加无人负责的发版面。KiroCrew 把版本作为输入传给 reusable workflow，这在一次发版分叉成 nightly 与 tag 两批同产物构建时有用；MusePi 每种产物对每个 tag 只构建一次，manifest 本身就是那个输入。真正被继承的是两者共同维护的不变量：**每套产物只有一个版本，且靠检查而非假设来维持。**
