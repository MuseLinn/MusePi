import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { BlenderRenderEngine } from "./config";

export type { BlenderRenderEngine } from "./config";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const MAX_PNG_BYTES = 30_000_000;
const MAX_PYTHON_CHARS = 131_072;
const INSPECT_SENTINEL = "MUSEPI_BLENDER_JSON:";
const SETUP_GUIDANCE =
	"Open Blender (or install it from https://www.blender.org/download/) and enable the official Blender Lab MCP add-on (https://www.blender.org/lab/mcp-server/), or configure blenderPath in plugin settings, then try again.";

export interface BlenderRunResult {
	stdout: Uint8Array;
	stderr: string;
	exitCode: number;
}

export interface BlenderProcessRunner {
	run(command: string, args: string[], options?: { timeoutMs?: number }): Promise<BlenderRunResult>;
}

export interface BlenderMcpResponse {
	ok: boolean;
	status: number;
	json(): Promise<unknown>;
	text(): Promise<string>;
}

export type BlenderMcpFetcher = (
	url: string,
	init: { method: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<BlenderMcpResponse>;

export interface BlenderServiceOptions {
	blenderPath?: string;
	mcpEndpoint?: string;
	defaultRenderEngine?: BlenderRenderEngine;
	runner?: BlenderProcessRunner;
	fetcher?: BlenderMcpFetcher;
}

export interface BlenderStatusResult {
	state: "connected" | "not_connected";
	cliAvailable: boolean;
	cliVersion: string | null;
	blenderPath: string;
	mcpEndpoint: string | null;
	mcpReachable: boolean;
	mcpError: string | null;
	guidance?: string;
}

export interface BlenderDatablockCounts {
	scenes: number;
	objects: number;
	meshes: number;
	materials: number;
	images: number;
	collections: number;
	cameras: number;
	lights: number;
}

export interface BlenderObjectSummary {
	name: string;
	type: string;
	collections: string[];
	materials: string[];
}

export interface BlenderInspectResult {
	blendPath: string;
	source: "cli";
	blenderVersion: string | null;
	renderEngine: string | null;
	datablocks: BlenderDatablockCounts;
	objects: BlenderObjectSummary[];
	materials: string[];
	missingFiles: string[];
	linkedLibraries: string[];
}

export interface BlenderRenderOptions {
	engine?: BlenderRenderEngine;
	width?: number;
	height?: number;
	samples?: number;
	frame?: number;
}

export interface BlenderRenderResult {
	blendPath: string;
	png: Uint8Array;
	engine: BlenderRenderEngine;
	renderedAt: number;
	source: "mcp" | "cli";
	width: number;
	height: number;
}

export interface BlenderExecuteResult {
	source: "mcp" | "cli";
	blendPath: string | null;
	stdout: string;
	stderr: string;
	result?: unknown;
}

export class BlenderSafetyError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = "BlenderSafetyError";
		this.code = code;
	}
}

class BunBlenderProcessRunner implements BlenderProcessRunner {
	async run(command: string, args: string[], options: { timeoutMs?: number } = {}): Promise<BlenderRunResult> {
		const child = Bun.spawn([command, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		const timer = setTimeout(() => child.kill(), options.timeoutMs ?? 60_000);
		try {
			const [stdout, stderr, exitCode] = await Promise.all([
				new Response(child.stdout).arrayBuffer(),
				new Response(child.stderr).text(),
				child.exited,
			]);
			return { stdout: new Uint8Array(stdout), stderr, exitCode };
		} finally {
			clearTimeout(timer);
		}
	}
}

const INSPECT_SCRIPT = [
	"import json, os, bpy",
	"data = bpy.data",
	"scene = bpy.context.scene",
	"missing = []",
	"for img in data.images:",
	"    if img.source in ('FILE', 'MOVIE', 'SEQUENCE') and img.packed_file is None and img.filepath:",
	"        abs_path = bpy.path.abspath(img.filepath, library=img.library)",
	"        if abs_path and not os.path.exists(abs_path):",
	"            missing.append(img.filepath)",
	"for lib in data.libraries:",
	"    if lib.filepath:",
	"        abs_path = bpy.path.abspath(lib.filepath)",
	"        if abs_path and not os.path.exists(abs_path):",
	"            missing.append(lib.filepath)",
	"for snd in data.sounds:",
	"    if snd.packed_file is None and snd.filepath:",
	"        abs_path = bpy.path.abspath(snd.filepath, library=snd.library)",
	"        if abs_path and not os.path.exists(abs_path):",
	"            missing.append(snd.filepath)",
	"for fnt in data.fonts:",
	"    if fnt.packed_file is None and fnt.filepath and fnt.filepath != '<builtin>':",
	"        abs_path = bpy.path.abspath(fnt.filepath, library=fnt.library)",
	"        if abs_path and not os.path.exists(abs_path):",
	"            missing.append(fnt.filepath)",
	"objects = [",
	"    {",
	"        'name': obj.name,",
	"        'type': obj.type,",
	"        'collections': sorted([col.name for col in obj.users_collection]),",
	"        'materials': [slot.material.name for slot in obj.material_slots if slot.material is not None],",
	"    }",
	"    for obj in data.objects",
	"]",
	"payload = {",
	"    'blenderVersion': bpy.app.version_string,",
	"    'renderEngine': scene.render.engine if scene is not None else None,",
	"    'datablocks': {",
	"        'scenes': len(data.scenes),",
	"        'objects': len(data.objects),",
	"        'meshes': len(data.meshes),",
	"        'materials': len(data.materials),",
	"        'images': len(data.images),",
	"        'collections': len(data.collections),",
	"        'cameras': len(data.cameras),",
	"        'lights': len(data.lights),",
	"    },",
	"    'objects': objects,",
	"    'materials': sorted([m.name for m in data.materials]),",
	"    'missingFiles': sorted(set(missing)),",
	"    'linkedLibraries': sorted([lib.filepath for lib in data.libraries if lib.filepath]),",
	"}",
	`print(${JSON.stringify(INSPECT_SENTINEL)} + json.dumps(payload, ensure_ascii=False))`,
].join("\n");

export function assertSafeBlenderPython(code: string): void {
	if (typeof code !== "string" || code.trim().length === 0) {
		throw new BlenderSafetyError("INVALID_BPY_SCRIPT", "Python code must be a non-empty string.");
	}
	if (code.length > MAX_PYTHON_CHARS) {
		throw new BlenderSafetyError(
			"BPY_SCRIPT_TOO_LARGE",
			`Python code exceeds the ${MAX_PYTHON_CHARS}-character safety limit.`,
		);
	}
	if (/read_factory_settings/i.test(code)) {
		throw new BlenderSafetyError(
			"UNSAFE_BPY_READ_FACTORY_SETTINGS",
			"Blocked unsafe bpy call: read_factory_settings / wm.read_factory_settings is forbidden because it resets Blender and unloads the Blender Lab MCP add-on.",
		);
	}
}

export function parseBlenderVersion(output: string): string | null {
	const match = output.match(/Blender\s+([0-9]+(?:\.[0-9]+)*(?:-[A-Za-z0-9._-]+)?)/i);
	return match?.[1] ?? null;
}

export function validateMcpEndpoint(endpoint: string | undefined): string | null {
	const trimmed = endpoint?.trim() ?? "";
	if (!trimmed) return null;
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error(`Invalid Blender MCP endpoint URL: ${trimmed}`);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error("Blender MCP endpoint must use http:// or https://");
	}
	return parsed.toString();
}

function validateRenderEngine(
	engine: BlenderRenderEngine | undefined,
	fallback: BlenderRenderEngine,
): BlenderRenderEngine {
	const selected = engine ?? fallback;
	if (selected !== "BLENDER_EEVEE_NEXT" && selected !== "CYCLES") {
		throw new Error(`Unsupported Blender render engine: ${String(selected)}`);
	}
	return selected;
}

function validateDimension(value: number | undefined, fallback: number, name: string): number {
	const resolved = value ?? fallback;
	if (!Number.isInteger(resolved) || resolved < 64 || resolved > 4096) {
		throw new Error(`${name} must be an integer between 64 and 4096.`);
	}
	return resolved;
}

function assertValidPng(bytes: Uint8Array, source: string): void {
	if (
		bytes.length < PNG_SIGNATURE.length ||
		bytes.length > MAX_PNG_BYTES ||
		PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)
	) {
		throw new Error(`Blender (${source}) returned an invalid or oversized PNG image.`);
	}
}

function assertInsideWorkspace(root: string, candidate: string): void {
	const rel = relative(root, candidate);
	if (!rel || rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(rel)) {
		throw new Error("Blender .blend path must be inside the current workspace.");
	}
}

function buildRenderScript(
	outputPath: string,
	engine: BlenderRenderEngine,
	width: number,
	height: number,
	frame: number | undefined,
	samples: number | undefined,
): string {
	const lines = [
		"import bpy",
		"scene = bpy.context.scene",
		`scene.render.engine = ${JSON.stringify(engine)}`,
		`scene.render.resolution_x = ${width}`,
		`scene.render.resolution_y = ${height}`,
		"scene.render.resolution_percentage = 100",
		"scene.render.image_settings.file_format = 'PNG'",
		`scene.render.filepath = ${JSON.stringify(outputPath)}`,
	];
	if (frame !== undefined) lines.push(`scene.frame_set(${frame})`);
	if (samples !== undefined) {
		if (engine === "CYCLES") {
			lines.push(`scene.cycles.samples = ${samples}`);
		} else {
			lines.push("if hasattr(scene, 'eevee') and hasattr(scene.eevee, 'taa_render_samples'):");
			lines.push(`    scene.eevee.taa_render_samples = ${samples}`);
		}
	}
	lines.push("bpy.ops.render.render(write_still=True)");
	return lines.join("\n");
}

function extractBase64PngFromMcpPayload(payload: unknown): Uint8Array | null {
	if (!payload || typeof payload !== "object") return null;
	const root = payload as Record<string, unknown>;
	const result = root.result && typeof root.result === "object" ? (root.result as Record<string, unknown>) : root;
	const content = result.content;
	if (Array.isArray(content)) {
		for (const item of content) {
			if (!item || typeof item !== "object") continue;
			const block = item as Record<string, unknown>;
			if (block.type === "image" && typeof block.data === "string" && block.data.length > 0) {
				const bytes = Uint8Array.from(Buffer.from(block.data, "base64"));
				assertValidPng(bytes, "MCP");
				return bytes;
			}
		}
	}
	if (typeof result.data === "string" && result.data.length > 0) {
		const bytes = Uint8Array.from(Buffer.from(result.data, "base64"));
		assertValidPng(bytes, "MCP");
		return bytes;
	}
	return null;
}

function parseInspectOutput(stdout: string, blendPath: string): BlenderInspectResult {
	const line = stdout.split(/\r?\n/).findLast(entry => entry.startsWith(INSPECT_SENTINEL));
	if (!line) {
		throw new Error("Blender inspection produced no structured JSON output.");
	}
	const raw = JSON.parse(line.slice(INSPECT_SENTINEL.length)) as Partial<BlenderInspectResult>;
	const datablocks = raw.datablocks ?? {
		scenes: 0,
		objects: 0,
		meshes: 0,
		materials: 0,
		images: 0,
		collections: 0,
		cameras: 0,
		lights: 0,
	};
	return {
		blendPath,
		source: "cli",
		blenderVersion: typeof raw.blenderVersion === "string" ? raw.blenderVersion : null,
		renderEngine: typeof raw.renderEngine === "string" ? raw.renderEngine : null,
		datablocks,
		objects: Array.isArray(raw.objects) ? raw.objects : [],
		materials: Array.isArray(raw.materials) ? raw.materials : [],
		missingFiles: Array.isArray(raw.missingFiles) ? raw.missingFiles : [],
		linkedLibraries: Array.isArray(raw.linkedLibraries) ? raw.linkedLibraries : [],
	};
}

export class BlenderService {
	#blenderPath: string;
	#mcpEndpoint: string | null;
	#defaultRenderEngine: BlenderRenderEngine;
	#runner: BlenderProcessRunner;
	#fetcher: BlenderMcpFetcher;
	#disposed = false;

	constructor(options: BlenderServiceOptions = {}) {
		this.#blenderPath = options.blenderPath?.trim() || "blender";
		this.#mcpEndpoint = options.mcpEndpoint?.trim() ? validateMcpEndpoint(options.mcpEndpoint) : null;
		this.#defaultRenderEngine = options.defaultRenderEngine ?? "BLENDER_EEVEE_NEXT";
		this.#runner = options.runner ?? new BunBlenderProcessRunner();
		this.#fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
	}

	async status(): Promise<BlenderStatusResult> {
		this.#assertActive();
		const [cli, mcp] = await Promise.all([this.#probeCli(), this.#probeMcp()]);
		const connected = cli.available || mcp.reachable;
		return {
			state: connected ? "connected" : "not_connected",
			cliAvailable: cli.available,
			cliVersion: cli.version,
			blenderPath: this.#blenderPath,
			mcpEndpoint: this.#mcpEndpoint,
			mcpReachable: mcp.reachable,
			mcpError: mcp.error,
			...(connected ? {} : { guidance: SETUP_GUIDANCE }),
		};
	}

	async inspectBlend(cwd: string, blendPath: string): Promise<BlenderInspectResult> {
		this.#assertActive();
		const resolvedPath = await this.#resolveBlendPath(cwd, blendPath);
		const result = await this.#runCli([
			"--background",
			resolvedPath,
			"--python-exit-code",
			"1",
			"--python-expr",
			INSPECT_SCRIPT,
		]);
		const stdout = new TextDecoder().decode(result.stdout);
		if (result.exitCode !== 0) {
			const detail = result.stderr.trim() || stdout.trim() || `exit code ${result.exitCode}`;
			throw new Error(`Blender inspect failed: ${detail}`);
		}
		return parseInspectOutput(stdout, resolvedPath);
	}

	async renderPreview(
		cwd: string,
		blendPath: string,
		options: BlenderRenderOptions = {},
	): Promise<BlenderRenderResult> {
		this.#assertActive();
		const resolvedPath = await this.#resolveBlendPath(cwd, blendPath);
		const engine = validateRenderEngine(options.engine, this.#defaultRenderEngine);
		const width = validateDimension(options.width, 640, "width");
		const height = validateDimension(options.height, 360, "height");
		if (
			options.samples !== undefined &&
			(!Number.isInteger(options.samples) || options.samples < 1 || options.samples > 256)
		) {
			throw new Error("samples must be an integer between 1 and 256.");
		}
		if (options.frame !== undefined && !Number.isInteger(options.frame)) {
			throw new Error("frame must be an integer.");
		}

		if (this.#mcpEndpoint) {
			const mcpResult = await this.#callMcp(
				"tools/call",
				{
					name: "render_preview",
					arguments: {
						blendPath: resolvedPath,
						engine,
						width,
						height,
						samples: options.samples,
						frame: options.frame,
					},
				},
				60_000,
			).catch(() => null);
			const mcpPng = extractBase64PngFromMcpPayload(mcpResult);
			if (mcpPng) {
				return {
					blendPath: resolvedPath,
					png: mcpPng,
					engine,
					renderedAt: Date.now(),
					source: "mcp",
					width,
					height,
				};
			}
		}

		const tempDir = await mkdtemp(join(tmpdir(), "musepi-blender-render-"));
		const outputPath = join(tempDir, "preview.png");
		try {
			const script = buildRenderScript(outputPath, engine, width, height, options.frame, options.samples);
			const result = await this.#runCli(
				["--background", resolvedPath, "--python-exit-code", "1", "--python-expr", script],
				120_000,
			);
			if (result.exitCode !== 0) {
				const detail =
					result.stderr.trim() || new TextDecoder().decode(result.stdout).trim() || `exit code ${result.exitCode}`;
				throw new Error(`Blender render failed: ${detail}`);
			}
			const bytes = new Uint8Array(await readFile(outputPath));
			assertValidPng(bytes, "CLI");
			return {
				blendPath: resolvedPath,
				png: bytes,
				engine,
				renderedAt: Date.now(),
				source: "cli",
				width,
				height,
			};
		} finally {
			await rm(tempDir, { recursive: true, force: true });
		}
	}

	async executePython(cwd: string, code: string, blendPath?: string): Promise<BlenderExecuteResult> {
		this.#assertActive();
		assertSafeBlenderPython(code);
		const resolvedPath = blendPath ? await this.#resolveBlendPath(cwd, blendPath) : null;

		if (this.#mcpEndpoint && !resolvedPath) {
			const response = await this.#callMcp("tools/call", { name: "execute_python", arguments: { code } }, 60_000);
			if (response && typeof response === "object" && "error" in response && response.error) {
				const err = response.error as { message?: string };
				throw new Error(`Blender MCP execute_python failed: ${err.message ?? JSON.stringify(response.error)}`);
			}
			const root = (response && typeof response === "object" ? response : {}) as Record<string, unknown>;
			const result = (root.result ?? response) as Record<string, unknown> | undefined;
			return {
				source: "mcp",
				blendPath: null,
				stdout: typeof result?.stdout === "string" ? result.stdout : JSON.stringify(result ?? null),
				stderr: typeof result?.stderr === "string" ? result.stderr : "",
				result,
			};
		}

		const args = ["--background"];
		if (resolvedPath) args.push(resolvedPath);
		args.push("--python-exit-code", "1", "--python-expr", code);
		const result = await this.#runCli(args, 60_000);
		const stdout = new TextDecoder().decode(result.stdout);
		if (result.exitCode !== 0) {
			const detail = result.stderr.trim() || stdout.trim() || `exit code ${result.exitCode}`;
			throw new Error(`Blender script failed: ${detail}`);
		}
		return {
			source: "cli",
			blendPath: resolvedPath,
			stdout,
			stderr: result.stderr,
		};
	}

	dispose(): void {
		this.#disposed = true;
	}

	async #probeCli(): Promise<{ available: boolean; version: string | null }> {
		try {
			const result = await this.#runner.run(this.#blenderPath, ["--version"], { timeoutMs: 5_000 });
			if (result.exitCode !== 0) return { available: false, version: null };
			const output = `${new TextDecoder().decode(result.stdout)}\n${result.stderr}`;
			return { available: true, version: parseBlenderVersion(output) };
		} catch {
			return { available: false, version: null };
		}
	}

	async #probeMcp(): Promise<{ reachable: boolean; error: string | null }> {
		if (!this.#mcpEndpoint) return { reachable: false, error: null };
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 3_000);
		try {
			const response = await this.#fetcher(this.#mcpEndpoint, {
				method: "GET",
				headers: { Accept: "application/json, text/plain;q=0.8" },
				signal: controller.signal,
			});
			if (response.ok) return { reachable: true, error: null };
			return { reachable: false, error: `HTTP ${response.status}` };
		} catch (error) {
			return { reachable: false, error: error instanceof Error ? error.message : String(error) };
		} finally {
			clearTimeout(timer);
		}
	}

	async #callMcp(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
		if (!this.#mcpEndpoint) throw new Error("Blender MCP endpoint is not configured.");
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			const response = await this.#fetcher(this.#mcpEndpoint, {
				method: "POST",
				headers: { "Content-Type": "application/json", Accept: "application/json" },
				body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
				signal: controller.signal,
			});
			if (!response.ok) {
				const body = await response.text().catch(() => "");
				throw new Error(`Blender MCP HTTP ${response.status}${body ? `: ${body.slice(0, 300)}` : ""}`);
			}
			return await response.json();
		} finally {
			clearTimeout(timer);
		}
	}

	async #runCli(args: string[], timeoutMs = 60_000): Promise<BlenderRunResult> {
		this.#assertActive();
		try {
			return await this.#runner.run(this.#blenderPath, args, { timeoutMs });
		} catch (error) {
			throw new Error(
				`Blender CLI unavailable (${this.#blenderPath}): ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	async #resolveBlendPath(cwd: string, blendPath: string): Promise<string> {
		if (!blendPath || !blendPath.toLowerCase().endsWith(".blend")) {
			throw new Error("A .blend file path is required.");
		}
		const root = await realpath(cwd);
		const candidate = resolve(root, blendPath);
		assertInsideWorkspace(root, candidate);
		const resolvedPath = await realpath(candidate);
		assertInsideWorkspace(root, resolvedPath);
		if (!(await stat(resolvedPath)).isFile()) {
			throw new Error("Blender .blend path is not a file.");
		}
		return resolvedPath;
	}

	#assertActive(): void {
		if (this.#disposed) throw new Error("Blender plugin is disposed.");
	}
}
