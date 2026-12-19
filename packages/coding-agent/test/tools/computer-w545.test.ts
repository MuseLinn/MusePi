import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AxNode, DesktopCapabilities, DesktopDisplay, DesktopWindow, HeldInput } from "@musepi/pi-natives";
import { ComputerAccessController, type ComputerAccessRequest } from "../../src/computer/access";
import type {
	ComputerSessionSnapshot,
	ComputerWorkerInbound,
	ComputerWorkerOutbound,
	ComputerWorkerTransport,
} from "../../src/tools/computer/protocol";
import { ComputerSupervisor, type ComputerWorkerHandle } from "../../src/tools/computer/supervisor";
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
const node: AxNode = {
	ref: "e1",
	role: "button",
	nativeRole: "button",
	title: "Save",
	enabled: true,
	focused: false,
	childCount: 0,
	x: 1,
	y: 2,
	width: 10,
	height: 10,
};
const win: DesktopWindow = {
	id: "42",
	app: "Code",
	title: "Editor",
	pid: 123,
	x: 0,
	y: 0,
	width: 64,
	height: 32,
	focused: true,
};

type AccessReply =
	| { ok: true; value: null }
	| { ok: false; error: { name: string; message: string; isToolError: boolean; isAbort: boolean } };

class MemoryTransport implements ComputerWorkerTransport {
	readonly outbound: ComputerWorkerOutbound[] = [];
	readonly accessRequests: ComputerAccessRequest[] = [];
	accessReply: (request: ComputerAccessRequest) => AccessReply = () => ({ ok: true, value: null });
	#handler?: (message: ComputerWorkerInbound) => void;
	#waiters = new Set<{
		predicate: (message: ComputerWorkerOutbound) => boolean;
		resolve: (m: ComputerWorkerOutbound) => void;
	}>();

	send(message: ComputerWorkerOutbound): void {
		this.outbound.push(message);
		if (message.type === "access-request") {
			this.accessRequests.push(message.request);
			queueMicrotask(() => {
				const reply = this.accessReply(message.request);
				this.inbound({ type: "access-reply", id: message.id, reply });
			});
		}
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
	axSnapshotCalls = 0;
	captureCalls = 0;
	keyEvents: Array<{ target: string; key: string; direction: string; mode?: string }> = [];
	mouseEvents: Array<{ target: string; button: string; direction: string; mode?: string }> = [];
	releaseCalls = 0;
	closed = 0;
	held: HeldInput[] = [];
	openApplication?: (
		target: string,
		options?: { activate?: boolean },
	) => Promise<{ id: string; name: string; path: string; running: boolean }>;

	async listDisplays(): Promise<DesktopDisplay[]> {
		return [display];
	}
	async listWindows(): Promise<DesktopWindow[]> {
		return [{ ...win }];
	}
	async capture(target: string) {
		this.captureCalls += 1;
		return { data: Uint8Array.of(1), width: 64, height: 32, sourceWidth: 64, sourceHeight: 32, target };
	}
	async click(): Promise<void> {}
	async moveMouse(): Promise<void> {}
	async drag(): Promise<void> {}
	async scroll(): Promise<void> {}
	async typeText(): Promise<void> {}
	async keyChord(): Promise<void> {}
	async sendKeyEvent(target: string, key: string, direction: "down" | "up", opts?: { deliveryMode?: string } | null) {
		this.keyEvents.push({ target, key, direction, ...(opts?.deliveryMode ? { mode: opts.deliveryMode } : {}) });
		if (direction === "down") {
			this.held.push({ kind: "key", key, target, mode: opts?.deliveryMode ?? "background" });
		} else {
			this.held = this.held.filter(entry => !(entry.kind === "key" && entry.key === key && entry.target === target));
		}
	}
	async toggleMouse(
		target: string,
		button: string,
		direction: "down" | "up",
		opts?: { deliveryMode?: string } | null,
	) {
		this.mouseEvents.push({ target, button, direction, ...(opts?.deliveryMode ? { mode: opts.deliveryMode } : {}) });
		if (direction === "down") {
			this.held.push({ kind: "mouse", button, target, mode: opts?.deliveryMode ?? "background" });
		} else {
			this.held = this.held.filter(
				entry => !(entry.kind === "mouse" && entry.button === button && entry.target === target),
			);
		}
	}
	async heldInputs(): Promise<HeldInput[]> {
		return this.held.map(entry => ({ ...entry }));
	}
	async releaseHeldInputs(): Promise<HeldInput[]> {
		this.releaseCalls += 1;
		const released = this.held.map(entry => ({ ...entry }));
		this.held = [];
		return released;
	}
	async raiseWindow(): Promise<void> {}
	async axSnapshot(): Promise<{ text: string }> {
		this.axSnapshotCalls += 1;
		return { text: '- window "Editor"\n  - button "Save"' };
	}
	async axQuery(): Promise<AxNode[]> {
		return [node];
	}
	async axElementAt(): Promise<AxNode | null> {
		return null;
	}
	async axFocused(): Promise<AxNode | null> {
		return null;
	}
	async axNode(): Promise<AxNode> {
		return node;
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
	async close(): Promise<void> {
		this.closed += 1;
	}
}

const snapshot = (extra: Partial<ComputerSessionSnapshot> = {}): ComputerSessionSnapshot => ({
	cwd: os.tmpdir(),
	sessionId: "w545-session",
	captureMaxWidth: 1280,
	captureMaxHeight: 896,
	display: "all",
	readOnly: false,
	backgroundFallback: "takeover",
	...extra,
});

async function runCode(
	session: FakeNativeSession,
	code: string,
	extra: Partial<ComputerSessionSnapshot> = {},
	configure?: (transport: MemoryTransport) => void,
) {
	const transport = new MemoryTransport();
	configure?.(transport);
	new ComputerWorkerCore(transport, () => session);
	transport.inbound({ type: "run", id: "w545", code, timeoutMs: 3_000, session: snapshot(extra) });
	const result = (await transport.waitFor(message => message.type === "result" && message.id === "w545")) as Extract<
		ComputerWorkerOutbound,
		{ type: "result" }
	>;
	return { result, transport };
}

function contentText(result: Extract<ComputerWorkerOutbound, { type: "result" }>): string {
	if (!result.ok) return "";
	return result.payload.displays
		.filter((entry): entry is { type: "text"; text: string } => entry.type === "text")
		.map(entry => entry.text)
		.join("\n");
}

describe("W545 per-app consent gating", () => {
	it("asks the host once per app per run before observing a window", async () => {
		const session = new FakeNativeSession();
		const { result, transport } = await runCode(
			session,
			'const w = await desktop.window("42"); await w.ax(); await w.find({ role: "button" }); return "ok";',
			{ appConsent: true },
		);
		expect(result.ok).toBe(true);
		expect(session.axSnapshotCalls).toBe(1);
		expect(transport.accessRequests).toHaveLength(1);
		expect(transport.accessRequests[0]).toMatchObject({
			app: "Code",
			title: "Editor",
			windowId: "42",
			action: "observe",
		});
	});

	it("blocks the native operation when consent is denied", async () => {
		const session = new FakeNativeSession();
		const { result } = await runCode(
			session,
			'const w = await desktop.window("42"); await w.ax();',
			{ appConsent: true },
			transport => {
				transport.accessReply = () => ({
					ok: false,
					error: {
						name: "ToolError",
						message:
							'ComputerAccessDenied: User denied access to "Code". Do not use another tool to bypass this decision.',
						isToolError: true,
						isAbort: false,
					},
				});
			},
		);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.message).toContain("ComputerAccessDenied");
		expect(session.axSnapshotCalls).toBe(0);
	});

	it("labels input actions and leaves desktop-wide observation to tool approval", async () => {
		const session = new FakeNativeSession();
		const input = await runCode(session, 'const w = await desktop.window("42"); await w.click(1, 1); return "ok";', {
			appConsent: true,
		});
		expect(input.result.ok).toBe(true);
		expect(input.transport.accessRequests[0]?.action).toBe("input");

		const desktop = await runCode(session, "await desktop.screenshot({ silent: true }); return 'ok';", {
			appConsent: true,
		});
		expect(desktop.result.ok).toBe(true);
		expect(desktop.transport.accessRequests).toHaveLength(0);
	});

	it("requires consent before launching a direct executable", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-w545-launch-"));
		// Direct launch targets are platform-specific: .exe on Windows, .desktop
		// on Linux, .app bundles on macOS.
		const exe =
			process.platform === "win32"
				? path.join(dir, "tool.exe")
				: process.platform === "darwin"
					? path.join(dir, "Tool.app")
					: path.join(dir, "tool.desktop");
		if (process.platform === "darwin") fs.mkdirSync(exe);
		else fs.writeFileSync(exe, "");
		const originalSpawn = Bun.spawn;
		let spawned = 0;
		(Bun as unknown as { spawn: unknown }).spawn = (() => {
			spawned += 1;
			return { pid: 7, unref() {} };
		}) as unknown as typeof Bun.spawn;
		try {
			const denied = await runCode(
				new FakeNativeSession(),
				`return await desktop.launch(${JSON.stringify(exe)});`,
				{ appConsent: true },
				transport => {
					transport.accessReply = () => ({
						ok: false,
						error: {
							name: "ToolError",
							message: "ComputerAccessDenied: denied",
							isToolError: true,
							isAbort: false,
						},
					});
				},
			);
			expect(denied.result.ok).toBe(false);
			expect(spawned).toBe(0);
			expect(denied.transport.accessRequests[0]).toMatchObject({ app: exe, action: "launch" });

			const allowed = await runCode(
				new FakeNativeSession(),
				`return await desktop.launch(${JSON.stringify(exe)});`,
				{ appConsent: true },
			);
			expect(allowed.result.ok).toBe(true);
			expect(spawned).toBe(1);
		} finally {
			(Bun as unknown as { spawn: unknown }).spawn = originalSpawn;
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("W545 cross-call held inputs", () => {
	it("keeps explicit downs across runs, reports them, and releases on success only when asked", async () => {
		const session = new FakeNativeSession();
		const first = await runCode(
			session,
			'const w = await desktop.window("42"); await w.sendKeyEvent("shift", "down"); return "held";',
		);
		expect(first.result.ok).toBe(true);
		expect(session.keyEvents).toEqual([{ target: "42", key: "shift", direction: "down" }]);
		expect(contentText(first.result)).toContain("Held inputs remain");
		expect(contentText(first.result)).toContain("shift");
		expect(session.releaseCalls).toBe(0);

		const second = await runCode(
			session,
			'const w = await desktop.window("42"); await w.sendKeyEvent("shift", "up"); return "released";',
		);
		expect(second.result.ok).toBe(true);
		expect(session.held).toEqual([]);
		expect(contentText(second.result)).not.toContain("Held inputs remain");

		await runCode(
			session,
			'const w = await desktop.window("42"); await w.toggleMouse("left", "down"); return "mouse";',
		);
		expect(session.mouseEvents).toEqual([{ target: "42", button: "left", direction: "down" }]);
		const release = await runCode(session, "return await desktop.releaseHeldInputs();");
		expect(release.result.ok).toBe(true);
		expect(session.releaseCalls).toBe(1);
		expect(session.held).toEqual([]);
	});

	it("releases held inputs in reverse cleanup when a run fails or aborts", async () => {
		const session = new FakeNativeSession();
		const failed = await runCode(
			session,
			'const w = await desktop.window("42"); await w.sendKeyEvent("ctrl", "down"); await w.toggleMouse("right", "down"); throw new Error("boom");',
		);
		expect(failed.result.ok).toBe(false);
		expect(session.releaseCalls).toBe(1);
		expect(session.held).toEqual([]);
	});

	it("refuses held input in read-only runs but still allows cleanup", async () => {
		const session = new FakeNativeSession();
		const refused = await runCode(
			session,
			'const w = await desktop.window("42"); await w.sendKeyEvent("a", "down");',
			{ readOnly: true },
		);
		expect(refused.result.ok).toBe(false);
		if (!refused.result.ok) expect(refused.result.error.message).toContain("read-only");
		expect(session.keyEvents).toHaveLength(0);

		const cleanup = await runCode(session, "return await desktop.releaseHeldInputs();", { readOnly: true });
		expect(cleanup.result.ok).toBe(true);
	});

	it("refuses foreground downs under backgroundFallback refuse but still lets an up release", async () => {
		const session = new FakeNativeSession();
		const down = await runCode(
			session,
			'const w = await desktop.window("42"); await w.sendKeyEvent("shift", "down", { delivery: "foreground" });',
			{ backgroundFallback: "takeover" },
		);
		expect(down.result.ok).toBe(true);
		expect(session.held).toHaveLength(1);

		const refusedDown = await runCode(
			session,
			'const w = await desktop.window("42"); await w.sendKeyEvent("ctrl", "down", { delivery: "foreground" });',
			{ backgroundFallback: "refuse" },
		);
		expect(refusedDown.result.ok).toBe(false);

		const up = await runCode(
			session,
			'const w = await desktop.window("42"); await w.sendKeyEvent("shift", "up", { delivery: "foreground" });',
			{ backgroundFallback: "refuse" },
		);
		expect(up.result.ok).toBe(true);
		expect(session.held).toEqual([]);
	});
});

describe("W545 supervisor consent bridge", () => {
	it("routes worker access requests through the session UI and replies before the run settles", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-w545-supervisor-"));
		const selected: string[] = [];
		const ui = {
			widgetAnswers: true,
			select: async (title: string) => {
				selected.push(title);
				if (title === "New feature: computer use") return "Got it";
				return "Allow for this session";
			},
		};
		const session = {
			cwd: os.tmpdir(),
			hasUI: true,
			botId: "bot-sup",
			botLane: true,
			uiContext: ui,
			settings: { getAgentDir: () => dir },
		};
		const replies: string[] = [];
		let handler: ((message: ComputerWorkerOutbound) => void) | undefined;
		let runId = "";
		const worker: ComputerWorkerHandle = {
			send(message) {
				if (message.type === "access-reply") {
					replies.push(message.reply.ok ? "ok" : message.reply.error.message);
					handler?.({
						type: "result",
						id: runId,
						ok: true,
						payload: {
							displays: [],
							returnValue: null,
							screenshots: [],
						},
					});
				}
			},
			onMessage(next) {
				handler = next;
				queueMicrotask(() => next({ type: "ready" }));
				return () => {
					if (handler === next) handler = undefined;
				};
			},
			onError: () => () => {},
			async terminate() {},
		};
		const supervisor = new ComputerSupervisor(
			session as never,
			() => {
				const originalSend = worker.send.bind(worker);
				worker.send = message => {
					if (message.type === "run") {
						runId = message.id;
						originalSend(message);
						handler?.({
							type: "access-request",
							id: "access-1",
							runId: message.id,
							request: { app: "Code", title: "Editor", windowId: "42", action: "observe" },
						});
						return;
					}
					originalSend(message);
				};
				return worker;
			},
			{ startMs: 2_000, closeMs: 2_000 },
			undefined,
			undefined,
			undefined,
			new ComputerAccessController(session as never, { agentDir: dir }),
		);
		try {
			const result = await supervisor.run("return 1", 2_000, snapshot({ appConsent: true }));
			expect(result.returnValue).toBeNull();
			expect(replies).toEqual(["ok"]);
			expect(selected).toContain("New feature: computer use");
			expect(selected.some(title => title.includes("Code"))).toBe(true);
		} finally {
			await supervisor.close();
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
