import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type {
	AxNode,
	AxQuery,
	AxSnapshotOptions,
	DesktopCapabilities,
	DesktopDisplay,
	DesktopWindow,
} from "@musepi/pi-natives";
import type {
	ComputerSessionSnapshot,
	ComputerWorkerInbound,
	ComputerWorkerOutbound,
	ComputerWorkerTransport,
} from "../../src/tools/computer/protocol";
import { ComputerWorkerCore, type NativeDesktopSession } from "../../src/tools/computer/worker";

const capabilities: DesktopCapabilities = {
	backend: "fake",
	displayServer: "win32",
	capture: true,
	input: true,
	ax: true,
	backgroundWindowInput: true,
	overlay: false,
	deliveryModes: ["background", "foreground"],
	capturePermission: "granted",
	inputPermission: "granted",
	axPermission: "granted",
	displayCount: 1,
	visualRegions: false,
	escapeStop: "unsupported",
};
const display: DesktopDisplay = {
	id: "display-1",
	name: "Primary",
	x: 0,
	y: 0,
	width: 64,
	height: 32,
	scale: 1,
	pixelX: 0,
	pixelY: 0,
	pixelWidth: 64,
	pixelHeight: 32,
	isPrimary: true,
};
const node = (ref: string, role: string, title: string): AxNode => ({
	ref,
	role,
	nativeRole: role,
	title,
	enabled: true,
	focused: false,
	childCount: 0,
	x: 1,
	y: 2,
	width: 30,
	height: 10,
});

class MemoryTransport implements ComputerWorkerTransport {
	readonly outbound: ComputerWorkerOutbound[] = [];
	#handler?: (message: ComputerWorkerInbound) => void;
	#waiters = new Set<{
		predicate: (message: ComputerWorkerOutbound) => boolean;
		resolve: (m: ComputerWorkerOutbound) => void;
	}>();
	send(message: ComputerWorkerOutbound): void {
		this.outbound.push(message);
		for (const waiter of this.#waiters) {
			if (!waiter.predicate(message)) continue;
			this.#waiters.delete(waiter);
			waiter.resolve(message);
		}
	}
	onMessage(handler: (message: ComputerWorkerInbound) => void): () => void {
		this.#handler = handler;
		return () => {
			if (this.#handler === handler) this.#handler = undefined;
		};
	}
	close(): void {}
	inbound(message: ComputerWorkerInbound): void {
		this.#handler?.(message);
	}
	waitFor(predicate: (message: ComputerWorkerOutbound) => boolean): Promise<ComputerWorkerOutbound> {
		const existing = this.outbound.find(predicate);
		if (existing) return Promise.resolve(existing);
		const pending = Promise.withResolvers<ComputerWorkerOutbound>();
		this.#waiters.add({ predicate, resolve: pending.resolve });
		return pending.promise;
	}
}

class FakeNativeSession implements NativeDesktopSession {
	readonly capabilities = capabilities;
	windows: DesktopWindow[];
	axQueryImpl: (query: AxQuery) => AxNode[] = () => [];
	axSnapshotText = '- window "Editor"\n  - textarea "Body"';
	typed: string[] = [];
	clicked = 0;
	openApplication?: (
		target: string,
		options?: { activate?: boolean },
	) => Promise<{ id: string; name: string; path: string; running: boolean; pid?: number }>;
	constructor(windows: DesktopWindow[]) {
		this.windows = windows;
	}
	async listDisplays(): Promise<DesktopDisplay[]> {
		return [display];
	}
	async listWindows(): Promise<DesktopWindow[]> {
		return this.windows;
	}
	async capture(target: string) {
		return { data: Uint8Array.of(1), width: 64, height: 32, sourceWidth: 64, sourceHeight: 32, target };
	}
	async click(): Promise<void> {
		this.clicked += 1;
	}
	async moveMouse(): Promise<void> {}
	async drag(): Promise<void> {}
	async scroll(): Promise<void> {}
	async typeText(_target: string, text: string): Promise<void> {
		this.typed.push(text);
	}
	async keyChord(): Promise<void> {}
	async raiseWindow(): Promise<void> {}
	async axSnapshot(_target: string, _opts?: AxSnapshotOptions | null): Promise<{ text: string }> {
		return { text: this.axSnapshotText };
	}
	async axQuery(_target: string, query: AxQuery): Promise<AxNode[]> {
		return this.axQueryImpl(query);
	}
	async axElementAt(): Promise<AxNode | null> {
		return null;
	}
	async axFocused(): Promise<AxNode | null> {
		return null;
	}
	async axNode(ref: string): Promise<AxNode> {
		return node(ref, "button", "OK");
	}
	async axAttributes(): Promise<Array<[string, string]>> {
		return [];
	}
	async axChildren(): Promise<AxNode[]> {
		return [];
	}
	async axParent(): Promise<AxNode | null> {
		return null;
	}
	async axPerform(): Promise<void> {}
	async axSetValue(): Promise<void> {}
	async axFocus(): Promise<void> {}
	async axClick(): Promise<void> {}
	async close(): Promise<void> {}
}

const snapshot = (extra: Partial<ComputerSessionSnapshot> = {}): ComputerSessionSnapshot => ({
	cwd: os.tmpdir(),
	sessionId: "w531-session",
	captureMaxWidth: 1280,
	captureMaxHeight: 896,
	display: "all",
	readOnly: false,
	backgroundFallback: "takeover",
	...extra,
});

async function runCode(session: FakeNativeSession, code: string, extra: Partial<ComputerSessionSnapshot> = {}) {
	const transport = new MemoryTransport();
	new ComputerWorkerCore(transport, () => session);
	transport.inbound({ type: "run", id: "w531", code, timeoutMs: 2_000, session: snapshot(extra) });
	const result = (await transport.waitFor(message => message.type === "result" && message.id === "w531")) as Extract<
		ComputerWorkerOutbound,
		{ type: "result" }
	>;
	return result;
}

function contentText(result: Extract<ComputerWorkerOutbound, { type: "result" }>): string {
	if (!result.ok) return "";
	return result.payload.displays
		.filter((entry): entry is { type: "text"; text: string } => entry.type === "text")
		.map(entry => entry.text)
		.join("\n");
}

const win = (overrides: Partial<DesktopWindow> = {}): DesktopWindow => ({
	id: "1642358",
	app: "Notepad",
	title: "Untitled",
	pid: 100,
	x: 0,
	y: 0,
	width: 100,
	height: 100,
	focused: true,
	...overrides,
});

describe("W531 desktop.window and internal window filtering", () => {
	it("accepts numeric ids and rejects empty/invalid selectors instead of matching all windows", async () => {
		const session = new FakeNativeSession([
			win({ id: "1642358", app: "Notepad", title: "Untitled" }),
			win({ id: "42", app: "Code", title: "Editor", focused: false }),
			win({ id: "100", app: "Terminal", title: "One", focused: false }),
			win({ id: "101", app: "Terminal", title: "Two", focused: false }),
			win({ id: "777", app: "Electron", title: "MusePi Glow" }),
			win({ id: "778", app: "Electron", title: "MusePi Pet" }),
			win({ id: "779", app: "Electron", title: "MusePi Pet Bubbles" }),
		]);
		const numeric = await runCode(session, "const w = await desktop.window(1642358); return w.id;");
		expect(numeric.ok && numeric.payload.returnValue).toBe("1642358");
		const stringId = await runCode(session, 'const w = await desktop.window("42"); return w.app;');
		expect(stringId.ok && stringId.payload.returnValue).toBe("Code");
		const byFilter = await runCode(
			session,
			'const w = await desktop.window({app:"Note", title:"Untitled"}); return w.id;',
		);
		expect(byFilter.ok && byFilter.payload.returnValue).toBe("1642358");
		for (const code of [
			"return (await desktop.windows()).length;",
			"const w = await desktop.window({}); return w.id;",
			"const w = await desktop.window(-1); return w.id;",
			'const w = await desktop.window({app:"Nope"}); return w.id;',
			'const w = await desktop.window({app:"Terminal"}); return w.id;',
			"return (await desktop.windows({})).length;",
		]) {
			const result = await runCode(session, code);
			if (code.includes("desktop.windows()).length")) {
				expect(result.ok).toBe(true);
				expect(result.ok && result.payload.returnValue).toBe(4);
			} else {
				expect(result.ok).toBe(false);
			}
		}
		const emptyFilter = await runCode(session, "await desktop.windows({});");
		expect(emptyFilter.ok).toBe(false);
		if (!emptyFilter.ok) expect(emptyFilter.error.message).toContain('non-empty "app" or "title"');
		const multiple = await runCode(session, 'await desktop.window({app:"Terminal"});');
		if (!multiple.ok) expect(multiple.error.message).toContain("multiple windows match");
		const invalid = await runCode(session, "await desktop.window(undefined);");
		if (!invalid.ok) expect(invalid.error.message).toContain("await desktop.window");
	});
});

describe("W531 desktop.launch direct path and native fallback", () => {
	it("launches an existing executable target directly and rejects scripts or missing paths", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-w531-launch-"));
		// Direct targets are platform-specific by design: .exe files on Windows,
		// .desktop entries on Linux, .app bundles on macOS.
		const exe =
			process.platform === "win32"
				? path.join(dir, "tool.exe")
				: process.platform === "darwin"
					? path.join(dir, "Tool.app")
					: path.join(dir, "tool.desktop");
		const scriptFile = path.join(dir, process.platform === "win32" ? "tool.bat" : "tool.sh");
		if (process.platform === "darwin") fs.mkdirSync(exe);
		else fs.writeFileSync(exe, "");
		fs.writeFileSync(scriptFile, "@echo off");
		const session = new FakeNativeSession([]);
		// Never actually spawn in the test; record the command and return a fake pid.
		const originalSpawn = Bun.spawn;
		const spawned: string[][] = [];
		(Bun as unknown as { spawn: unknown }).spawn = ((argv: string[]) => {
			spawned.push(argv);
			return { pid: 4242, unref() {} };
		}) as typeof Bun.spawn;
		try {
			const result = await runCode(session, `return await desktop.launch(${JSON.stringify(exe)});`);
			expect(result.ok).toBe(true);
			expect(result.ok && result.payload.returnValue).toEqual({ pid: 4242, path: exe });
			expect(spawned).toHaveLength(1);
			expect(spawned[0]?.join(" ")).toContain(path.basename(exe));
			const script = await runCode(session, `await desktop.launch(${JSON.stringify(scriptFile)});`);
			expect(script.ok).toBe(false);
			const missing = await runCode(
				session,
				`await desktop.launch(${JSON.stringify(path.join(dir, "missing.exe"))});`,
			);
			expect(missing.ok).toBe(false);
		} finally {
			(Bun as unknown as { spawn: unknown }).spawn = originalSpawn;
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// The filesystem catalogue fallback exercises the Windows Start Menu scan
	// (ProgramData *.lnk), so only Windows has this catalogue shape.
	it.skipIf(process.platform !== "win32")(
		"falls back to the filesystem catalogue when the native launch reports InvalidTarget",
		async () => {
			const root = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-w531-cat-"));
			const programs = path.join(root, "Microsoft", "Windows", "Start Menu", "Programs");
			fs.mkdirSync(programs, { recursive: true });
			fs.writeFileSync(path.join(programs, "Notepad.lnk"), "");
			const oldProgramData = process.env.ProgramData;
			process.env.ProgramData = root;
			const session = new FakeNativeSession([]);
			session.openApplication = async () => {
				throw new Error('InvalidTarget: no installed app matches "notepad"');
			};
			const originalSpawn = Bun.spawn;
			const spawned: string[][] = [];
			(Bun as unknown as { spawn: unknown }).spawn = ((argv: string[]) => {
				spawned.push(argv);
				return { pid: 5151, unref() {} };
			}) as typeof Bun.spawn;
			try {
				const result = await runCode(session, 'return await desktop.launch("notepad");');
				expect(result.ok).toBe(true);
				const value = result.ok ? (result.payload.returnValue as { pid?: number; path: string }) : null;
				expect(value?.pid).toBe(5151);
				expect(value?.path).toContain("Notepad.lnk");
			} finally {
				if (oldProgramData === undefined) delete process.env.ProgramData;
				else process.env.ProgramData = oldProgramData;
				(Bun as unknown as { spawn: unknown }).spawn = originalSpawn;
				fs.rmSync(root, { recursive: true, force: true });
			}
		},
	);
});

describe("W531 background typing warning and AX role diagnostics", () => {
	it("warns when background typing targets a known WinUI/UWP/Electron executable path", async () => {
		const session = new FakeNativeSession([
			win({
				id: "9",
				app: "C:\\Program Files\\WindowsApps\\Microsoft.WindowsNotepad_11.2609.11.0_x64__8wekyb3d8bbwe\\Notepad\\Notepad.exe",
				title: "Untitled",
				focused: false,
			}),
		]);
		const result = await runCode(
			session,
			'const w = await desktop.window("9"); await w.type("draft", { delivery: "background" }); return "typed";',
		);
		expect(result.ok).toBe(true);
		expect(session.typed).toEqual(["draft"]);
		expect(contentText(result)).toContain("warning: background keyboard input may be silently dropped");
		expect(contentText(result)).toContain("setValue");
	});

	it("retries editable-text aliases and reports visible roles on a zero-match find", async () => {
		const session = new FakeNativeSession([win({ id: "42", app: "Notepad", title: "Untitled" })]);
		const calls: string[] = [];
		session.axQueryImpl = query => {
			calls.push(query.role ?? "");
			return query.role === "textarea" ? [node("e3", "textarea", "Text editor")] : [];
		};
		const aliased = await runCode(
			session,
			'const w = await desktop.window("42"); const els = await w.find({ role: "editable text" }); return els.length;',
		);
		expect(aliased.ok && aliased.payload.returnValue).toBe(1);
		expect(calls).toContain("textarea");

		const missing = await runCode(
			session,
			'const w = await desktop.window("42"); return (await w.find({ role: "nope" })).length;',
		);
		expect(missing.ok && missing.payload.returnValue).toBe(0);
		expect(contentText(missing)).toContain('No AX element matched role "nope"');
		expect(contentText(missing)).toContain("Roles visible at depth 2: window, textarea");
	});
});
