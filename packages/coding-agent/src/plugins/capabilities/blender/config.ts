import { z } from "@musepi/pi-coding-agent/plugin-config";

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
	blenderPath: z
		.string()
		.default("")
		.describe("Optional absolute path to the Blender executable. Uses PATH when empty."),
	mcpEndpoint: z
		.string()
		.default("")
		.describe("Optional HTTP/HTTPS endpoint for the official Blender Lab MCP add-on."),
	defaultRenderEngine: z
		.enum(["BLENDER_EEVEE_NEXT", "CYCLES"])
		.default("BLENDER_EEVEE_NEXT")
		.describe("Default render engine for preview renders."),
});
