import { fieldMeta, pathField, z } from "@musepi/pi-coding-agent/plugin-config";

export type BlenderRenderEngine = "BLENDER_EEVEE_NEXT" | "CYCLES";

/**
 * The plugin's declared config: the host validates effective values through this
 * schema, fills defaults, and derives the management form from `toJsonSchema()`.
 */
export interface Config {
	blenderPath: string;
	mcpEndpoint: string;
	defaultRenderEngine: BlenderRenderEngine;
}

export const Config = z.object({
	blenderPath: pathField(
		z.string().default("").describe("Optional absolute path to the Blender executable. Uses PATH when empty."),
		{ kind: "executable", advanced: true, placeholder: "自动从 PATH 查找 blender" },
	),
	mcpEndpoint: fieldMeta(
		z.string().default("").describe("Optional HTTP/HTTPS endpoint for the official Blender Lab MCP add-on."),
		{
			advanced: true,
			placeholder: "http://127.0.0.1:9876",
			presets: [
				{ value: "", label: "自动" },
				{ value: "http://127.0.0.1:9876", label: "本机默认" },
			],
		},
	),
	defaultRenderEngine: z
		.enum(["BLENDER_EEVEE_NEXT", "CYCLES"])
		.default("BLENDER_EEVEE_NEXT")
		.describe("Default render engine for preview renders."),
});
