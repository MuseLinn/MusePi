/**
 * Phase C3 end-to-end plugin host compatibility tests:
 * Verifies loading, invoking, hot-unloading, and hot-reloading third-party
 * Cordis plugins that inject `tools`, `systemPrompt`, `fs`, `shell`, and `llm`
 * through MusePi's real session plugin host (`loadSessionPlugins` / `mountPlugin`
 * / `disposePluginPrimitives`).
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { declaredInject } from "../../src/extensibility/plugins/runtime/cordis-entry";
import { disposePluginPrimitives } from "../../src/extensibility/plugins/runtime/cordis-primitives";
import { hostRoot } from "../../src/extensibility/plugins/runtime/host-root";
import { loadSessionPlugins } from "../../src/extensibility/plugins/runtime/session-loader";
import type { LlmBridgeService } from "../../src/extensibility/plugins/services/llm-service";
import { normalizeCanonicalParameters } from "../../src/extensibility/plugins/services/tools-service";
import { EventBus } from "../../src/utils/event-bus";

describe("Phase C3: portable Cordis plugin host end-to-end compatibility", () => {
	let tempDir = "";

	beforeAll(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-c3-compat-"));
	});

	afterAll(() => {
		try {
			fs.rmSync(tempDir, { recursive: true, force: true });
		} catch {
			// Windows may retain temp module handles briefly until process exit.
		}
	});

	it("parses array, structured { required, optional }, and map-form Cordis inject declarations", () => {
		expect(
			declaredInject({
				inject: ["tools", "fs", "shell"],
				apply() {},
			}),
		).toEqual(["tools", "fs", "shell"]);

		expect(
			declaredInject({
				inject: { required: ["tools", "llm"], optional: ["telemetry"] } as unknown as readonly string[],
				apply() {},
			}),
		).toEqual(["tools", "llm"]);

		expect(
			declaredInject({
				inject: {
					tools: true,
					fs: { required: true },
					optionalSvc: { required: false },
					disabledSvc: false,
				} as unknown as readonly string[],
				apply() {},
			}),
		).toEqual(["tools", "fs"]);
	});

	it("normalizes canonical property-map shorthand parameters to JSON Schema", () => {
		expect(normalizeCanonicalParameters({})).toEqual({
			type: "object",
			properties: {},
		});

		expect(
			normalizeCanonicalParameters({
				file: { type: "string", required: true, description: "Target path" },
				retries: { type: "number", description: "Retry count" },
			}),
		).toEqual({
			type: "object",
			properties: {
				file: { type: "string", description: "Target path" },
				retries: { type: "number", description: "Retry count" },
			},
			required: ["file"],
		});

		const alreadyJsonSchema = {
			type: "object",
			properties: { query: { type: "string" } },
			required: ["query"],
		};
		expect(normalizeCanonicalParameters(alreadyJsonSchema)).toBe(alreadyJsonSchema);
	});

	it("loads, executes, hot-unloads, and hot-reloads a portable plugin using tools, systemPrompt, fs, shell, and llm", async () => {
		const pluginDir = path.join(tempDir, "portable-suite");
		fs.mkdirSync(pluginDir, { recursive: true });
		const entryPath = path.join(pluginDir, "index.ts");

		const buildPluginSource = (versionTag: string) => `
export const name = "portable-five-service-plugin";
export const inject = ["tools", "systemPrompt", "fs", "shell", "llm"];

export function apply(ctx) {
	ctx.systemPrompt.section({
		name: "portable:policy",
		order: ctx.systemPrompt.getSectionOrder("TOOL_GOAL"),
		text: "Portable policy (${versionTag})",
	});

	ctx.systemPrompt.context({
		name: "portable-env",
		order: ctx.systemPrompt.getContextOrder("WORKING_DIRECTORY"),
		text: "Portable context (${versionTag})",
	});

	ctx.llm.registerAdapter(["portable-mock-provider"], {
		providerInfo: () => ({ id: "portable-mock-provider", name: "Portable Mock (${versionTag})" }),
		listModels: () => [{ id: "mock-v1", provider: "portable-mock-provider", name: "Mock v1" }],
		async *stream(opts) {
			yield { type: "text-delta", text: "llm:${versionTag}:" + opts.model };
			yield { type: "done", finishReason: "stop" };
		},
	});

	ctx.tools.register({
		name: "portable_probe",
		description: "Exercises fs, shell, and llm inside one canonical tool",
		parameters: {
			filename: { type: "string", required: true, description: "File name to write and read back" },
		},
		output: {
			schema: { type: "object" },
			render(_args, value) {
				return [{ type: "text", text: value.summary }];
			},
			presentationMeta(_args, value) {
				return { version: value.version, exitCode: value.exitCode };
			},
		},
		guidance: {
			order: "TOOL_READ",
			text: (available) => "Use " + available.join(",") + " (${versionTag})",
		},
		async execute(args, exec) {
			const target = await ctx.fs.resolve("${versionTag}-" + args.filename, { cwd: exec.cwd });
			await ctx.fs.writeText(target, "payload:${versionTag}");
			const readBack = (await ctx.fs.readText(target)).text;
			const stat = await ctx.fs.stat(target);

			const spec = ctx.shell.resolve({
				command: process.platform === "win32" ? "Write-Output $env:PORTABLE_TAG" : 'printf "%s" "$PORTABLE_TAG"',
				cwd: exec.cwd,
				env: { PORTABLE_TAG: "${versionTag}" },
			});
			const run = await ctx.shell.execute(spec);
			const shellRes = await run.result();

			let llmText = "";
			for await (const chunk of ctx.llm.stream({
				provider: "portable-mock-provider",
				model: "mock-v1",
				messages: [{ role: "user", content: "ping" }],
			})) {
				if (chunk.type === "text-delta") llmText += chunk.text;
			}

			return {
				version: "${versionTag}",
				readBack,
				isFile: stat?.kind === "file",
				shellOut: shellRes.stdout.trim(),
				exitCode: shellRes.exitCode,
				llmText,
				summary: [readBack, shellRes.stdout.trim(), llmText].join("|"),
			};
		},
	});
}
`;

		fs.writeFileSync(entryPath, buildPluginSource("v1"), "utf-8");

		// 1. Load v1 through the real session plugin host
		const loadedV1 = await loadSessionPlugins([entryPath], tempDir, new EventBus());
		expect(loadedV1.errors).toEqual([]);
		expect(loadedV1.extensions).toHaveLength(1);

		const extV1 = loadedV1.extensions[0]!;
		const toolV1 = extV1.tools.get("portable_probe")?.definition;
		expect(toolV1).toBeDefined();
		expect(toolV1?.parameters).toEqual({
			type: "object",
			properties: {
				filename: { type: "string", description: "File name to write and read back" },
			},
			required: ["filename"],
		});

		// Verify systemPrompt sections (section + context + tool guidance)
		const sectionNamesV1 = extV1.promptSections.map(s => s.name);
		expect(sectionNamesV1).toContain("portable:policy");
		expect(sectionNamesV1).toContain("context:portable-env");
		expect(sectionNamesV1).toContain("tool:portable_probe");

		// Verify LLM adapter registered on host root
		const llmService = hostRoot().get("llm") as LlmBridgeService;
		expect(llmService.hasAdapter("portable-mock-provider")).toBe(true);

		// 2. Invoke the registered canonical tool end-to-end (fs + shell + llm)
		const execResV1 = await toolV1!.execute("call-v1", { filename: "hello.txt" } as never, undefined, undefined, {
			cwd: tempDir,
		} as never);
		expect(execResV1.content).toEqual([{ type: "text", text: "payload:v1|v1|llm:v1:mock-v1" }]);
		expect(execResV1.details).toEqual({
			canonicalValue: {
				version: "v1",
				readBack: "payload:v1",
				isFile: true,
				shellOut: "v1",
				exitCode: 0,
				llmText: "llm:v1:mock-v1",
				summary: "payload:v1|v1|llm:v1:mock-v1",
			},
			presentationMeta: { version: "v1", exitCode: 0 },
		});

		// 3. Hot-unload v1 and verify complete reclamation of all resources
		await disposePluginPrimitives(extV1);
		expect(extV1.tools.size).toBe(0);
		expect(extV1.promptSections).toHaveLength(0);
		expect(llmService.hasAdapter("portable-mock-provider")).toBe(false);

		// 4. Mutate plugin on disk and hot-reload (fresh: true)
		fs.writeFileSync(entryPath, buildPluginSource("v2"), "utf-8");
		const loadedV2 = await loadSessionPlugins([entryPath], tempDir, new EventBus(), { fresh: true });
		expect(loadedV2.errors).toEqual([]);
		expect(loadedV2.extensions).toHaveLength(1);

		const extV2 = loadedV2.extensions[0]!;
		const toolV2 = extV2.tools.get("portable_probe")?.definition;
		expect(toolV2).toBeDefined();
		expect(llmService.hasAdapter("portable-mock-provider")).toBe(true);

		const execResV2 = await toolV2!.execute("call-v2", { filename: "hello.txt" } as never, undefined, undefined, {
			cwd: tempDir,
		} as never);
		expect(execResV2.content).toEqual([{ type: "text", text: "payload:v2|v2|llm:v2:mock-v1" }]);

		// Final cleanup
		await disposePluginPrimitives(extV2);
		expect(extV2.tools.size).toBe(0);
		expect(extV2.promptSections).toHaveLength(0);
		expect(llmService.hasAdapter("portable-mock-provider")).toBe(false);
	}, 15_000);

	it("enforces required vs optional object-form inject on mount", async () => {
		const optionalPluginPath = path.join(tempDir, "optional-inject.ts");
		fs.writeFileSync(
			optionalPluginPath,
			`
export const name = "optional-inject-plugin";
export const inject = { required: ["tools", "fs"], optional: ["nonexistentOptionalService"] };
export function apply(ctx) {
	ctx.tools.register({
		name: "optional_ok",
		description: "Mounted with optional dependency absent",
		parameters: {},
		output: { schema: { type: "object" }, render: () => [{ type: "text", text: "ok" }] },
		async execute() { return { ok: true }; },
	});
}
`,
			"utf-8",
		);

		const missingReqPluginPath = path.join(tempDir, "missing-required-inject.ts");
		fs.writeFileSync(
			missingReqPluginPath,
			`
export const name = "missing-required-plugin";
export const inject = { required: ["tools", "nonexistentRequiredService"] };
export function apply() {
	throw new Error("should never execute when a required service is missing");
}
`,
			"utf-8",
		);

		const loaded = await loadSessionPlugins([optionalPluginPath, missingReqPluginPath], tempDir, new EventBus());
		expect(loaded.extensions).toHaveLength(1);
		expect(loaded.extensions[0]?.tools.has("optional_ok")).toBe(true);
		expect(loaded.errors).toHaveLength(1);
		expect(loaded.errors[0]?.error).toMatch(/nonexistentRequiredService/);

		for (const ext of loaded.extensions) {
			await disposePluginPrimitives(ext);
		}
	});
});
