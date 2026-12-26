# 升级插件到更新的 MusePi 版本

宿主 API 是「预稳定」的：包与接口会变。升级一个旧插件时，不要假设它还能装上去。

## 先确认版本关系

1. 读这个插件的 `package.json`，看它声明的宿主版本约束（如果有）与依赖。
2. 读当前 MusePi 版本：`plugin_manager` 的 `list_version_exemptions` 会报告当前运行时版本，同时列出已登记的精确豁免。
3. 版本不匹配时**先修适配，不要先申请豁免**。豁免是接受崩溃与数据丢失风险的最后手段。

## 升级检查清单

| 检查 | 怎么看 |
| --- | --- |
| 入口形状 | `name` / `inject` / `provide` / `apply` 四个具名导出是否还在；返回默认函数是别的 agent 的格式 |
| 服务面命名 | `ctx.tools` / `ctx.commands` / `ctx.settings` / `ctx.systemPrompt` / `ctx.slots` / `ctx.rpc` 是否还叫这些名字 |
| 平铺注册 | 平铺 `pi.*` 只存在于 foreign 扩展的兼容适配面；MusePi 插件里没有它，升级时改成 `ctx.<service>` 形式 |
| 座位名 | 座位可能被改名或合并，查 `cordis_inspect` 的 `slots` provider |
| 配置字段 | 清单 `musepi.config` 的字段表可能新增或改类型；坏值会被 fail-soft 丢弃并显示 configErrors |
| 组件声明 | `musepi.components` 的语义与兼容性预检见 `references/components-and-compatibility.md` |
| 清单图标 | `musepi.icon` 的接受形式可能变了，见 `references/plugin-details.md` |

## 兼容性预检

装上一个声明了组件的包时，宿主会先做兼容性判定：不兼容的包不会装载，报告里带结构化原因。

- 判定失败先看**原因字段**，它通常直接指出是 peer 依赖、运行时版本还是组件声明的问题。
- 审阅结论是豁免（exempted）时，仍要求 `name@version` 与运行时版本都精确对上；只在这个精确的版本对上、且用户明确同意后，才用 `set_version_exemption` 授予。授予等于接受崩溃与数据丢失风险。

## 升级一个已安装的包

1. 记下当前版本与它带的配置，升级可能重置你没注意的字段。
2. **同源升级**可直接原位更新：
   - npm 插件：`musepi plugin install <pkg>` 或 `plugins.upgrade`（按 `plugins/package.json` 中的 registry 来源检查并升级；精确版本 pin 会保留标记，不静默覆盖）。
   - Git 插件：`musepi plugin install github:<owner>/<repo>[#ref]` 或 `plugins.upgrade`（刷新 Bun git 缓存并 `bun update`，不混查同名 npm 包）。
   - 市场插件：`musepi plugin upgrade [name@marketplace]`。
   - **跨来源或跨作用域切换**（例如从本地软链切到 npm，或从用户级切到项目级）才需要**先卸载再装新版**，避免同名包按「项目覆盖用户」解析带来歧义。
3. 装新版本后，按 `references/verification.md` 的五步验收。
4. 用户改过的配置要请他确认是否保留。

## 不要做的

- 不要为了让旧插件装上而降低宿主版本或改 profile 的解析范围。
- 不要把「版本号改高了」报告成「升级完成」——要验的是能力。
- 不要在没读安装结果前就说升级成功。
