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
import { CadSimulationService } from "./cad-service";
import { apply } from "./index";
import { createCadSimulationTool } from "./tools";

describe("cad-simulation manifest & registration", () => {
	afterEach(() => vi.restoreAllMocks());

	test("declares defaultEnabled=false and valid config manifest fields", async () => {
		const pkg = (await Bun.file(new URL("./package.json", import.meta.url)).json()) as {
			name: string;
			musepi: { listedByDefault: boolean; defaultEnabled: boolean; extensions: string[] };
		};
		expect(pkg.name).toBe("musepi-cad-simulation");
		expect(pkg.musepi.listedByDefault).toBe(false);
		expect(pkg.musepi.defaultEnabled).toBe(false);
		expect(pkg.musepi.extensions).toEqual(["./index.ts"]);

		const manifest = (await Bun.file(new URL("./config.json", import.meta.url)).json()) as {
			fields: unknown;
		};
		const parsed = parseConfigFields(manifest.fields);
		expect(parsed.errors).toEqual([]);
		expect(parsed.fields.map(field => field.key)).toEqual([
			"pythonPath",
			"freecadPath",
			"openscadPath",
			"kicadCliPath",
			"ngspicePath",
			"calculixPath",
			"gmshPath",
			"preferCommercial",
		]);
		const prefer = parsed.fields.find(field => field.key === "preferCommercial");
		expect(prefer?.type).toBe("boolean");
		expect(prefer?.default).toBe(true);
	});

	test("registers all 7 RPCs, tool, tool view, on-demand viewport slot, and disposal", async () => {
		const rpcs = new Map<string, ExtensionRpcHandler>();
		const tools: ToolDefinition[] = [];
		const components: ExtensionComponent[] = [];
		const toolViews: Array<{ tool: string; moduleUrl: string; label?: string }> = [];
		const effects: Array<() => unknown> = [];
		let capturedService: CadSimulationService | undefined;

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
			effect(effect: () => void) {
				effects.push(effect);
			},
		} as unknown as PluginAPI;

		vi.spyOn(CadSimulationService.prototype, "audit").mockImplementation(async function (
			this: CadSimulationService,
		) {
			capturedService = this;
			return {
				strictRealSolve: true,
				preferCommercial: true,
				routingPolicy: "commercial-first",
				openSourceTools: [],
				pythonPackages: {
					pythonCommand: "py",
					available: false,
					version: null,
					packages: { build123d: false, cadquery: false, ezdxf: false },
					remediation: "configure pythonPath",
				},
				commercialSuites: [],
			};
		});

		apply(pi);

		expect(Array.from(rpcs.keys()).sort()).toEqual([
			"audit",
			"calculixFea",
			"inspectArtifact",
			"kicadDrc",
			"ngspiceSim",
			"openscadRender",
			"runCadScript",
		]);
		expect(tools.map(t => t.name)).toEqual(["cad_simulation"]);
		expect(tools[0]?.loadMode).toBe("discoverable");
		expect(tools[0]?.approval).toBe("exec");
		expect(toolViews).toContainEqual({
			tool: "cad_simulation",
			moduleUrl: "./ui/tool-view.tsx",
			label: "CAD 与仿真",
		});
		expect(components).toContainEqual(
			expect.objectContaining({
				slot: "panel.tab.cad-viewport",
				moduleUrl: "./ui/cad-viewport-panel.tsx",
				availability: "on-demand",
			}),
		);

		const auditResponse = await rpcs.get("audit")!({}, { cwd: process.cwd() });
		expect(auditResponse).toMatchObject({ strictRealSolve: true, routingPolicy: "commercial-first" });

		for (const effect of effects) {
			const dispose = effect();
			if (typeof dispose === "function") await (dispose as () => unknown)();
		}
		await Promise.resolve();
		expect(capturedService?.disposed).toBe(true);
	});

	test("open_viewport tool action returns panelTab metadata and real STEP summary", async () => {
		const dir = await mkdtemp(join(tmpdir(), "musepi-cad-tool-"));
		try {
			await writeFile(
				join(dir, "part.step"),
				"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING'));\nENDSEC;\nDATA;\n#1 = PRODUCT('GearBox','GearBox','',());\nENDSEC;\nEND-ISO-10303-21;",
			);
			const service = new CadSimulationService({
				runner: {
					run: async cmd => ({ stdout: new Uint8Array(), stderr: `ENOENT: ${cmd}`, exitCode: -1, notFound: true }),
				},
			});
			const tool = createCadSimulationTool(type, service);
			const output = await tool.execute(
				"call-1",
				{ action: "open_viewport", filePath: "part.step" },
				undefined,
				undefined,
				{ cwd: dir } as ExtensionContext,
			);
			expect(output.isError).toBeUndefined();
			expect(output.details).toMatchObject({
				action: "open_viewport",
				filePath: "part.step",
				artifact: { kind: "step", schema: "AP242", entityCount: 1, productNames: ["GearBox"] },
				panelTab: {
					surface: "ext:panel.tab.cad-viewport",
					target: "part.step",
					dedupeKey: "part.step",
				},
			});

			const missing = await tool.execute(
				"call-2",
				{ action: "inspect_artifact" },
				undefined,
				undefined,
				{ cwd: dir } as ExtensionContext,
			);
			expect(missing.isError).toBe(true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("viewport panel CSS and TSX obey radius-token, focus-visible, and zero-rAF discipline", async () => {
		const css = await Bun.file(new URL("./ui/cad-viewport-panel.css", import.meta.url)).text();
		expect(css).not.toMatch(/border-radius\s*:\s*[^;]*\d+px/i);
		expect(css).not.toContain(":focus-within");
		expect(css).toContain(":focus-visible");
		expect(css).toContain("prefers-reduced-motion");
		expect(css).toContain("gui-motion-off");

		const tsx = await Bun.file(new URL("./ui/cad-viewport-panel.tsx", import.meta.url)).text();
		expect(tsx).not.toContain("requestAnimationFrame");
	});
});
