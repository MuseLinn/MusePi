/**
 * Capability seam declaration (Blender plugin):
 * - Name + ns: `musepi-blender` Cordis plugin, extension-scoped `blender.*` RPCs,
 *   `blender` Agent tool, and `panel.tab.blender` on-demand slot.
 * - Inputs: optional `blenderPath`, `mcpEndpoint`, and `defaultRenderEngine`
 *   config; workspace-contained `.blend` paths; render options; controlled `bpy`
 *   Python scripts (blocking `read_factory_settings`).
 * - Outputs: live CLI/MCP connectivity status, scene datablock/object/material/
 *   missing-file/library JSON, rendered PNG previews (model-visible image +
 *   right-panel preview), and script execution output.
 * - Lifecycle: creates one lazy service at mount; disposal marks it inactive so
 *   in-flight consumers stop cleanly without spawning background daemons.
 * - Toggle: default OFF optional built-in plugin; follows standard Cordis fiber
 *   enable/disable lifecycle with zero ambient polling.
 * - Conflict: owns `blender.*` RPCs and the `blender` tool name exclusively.
 * - Entry points: `src/plugins/capabilities/blender/`, `docs/extensions-dev.md`.
 */
import { type as arktype } from "@musepi/musepi-type";
import type { ExtensionRpcHandler, PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { type BlenderRenderOptions, BlenderService } from "./blender-service";
import type { Config } from "./config";
import { createBlenderTool } from "./tools";

export { Config } from "./config";

export const name = "musepi-blender";
export const inject = ["tools", "slots", "rpc"] as const;
export const provide = [] as const;

function params<T>(value: unknown): T {
	if (!value || typeof value !== "object") throw new Error("Blender parameters must be an object");
	return value as T;
}

function renderResult(rendered: {
	blendPath: string;
	png: Uint8Array;
	engine: string;
	renderedAt: number;
	source: string;
	width: number;
	height: number;
}) {
	return {
		blendPath: rendered.blendPath,
		engine: rendered.engine,
		renderedAt: rendered.renderedAt,
		source: rendered.source,
		width: rendered.width,
		height: rendered.height,
		data: Buffer.from(rendered.png).toString("base64"),
		mimeType: "image/png",
	};
}

export function apply(ctx: PluginAPI, config?: Config): void {
	const ready = Promise.resolve(
		new BlenderService({
			blenderPath: config?.blenderPath || undefined,
			mcpEndpoint: config?.mcpEndpoint || undefined,
			defaultRenderEngine: config?.defaultRenderEngine,
		}),
	);
	const register = (
		method: string,
		handler: (service: BlenderService, value: unknown, cwd: string) => unknown | Promise<unknown>,
	) => {
		const rpc: ExtensionRpcHandler = async (value, rpcCtx) => handler(await ready, value, rpcCtx.cwd);
		ctx.rpc.register(method, rpc);
	};

	register("status", blender => blender.status());
	register("inspectBlend", async (blender, value, cwd) => {
		const input = params<{ blendPath: string }>(value);
		return blender.inspectBlend(cwd, input.blendPath);
	});
	register("renderPreview", async (blender, value, cwd) => {
		const input = params<{ blendPath: string } & BlenderRenderOptions>(value);
		return renderResult(await blender.renderPreview(cwd, input.blendPath, input));
	});
	register("executePython", async (blender, value, cwd) => {
		const input = params<{ code: string; blendPath?: string }>(value);
		return blender.executePython(cwd, input.code, input.blendPath);
	});

	ctx.tools.register(createBlenderTool(arktype, ready));
	ctx.tools.registerView("blender", {
		moduleUrl: "./ui/tool-view.tsx",
		label: "Blender",
	});
	ctx.slots.register({
		slot: "panel.tab.blender",
		moduleUrl: "./ui/blender-panel.tsx",
		label: "Blender",
		order: 32,
		availability: "on-demand",
	});
	ctx.effect(() => () => {
		void ready.then(blender => blender.dispose());
	});
}
