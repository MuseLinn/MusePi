/**
 * 发布门禁：一方插件的暂存产物必须保持小。
 *
 * 这条测试存在的原因是 0.8.0 的一次真实事故。当时 69 个一方插件各自把宿主
 * 整份内联成单文件——模型目录、43 套主题、protobuf 描述符、所有提示词模板
 * 都被复制进每一个插件，单包 5.3 MB。daemon 在开监听之前串行挂载这些插件，
 * 而兼容层要对每个产物做一次 Babel 解析加多次全树遍历：单包 9.1 秒，八个这样
 * 的包就是 63 秒，叠上其余插件直接越过 GUI 的 60 秒启动上限，表现成「打不开」。
 *
 * 现有的 staging 测试全都验证「能加载」——它们在 279.8 MB 的产物上**也全部
 * 通过**。这正是缺陷能发出去的原因：能加载不等于能启动。
 *
 * 所以这里量的是体量，一条「能启动」的代理指标：
 *
 * - **单包上限**：一个插件是它自己，不是宿主的副本。超过这个数说明某个宿主
 *   依赖又被内联回来了（`@musepi/pi-coding-agent` 从暂存脚本的 `external`
 *   列表里掉了，或者插件用相对路径绕过了它）。
 * - **总量上限**：单包都合格但包很多时，总量仍会拖垮启动。
 *
 * 两个数都取实测值的数倍余量，够挡住「整份宿主内联回来」这种量级的回归，
 * 又不会因为插件正常长大而误报。
 */

import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const PLUGINS_ROOT = path.join(REPO_ROOT, "packages/coding-agent/src/plugins");

/** 一个插件产物不该超过这个大小。修复后最大是 186 KB（visuals）。 */
const MAX_PLUGIN_BYTES = 512 * 1024;

/** 全部一方插件的产物总和。修复后是 0.84 MB。 */
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;

/** 这一轮暂存会一并内联进来的 native 运行时——它们是外置的，不是插件内容。 */
const EXTERNAL = [
	"@musepi/pi-coding-agent",
	"@musepi/pi-natives",
	"@huggingface/transformers",
	"bun-pty",
	"fastembed",
	"node-pty",
	"omp-legacy-pi-modules",
	"onnxruntime-node",
	"puppeteer-core",
	"sherpa-onnx-node",
] as const;

/** 仓库里每个一方插件的入口（`<domain>/<package>/index.ts`）。 */
function pluginEntries(): string[] {
	const found: string[] = [];
	for (const domain of fs.readdirSync(PLUGINS_ROOT, { withFileTypes: true })) {
		if (!domain.isDirectory()) continue;
		const domainDir = path.join(PLUGINS_ROOT, domain.name);
		for (const pkg of fs.readdirSync(domainDir, { withFileTypes: true })) {
			if (!pkg.isDirectory()) continue;
			const entry = path.join(domainDir, pkg.name, "index.ts");
			if (fs.existsSync(entry)) found.push(entry);
		}
	}
	return found.sort();
}

describe("staged plugin weight", () => {
	it("keeps every first-party plugin small instead of inlining the host", async () => {
		const entries = pluginEntries();
		// A guard on the guard: an empty set would pass every size assertion.
		expect(entries.length).toBeGreaterThan(50);

		const oversized: Array<{ name: string; kb: number }> = [];
		let total = 0;

		for (const entry of entries) {
			const result = await Bun.build({
				entrypoints: [entry],
				target: "bun",
				format: "esm",
				minify: true,
				external: [...EXTERNAL],
			});
			if (!result.success) {
				throw new Error(
					`staged-plugin-weight: ${entry} failed to bundle:\n${result.logs.map(log => log.message).join("\n")}`,
				);
			}
			const output = result.outputs.find(candidate => candidate.kind === "entry-point");
			if (!output) throw new Error(`staged-plugin-weight: ${entry} produced no entry output`);
			const bytes = (await output.text()).length;
			total += bytes;
			if (bytes > MAX_PLUGIN_BYTES) {
				oversized.push({ name: path.basename(path.dirname(entry)), kb: Math.round(bytes / 1024) });
			}
		}

		expect(oversized).toEqual([]);
		expect(Math.round(total / 1024)).toBeLessThan(Math.round(MAX_TOTAL_BYTES / 1024));
	}, 600_000);

	it("keeps the host package external, which is what makes the plugin small", async () => {
		// The size ceiling above is a symptom check. This is the cause: if
		// `@musepi/pi-coding-agent` stops being external, every plugin silently
		// starts carrying the host again — 5.3 MB each — and only the ceiling
		// would notice.
		const staging = await Bun.file(
			path.join(REPO_ROOT, "packages/coding-agent/scripts/stage-desktop-daemon.ts"),
		).text();
		expect(staging).toContain('"@musepi/pi-coding-agent"');
	});
});
