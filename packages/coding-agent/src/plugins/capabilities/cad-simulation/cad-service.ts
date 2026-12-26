import { access, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import {
	type ArtifactInspection,
	inspectArtifactBuffer,
	inspectNgspiceRawText,
	inspectStlBuffer,
} from "./artifact-inspector";

/**
 * Strict real-kernel invariant: never fabricate geometry, mass, stress, DRC,
 * or SPICE results. Every calculation must execute a genuine native kernel.
 */
export const STRICT_REAL_SOLVE = true as const;

export interface CadRunResult {
	stdout: Uint8Array;
	stderr: string;
	exitCode: number;
	notFound?: boolean;
	timedOut?: boolean;
}

export interface CadRunOptions {
	timeoutMs?: number;
	cwd?: string;
	env?: Record<string, string | undefined>;
}

export interface CadProcessRunner {
	run(command: string, args: string[], options?: CadRunOptions): Promise<CadRunResult>;
}

export interface CadServiceOptions {
	pythonPath?: string;
	freecadPath?: string;
	openscadPath?: string;
	kicadCliPath?: string;
	ngspicePath?: string;
	calculixPath?: string;
	gmshPath?: string;
	preferCommercial?: boolean;
	runner?: CadProcessRunner;
	pathExists?: (path: string) => Promise<boolean>;
}

export interface KernelToolStatus {
	name: string;
	command: string;
	available: boolean;
	version: string | null;
	remediation: string | null;
}

export interface PythonCadPackagesStatus {
	pythonCommand: string;
	available: boolean;
	version: string | null;
	packages: {
		build123d: boolean;
		cadquery: boolean;
		ezdxf: boolean;
	};
	remediation: string | null;
}

export interface CommercialSuiteStatus {
	name: string;
	category: "mcad" | "ecad" | "cae";
	detected: boolean;
	matchedPath: string | null;
}

export interface CadAuditReport {
	strictRealSolve: typeof STRICT_REAL_SOLVE;
	preferCommercial: boolean;
	routingPolicy: "commercial-first" | "open-source-first";
	openSourceTools: KernelToolStatus[];
	pythonPackages: PythonCadPackagesStatus;
	commercialSuites: CommercialSuiteStatus[];
}

export interface ToolUnavailableResult {
	ok: false;
	status: "tool_unavailable";
	strictRealSolve: typeof STRICT_REAL_SOLVE;
	tool: string;
	configuredPath: string;
	remediation: string;
}

export interface CadExecutionResult {
	ok: boolean;
	status: "completed" | "failed" | "timeout";
	strictRealSolve: typeof STRICT_REAL_SOLVE;
	tool: string;
	exitCode: number;
	durationMs: number;
	stdout: string;
	stderr: string;
	outputPath?: string;
	reportPath?: string;
	artifact?: ArtifactInspection;
	drcSummary?: {
		violationCount: number;
		unconnectedCount: number;
		raw: unknown;
	};
	feaSummary?: {
		staTail: string | null;
		datTail: string | null;
		frdPresent: boolean;
	};
}

export type CadActionResult = CadExecutionResult | ToolUnavailableResult;

const DEFAULT_TIMEOUT_MS = 120_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_LOG_CHARS = 16_000;

const HEADLESS_ENV: Record<string, string> = {
	QT_QPA_PLATFORM: "offscreen",
	LIBGL_ALWAYS_SOFTWARE: "1",
	OPENBLAS_NUM_THREADS: "1",
};

const REMEDIATIONS: Record<string, string> = {
	python: "Configure `pythonPath` to an isolated venv Python with build123d/cadquery/ezdxf (avoid the Windows Store stub).",
	freecadcmd: "Install FreeCAD (GPL) or set `freecadPath` to the full path of `freecadcmd`.",
	openscad: "Install OpenSCAD (GPL) or set `openscadPath` to the full path of `openscad`.",
	"kicad-cli": "Install KiCad 8+ (GPL) or set `kicadCliPath` to the full path of `kicad-cli`.",
	ngspice: "Install Ngspice or set `ngspicePath` to the full path of `ngspice`.",
	ccx: "Install CalculiX (`ccx`) or set `calculixPath` to the full path of `ccx`.",
	gmsh: "Install Gmsh CLI (`gmsh`) or set `gmshPath` to the full path of `gmsh`.",
};

interface CommercialCandidate {
	name: string;
	category: "mcad" | "ecad" | "cae";
	paths: string[];
}

const COMMERCIAL_CANDIDATES: CommercialCandidate[] = [
	{
		name: "SOLIDWORKS",
		category: "mcad",
		paths: ["C:\\Program Files\\SOLIDWORKS Corp\\SOLIDWORKS\\SLDWORKS.exe"],
	},
	{
		name: "Siemens NX",
		category: "mcad",
		paths: ["C:\\Program Files\\Siemens\\NX\\NXBIN\\ugraf.exe"],
	},
	{
		name: "PTC Creo",
		category: "mcad",
		paths: ["C:\\Program Files\\PTC\\Creo\\Parametric\\bin\\parametric.exe"],
	},
	{
		name: "Autodesk Fusion",
		category: "mcad",
		paths: ["/Applications/Autodesk Fusion.app"],
	},
	{
		name: "Altium Designer",
		category: "ecad",
		paths: ["C:\\Program Files\\Altium\\AD\\X2.EXE"],
	},
	{
		name: "ANSYS",
		category: "cae",
		paths: ["C:\\Program Files\\ANSYS Inc"],
	},
];

function isWindowsStorePythonStub(result: CadRunResult): boolean {
	if (result.exitCode === 9009) return true;
	const combined = `${result.stderr}\n${new TextDecoder().decode(result.stdout)}`.toLowerCase();
	return (
		combined.includes("python was not found") ||
		combined.includes("microsoft store") ||
		combined.includes("windowsapps\\python")
	);
}

function isCommandNotFound(result: CadRunResult): boolean {
	if (result.notFound) return true;
	if (result.exitCode === 127) return true;
	const lower = result.stderr.toLowerCase();
	return (
		lower.includes("enoent") ||
		lower.includes("executable file not found") ||
		lower.includes("not recognized as an internal or external command")
	);
}

function truncate(text: string, limit = MAX_LOG_CHARS): string {
	if (text.length <= limit) return text;
	return `${text.slice(0, limit)}\n… [truncated ${text.length - limit} chars]`;
}

function clampTimeout(timeoutMs?: number): number {
	if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) return DEFAULT_TIMEOUT_MS;
	return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(timeoutMs)));
}

function firstVersionLine(result: CadRunResult): string | null {
	const text = `${new TextDecoder().decode(result.stdout)}\n${result.stderr}`;
	const line = text
		.split(/\r?\n/)
		.map(entry => entry.trim())
		.find(Boolean);
	return line ? line.slice(0, 160) : null;
}

class BunCadProcessRunner implements CadProcessRunner {
	async run(command: string, args: string[], options: CadRunOptions = {}): Promise<CadRunResult> {
		let child: Bun.Subprocess<"ignore", "pipe", "pipe">;
		try {
			child = Bun.spawn([command, ...args], {
				cwd: options.cwd,
				stdin: "ignore",
				stdout: "pipe",
				stderr: "pipe",
				env: {
					...process.env,
					...HEADLESS_ENV,
					...options.env,
				},
			});
		} catch (error) {
			return {
				stdout: new Uint8Array(),
				stderr: error instanceof Error ? error.message : String(error),
				exitCode: -1,
				notFound: true,
			};
		}

		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			try {
				child.kill();
			} catch {
				// Process may have already exited.
			}
		}, clampTimeout(options.timeoutMs));

		try {
			const [stdoutBuf, stderr, exitCode] = await Promise.all([
				new Response(child.stdout).arrayBuffer(),
				new Response(child.stderr).text(),
				child.exited,
			]);
			return {
				stdout: new Uint8Array(stdoutBuf),
				stderr,
				exitCode,
				timedOut,
			};
		} finally {
			clearTimeout(timer);
		}
	}
}

async function defaultPathExists(path: string): Promise<boolean> {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
}

function isInsideRoot(root: string, candidate: string): boolean {
	const rel = relative(root, candidate);
	const prefix = `..${process.platform === "win32" ? "\\" : "/"}`;
	return Boolean(rel) && rel !== ".." && !rel.startsWith(prefix) && !isAbsolute(rel);
}

export async function resolveWorkspaceFile(
	cwd: string,
	inputPath: string,
	allowedExtensions?: readonly string[],
): Promise<string> {
	if (!inputPath.trim()) throw new Error("File path is required");
	const root = await realpath(cwd);
	const candidate = resolve(root, inputPath);
	if (!isInsideRoot(root, candidate)) {
		throw new Error("Path must be inside the current workspace");
	}
	const resolved = await realpath(candidate);
	if (!isInsideRoot(root, resolved)) {
		throw new Error("Path must be inside the current workspace");
	}
	const info = await stat(resolved);
	if (!info.isFile()) {
		throw new Error("Path must refer to a regular file");
	}
	if (allowedExtensions && allowedExtensions.length > 0) {
		const ext = extname(resolved).toLowerCase();
		if (!allowedExtensions.includes(ext)) {
			throw new Error(`Expected file extension in [${allowedExtensions.join(", ")}], got "${ext || "(none)"}"`);
		}
	}
	return resolved;
}

export async function resolveWorkspaceOutput(cwd: string, outputPath: string): Promise<string> {
	if (!outputPath.trim()) throw new Error("Output path is required");
	const root = await realpath(cwd);
	const candidate = resolve(root, outputPath);
	if (!isInsideRoot(root, candidate)) {
		throw new Error("Output path must be inside the current workspace");
	}
	const parentDir = dirname(candidate);
	let realParent = parentDir;
	try {
		realParent = await realpath(parentDir);
	} catch {
		// Parent directory may not exist yet; lexical check already enforced containment.
		return candidate;
	}
	const parentRel = relative(root, realParent);
	const prefix = `..${process.platform === "win32" ? "\\" : "/"}`;
	if (parentRel === ".." || parentRel.startsWith(prefix) || isAbsolute(parentRel)) {
		throw new Error("Output path must be inside the current workspace");
	}
	return join(realParent, basename(candidate));
}

function unavailable(tool: string, configuredPath: string, customHint?: string): ToolUnavailableResult {
	return {
		ok: false,
		status: "tool_unavailable",
		strictRealSolve: STRICT_REAL_SOLVE,
		tool,
		configuredPath,
		remediation: customHint ?? REMEDIATIONS[tool] ?? `Install ${tool} or configure its executable path in plugin settings.`,
	};
}

export class CadSimulationService {
	#options: {
		pythonPath: string;
		freecadPath: string;
		openscadPath: string;
		kicadCliPath: string;
		ngspicePath: string;
		calculixPath: string;
		gmshPath: string;
		preferCommercial: boolean;
	};
	#runner: CadProcessRunner;
	#pathExists: (path: string) => Promise<boolean>;
	#disposed = false;

	constructor(options: CadServiceOptions = {}) {
		this.#options = {
			pythonPath: options.pythonPath?.trim() ?? "",
			freecadPath: options.freecadPath?.trim() ?? "",
			openscadPath: options.openscadPath?.trim() ?? "",
			kicadCliPath: options.kicadCliPath?.trim() ?? "",
			ngspicePath: options.ngspicePath?.trim() ?? "",
			calculixPath: options.calculixPath?.trim() ?? "",
			gmshPath: options.gmshPath?.trim() ?? "",
			preferCommercial: options.preferCommercial ?? true,
		};
		this.#runner = options.runner ?? new BunCadProcessRunner();
		this.#pathExists = options.pathExists ?? defaultPathExists;
	}

	get disposed(): boolean {
		return this.#disposed;
	}

	async audit(): Promise<CadAuditReport> {
		this.#assertActive();
		const toolSpecs: Array<{ name: string; command: string; args: string[] }> = [
			{ name: "freecadcmd", command: this.#options.freecadPath || "freecadcmd", args: ["--version"] },
			{ name: "openscad", command: this.#options.openscadPath || "openscad", args: ["--version"] },
			{ name: "kicad-cli", command: this.#options.kicadCliPath || "kicad-cli", args: ["--version"] },
			{ name: "ngspice", command: this.#options.ngspicePath || "ngspice", args: ["--version"] },
			{ name: "ccx", command: this.#options.calculixPath || "ccx", args: ["-v"] },
			{ name: "gmsh", command: this.#options.gmshPath || "gmsh", args: ["--version"] },
		];

		const [openSourceTools, pythonPackages, commercialSuites] = await Promise.all([
			Promise.all(toolSpecs.map(spec => this.#probeTool(spec.name, spec.command, spec.args))),
			this.#probePythonPackages(),
			this.#probeCommercialSuites(),
		]);

		return {
			strictRealSolve: STRICT_REAL_SOLVE,
			preferCommercial: this.#options.preferCommercial,
			routingPolicy: this.#options.preferCommercial ? "commercial-first" : "open-source-first",
			openSourceTools,
			pythonPackages,
			commercialSuites,
		};
	}

	async inspectArtifact(
		cwd: string,
		filePath: string,
		options?: { maxSegments?: number },
	): Promise<ArtifactInspection> {
		this.#assertActive();
		const resolved = await resolveWorkspaceFile(cwd, filePath);
		const bytes = new Uint8Array(await readFile(resolved));
		return inspectArtifactBuffer(filePath, bytes, options);
	}

	async runCadScript(
		cwd: string,
		params: { filePath: string; engine?: string; timeoutMs?: number },
	): Promise<CadActionResult> {
		this.#assertActive();
		const scriptPath = await resolveWorkspaceFile(cwd, params.filePath, [".py", ".fcmacro"]);
		const root = await realpath(cwd);
		const engine = (params.engine ?? "build123d").toLowerCase();
		const isFreecad = engine === "freecad" || extname(scriptPath).toLowerCase() === ".fcmacro";
		const command = isFreecad
			? this.#options.freecadPath || "freecadcmd"
			: this.#resolvePythonCommand();
		const toolName = isFreecad ? "freecadcmd" : "python";
		const startedAt = Date.now();
		const result = await this.#runner.run(command, [scriptPath], {
			cwd: root,
			timeoutMs: clampTimeout(params.timeoutMs),
		});
		if (isCommandNotFound(result) || (!isFreecad && isWindowsStorePythonStub(result))) {
			return unavailable(toolName, command);
		}
		return this.#formatExecution(toolName, result, Date.now() - startedAt);
	}

	async openscadRender(
		cwd: string,
		params: {
			filePath: string;
			outputPath?: string;
			defines?: Record<string, string | number | boolean>;
			imgSize?: string;
			timeoutMs?: number;
		},
	): Promise<CadActionResult> {
		this.#assertActive();
		const scadPath = await resolveWorkspaceFile(cwd, params.filePath, [".scad"]);
		const root = await realpath(cwd);
		const defaultOut = params.filePath.replace(/\.scad$/i, ".stl");
		const outPath = await resolveWorkspaceOutput(cwd, params.outputPath ?? defaultOut);
		const command = this.#options.openscadPath || "openscad";
		const args = ["-o", outPath];
		if (params.imgSize) {
			if (!/^\d{2,5}[x,]\d{2,5}$/i.test(params.imgSize.trim())) {
				throw new Error("imgSize must match WIDTHxHEIGHT (e.g. 800x600)");
			}
			args.push("--imgsize", params.imgSize.trim().replace("x", ","));
		}
		if (params.defines) {
			for (const [key, value] of Object.entries(params.defines)) {
				if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
					throw new Error(`Invalid OpenSCAD define name: ${key}`);
				}
				const formatted = typeof value === "string" ? JSON.stringify(value) : String(value);
				args.push("-D", `${key}=${formatted}`);
			}
		}
		args.push(scadPath);

		const startedAt = Date.now();
		const result = await this.#runner.run(command, args, {
			cwd: root,
			timeoutMs: clampTimeout(params.timeoutMs),
		});
		if (isCommandNotFound(result)) {
			return unavailable("openscad", command);
		}

		let artifact: ArtifactInspection | undefined;
		if (result.exitCode === 0 && !result.timedOut && extname(outPath).toLowerCase() === ".stl") {
			try {
				const bytes = new Uint8Array(await readFile(outPath));
				artifact = inspectStlBuffer(params.outputPath ?? defaultOut, bytes);
			} catch {
				// Leave artifact omitted when kernel did not emit a readable STL.
			}
		}

		return {
			...this.#formatExecution("openscad", result, Date.now() - startedAt),
			outputPath: outPath,
			artifact,
		};
	}

	async kicadDrc(
		cwd: string,
		params: { filePath: string; outputPath?: string; timeoutMs?: number },
	): Promise<CadActionResult> {
		this.#assertActive();
		const pcbPath = await resolveWorkspaceFile(cwd, params.filePath, [".kicad_pcb"]);
		const root = await realpath(cwd);
		const defaultReport = params.filePath.replace(/\.kicad_pcb$/i, ".drc.json");
		const reportPath = await resolveWorkspaceOutput(cwd, params.outputPath ?? defaultReport);
		const command = this.#options.kicadCliPath || "kicad-cli";
		const startedAt = Date.now();
		const result = await this.#runner.run(
			command,
			["pcb", "drc", "--format", "json", "--output", reportPath, pcbPath],
			{ cwd: root, timeoutMs: clampTimeout(params.timeoutMs) },
		);
		if (isCommandNotFound(result)) {
			return unavailable("kicad-cli", command);
		}

		let drcSummary: CadExecutionResult["drcSummary"];
		try {
			const raw = JSON.parse(await readFile(reportPath, "utf8")) as {
				violations?: unknown[];
				unconnected_items?: unknown[];
			};
			drcSummary = {
				violationCount: Array.isArray(raw.violations) ? raw.violations.length : 0,
				unconnectedCount: Array.isArray(raw.unconnected_items) ? raw.unconnected_items.length : 0,
				raw,
			};
		} catch {
			// Only report real parsed DRC JSON; never fabricate pass/zero counts.
		}

		return {
			...this.#formatExecution("kicad-cli", result, Date.now() - startedAt),
			reportPath,
			drcSummary,
		};
	}

	async ngspiceSim(
		cwd: string,
		params: { filePath: string; rawOutputPath?: string; timeoutMs?: number },
	): Promise<CadActionResult> {
		this.#assertActive();
		const cirPath = await resolveWorkspaceFile(cwd, params.filePath, [".cir", ".sp", ".spice", ".net"]);
		const root = await realpath(cwd);
		const command = this.#options.ngspicePath || "ngspice";
		const args = ["-b"];
		let resolvedRawPath: string | undefined;
		if (params.rawOutputPath) {
			resolvedRawPath = await resolveWorkspaceOutput(cwd, params.rawOutputPath);
			args.push("-r", resolvedRawPath);
		}
		args.push(cirPath);

		const startedAt = Date.now();
		const result = await this.#runner.run(command, args, {
			cwd: root,
			timeoutMs: clampTimeout(params.timeoutMs),
		});
		if (isCommandNotFound(result)) {
			return unavailable("ngspice", command);
		}

		let artifact: ArtifactInspection | undefined;
		if (resolvedRawPath && result.exitCode === 0 && !result.timedOut) {
			try {
				const rawText = await readFile(resolvedRawPath, "utf8");
				artifact = inspectNgspiceRawText(params.rawOutputPath!, rawText);
			} catch {
				// Leave artifact omitted when rawfile was not created or unreadable.
			}
		}

		return {
			...this.#formatExecution("ngspice", result, Date.now() - startedAt),
			outputPath: resolvedRawPath,
			artifact,
		};
	}

	async calculixFea(
		cwd: string,
		params: { filePath: string; timeoutMs?: number },
	): Promise<CadActionResult> {
		this.#assertActive();
		const inpPath = await resolveWorkspaceFile(cwd, params.filePath, [".inp"]);
		const root = await realpath(cwd);
		const command = this.#options.calculixPath || "ccx";
		const jobBase = inpPath.slice(0, -4);
		const startedAt = Date.now();
		const result = await this.#runner.run(command, [jobBase], {
			cwd: dirname(inpPath) || root,
			timeoutMs: clampTimeout(params.timeoutMs),
		});
		if (isCommandNotFound(result)) {
			return unavailable("ccx", command);
		}

		const [staTail, datTail, frdPresent] = await Promise.all([
			readFile(`${jobBase}.sta`, "utf8")
				.then(text => truncate(text.trim(), 2000))
				.catch(() => null),
			readFile(`${jobBase}.dat`, "utf8")
				.then(text => truncate(text.trim(), 4000))
				.catch(() => null),
			this.#pathExists(`${jobBase}.frd`),
		]);

		return {
			...this.#formatExecution("ccx", result, Date.now() - startedAt),
			outputPath: frdPresent ? `${jobBase}.frd` : undefined,
			feaSummary: {
				staTail,
				datTail,
				frdPresent,
			},
		};
	}

	dispose(): void {
		this.#disposed = true;
	}

	#resolvePythonCommand(): string {
		if (this.#options.pythonPath) return this.#options.pythonPath;
		return process.platform === "win32" ? "py" : "python3";
	}

	async #probeTool(name: string, command: string, args: string[]): Promise<KernelToolStatus> {
		const result = await this.#runner.run(command, args, { timeoutMs: 8_000 });
		if (isCommandNotFound(result) || result.timedOut) {
			return {
				name,
				command,
				available: false,
				version: null,
				remediation: REMEDIATIONS[name] ?? null,
			};
		}
		// Some CLIs (e.g. `ccx -v`, `openscad --version`) exit 0 or print version to stderr.
		const version = firstVersionLine(result);
		const available = result.exitCode === 0 || (name === "ccx" && Boolean(version?.toLowerCase().includes("calculix")));
		return {
			name,
			command,
			available,
			version: available ? version : null,
			remediation: available ? null : (REMEDIATIONS[name] ?? null),
		};
	}

	async #probePythonPackages(): Promise<PythonCadPackagesStatus> {
		const command = this.#resolvePythonCommand();
		const probeCode =
			"import importlib.util, json, sys; print(json.dumps({'version': sys.version.split()[0], 'build123d': bool(importlib.util.find_spec('build123d')), 'cadquery': bool(importlib.util.find_spec('cadquery')), 'ezdxf': bool(importlib.util.find_spec('ezdxf'))}))";
		const result = await this.#runner.run(command, ["-c", probeCode], { timeoutMs: 8_000 });
		if (isCommandNotFound(result) || isWindowsStorePythonStub(result) || result.timedOut || result.exitCode !== 0) {
			return {
				pythonCommand: command,
				available: false,
				version: null,
				packages: { build123d: false, cadquery: false, ezdxf: false },
				remediation: REMEDIATIONS.python!,
			};
		}
		try {
			const parsed = JSON.parse(new TextDecoder().decode(result.stdout).trim()) as {
				version?: string;
				build123d?: boolean;
				cadquery?: boolean;
				ezdxf?: boolean;
			};
			return {
				pythonCommand: command,
				available: true,
				version: typeof parsed.version === "string" ? parsed.version : null,
				packages: {
					build123d: Boolean(parsed.build123d),
					cadquery: Boolean(parsed.cadquery),
					ezdxf: Boolean(parsed.ezdxf),
				},
				remediation: null,
			};
		} catch {
			return {
				pythonCommand: command,
				available: false,
				version: null,
				packages: { build123d: false, cadquery: false, ezdxf: false },
				remediation: REMEDIATIONS.python!,
			};
		}
	}

	async #probeCommercialSuites(): Promise<CommercialSuiteStatus[]> {
		return Promise.all(
			COMMERCIAL_CANDIDATES.map(async suite => {
				for (const candidate of suite.paths) {
					if (await this.#pathExists(candidate)) {
						return {
							name: suite.name,
							category: suite.category,
							detected: true,
							matchedPath: candidate,
						};
					}
				}
				return {
					name: suite.name,
					category: suite.category,
					detected: false,
					matchedPath: null,
				};
			}),
		);
	}

	#formatExecution(tool: string, result: CadRunResult, durationMs: number): CadExecutionResult {
		const stdout = truncate(new TextDecoder().decode(result.stdout));
		const stderr = truncate(result.stderr);
		const status: CadExecutionResult["status"] = result.timedOut
			? "timeout"
			: result.exitCode === 0
				? "completed"
				: "failed";
		return {
			ok: status === "completed",
			status,
			strictRealSolve: STRICT_REAL_SOLVE,
			tool,
			exitCode: result.exitCode,
			durationMs,
			stdout,
			stderr,
		};
	}

	#assertActive(): void {
		if (this.#disposed) throw new Error("CAD and Simulation plugin is disposed");
	}
}
