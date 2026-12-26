import { basename } from "node:path";
import type { AgentToolResult } from "@musepi/pi-agent-core";
import type { ToolDefinition } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import type { type as arktype } from "@musepi/musepi-type";
import { BlenderSafetyError, type BlenderService } from "./blender-service";
import type { BlenderRenderEngine } from "./config";

interface BlenderToolParams {
	action: "status" | "inspect_blend" | "render_preview" | "execute_python";
	blendPath?: string;
	code?: string;
	engine?: BlenderRenderEngine;
	width?: number;
	height?: number;
	samples?: number;
	frame?: number;
}

function required(value: string | undefined, name: string): string {
	if (!value) throw new Error(`${name} is required`);
	return value;
}

export function createBlenderTool(
	schema: typeof arktype,
	service: BlenderService | Promise<BlenderService>,
): ToolDefinition {
	return {
		name: "blender",
		label: "Blender",
		description:
			"Connect to Blender (official Blender Lab MCP or headless CLI) to check connectivity, inspect .blend scenes, render preview PNGs, and execute controlled bpy scripts. Never call read_factory_settings().",
		parameters: schema({
			action: schema.enumerated("status", "inspect_blend", "render_preview", "execute_python"),
			blendPath: "string?",
			code: "string?",
			"engine?": schema.enumerated("BLENDER_EEVEE_NEXT", "CYCLES"),
			width: "number?",
			height: "number?",
			samples: "number?",
			frame: "number?",
		}),
		approval: "exec",
		loadMode: "discoverable",
		async execute(
			_toolCallId,
			rawParams,
			_signal,
			_onUpdate,
			ctx,
		): Promise<AgentToolResult<Record<string, unknown>>> {
			const params = rawParams as BlenderToolParams;
			try {
				const blender = await service;
				switch (params.action) {
					case "status": {
						const status = await blender.status();
						return {
							content: [{ type: "text", text: JSON.stringify(status, null, 2) }],
							details: { action: params.action, ...status },
						};
					}
					case "inspect_blend": {
						const report = await blender.inspectBlend(ctx.cwd, required(params.blendPath, "blendPath"));
						return {
							content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
							details: {
								action: params.action,
								...report,
								panelTab: {
									surface: "ext:panel.tab.blender",
									target: report.blendPath,
									dedupeKey: report.blendPath,
									label: `Blender · ${basename(report.blendPath)}`,
								},
							},
						};
					}
					case "render_preview": {
						const rendered = await blender.renderPreview(ctx.cwd, required(params.blendPath, "blendPath"), {
							engine: params.engine,
							width: params.width,
							height: params.height,
							samples: params.samples,
							frame: params.frame,
						});
						return {
							content: [
								{
									type: "text",
									text: `Rendered ${basename(rendered.blendPath)} with ${rendered.engine} (${rendered.source}, ${rendered.width}x${rendered.height}).`,
								},
								{
									type: "image",
									data: Buffer.from(rendered.png).toString("base64"),
									mimeType: "image/png",
								},
							],
							details: {
								action: params.action,
								blendPath: rendered.blendPath,
								engine: rendered.engine,
								renderedAt: rendered.renderedAt,
								source: rendered.source,
								width: rendered.width,
								height: rendered.height,
								panelTab: {
									surface: "ext:panel.tab.blender",
									target: rendered.blendPath,
									dedupeKey: rendered.blendPath,
									label: `Blender · ${basename(rendered.blendPath)}`,
								},
							},
						};
					}
					case "execute_python": {
						const result = await blender.executePython(
							ctx.cwd,
							required(params.code, "code"),
							params.blendPath,
						);
						const summary = result.stdout.trim() || result.stderr.trim() || "Blender script completed.";
						return {
							content: [{ type: "text", text: summary }],
							details: { action: params.action, ...result },
						};
					}
				}
			} catch (error) {
				return {
					content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
					details: {
						action: params.action,
						...(error instanceof BlenderSafetyError ? { errorCode: error.code } : {}),
					},
					isError: true,
				};
			}
		},
	};
}
