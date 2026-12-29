# 配置读取与持久化

插件**不自己写配置文件**。

## 读：`apply(ctx, config)` 与 `ctx.config`

插件入口导出 `Config` 后，宿主在挂载前通过同一条校验与钳制链路解析配置，并传入 `apply(ctx, config)`；运行时也可按需通过 `ctx.config` 读取：

```ts
const threshold = await ctx.config.get<number>("threshold"); // 钳制后的值，未写过 = 声明默认
const all = await ctx.config.getAll();                      // 完整值表，只含声明过的键
```

取值与插件页表单、写入共用同一条钳制链路：

- 存储里的坏值回退声明默认，不会抛错；
- 未在 `Config` 声明的键读不到；
- `getAll()` 只返回声明过的键。

## 为什么没有写接口

`ctx.config` **只有 `get` 与 `getAll`**。这是刻意的：插件改变自己的配置，由用户在插件页操作，写入口在宿主手里。

因此：

- 不要去找、读、重写宿主的配置文件。那个文件属于用户，里面有别人的行、注释与表达式。
- 不要从包目录向上猜配置文件的位置。
- 需要「运行时可变的状态」，用它自己的存储（会话状态、插件自己的数据文件），不要伪装成配置。

如果确实需要用户改值，把字段声明进 `config.ts`，让插件页渲染表单——用户改，值走同一条钳制链路回到 `apply` 与 `ctx.config.get`。

## 声明字段（`config.ts`）

从 `@musepi/pi-coding-agent/plugin-config` 引入 Standard Schema 与 UI 元数据辅助函数，在 `config.ts` 导出 `Config` 并在 `index.ts` 中 `export { Config } from "./config"`：

```ts
import { fieldMeta, pathField, secretField, volatile, z } from "@musepi/pi-coding-agent/plugin-config";

export const Config = z.object({
	adbPath: pathField(
		z.string().default("").describe("Optional absolute path to adb. Uses PATH and ANDROID_HOME when empty."),
		{ kind: "executable", advanced: true, placeholder: "自动从 PATH / ANDROID_HOME 检测" },
	),
	apiToken: secretField(z.string().default("").describe("Optional API token."), {
		placeholder: "输入或留空使用环境凭证",
	}),
	endpoint: fieldMeta(z.string().default("").describe("Service endpoint."), {
		placeholder: "http://127.0.0.1:9876",
		presets: [{ label: "Localhost", value: "http://127.0.0.1:9876" }],
		advanced: true,
	}),
	maxRetries: volatile(z.number().default(3).describe("Retry count updated in place.")),
});
```

可用辅助函数：

- `z`：Standard Schema 构造器（`boolean` / `number` / `string` / `enum` / `array` 等，带 `.default(...)` 与 `.describe(...)`）。
- `volatile(schema)`：标记热更新字段——配置变更时宿主原地更新引用，不重新挂载插件（运行时通过 `.get()` 读取）。
- `pathField(schema, { kind: "executable" | "file" | "directory", label?, placeholder?, advanced? })`：渲染为路径选择器（`PathFieldInput`）。
- `secretField(schema, { label?, placeholder?, advanced? })`：渲染为掩码密钥输入框（`SecretFieldInput`）。
- `fieldMeta(schema, { type?, label?, placeholder?, secret?, advanced?, pathKind?, presets? })`：附加占位符、常用预设（`PresetCombobox`）与高级折叠标记。

修改 `config.ts` 后，运行以下脚本重新生成 `config.json` 侧车文件（由 `bun scripts/verify-generated.ts` 校验新鲜度）：

```sh
bun run --cwd=packages/coding-agent gen:plugin-config
```

## 交互设计红线

- **自动检测优先**：可执行文件、SDK 根目录、默认本地端点优先在运行时自动探测（`PATH` / 环境变量 / 标准安装路径），不要要求用户面对一堆空白必填框。
- **高级覆盖项默认折叠**：可选的兜底路径或覆盖参数标 `advanced: true`，让界面折叠到「高级选项」`Disclosure` 中。
- **提供即时探测反馈**：可执行文件覆盖插件可注册 `probeExecutable` RPC（参考 `android-emulator`、`subagent-*`），让路径输入框实时反馈命中路径与状态。
- **不要裸用 `z.string()`**：路径用 `pathField`，密钥用 `secretField`，常用枚举值/地址用 `fieldMeta({ presets, placeholder })`。