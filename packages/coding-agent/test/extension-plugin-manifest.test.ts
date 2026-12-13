import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { readExtensionPluginMeta } from "../src/extensibility/extensions/plugin-manifest";

/**
 * readExtensionPluginMeta 契约:从扩展入口向上解析最近带 musepi 字段的
 * package.json(musepi 为权威清单字段,omp/pi 遗留兼容可读),config/resources
 * 经 pi-wire fail-soft 校验后成为管理页元数据。
 * 失败模式:manifest 缺失/损坏/未声明时必须返回 null(不是插件声明),
 * 绝不能抛错阻断扩展登记。
 */
describe("readExtensionPluginMeta", () => {
	let dir: string;

	beforeEach(async () => {
		dir = await fs.mkdtemp(path.join(os.tmpdir(), "omp-plugin-manifest-"));
	});

	afterEach(async () => {
		await fs.rm(dir, { recursive: true, force: true });
	});

	async function writeExtension(files: Record<string, string>): Promise<string> {
		for (const [rel, content] of Object.entries(files)) {
			const target = path.join(dir, rel);
			await fs.mkdir(path.dirname(target), { recursive: true });
			await fs.writeFile(target, content);
		}
		return path.join(dir, "index.ts");
	}

	test("returns null when no package.json exists anywhere up the tree", async () => {
		const entry = await writeExtension({ "index.ts": "export default {}" });
		expect(await readExtensionPluginMeta(entry)).toBeNull();
	});

	test("returns null when package.json declares no manifest block", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({ name: "plain-ext", version: "1.0.0" }),
		});
		expect(await readExtensionPluginMeta(entry)).toBeNull();
	});

	test("parses well-formed config fields and resources from the musepi block", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({
				name: "voice-input",
				musepi: {
					extensions: ["index.ts"],
					config: [
						{ key: "enabled", type: "boolean", default: true, description: "Enable voice input" },
						{ key: "threshold", type: "number", default: 0.5, min: 0, max: 1, step: 0.05 },
						{
							key: "model",
							type: "select",
							default: "base",
							options: ["base", "large"],
							restart: "session",
						},
					],
					resources: {
						disk: "120MB",
						memory: "350MB",
						setupMinutes: 2,
						models: [{ name: "stt-base", size: "75MB" }],
					},
				},
			}),
		});
		const meta = await readExtensionPluginMeta(entry);
		expect(meta).not.toBeNull();
		expect(meta!.fields.map(f => f.key)).toEqual(["enabled", "threshold", "model"]);
		expect(meta!.fields[2]!.restart).toBe("session");
		expect(meta!.configErrors).toEqual([]);
		expect(meta!.resources?.disk).toBe("120MB");
		expect(meta!.resources?.models).toHaveLength(1);
	});

	test("drops malformed fields individually while keeping good ones (fail-soft)", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({
				musepi: {
					config: [
						{ key: "good", type: "boolean", default: true },
						{ key: "bad-type", type: "teleport", default: 1 },
						"not-an-object",
					],
				},
			}),
		});
		const meta = await readExtensionPluginMeta(entry);
		expect(meta).not.toBeNull();
		expect(meta!.fields.map(f => f.key)).toEqual(["good"]);
		expect(meta!.configErrors.length).toBe(2);
		expect(meta!.configErrors.map(e => e.code)).toContain("field-bad-type");
		expect(meta!.configErrors.map(e => e.code)).toContain("field-not-an-object");
	});

	test("keeps a literal experimental true as standalone manifest metadata", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({ musepi: { experimental: true } }),
		});
		expect(await readExtensionPluginMeta(entry)).toEqual({ fields: [], configErrors: [], experimental: true });
	});

	test("parses the declared icon and preset-only flag", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({ musepi: { icon: "▣", presetOnly: true } }),
		});
		expect(await readExtensionPluginMeta(entry)).toEqual({
			fields: [],
			configErrors: [],
			icon: "▣",
			presetOnly: true,
		});
	});

	test("carries the owning package identity and a literal listedByDefault false", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({
				name: "held-plugin",
				musepi: { listedByDefault: false },
			}),
		});
		const meta = await readExtensionPluginMeta(entry);
		expect(meta).not.toBeNull();
		expect(meta!.packageName).toBe("held-plugin");
		expect(meta!.packagePath).toBe(dir);
		expect(meta!.listedByDefault).toBe(false);
	});

	test("ignores listedByDefault true and non-boolean values (default listed)", async () => {
		for (const value of [true, "false"]) {
			const entry = await writeExtension({
				"index.ts": "export default {}",
				"package.json": JSON.stringify({ musepi: { listedByDefault: value } }),
			});
			expect(await readExtensionPluginMeta(entry)).toBeNull();
		}
	});

	test("absolutizes a relative artwork icon to a file URI when the file exists", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({ name: "art-plugin", musepi: { icon: "./icon.svg" } }),
			"icon.svg": "<svg/>",
		});
		const meta = await readExtensionPluginMeta(entry);
		expect(meta!.icon).toMatch(/^file:\/\//);
		expect(meta!.icon).toContain("icon.svg");
	});

	test("keeps a relative artwork icon verbatim when the file is missing", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({ musepi: { icon: "./missing.svg" } }),
		});
		const meta = await readExtensionPluginMeta(entry);
		expect(meta!.icon).toBe("./missing.svg");
	});

	test("ignores a non-string icon and a non-true preset-only value", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({ musepi: { icon: 42, presetOnly: "true" } }),
		});
		expect(await readExtensionPluginMeta(entry)).toBeNull();
	});

	test("ignores non-boolean and false experimental values", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({ musepi: { experimental: "true" } }),
		});
		expect(await readExtensionPluginMeta(entry)).toBeNull();
	});

	test("treats a corrupt package.json as no plugin declaration instead of throwing", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": "{ not valid json",
		});
		expect(await readExtensionPluginMeta(entry)).toBeNull();
	});

	test("finds the manifest one directory above a nested entry file", async () => {
		const entry = await writeExtension({
			"src/deep/entry.ts": "export default {}",
			"package.json": JSON.stringify({ musepi: { config: [{ key: "flag", type: "boolean", default: false }] } }),
		});
		const meta = await readExtensionPluginMeta(path.join(dir, "src", "deep", "entry.ts"));
		expect(meta).not.toBeNull();
		expect(meta!.fields.map(f => f.key)).toEqual(["flag"]);
	});

	test("reads locale/<tag>.json next to the manifest into per-language display text", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({
				musepi: { label: "Board", description: "Kanban cards", extensions: ["index.ts"] },
			}),
			"locale/zh-CN.json": JSON.stringify({ meta: { title: "看板", description: "看板卡片" } }),
			"locale/ja.json": JSON.stringify({ meta: { title: "ボード" } }),
		});
		const meta = await readExtensionPluginMeta(entry);
		// The manifest label is the `en` fallback; files add the other languages.
		expect(meta?.labelText).toEqual({ en: "Board", "zh-CN": "看板", ja: "ボード" });
		expect(meta?.descriptionText).toEqual({ en: "Kanban cards", "zh-CN": "看板卡片" });
	});

	test("omits the localized maps entirely when the package ships no locale files", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({ musepi: { label: "Board" } }),
		});
		const meta = await readExtensionPluginMeta(entry);
		// No files, no redundant `{ en }` map: readers fall back to `label`.
		expect(meta?.label).toBe("Board");
		expect(meta?.labelText).toBeUndefined();
	});

	test("skips a malformed locale file instead of failing the whole registration", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({ musepi: { label: "Board" } }),
			"locale/zh-CN.json": JSON.stringify({ meta: { title: "看板" } }),
			"locale/broken.json": "{ not json",
			// A file name that is not a language tag at all (one letter).
			"locale/x.json": JSON.stringify({ meta: { title: "nope" } }),
			"locale/readme.txt": "ignored",
		});
		const meta = await readExtensionPluginMeta(entry);
		expect(meta?.labelText).toEqual({ en: "Board", "zh-CN": "看板" });
	});

	test("still reads the legacy omp block (old upstream extensions keep working)", async () => {
		const entry = await writeExtension({
			"index.ts": "export default {}",
			"package.json": JSON.stringify({ omp: { config: [{ key: "legacy", type: "boolean", default: true }] } }),
		});
		const meta = await readExtensionPluginMeta(entry);
		expect(meta).not.toBeNull();
		expect(meta!.fields.map(f => f.key)).toEqual(["legacy"]);
	});

	describe("component declarations", () => {
		test("parses label/icon/packageName and absolutizes artwork icons", async () => {
			const entry = await writeExtension({
				"index.ts": "export default {}",
				"package.json": JSON.stringify({
					name: "comp-ext",
					musepi: {
						components: [
							{
								id: "svc",
								label: "Service",
								description: "Does things",
								icon: "./svc.svg",
								packageName: "musepi-svc",
							},
							{ id: "bare" },
						],
					},
				}),
				"svc.svg": "<svg/>",
			});
			const meta = await readExtensionPluginMeta(entry);
			expect(meta?.components).toHaveLength(2);
			const [svc, bare] = meta!.components!;
			expect(svc).toMatchObject({
				id: "svc",
				label: "Service",
				description: "Does things",
				packageName: "musepi-svc",
			});
			expect(svc!.icon).toContain("svc.svg");
			expect(svc!.icon!.startsWith("file:")).toBe(true);
			// Declaration without the new fields keeps today's degraded shape.
			expect(bare).toEqual({ id: "bare" });
		});

		test("drops a traversing component icon but keeps the component", async () => {
			const entry = await writeExtension({
				"index.ts": "export default {}",
				"package.json": JSON.stringify({
					name: "comp-ext",
					musepi: { components: [{ id: "svc", icon: "../outside.svg" }] },
				}),
			});
			const meta = await readExtensionPluginMeta(entry);
			expect(meta?.components).toEqual([{ id: "svc" }]);
		});
	});

	describe("banner declaration", () => {
		async function withBanner(banner: unknown, files: Record<string, string> = {}): Promise<string | undefined> {
			const entry = await writeExtension({
				"index.ts": "export default {}",
				"package.json": JSON.stringify({ name: "banner-ext", musepi: { banner } }),
				...files,
			});
			return (await readExtensionPluginMeta(entry))?.banner;
		}

		test("resolves an in-package SVG to a file URL", async () => {
			const banner = await withBanner("./banner.svg", { "banner.svg": "<svg/>" });
			expect(banner).toContain("banner.svg");
			expect(banner!.startsWith("file:")).toBe(true);
		});

		test("rejects traversal, absolute, URL, and missing banners", async () => {
			// A real file one level above the package root: existence alone must
			// not admit it — containment is the guard under test.
			const outside = path.join(path.dirname(dir), `banner-outside-${process.pid}.svg`);
			await fs.writeFile(outside, "<svg/>");
			try {
				expect(await withBanner(`../${path.basename(outside)}`, { "banner.svg": "<svg/>" })).toBeUndefined();
			} finally {
				await fs.rm(outside, { force: true });
			}
			expect(await withBanner("/etc/hosts.svg")).toBeUndefined();
			expect(await withBanner("https://example.com/banner.svg")).toBeUndefined();
			expect(await withBanner("./missing.svg")).toBeUndefined();
			expect(await withBanner("./notes.txt", { "notes.txt": "hi" })).toBeUndefined();
		});

		test("rejects PNG banners over 200KB", async () => {
			const big = "x".repeat(200 * 1024 + 1);
			expect(await withBanner("./banner.png", { "banner.png": big })).toBeUndefined();
			expect(await withBanner("./banner.png", { "banner.png": "tiny" })).toContain("banner.png");
		});
	});
});
