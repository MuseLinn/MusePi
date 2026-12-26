import { z } from "@musepi/pi-coding-agent/plugin-config";

/**
 * Declared config for `musepi-cad-simulation`.
 * Executable paths stay optional and fall back to PATH detection;
 * `preferCommercial` controls routing hints without launching commercial apps.
 */
export interface Config {
	pythonPath: string;
	freecadPath: string;
	openscadPath: string;
	kicadCliPath: string;
	ngspicePath: string;
	calculixPath: string;
	gmshPath: string;
	preferCommercial: boolean;
}

export const Config = z.object({
	pythonPath: z
		.string()
		.default("")
		.describe("Optional absolute path to a Python executable with build123d/cadquery/ezdxf. Uses PATH when empty."),
	freecadPath: z.string().default("").describe("Optional absolute path to freecadcmd. Uses PATH when empty."),
	openscadPath: z.string().default("").describe("Optional absolute path to openscad. Uses PATH when empty."),
	kicadCliPath: z.string().default("").describe("Optional absolute path to kicad-cli. Uses PATH when empty."),
	ngspicePath: z.string().default("").describe("Optional absolute path to ngspice. Uses PATH when empty."),
	calculixPath: z.string().default("").describe("Optional absolute path to CalculiX (ccx). Uses PATH when empty."),
	gmshPath: z.string().default("").describe("Optional absolute path to gmsh CLI. Uses PATH when empty."),
	preferCommercial: z
		.boolean()
		.default(true)
		.describe("Prefer installed commercial CAD/ECAD/CAE suites in routing guidance when detected."),
});
