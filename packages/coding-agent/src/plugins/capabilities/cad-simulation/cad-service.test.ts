import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	type CadProcessRunner,
	type CadRunResult,
	CadSimulationService,
	STRICT_REAL_SOLVE,
} from "./cad-service";

function encode(text: string): Uint8Array {
	return new TextEncoder().encode(text);
}

function notFoundResult(cmd: string): CadRunResult {
	return { stdout: new Uint8Array(), stderr: `ENOENT: ${cmd}`, exitCode: -1, notFound: true };
}

describe("CadSimulationService", () => {
	let workspaceDir = "";
	let outsideDir = "";

	beforeEach(async () => {
		workspaceDir = await mkdtemp(join(tmpdir(), "musepi-cad-ws-"));
		outsideDir = await mkdtemp(join(tmpdir(), "musepi-cad-out-"));
	});

	afterEach(async () => {
		await rm(workspaceDir, { recursive: true, force: true });
		await rm(outsideDir, { recursive: true, force: true });
	});

	test("exports STRICT_REAL_SOLVE = true", () => {
		expect(STRICT_REAL_SOLVE).toBe(true);
	});

	test("audit detects open-source tools, Python CAD packages, and commercial routing policy", async () => {
		const runner: CadProcessRunner = {
			run: async (command, args) => {
				if (command === "openscad") {
					return { stdout: encode("OpenSCAD version 2024.09"), stderr: "", exitCode: 0 };
				}
				if (command === "kicad-cli") {
					return { stdout: encode("8.0.6"), stderr: "", exitCode: 0 };
				}
				if (command === "ccx") {
					return { stdout: new Uint8Array(), stderr: "This is Version 2.21 CalculiX", exitCode: 0 };
				}
				if (args[0] === "-c") {
					return {
						stdout: encode(
							JSON.stringify({ version: "3.11.9", build123d: true, cadquery: false, ezdxf: true }),
						),
						stderr: "",
						exitCode: 0,
					};
				}
				return notFoundResult(command);
			},
		};
		const service = new CadSimulationService({
			preferCommercial: true,
			runner,
			pathExists: async p => p.includes("SOLIDWORKS"),
		});
		const report = await service.audit();

		expect(report.strictRealSolve).toBe(true);
		expect(report.preferCommercial).toBe(true);
		expect(report.routingPolicy).toBe("commercial-first");

		const byName = new Map(report.openSourceTools.map(tool => [tool.name, tool]));
		expect(byName.get("openscad")?.available).toBe(true);
		expect(byName.get("openscad")?.version).toBe("OpenSCAD version 2024.09");
		expect(byName.get("kicad-cli")?.available).toBe(true);
		expect(byName.get("ccx")?.available).toBe(true);
		expect(byName.get("freecadcmd")?.available).toBe(false);
		expect(byName.get("freecadcmd")?.remediation).toContain("freecadPath");
		expect(byName.get("ngspice")?.available).toBe(false);
		expect(byName.get("gmsh")?.available).toBe(false);

		expect(report.pythonPackages.available).toBe(true);
		expect(report.pythonPackages.packages).toEqual({
			build123d: true,
			cadquery: false,
			ezdxf: true,
		});
		expect(report.commercialSuites.find(s => s.name === "SOLIDWORKS")?.detected).toBe(true);
		expect(report.commercialSuites.find(s => s.name === "ANSYS")?.detected).toBe(false);
	});

	test("treats Windows Store python stub as unavailable", async () => {
		const runner: CadProcessRunner = {
			run: async () => ({
				stdout: new Uint8Array(),
				stderr: "Python was not found; run without arguments to install from the Microsoft Store",
				exitCode: 9009,
			}),
		};
		const service = new CadSimulationService({ pythonPath: "python", runner });
		const report = await service.audit();
		expect(report.pythonPackages.available).toBe(false);
		expect(report.pythonPackages.remediation).toContain("Windows Store stub");
	});

	test("blocks workspace escape on inspectArtifact and subprocess wrappers", async () => {
		const outsideStep = join(outsideDir, "secret.step");
		await writeFile(outsideStep, "ISO-10303-21;\nEND-ISO-10303-21;");
		const service = new CadSimulationService({
			runner: { run: async cmd => notFoundResult(cmd) },
		});

		await expect(service.inspectArtifact(workspaceDir, outsideStep)).rejects.toThrow(/inside the current workspace/);
		await expect(service.inspectArtifact(workspaceDir, "../outside.stl")).rejects.toThrow(
			/inside the current workspace/,
		);
		await expect(service.openscadRender(workspaceDir, { filePath: "../bad.scad" })).rejects.toThrow(
			/inside the current workspace/,
		);
		await expect(
			service.openscadRender(workspaceDir, {
				filePath: await writeFile(join(workspaceDir, "box.scad"), "cube(10);").then(() => "box.scad"),
				outputPath: join(outsideDir, "escape.stl"),
			}),
		).rejects.toThrow(/inside the current workspace/);
	});

	test("returns honest tool_unavailable results with remediation when kernels are absent", async () => {
		await writeFile(join(workspaceDir, "part.py"), "print('hi')");
		await writeFile(join(workspaceDir, "box.scad"), "cube([10,10,10]);");
		await writeFile(join(workspaceDir, "board.kicad_pcb"), "(kicad_pcb)");
		await writeFile(join(workspaceDir, "rc.cir"), "RC\nR1 1 0 1k\n.end");
		await writeFile(join(workspaceDir, "beam.inp"), "*HEADING\nTest\n");

		const service = new CadSimulationService({
			runner: { run: async cmd => notFoundResult(cmd) },
		});

		const script = await service.runCadScript(workspaceDir, { filePath: "part.py" });
		expect(script).toMatchObject({ ok: false, status: "tool_unavailable", tool: "python", strictRealSolve: true });

		const scad = await service.openscadRender(workspaceDir, { filePath: "box.scad" });
		expect(scad).toMatchObject({ ok: false, status: "tool_unavailable", tool: "openscad" });

		const drc = await service.kicadDrc(workspaceDir, { filePath: "board.kicad_pcb" });
		expect(drc).toMatchObject({ ok: false, status: "tool_unavailable", tool: "kicad-cli" });

		const spice = await service.ngspiceSim(workspaceDir, { filePath: "rc.cir" });
		expect(spice).toMatchObject({ ok: false, status: "tool_unavailable", tool: "ngspice" });

		const fea = await service.calculixFea(workspaceDir, { filePath: "beam.inp" });
		expect(fea).toMatchObject({ ok: false, status: "tool_unavailable", tool: "ccx" });
	});

	test("parses real KiCad DRC JSON report and CalculiX .sta/.dat output when kernel runs", async () => {
		await writeFile(join(workspaceDir, "board.kicad_pcb"), "(kicad_pcb)");
		await writeFile(join(workspaceDir, "beam.inp"), "*HEADING\nBeam");
		await writeFile(join(workspaceDir, "beam.sta"), "1 1 1 0 1.0 1.0");
		await writeFile(join(workspaceDir, "beam.dat"), "displacements (vx,vy,vz)");

		const runner: CadProcessRunner = {
			run: async (command, args) => {
				if (command === "kicad-cli") {
					const outIdx = args.indexOf("--output");
					const outPath = args[outIdx + 1]!;
					await writeFile(
						outPath,
						JSON.stringify({ violations: [{ type: "clearance" }], unconnected_items: [] }),
					);
					return { stdout: encode("DRC complete"), stderr: "", exitCode: 0 };
				}
				if (command === "ccx") {
					return { stdout: encode("Job finished"), stderr: "", exitCode: 0 };
				}
				return notFoundResult(command);
			},
		};

		const service = new CadSimulationService({
			runner,
			pathExists: async p => p.endsWith("beam.frd"),
		});
		const drc = await service.kicadDrc(workspaceDir, { filePath: "board.kicad_pcb" });
		expect(drc.status).toBe("completed");
		if (drc.status === "completed") {
			expect(drc.drcSummary?.violationCount).toBe(1);
			expect(drc.drcSummary?.unconnectedCount).toBe(0);
			expect(dirname(drc.reportPath!)).toBe(await import("node:fs/promises").then(m => m.realpath(workspaceDir)));
		}

		const fea = await service.calculixFea(workspaceDir, { filePath: "beam.inp" });
		expect(fea.status).toBe("completed");
		if (fea.status === "completed") {
			expect(fea.feaSummary?.staTail).toContain("1.0");
			expect(fea.feaSummary?.datTail).toContain("displacements");
			expect(fea.feaSummary?.frdPresent).toBe(true);
		}
	});
});
