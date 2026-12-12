import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { SessionTerminals, setDefaultSessionTerminals } from "../../src/daemon/session-terminals";
import type { TerminalHandle } from "../../src/daemon/terminal-registry";
import type { ToolSession } from "../../src/tools/contract";
import {
	TerminalListTool,
	TerminalOpenTool,
	TerminalReadTool,
	TerminalSendTool,
	UserTerminalListTool,
	UserTerminalReadTool,
} from "../../src/tools/terminal";

/**
 * The `terminal_*` agent tools over a fake PTY core: open waits for startup
 * output, send returns incremental output with a settled status, and after
 * the user takes over (typed input) sends fail while reads keep working.
 */
class FakeHandle implements TerminalHandle {
	pid = 4242;
	echoOnWrite: string | undefined;
	written: string[] = [];
	#data: ((data: string) => void) | undefined;
	#exit: ((code: number) => void) | undefined;

	write(data: string): void {
		this.written.push(data);
		if (this.echoOnWrite !== undefined) {
			const reply = this.echoOnWrite;
			queueMicrotask(() => this.#data?.(reply));
		}
	}
	resize(): void {}
	dispose(): void {}
	onData(callback: (data: string) => void): void {
		this.#data = callback;
	}
	onExit(callback: (code: number) => void): void {
		this.#exit = callback;
	}
	emit(data: string): void {
		this.#data?.(data);
	}
	exit(code = 0): void {
		this.#exit?.(code);
	}
}

let handles: FakeHandle[];
let core: SessionTerminals;

function makeSession(overrides: Record<string, unknown> = {}): ToolSession {
	return {
		cwd: "/tmp",
		settings: Settings.isolated({ "tools.sandboxMode": "danger-full-access" } as never),
		getSessionId: () => "s1",
		taskDepth: 0,
		...overrides,
	} as unknown as ToolSession;
}

beforeEach(() => {
	handles = [];
	core = new SessionTerminals({
		launch: async () => {
			const handle = new FakeHandle();
			handles.push(handle);
			// Simulate a shell that prints its banner shortly after spawn.
			setTimeout(() => handle.emit("fake-shell ready\r\n"), 5);
			return handle;
		},
	});
	setDefaultSessionTerminals(core);
});

afterEach(async () => {
	await core.disposeAll();
	setDefaultSessionTerminals(new SessionTerminals({ launch: async () => new FakeHandle() }));
});

describe("terminal_open / terminal_send / terminal_read", () => {
	it("opens, waits for startup output, and returns the screen", async () => {
		const session = makeSession();
		const tool = new TerminalOpenTool(session);
		const result = await tool.execute("t1", { title: "dev server" }, undefined, undefined, {} as never);
		expect(result.isError).not.toBe(true);
		expect(result.content[0]?.type === "text" ? result.content[0].text : "").toContain("fake-shell ready");
		expect(result.details?.terminalId).toBeDefined();
		expect(result.details?.control).toBe("agent");
	});

	it("send returns incremental output; after takeover it fails but read works", async () => {
		const session = makeSession();
		const opened = await new TerminalOpenTool(session).execute(
			"t1",
			{ title: "dev" },
			undefined,
			undefined,
			{} as never,
		);
		const terminalId = opened.details?.terminalId as string;
		const handle = handles[0] as FakeHandle;
		handle.echoOnWrite = "did it\r\n";

		const sent = await new TerminalSendTool(session).execute("t2", { id: terminalId, text: "make it" });
		expect(sent.isError).not.toBe(true);
		expect(sent.content[0]?.type === "text" ? sent.content[0].text : "").toContain("did it");
		expect(sent.details?.status).toBeDefined();

		// The user types into the terminal: control flips, agent sends fail.
		core.input(terminalId, "mine\r", { typed: true });
		const refused = await new TerminalSendTool(session).execute("t3", { id: terminalId, text: "more" });
		expect(refused.isError).toBe(true);
		expect(refused.content[0]?.type === "text" ? refused.content[0].text : "").toContain("user is controlling");

		const read = await new TerminalReadTool(session).execute("t4", { id: terminalId });
		expect(read.isError).not.toBe(true);
		expect(read.details?.control).toBe("user");

		const listed = await new TerminalListTool(session).execute("t5", {});
		const text = listed.content[0]?.type === "text" ? listed.content[0].text : "";
		expect(text).toContain(`control=user`);
	});

	it("refuses subagents and unknown terminals", async () => {
		const sub = makeSession({ taskDepth: 1 });
		const refused = await new TerminalOpenTool(sub).execute("t1", {}, undefined, undefined, {} as never);
		expect(refused.isError).toBe(true);

		const session = makeSession();
		const missing = await new TerminalReadTool(session).execute("t2", { id: "term-999" });
		expect(missing.isError).toBe(true);
	});
});

describe("user terminal read tools", () => {
	it("lists and reads a dock terminal without writing to it", async () => {
		const session = makeSession();
		const info = await core.createUserTerminal({ cwd: "/tmp", sessionId: "s1", title: "mine" });
		const handle = handles[0] as FakeHandle;
		handle.emit("user output\r\n");

		const listed = await new UserTerminalListTool(session).execute("t1", {});
		const listText = listed.content[0]?.type === "text" ? listed.content[0].text : "";
		expect(listText).toContain(info.id);
		expect(listText).toContain("mine");

		const read = await new UserTerminalReadTool(session).execute("t2", { id: info.id });
		const readText = read.content[0]?.type === "text" ? read.content[0].text : "";
		expect(readText).toContain("user output");
		// Reading never writes.
		expect(handle.written).toEqual([]);
	});
});
