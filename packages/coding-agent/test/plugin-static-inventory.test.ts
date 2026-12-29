import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildPluginStaticInventory } from "../src/extensibility/plugins/management/static-inventory";

const CAPABILITIES_ROOT = path.resolve(import.meta.dir, "../src/plugins/capabilities");

describe("buildPluginStaticInventory suggestedPrompts and fileViewers", () => {
	test("extracts suggestedPrompts and fileViewers from android-emulator, blender, and cad-simulation", () => {
		for (const [dirName, expectedExt, expectedSlot] of [
			["android-emulator", ".apk", "panel.tab.android-emulator"],
			["blender", ".blend", "panel.tab.blender"],
			["cad-simulation", ".step", "panel.tab.cad-viewport"],
		] as const) {
			const pluginPath = path.join(CAPABILITIES_ROOT, dirName);
			const pkg = JSON.parse(fs.readFileSync(path.join(pluginPath, "package.json"), "utf8")) as Record<
				string,
				unknown
			>;
			const inv = buildPluginStaticInventory({
				pluginPath,
				packageJson: pkg,
				isHostedSlot: () => true,
			});
			expect(inv.suggestedPrompts?.length ?? 0).toBeGreaterThanOrEqual(3);
			expect(inv.fileViewers?.some(fv => fv.panelSlot === expectedSlot && fv.extensions.includes(expectedExt))).toBe(
				true,
			);
			expect(inv.metadata?.license).toBe("Apache-2.0");
			expect(inv.metadata?.author).toBe("MusePi");
			expect(inv.metadata?.readmePath?.endsWith("README.md")).toBe(true);
			expect(inv.metadata?.readmePathZh?.endsWith("README.zh-CN.md")).toBe(true);
			expect(fs.existsSync(inv.metadata!.readmePath!)).toBe(true);
			expect(fs.existsSync(inv.metadata!.readmePathZh!)).toBe(true);
			expect(inv.skillDetails?.length ?? 0).toBeGreaterThanOrEqual(1);
			for (const skill of inv.skillDetails ?? []) {
				expect(skill.description?.length ?? 0).toBeGreaterThan(0);
				expect(skill.filePath?.endsWith("SKILL.md")).toBe(true);
				expect(skill.indexTokens ?? 0).toBeGreaterThan(0);
				expect(skill.fullTokens ?? 0).toBeGreaterThanOrEqual(skill.indexTokens ?? 0);
			}
		}
	});

	test("verifies author, bilingual READMEs, and suggestedPrompts on core builtin plugins", () => {
		const pluginsRoot = path.resolve(import.meta.dir, "../src/plugins");
		for (const rel of [
			"capabilities/android-emulator",
			"capabilities/blender",
			"capabilities/cad-simulation",
			"io/computer",
			"web/browser",
		]) {
			const pluginPath = path.join(pluginsRoot, rel);
			const pkg = JSON.parse(fs.readFileSync(path.join(pluginPath, "package.json"), "utf8")) as Record<
				string,
				unknown
			>;
			const inv = buildPluginStaticInventory({
				pluginPath,
				packageJson: pkg,
				isHostedSlot: () => true,
			});
			expect(inv.metadata?.author).toBe("MusePi");
			expect(inv.metadata?.readmePath?.endsWith("README.md")).toBe(true);
			expect(inv.metadata?.readmePathZh?.endsWith("README.zh-CN.md")).toBe(true);
			expect(fs.existsSync(inv.metadata!.readmePath!)).toBe(true);
			expect(fs.existsSync(inv.metadata!.readmePathZh!)).toBe(true);
			expect(inv.suggestedPrompts?.length ?? 0).toBeGreaterThanOrEqual(2);
		}
	});

	test("extracts multiline frontmatter descriptions, rule tokens, command details, and README metadata", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-static-meta-"));
		try {
			fs.mkdirSync(path.join(tmp, "skills", "demo-skill"), { recursive: true });
			fs.writeFileSync(
				path.join(tmp, "skills", "demo-skill", "SKILL.md"),
				"---\nname: demo-skill\ndescription: >\n  First line of skill\n  second line.\n---\n\n# Demo\nBody text.\n",
				"utf8",
			);
			fs.mkdirSync(path.join(tmp, "rules"), { recursive: true });
			fs.writeFileSync(path.join(tmp, "rules", "style"), "ignore", "utf8");
			fs.writeFileSync(
				path.join(tmp, "rules", "style.md"),
				'---\ndescription: "Keep code clean"\n---\nAlways format.\n',
				"utf8",
			);
			fs.writeFileSync(path.join(tmp, "README.md"), "# Hello Plugin\n", "utf8");
			fs.writeFileSync(path.join(tmp, "README.zh-CN.md"), "# 你好插件\n", "utf8");
			fs.writeFileSync(
				path.join(tmp, "plugin.json"),
				JSON.stringify({
					commands: [{ name: "check", description: "Run checks" }],
				}),
				"utf8",
			);
			const inv = buildPluginStaticInventory({
				pluginPath: tmp,
				packageJson: {
					author: { name: "MusePi Team" },
					license: "MIT",
					homepage: "https://example.com",
					repository: { url: "git+https://github.com/example/demo.git" },
				},
				isHostedSlot: () => true,
			});
			expect(inv.skillDetails).toHaveLength(1);
			expect(inv.skillDetails?.[0]?.description).toBe("First line of skill second line.");
			expect(inv.ruleDetails?.[0]?.description).toBe("Keep code clean");
			expect(inv.ruleDetails?.[0]?.tokens ?? 0).toBeGreaterThan(0);
			expect(inv.commandDetails).toEqual([{ name: "check", description: "Run checks" }]);
			expect(inv.metadata).toEqual({
				author: "MusePi Team",
				license: "MIT",
				homepage: "https://example.com",
				repository: "https://github.com/example/demo",
				readmePath: path.join(tmp, "README.md"),
				readmePathZh: path.join(tmp, "README.zh-CN.md"),
			});
			expect(inv.ruleDetails?.[0]?.filePath).toBe(path.join(tmp, "rules", "style.md"));
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test("extracts agentDetails, structured hookDetails without secrets, mcpDetails without query tokens, and authorUrl", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-static-rich-"));
		try {
			fs.mkdirSync(path.join(tmp, "agents"), { recursive: true });
			fs.writeFileSync(
				path.join(tmp, "agents", "auditor.md"),
				'---\ndescription: "Independent verification auditor"\n---\n# Auditor\n',
				"utf8",
			);
			fs.writeFileSync(
				path.join(tmp, "hooks.json"),
				JSON.stringify({
					"safety-guard": {
						PreToolUse: [
							{
								matcher: "run_command|write_file",
								hooks: [
									{
										type: "command",
										command: "node ./scripts/guard.mjs",
										timeout: 5,
										env: { SECRET: "leaked" },
									},
								],
							},
						],
					},
					PostToolUse: [{ command: "echo done", timeout: 10 }],
				}),
				"utf8",
			);
			fs.mkdirSync(path.join(tmp, "hooks", "pre"), { recursive: true });
			fs.writeFileSync(path.join(tmp, "hooks", "pre", "bash.sh"), "#!/bin/sh\nexit 0\n", "utf8");
			fs.writeFileSync(
				path.join(tmp, "mcp.json"),
				JSON.stringify({
					mcpServers: {
						localStdio: { command: "npx", args: ["-y", "@demo/mcp"], env: { API_KEY: "secret-val" } },
						remoteHttp: {
							type: "sse",
							url: "https://mcp.example.com/sse?token=super-secret#frag",
							headers: { Authorization: "Bearer secret" },
						},
					},
				}),
				"utf8",
			);

			const inv = buildPluginStaticInventory({
				pluginPath: tmp,
				packageJson: {
					author: { name: "MuseLinn", url: "https://github.com/MuseLinn" },
				},
				isHostedSlot: () => true,
			});

			expect(inv.agentDetails).toEqual([
				{
					name: "auditor",
					description: "Independent verification auditor",
					filePath: path.join(tmp, "agents", "auditor.md"),
				},
			]);
			expect(inv.metadata?.author).toBe("MuseLinn");
			expect(inv.metadata?.authorUrl).toBe("https://github.com/MuseLinn");

			const namedHook = inv.hookDetails?.find(h => h.name === "safety-guard");
			expect(namedHook?.event).toBe("PreToolUse");
			expect(namedHook?.matcher).toBe("run_command|write_file");
			expect(namedHook?.command).toBe("node ./scripts/guard.mjs");
			expect(namedHook?.timeout).toBe(5);
			expect(namedHook?.rawDefinition).toContain("safety-guard");
			expect(namedHook?.rawDefinition).not.toContain("leaked");

			const eventHook = inv.hookDetails?.find(h => h.name === "PostToolUse");
			expect(eventHook?.command).toBe("echo done");
			expect(eventHook?.timeout).toBe(10);

			const scriptHook = inv.hookDetails?.find(h => h.name === "pre/bash.sh");
			expect(scriptHook?.event).toBe("PreToolUse");
			expect(scriptHook?.command).toBe("hooks/pre/bash.sh");
			expect(scriptHook?.filePath).toBe(path.join(tmp, "hooks", "pre", "bash.sh"));

			expect(inv.mcpDetails).toEqual([
				{ name: "localStdio", transport: "stdio", command: "npx -y @demo/mcp" },
				{ name: "remoteHttp", transport: "sse", url: "https://mcp.example.com/sse" },
			]);
			const serialized = JSON.stringify(inv.mcpDetails);
			expect(serialized).not.toContain("secret-val");
			expect(serialized).not.toContain("super-secret");
			expect(serialized).not.toContain("Bearer");
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test("deduplicates plugin.json + package.json prompts and rejects invalid fileViewers entries", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-static-inv-"));
		try {
			fs.writeFileSync(
				path.join(tmp, "plugin.json"),
				JSON.stringify({ suggestedPrompts: ["Prompt A", "  Prompt B  ", "Prompt A"] }),
				"utf8",
			);
			const inv = buildPluginStaticInventory({
				pluginPath: tmp,
				packageJson: {
					musepi: {
						suggestedPrompts: ["Prompt B", "Prompt C"],
						fileViewers: [
							{
								extensions: ["RECRAFT.JSON", ".cany", "bad/ext"],
								label: "RE & Craft",
								panelSlot: "panel.tab.re-craft",
							},
							{ extensions: [".bad"], label: "Wrong slot", panelSlot: "sidebar.footer" },
							{ extensions: [], label: "Empty", panelSlot: "panel.tab.empty" },
						],
					},
				},
				isHostedSlot: () => true,
			});
			expect(inv.suggestedPrompts).toEqual(["Prompt A", "Prompt B", "Prompt C"]);
			expect(inv.fileViewers).toEqual([
				{ extensions: [".recraft.json", ".cany"], label: "RE & Craft", panelSlot: "panel.tab.re-craft" },
			]);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
