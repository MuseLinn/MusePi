import { pathField, z } from "@musepi/pi-coding-agent/plugin-config";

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
	pythonPath: pathField(
		z
			.string()
			.default("")
			.describe(
				"Optional absolute path to a Python executable with build123d/cadquery/ezdxf. Uses PATH when empty.",
			),
		{ kind: "executable", advanced: true, placeholder: "自动从 PATH 检测" },
	),
	freecadPath: pathField(
		z.string().default("").describe("Optional absolute path to freecadcmd. Uses PATH when empty."),
		{ kind: "executable", advanced: true, placeholder: "自动从 PATH 检测" },
	),
	openscadPath: pathField(
		z.string().default("").describe("Optional absolute path to openscad. Uses PATH when empty."),
		{ kind: "executable", advanced: true, placeholder: "自动从 PATH 检测" },
	),
	kicadCliPath: pathField(
		z.string().default("").describe("Optional absolute path to kicad-cli. Uses PATH when empty."),
		{ kind: "executable", advanced: true, placeholder: "自动从 PATH 检测" },
	),
	ngspicePath: pathField(z.string().default("").describe("Optional absolute path to ngspice. Uses PATH when empty."), {
		kind: "executable",
		advanced: true,
		placeholder: "自动从 PATH 检测",
	}),
	calculixPath: pathField(
		z.string().default("").describe("Optional absolute path to CalculiX (ccx). Uses PATH when empty."),
		{ kind: "executable", advanced: true, placeholder: "自动从 PATH 检测" },
	),
	gmshPath: pathField(z.string().default("").describe("Optional absolute path to gmsh CLI. Uses PATH when empty."), {
		kind: "executable",
		advanced: true,
		placeholder: "自动从 PATH 检测",
	}),
	preferCommercial: z
		.boolean()
		.default(true)
		.describe("Prefer installed commercial CAD/ECAD/CAE suites in routing guidance when detected."),
});
