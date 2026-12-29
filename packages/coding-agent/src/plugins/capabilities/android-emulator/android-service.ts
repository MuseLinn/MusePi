import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

export type AndroidBinaryName = "adb" | "emulator" | "android";

/**
 * Resolve an Android CLI/SDK executable from explicit config, PATH, or
 * standard OS SDK roots (`ANDROID_HOME`, `ANDROID_SDK_ROOT`, platform defaults).
 * Falls back to the bare binary name so errors still name the missing tool.
 */
export function resolveAndroidBinary(explicitPath: string | undefined, binary: AndroidBinaryName): string {
	const trimmed = explicitPath?.trim();
	if (trimmed) return trimmed;
	const onPath = typeof Bun !== "undefined" && typeof Bun.which === "function" ? Bun.which(binary) : null;
	if (onPath) return onPath;
	const isWin = process.platform === "win32";
	const home = homedir();
	const roots = [
		process.env.ANDROID_HOME,
		process.env.ANDROID_SDK_ROOT,
		isWin && process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Android", "Sdk") : undefined,
		process.platform === "darwin" ? join(home, "Library", "Android", "sdk") : undefined,
		join(home, "Android", "Sdk"),
	].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
	const candidates: string[] = [];
	if (binary === "android") {
		candidates.push(join(home, ".android-cli", "bin", isWin ? "android.exe" : "android"));
		for (const root of roots) {
			candidates.push(join(root, "cmdline-tools", "latest", "bin", isWin ? "android.bat" : "android"));
			candidates.push(join(root, "cmdline-tools", "latest", "bin", isWin ? "android.exe" : "android"));
		}
	} else if (binary === "adb") {
		for (const root of roots) {
			candidates.push(join(root, "platform-tools", isWin ? "adb.exe" : "adb"));
		}
	} else {
		for (const root of roots) {
			candidates.push(join(root, "emulator", isWin ? "emulator.exe" : "emulator"));
		}
	}
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	return binary;
}

export { mapPoint } from "./geometry";

export interface AndroidDevice {
	id: string;
	state: string;
	model: string | null;
}

export interface AndroidFrame {
	device: string;
	png: Uint8Array;
	capturedAt: number;
}

export interface AndroidAnnotatedScreen extends AndroidFrame {
	annotated: boolean;
	source: "android-cli" | "screencap";
	fallback?: boolean;
}

export interface AndroidLayoutResult {
	device: string;
	format: "json" | "xml";
	layout: unknown;
	source: "android-cli" | "uiautomator";
	fallback?: boolean;
}

export interface AndroidLayoutOptions {
	flat?: boolean;
	full?: boolean;
	noIdle?: boolean;
	pretty?: boolean;
}

export interface ToolAvailability {
	command: string;
	available: boolean;
	version: string | null;
	error: string | null;
}

export interface AndroidSdkStatus {
	android: ToolAvailability;
	adb: ToolAvailability;
	emulator: ToolAvailability;
	avds: string[];
}

export interface AndroidRunProjectOptions {
	device?: string;
	activity?: string;
	apks?: string[];
	debug?: boolean;
}

export interface AndroidRunProjectResult {
	cwd: string;
	device: string | null;
	activity: string | null;
	output: string;
}

export interface AndroidPreviewListOptions {
	reference?: string;
	all?: boolean;
}

export interface AndroidPreviewEntry {
	fqn: string;
	name?: string;
	parameters?: unknown;
}

export interface AndroidPreviewListResult {
	cwd: string;
	reference: string | null;
	previews: AndroidPreviewEntry[];
	raw: string;
}

export interface AndroidPreviewRenderTarget {
	reference: string;
	fqns: string[];
	buildArgs?: string[];
	componentTree?: boolean;
	daemon?: boolean;
}

export interface AndroidComponentBounds {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface AndroidPreviewComponent {
	name: string;
	bounds?: AndroidComponentBounds;
	sourceLocation?: { fileName?: string; lineNumber?: number };
	semantics?: Record<string, unknown>;
	modifiers?: unknown;
	parameters?: unknown;
	children?: AndroidPreviewComponent[];
}

export interface AndroidPreviewComponentTree {
	previewId?: string;
	methodFQN?: string;
	width?: number;
	height?: number;
	components?: AndroidPreviewComponent[];
}

export interface AndroidPreviewImage {
	fqn: string;
	name: string;
	path: string;
	png: Uint8Array;
	bounds?: AndroidPreviewComponentTree;
}

export interface AndroidPreviewRenderResult {
	cwd: string;
	reference: string;
	fqns: string[];
	output: string;
	images: AndroidPreviewImage[];
}

export interface AndroidRunResult {
	stdout: Uint8Array;
	stderr: string;
	exitCode: number;
}

export interface AndroidProcess {
	kill(): void;
}

export interface AndroidProcessRunner {
	run(command: string, args: string[], options?: { timeoutMs?: number; cwd?: string }): Promise<AndroidRunResult>;
	start(command: string, args: string[]): AndroidProcess;
}

export interface AndroidServiceOptions {
	adbPath?: string;
	emulatorPath?: string;
	androidCliPath?: string;
	runner?: AndroidProcessRunner;
}

interface Point {
	x: number;
	y: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_PNG_BYTES = 30_000_000;
const MAX_PREVIEW_IMAGES = 20;
const MAX_PREVIEW_IMAGE_BYTES = 10_000_000;

class BunAndroidProcessRunner implements AndroidProcessRunner {
	async run(
		command: string,
		args: string[],
		options: { timeoutMs?: number; cwd?: string } = {},
	): Promise<AndroidRunResult> {
		const child = Bun.spawn([command, ...args], {
			cwd: options.cwd,
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
		});
		const timer = setTimeout(() => child.kill(), options.timeoutMs ?? 30_000);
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

	start(command: string, args: string[]): AndroidProcess {
		const child = Bun.spawn([command, ...args], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
		return { kill: () => child.kill() };
	}
}

export function parseAdbDevices(output: string): AndroidDevice[] {
	return output
		.split(/\r?\n/)
		.slice(1)
		.flatMap(line => {
			const fields = line.trim().split(/\s+/);
			if (fields.length < 2 || !fields[0] || fields[1] === "attached") return [];
			return [
				{
					id: fields[0],
					state: fields[1]!,
					model: fields.find(field => field.startsWith("model:"))?.slice(6) ?? null,
				},
			];
		});
}

function isValidPng(bytes: Uint8Array, maxBytes = MAX_PNG_BYTES): boolean {
	return bytes.length >= 8 && bytes.length <= maxBytes && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

function assertDevice(device: string): void {
	if (!/^[A-Za-z0-9._:-]+$/.test(device)) throw new Error("Invalid Android device ID");
}

function assertReference(reference: string): void {
	if (!reference.trim() || /[\r\n\0]/.test(reference)) {
		throw new Error("Invalid Android preview reference");
	}
}

function assertFqn(fqn: string): void {
	if (!/^[A-Za-z0-9._$]+$/.test(fqn)) {
		throw new Error(`Invalid Compose @Preview FQN: ${fqn}`);
	}
}

function assertPoint(point: Point): void {
	if (
		!Number.isFinite(point.x) ||
		!Number.isFinite(point.y) ||
		point.x < 0 ||
		point.y < 0 ||
		point.x > 20_000 ||
		point.y > 20_000
	) {
		throw new Error("Invalid Android coordinates");
	}
}

function shellQuote(value: string): string {
	return `'${value.replaceAll("'", `'\\''`)}'`;
}

function parsePreviewListOutput(raw: string): AndroidPreviewEntry[] {
	const trimmed = raw.trim();
	if (!trimmed) return [];
	try {
		const parsed = JSON.parse(trimmed) as unknown;
		const list = Array.isArray(parsed)
			? parsed
			: parsed && typeof parsed === "object" && Array.isArray((parsed as { previews?: unknown }).previews)
				? (parsed as { previews: unknown[] }).previews
				: null;
		if (list) {
			return list.flatMap(entry => {
				if (typeof entry === "string" && entry.trim()) return [{ fqn: entry.trim() }];
				if (entry && typeof entry === "object") {
					const obj = entry as Record<string, unknown>;
					const fqn =
						typeof obj.fqn === "string" ? obj.fqn : typeof obj.methodFQN === "string" ? obj.methodFQN : "";
					if (!fqn) return [];
					return [
						{
							fqn,
							...(typeof obj.name === "string" ? { name: obj.name } : {}),
							...(obj.parameters !== undefined ? { parameters: obj.parameters } : {}),
						},
					];
				}
				return [];
			});
		}
	} catch {
		// Fall through to line-based parsing for text CLI output.
	}
	return trimmed
		.split(/\r?\n/)
		.map(line => line.trim())
		.filter(Boolean)
		.map(fqn => ({ fqn }));
}

const KEY_EVENTS: Record<string, string> = {
	BACK: "KEYCODE_BACK",
	HOME: "KEYCODE_HOME",
	RECENTS: "KEYCODE_APP_SWITCH",
	ENTER: "KEYCODE_ENTER",
	DELETE: "KEYCODE_DEL",
	POWER: "KEYCODE_POWER",
	VOLUME_UP: "KEYCODE_VOLUME_UP",
	VOLUME_DOWN: "KEYCODE_VOLUME_DOWN",
	DPAD_UP: "KEYCODE_DPAD_UP",
	DPAD_DOWN: "KEYCODE_DPAD_DOWN",
	DPAD_LEFT: "KEYCODE_DPAD_LEFT",
	DPAD_RIGHT: "KEYCODE_DPAD_RIGHT",
};

export class AndroidDeviceService {
	#adbPath: string;
	#emulatorPath: string;
	#androidCliPath: string;
	#runner: AndroidProcessRunner;
	#ownedProcesses = new Set<AndroidProcess>();
	#capture: Promise<AndroidFrame> | null = null;
	#latest: AndroidFrame | null = null;
	#subscribers = 0;
	#disposed = false;

	constructor(options: AndroidServiceOptions = {}) {
		const pick = options.runner
			? (p: string | undefined, name: AndroidBinaryName) => p?.trim() || name
			: resolveAndroidBinary;
		this.#adbPath = pick(options.adbPath, "adb");
		this.#emulatorPath = pick(options.emulatorPath, "emulator");
		this.#androidCliPath = pick(options.androidCliPath, "android");
		this.#runner = options.runner ?? new BunAndroidProcessRunner();
	}

	async probeExecutable(
		executable: string,
		fallbackName: AndroidBinaryName = "adb",
	): Promise<
		| { available: true; path: string; version: string }
		| { available: false; reason: "not-found" | "failed"; error: string }
	> {
		this.#assertActive();
		const resolved = resolveAndroidBinary(executable, fallbackName);
		const args = fallbackName === "emulator" ? ["-list-avds"] : fallbackName === "adb" ? ["version"] : ["--version"];
		const probed = await this.#probeRaw(resolved, args);
		if (probed.availability.available) {
			const avdCount =
				fallbackName === "emulator"
					? probed.stdout
							.split(/\r?\n/)
							.map(line => line.trim())
							.filter(Boolean).length
					: 0;
			const version = fallbackName === "emulator" ? `${avdCount} AVD(s)` : (probed.availability.version ?? "");
			return { available: true, path: resolved, version };
		}
		const err = probed.availability.error ?? "";
		const notFound = /ENOENT|not found|cannot find|no such file/i.test(err);
		return { available: false, reason: notFound ? "not-found" : "failed", error: err };
	}

	get subscribers(): number {
		return this.#subscribers;
	}

	subscribe(): number {
		this.#assertActive();
		this.#subscribers += 1;
		return this.#subscribers;
	}

	unsubscribe(): number {
		this.#subscribers = Math.max(0, this.#subscribers - 1);
		return this.#subscribers;
	}

	async sdkStatus(): Promise<AndroidSdkStatus> {
		this.#assertActive();
		const [android, adb, emulatorResult] = await Promise.all([
			this.#probe(this.#androidCliPath, ["--version"]),
			this.#probe(this.#adbPath, ["version"]),
			this.#probeRaw(this.#emulatorPath, ["-list-avds"]),
		]);
		const avds =
			emulatorResult.availability.available && emulatorResult.stdout
				? emulatorResult.stdout
						.split(/\r?\n/)
						.map(line => line.trim())
						.filter(Boolean)
				: [];
		return {
			android,
			adb,
			emulator: {
				...emulatorResult.availability,
				version: emulatorResult.availability.available ? `${avds.length} AVD(s)` : null,
			},
			avds,
		};
	}

	async devices(): Promise<AndroidDevice[]> {
		return parseAdbDevices(await this.#text(this.#adbPath, ["devices", "-l"]));
	}

	async avds(): Promise<string[]> {
		const output = await this.#text(this.#emulatorPath, ["-list-avds"]);
		return output
			.split(/\r?\n/)
			.map(line => line.trim())
			.filter(Boolean);
	}

	async start(avd: string): Promise<{ avd: string; booted: boolean }> {
		this.#assertActive();
		if (!/^[A-Za-z0-9._-]+$/.test(avd)) throw new Error("Invalid Android AVD name");
		const process = this.#runner.start(this.#emulatorPath, ["-avd", avd]);
		this.#ownedProcesses.add(process);
		try {
			await this.#execute(
				this.#adbPath,
				["wait-for-device", "shell", 'while [[ -z "$(getprop sys.boot_completed)" ]]; do sleep 1; done'],
				120_000,
			);
			return { avd, booted: true };
		} catch (error) {
			process.kill();
			this.#ownedProcesses.delete(process);
			throw error;
		}
	}

	async stop(device: string): Promise<{ device: string; stopped: boolean; method: "adb" | "android-cli" }> {
		assertDevice(device);
		this.#assertActive();
		if (device.startsWith("emulator-")) {
			await this.#adb(device, ["emu", "kill"], 30_000);
			return { device, stopped: true, method: "adb" };
		}
		try {
			await this.#execute(this.#androidCliPath, ["emulator", "stop", device], 30_000);
			return { device, stopped: true, method: "android-cli" };
		} catch {
			throw new Error(
				`Cannot stop "${device}": only emulators (emulator-* serials or AVD names managed by android CLI) can be stopped.`,
			);
		}
	}

	async frame(device: string, force = false): Promise<AndroidFrame> {
		assertDevice(device);
		this.#assertActive();
		if (!force && this.#latest?.device === device && Date.now() - this.#latest.capturedAt < 250) return this.#latest;
		if (this.#capture) await this.#capture;
		if (!force && this.#latest?.device === device) return this.#latest;
		this.#assertActive();
		this.#capture = this.#captureFrame(device);
		try {
			return await this.#capture;
		} finally {
			this.#capture = null;
		}
	}

	async annotatedScreen(device: string): Promise<AndroidAnnotatedScreen> {
		assertDevice(device);
		this.#assertActive();
		let tempDir: string | undefined;
		try {
			tempDir = await mkdtemp(join(tmpdir(), "musepi-android-screen-"));
			const outputPath = join(tempDir, "annotated.png");
			await this.#execute(
				this.#androidCliPath,
				["screen", "capture", "--device", device, "--annotate", "--output", outputPath],
				30_000,
			);
			const png = new Uint8Array(await readFile(outputPath));
			if (!isValidPng(png)) {
				throw new Error("android screen returned an invalid or oversized PNG");
			}
			return { device, png, capturedAt: Date.now(), annotated: true, source: "android-cli" };
		} catch {
			const fallback = await this.frame(device, true);
			return { ...fallback, annotated: false, source: "screencap", fallback: true };
		} finally {
			if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	async layout(device: string, options: AndroidLayoutOptions = {}): Promise<AndroidLayoutResult> {
		assertDevice(device);
		this.#assertActive();
		const args = ["layout", "--device", device];
		if (options.flat) args.push("--flat");
		if (options.full) args.push("--full");
		if (options.noIdle) args.push("--no-idle");
		if (options.pretty) args.push("--pretty");
		try {
			const raw = new TextDecoder().decode(await this.#execute(this.#androidCliPath, args, 30_000)).trim();
			let parsed: unknown = raw;
			try {
				parsed = JSON.parse(raw);
			} catch {
				// Keep raw output if CLI printed non-JSON text.
			}
			return { device, format: "json", layout: parsed, source: "android-cli" };
		} catch {
			const xml = await this.uiTree(device);
			return { device, format: "xml", layout: xml, source: "uiautomator", fallback: true };
		}
	}

	async runProject(cwd: string, options: AndroidRunProjectOptions = {}): Promise<AndroidRunProjectResult> {
		this.#assertActive();
		const root = await realpath(cwd);
		const args = ["run"];
		if (options.device) {
			assertDevice(options.device);
			args.push(`--device=${options.device}`);
		}
		if (options.activity) {
			if (!/^[A-Za-z0-9._/$]+$/.test(options.activity)) {
				throw new Error("Invalid Android activity name");
			}
			args.push(`--activity=${options.activity}`);
		}
		if (options.apks?.length) {
			const resolvedApks: string[] = [];
			for (const apk of options.apks) {
				resolvedApks.push(await this.#resolveWorkspaceApk(root, apk));
			}
			args.push(`--apks=${resolvedApks.join(",")}`);
		}
		if (options.debug) args.push("--debug");
		const output = new TextDecoder().decode(await this.#execute(this.#androidCliPath, args, 180_000, root)).trim();
		return { cwd: root, device: options.device ?? null, activity: options.activity ?? null, output };
	}

	async previewList(cwd: string, options: AndroidPreviewListOptions = {}): Promise<AndroidPreviewListResult> {
		this.#assertActive();
		const root = await realpath(cwd);
		const args = ["preview", "list"];
		if (options.reference) {
			assertReference(options.reference);
			args.push("--reference", options.reference);
		}
		if (options.all) args.push("--all");
		args.push("--format=json");
		const raw = new TextDecoder().decode(await this.#execute(this.#androidCliPath, args, 120_000, root)).trim();
		return {
			cwd: root,
			reference: options.reference ?? null,
			previews: parsePreviewListOutput(raw),
			raw,
		};
	}

	async previewRender(cwd: string, target: AndroidPreviewRenderTarget): Promise<AndroidPreviewRenderResult> {
		this.#assertActive();
		const root = await realpath(cwd);
		assertReference(target.reference);
		if (!target.fqns.length) throw new Error("At least one Compose @Preview FQN is required");
		for (const fqn of target.fqns) assertFqn(fqn);
		const args = ["preview", "render"];
		if (target.daemon) args.push("--daemon");
		if (target.componentTree !== false) args.push("--component-tree");
		args.push(target.reference);
		for (const fqn of target.fqns) {
			args.push("--fqn", fqn);
		}
		if (target.buildArgs?.length) {
			args.push("--", ...target.buildArgs);
		}
		const output = new TextDecoder().decode(await this.#execute(this.#androidCliPath, args, 180_000, root)).trim();
		const images = await this.#collectPreviewImages(root, target.fqns);
		return { cwd: root, reference: target.reference, fqns: [...target.fqns], output, images };
	}

	async tap(device: string, x: number, y: number): Promise<void> {
		assertPoint({ x, y });
		await this.#adb(device, ["shell", "input", "tap", String(Math.round(x)), String(Math.round(y))]);
	}

	async swipe(device: string, from: Point, to: Point, durationMs = 300): Promise<void> {
		assertPoint(from);
		assertPoint(to);
		if (!Number.isFinite(durationMs) || durationMs < 50 || durationMs > 10_000)
			throw new Error("Invalid swipe duration");
		await this.#adb(device, [
			"shell",
			"input",
			"swipe",
			...[from.x, from.y, to.x, to.y, durationMs].map(value => String(Math.round(value))),
		]);
	}

	async key(device: string, key: string): Promise<void> {
		const event = KEY_EVENTS[key.toUpperCase()];
		if (!event) throw new Error("Unsupported Android key");
		await this.#adb(device, ["shell", "input", "keyevent", event]);
	}

	async text(device: string, text: string): Promise<void> {
		if (!text.length || text.length > 4096 || /[^\x20-\x7e]/.test(text)) {
			throw new Error("Android text must be non-empty, single-line printable ASCII (4096 characters maximum)");
		}
		const escaped = text.replaceAll("%", "%25").replaceAll(" ", "%s");
		await this.#adb(device, ["shell", "input", "text", shellQuote(escaped)]);
	}

	async install(device: string, cwd: string, apkPath: string): Promise<{ packagePath: string }> {
		const root = await realpath(cwd);
		const packagePath = await this.#resolveWorkspaceApk(root, apkPath);
		await this.#adb(device, ["install", "-r", "-g", packagePath], 120_000);
		return { packagePath };
	}

	async launch(device: string, component: string): Promise<void> {
		if (!/^[A-Za-z0-9._]+\/[A-Za-z0-9._$]+$/.test(component))
			throw new Error("Invalid Android package/activity component");
		await this.#adb(device, ["shell", "am", "start", "-W", "-n", component], 30_000);
	}

	async uiTree(device: string): Promise<string> {
		const remote = "/sdcard/musepi-ui-tree.xml";
		const dump = new TextDecoder().decode(await this.#adb(device, ["shell", "uiautomator", "dump", remote], 30_000));
		const output = await this.#adb(device, ["exec-out", "cat", remote]);
		const xml = new TextDecoder().decode(output);
		if (!xml.includes("<hierarchy")) {
			const detail = xml.trim() || dump.trim() || "no hierarchy root";
			throw new Error(`Android UI hierarchy unavailable: ${detail}`);
		}
		return xml;
	}

	async logcat(device: string, options: { lines?: number; packageName?: string } = {}): Promise<string> {
		const lines = options.lines ?? 200;
		if (!Number.isInteger(lines) || lines < 1 || lines > 2000)
			throw new Error("Log lines must be between 1 and 2000");
		const args = ["logcat", "-d", "-t", String(lines)];
		if (options.packageName) {
			if (!/^[A-Za-z0-9._]+$/.test(options.packageName)) throw new Error("Invalid Android package name");
			const pid = (await this.#text(this.#adbPath, ["-s", device, "shell", "pidof", options.packageName])).trim();
			if (!/^\d+$/.test(pid)) throw new Error("The Android package has no running process");
			args.push(`--pid=${pid}`);
		}
		return this.#text(this.#adbPath, ["-s", device, ...args]);
	}

	async dispose(): Promise<void> {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#subscribers = 0;
		if (this.#capture) await this.#capture.catch(() => undefined);
		this.#latest = null;
		for (const process of this.#ownedProcesses) process.kill();
		this.#ownedProcesses.clear();
	}

	async #captureFrame(device: string): Promise<AndroidFrame> {
		const stdout = await this.#adb(device, ["exec-out", "screencap", "-p"], 30_000);
		if (!isValidPng(stdout)) {
			throw new Error("ADB returned an invalid or oversized PNG screenshot");
		}
		this.#latest = { device, png: stdout, capturedAt: Date.now() };
		return this.#latest;
	}

	async #collectPreviewImages(root: string, fqns: readonly string[]): Promise<AndroidPreviewImage[]> {
		const previewRoot = resolve(root, "build", "compose-preview");
		const images: AndroidPreviewImage[] = [];
		for (const fqn of fqns) {
			if (images.length >= MAX_PREVIEW_IMAGES) break;
			const fqnDir = resolve(previewRoot, fqn);
			if (!this.#isInside(root, fqnDir)) continue;
			let names: string[];
			try {
				names = await readdir(fqnDir);
			} catch {
				continue;
			}
			for (const name of names.sort()) {
				if (images.length >= MAX_PREVIEW_IMAGES) break;
				if (!name.toLowerCase().endsWith(".png")) continue;
				const imagePath = resolve(fqnDir, name);
				if (!this.#isInside(root, imagePath)) continue;
				try {
					const realImage = await realpath(imagePath);
					if (!this.#isInside(root, realImage)) continue;
					const bytes = new Uint8Array(await readFile(realImage));
					if (!isValidPng(bytes, MAX_PREVIEW_IMAGE_BYTES)) continue;
					let bounds: AndroidPreviewComponentTree | undefined;
					const jsonPath = `${realImage.slice(0, -4)}.json`;
					try {
						const parsed = JSON.parse(await readFile(jsonPath, "utf8")) as AndroidPreviewComponentTree;
						if (parsed && typeof parsed === "object") bounds = parsed;
					} catch {
						// Component tree JSON is optional.
					}
					images.push({
						fqn,
						name,
						path: realImage,
						png: bytes,
						...(bounds ? { bounds } : {}),
					});
				} catch {
					// Skip unreadable preview output files.
				}
			}
		}
		return images;
	}

	async #resolveWorkspaceApk(root: string, apkPath: string): Promise<string> {
		if (!apkPath.toLowerCase().endsWith(".apk")) throw new Error("An .apk path is required");
		const candidate = resolve(root, apkPath);
		this.#assertInside(root, candidate);
		const packagePath = await realpath(candidate);
		this.#assertInside(root, packagePath);
		if (!(await stat(packagePath)).isFile()) throw new Error("APK path is not a file");
		return packagePath;
	}

	async #probe(command: string, args: string[]): Promise<ToolAvailability> {
		return (await this.#probeRaw(command, args)).availability;
	}

	async #probeRaw(command: string, args: string[]): Promise<{ availability: ToolAvailability; stdout: string }> {
		try {
			const result = await this.#runner.run(command, args, { timeoutMs: 5_000 });
			const stdout = new TextDecoder().decode(result.stdout).trim();
			if (result.exitCode !== 0) {
				const detail = result.stderr.trim() || stdout || `exit code ${result.exitCode}`;
				return {
					availability: { command, available: false, version: null, error: detail },
					stdout: "",
				};
			}
			const firstLine = stdout.split(/\r?\n/)[0]?.trim() || null;
			return {
				availability: { command, available: true, version: firstLine, error: null },
				stdout,
			};
		} catch (error) {
			return {
				availability: {
					command,
					available: false,
					version: null,
					error: error instanceof Error ? error.message : String(error),
				},
				stdout: "",
			};
		}
	}

	async #adb(device: string, args: string[], timeoutMs?: number): Promise<Uint8Array> {
		assertDevice(device);
		this.#assertActive();
		return this.#execute(this.#adbPath, ["-s", device, ...args], timeoutMs);
	}

	async #text(command: string, args: string[]): Promise<string> {
		return new TextDecoder().decode(await this.#execute(command, args));
	}

	async #execute(command: string, args: string[], timeoutMs?: number, cwd?: string): Promise<Uint8Array> {
		this.#assertActive();
		const result = await this.#runner.run(command, args, { timeoutMs, cwd });
		if (result.exitCode !== 0) {
			const detail =
				result.stderr.trim() || new TextDecoder().decode(result.stdout).trim() || `exit code ${result.exitCode}`;
			throw new Error(`Android command failed: ${detail}`);
		}
		return result.stdout;
	}

	#isInside(root: string, candidate: string): boolean {
		const path = relative(root, candidate);
		return !(
			!path ||
			path === ".." ||
			path.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
			isAbsolute(path)
		);
	}

	#assertInside(root: string, candidate: string): void {
		if (!this.#isInside(root, candidate)) {
			throw new Error("APK must be inside the current workspace");
		}
	}

	#assertActive(): void {
		if (this.#disposed) throw new Error("Android emulator plugin is disposed");
	}
}
