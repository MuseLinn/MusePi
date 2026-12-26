import { afterEach, describe, expect, test, vi } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type } from "@musepi/musepi-type";
import type {
	ExtensionComponent,
	ExtensionContext,
	ExtensionRpcHandler,
	PluginAPI,
	ToolDefinition,
} from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { parseConfigFields } from "@musepi/pi-wire";
import { BlenderService, type BlenderProcessRunner } from "./blender-service";
import { Config } from "./config";
import { apply } from "./index";
import { createBlenderTool } from "./tools";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7]);

function idleRunner(): BlenderProcessRunner {
	return {
		run: async () => ({ stdout: new Uint8Array(), stderr: "", exitCode: 0 }),
	};
}

describe("blender tool", () => {
	afterEach(() => vi.restoreAllMocks());

	test("returns rendered preview PNG as model-visible image content with panelTab", async () => {
		const root = await mkdtemp(join(tmpdir(), "musepi-blender-tool-"));
		try {
			const blendPath = join(root, "asset.blend");
			await writeFile(blendPath, "BLENDER");
			const service = new BlenderService({ runner: idleRunner() });
			vi.spyOn(service, "renderPreview").mockResolvedValue({
				blendPath,
				png: PNG,
				engine: "BLENDER_EEVEE_NEXT",
				renderedAt: 123456,
				source: "cli",
				width: 640,
				height: 360,
			});
			const tool = createBlenderTool(type, service);
			const output = await tool.execute(
				"call",
				{ action: "render_preview", blendPath: "asset.blend" },
				undefined,
				undefined,
				{ cwd: root } as ExtensionContext,
			);
			expect(output.content[0]).toMatchObject({ type: "text" });
			expect(output.content[1]).toEqual({
				type: "image",
				data: Buffer.from(PNG).toString("base64"),
				mimeType: "image/png",
			});
			expect(output.details).toMatchObject({
				action: "render_preview",
				blendPath,
				panelTab: {
					surface: "ext:panel.tab.blender",
					target: blendPath,
					dedupeKey: blendPath,
				},
			});
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("returns structured safety error for read_factory_settings", async () => {
		const service = new BlenderService({ runner: idleRunner() });
		const tool = createBlenderTool(type, service);
		const output = await tool.execute(
			"call",
			{ action: "execute_python", code: "import bpy; bpy.ops.wm.read_factory_settings(use_empty=True)" },
			undefined,
			undefined,
			{ cwd: process.cwd() } as ExtensionContext,
		);
		expect(output.isError).toBe(true);
		expect(output.details).toMatchObject({
			action: "execute_python",
			errorCode: "UNSAFE_BPY_READ_FACTORY_SETTINGS",
		});
	});
});

describe("Cordis plugin registration", () => {
	afterEach(() => vi.restoreAllMocks());

	test("declares valid config schema and manifest fields", async () => {
		const manifest = (await Bun.file(new URL("./config.json", import.meta.url)).json()) as {
			fields: unknown;
		};
		const parsed = parseConfigFields(manifest.fields);
		expect(parsed.errors).toEqual([]);
		expect(parsed.fields.map(field => field.key)).toEqual([
			"blenderPath",
			"mcpEndpoint",
			"defaultRenderEngine",
		]);
		expect(Config.parse({})).toEqual({
			blenderPath: "",
			mcpEndpoint: "",
			defaultRenderEngine: "BLENDER_EEVEE_NEXT",
		});
		expect(Config.parse({ defaultRenderEngine: "CYCLES" }).defaultRenderEngine).toBe("CYCLES");
	});

	test("registers RPCs, discoverable tool, tool view, on-demand slot, and disposal effect", async () => {
		const rpcs = new Map<string, ExtensionRpcHandler>();
		const tools: ToolDefinition[] = [];
		const components: ExtensionComponent[] = [];
		const toolViews: Array<{ tool: string; moduleUrl: string; label?: string }> = [];
		const effects: Array<() => void | (() => void)> = [];
		const pi = {
			arktype: type,
			setLabel() {},
			rpc: {
				register(method: string, handler: ExtensionRpcHandler) {
					rpcs.set(method, handler);
				},
			},
			tools: {
				register(tool: ToolDefinition) {
					tools.push(tool);
				},
				registerView(tool: string, options: { moduleUrl: string; label?: string }) {
					toolViews.push({ tool, ...options });
				},
			},
			slots: {
				register(component: ExtensionComponent) {
					components.push(component);
				},
			},
			effect(effect: () => void | (() => void)) {
				effects.push(effect);
			},
			config: {
				async get() {
					return undefined;
				},
			},
			logger: { info() {} },
		} as unknown as PluginAPI;

		vi.spyOn(BlenderService.prototype, "status").mockResolvedValue({
			state: "not_connected",
			cliAvailable: false,
			cliVersion: null,
			blenderPath: "blender",
			mcpEndpoint: null,
			mcpReachable: false,
			mcpError: null,
			guidance: "Install Blender.",
		});

		apply(pi);
		expect(Array.from(rpcs.keys()).sort()).toEqual([
			"executePython",
			"inspectBlend",
			"renderPreview",
			"status",
		]);
		expect(tools.map(tool => tool.name)).toEqual(["blender"]);
		expect(tools[0]!.loadMode).toBe("discoverable");
		expect(tools[0]!.approval).toBe("exec");
		expect(toolViews).toContainEqual({
			tool: "blender",
			moduleUrl: "./ui/tool-view.tsx",
			label: "Blender",
		});
		expect(components).toContainEqual(
			expect.objectContaining({ slot: "panel.tab.blender", availability: "on-demand" }),
		);

		const response = await rpcs.get("status")!(undefined, { cwd: process.cwd() });
		expect(response).toMatchObject({ state: "not_connected" });

		for (const effect of effects) {
			const cleanup = effect();
			if (typeof cleanup === "function") cleanup();
		}
	});
});
