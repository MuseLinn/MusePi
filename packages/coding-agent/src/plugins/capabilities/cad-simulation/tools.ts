import type { type as arktype } from "@musepi/musepi-type";
import type { AgentToolResult } from "@musepi/pi-agent-core";
import type { ToolDefinition } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import type { ArtifactInspection } from "./artifact-inspector";
import { type CadActionResult, type CadSimulationService, STRICT_REAL_SOLVE } from "./cad-service";

interface CadToolParams {
	action:
		| "audit"
		| "inspect_artifact"
		| "run_cad_script"
		| "openscad_render"
		| "kicad_drc"
		| "ngspice_sim"
		| "calculix_fea"
		| "open_viewport";
	filePath?: string;
	outputPath?: string;
	rawOutputPath?: string;
	engine?: string;
	imgSize?: string;
	definesJson?: string;
	timeoutMs?: number;
}

function required(value: string | undefined, name: string): string {
	if (!value?.trim()) throw new Error(`${name} is required`);
	return value.trim();
}

function parseDefines(raw?: string): Record<string, string | number | boolean> | undefined {
	if (!raw?.trim()) return undefined;
	const parsed = JSON.parse(raw) as unknown;
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("definesJson must be a JSON object mapping parameter names to string/number/boolean values");
	}
	const out: Record<string, string | number | boolean> = {};
	for (const [key, value] of Object.entries(parsed)) {
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
			out[key] = value;
		} else {
			throw new Error(`OpenSCAD define "${key}" must be a string, number, or boolean`);
		}
	}
	return out;
}

function summarizeArtifact(artifact: ArtifactInspection): Record<string, unknown> {
	if (artifact.kind === "stl") {
		return {
			kind: artifact.kind,
			filePath: artifact.filePath,
			format: artifact.format,
			header: artifact.header,
			triangleCount: artifact.triangleCount,
			bounds: artifact.bounds,
			signedVolume: artifact.signedVolume,
			volume: artifact.volume,
			surfaceArea: artifact.surfaceArea,
			totalUniqueEdges: artifact.totalUniqueEdges,
			sampledSegments: artifact.sampledSegments,
			renderedSegmentCount: artifact.segments3d.length,
		};
	}
	if (artifact.kind === "dxf") {
		return {
			kind: artifact.kind,
			filePath: artifact.filePath,
			layerNames: artifact.layerNames,
			entityCounts: artifact.entityCounts,
			totalEntities: artifact.totalEntities,
			bounds: artifact.bounds,
			totalSegments: artifact.totalSegments,
			sampledSegments: artifact.sampledSegments,
			renderedSegmentCount: artifact.segments2d.length,
		};
	}
	if (artifact.kind === "touchstone") {
		return {
			kind: artifact.kind,
			filePath: artifact.filePath,
			ports: artifact.ports,
			optionLine: artifact.optionLine,
			optionLineExplicit: artifact.optionLineExplicit,
			frequencyUnit: artifact.frequencyUnit,
			parameter: artifact.parameter,
			dataFormat: artifact.dataFormat,
			referenceImpedanceOhms: artifact.referenceImpedanceOhms,
			pointCount: artifact.pointCount,
			frequencyMin: artifact.frequencyMin,
			frequencyMax: artifact.frequencyMax,
			comments: artifact.comments,
		};
	}
	return { ...artifact };
}

function formatActionResult(
	action: CadToolParams["action"],
	result: CadActionResult,
): AgentToolResult<Record<string, unknown>> {
	if (result.status === "tool_unavailable") {
		return {
			content: [
				{
					type: "text",
					text: `Kernel "${result.tool}" is unavailable (${result.configuredPath}). ${result.remediation}`,
				},
			],
			details: { action, ...result },
			isError: true,
		};
	}

	const summaryArtifact = result.artifact ? summarizeArtifact(result.artifact) : undefined;
	const textPayload = {
		...result,
		artifact: summaryArtifact,
	};
	return {
		content: [{ type: "text", text: JSON.stringify(textPayload, null, 2) }],
		details: { action, ...textPayload },
		isError: !result.ok,
	};
}

export function createCadSimulationTool(
	schema: typeof arktype,
	service: CadSimulationService | Promise<CadSimulationService>,
): ToolDefinition {
	return {
		name: "cad_simulation",
		label: "CAD and Simulation",
		description:
			"Audit local CAD/ECAD/CAE kernels, inspect real geometry/simulation artifacts (.stl, .step/.stp, .dxf, .s1p/.s2p, .raw, .cir), execute real local kernels (Python build123d/cadquery/FreeCAD, OpenSCAD, KiCad DRC, Ngspice, CalculiX), and open the interactive CAD viewport. Strict real-kernel policy: never fabricate mass, volume, stress, DRC, or SPICE numbers.",
		parameters: schema({
			action: schema(
				"'audit' | 'inspect_artifact' | 'run_cad_script' | 'openscad_render' | 'kicad_drc' | 'ngspice_sim' | 'calculix_fea' | 'open_viewport'",
			),
			filePath: "string?",
			outputPath: "string?",
			rawOutputPath: "string?",
			engine: "string?",
			imgSize: "string?",
			definesJson: "string?",
			timeoutMs: "number?",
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
			const params = rawParams as CadToolParams;
			try {
				const cad = await service;
				switch (params.action) {
					case "audit": {
						const report = await cad.audit();
						return {
							content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
							details: { action: params.action, ...report },
						};
					}
					case "inspect_artifact": {
						const filePath = required(params.filePath, "filePath");
						const artifact = await cad.inspectArtifact(ctx.cwd, filePath);
						const summary = summarizeArtifact(artifact);
						return {
							content: [{ type: "text", text: JSON.stringify(summary, null, 2) }],
							details: {
								action: params.action,
								strictRealSolve: STRICT_REAL_SOLVE,
								artifact: summary,
								panelTab: {
									surface: "ext:panel.tab.cad-viewport",
									target: filePath,
									dedupeKey: filePath,
									label: `CAD · ${filePath}`,
								},
							},
						};
					}
					case "run_cad_script": {
						const result = await cad.runCadScript(ctx.cwd, {
							filePath: required(params.filePath, "filePath"),
							engine: params.engine,
							timeoutMs: params.timeoutMs,
						});
						return formatActionResult(params.action, result);
					}
					case "openscad_render": {
						const result = await cad.openscadRender(ctx.cwd, {
							filePath: required(params.filePath, "filePath"),
							outputPath: params.outputPath,
							defines: parseDefines(params.definesJson),
							imgSize: params.imgSize,
							timeoutMs: params.timeoutMs,
						});
						return formatActionResult(params.action, result);
					}
					case "kicad_drc": {
						const result = await cad.kicadDrc(ctx.cwd, {
							filePath: required(params.filePath, "filePath"),
							outputPath: params.outputPath,
							timeoutMs: params.timeoutMs,
						});
						return formatActionResult(params.action, result);
					}
					case "ngspice_sim": {
						const result = await cad.ngspiceSim(ctx.cwd, {
							filePath: required(params.filePath, "filePath"),
							rawOutputPath: params.rawOutputPath,
							timeoutMs: params.timeoutMs,
						});
						return formatActionResult(params.action, result);
					}
					case "calculix_fea": {
						const result = await cad.calculixFea(ctx.cwd, {
							filePath: required(params.filePath, "filePath"),
							timeoutMs: params.timeoutMs,
						});
						return formatActionResult(params.action, result);
					}
					case "open_viewport": {
						const filePath = params.filePath?.trim();
						let artifactSummary: Record<string, unknown> | undefined;
						if (filePath) {
							const artifact = await cad.inspectArtifact(ctx.cwd, filePath);
							artifactSummary = summarizeArtifact(artifact);
						}
						const target = filePath || "workspace";
						return {
							content: [
								{
									type: "text",
									text: filePath
										? `Opened CAD viewport for ${filePath}.`
										: "Opened CAD and Simulation viewport.",
								},
							],
							details: {
								action: params.action,
								strictRealSolve: STRICT_REAL_SOLVE,
								filePath: filePath || null,
								artifact: artifactSummary,
								panelTab: {
									surface: "ext:panel.tab.cad-viewport",
									target,
									dedupeKey: target,
									label: filePath ? `CAD · ${filePath}` : "CAD 视口",
								},
							},
						};
					}
				}
			} catch (error) {
				return {
					content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
					details: { action: params.action, strictRealSolve: STRICT_REAL_SOLVE },
					isError: true,
				};
			}
		},
	};
}
