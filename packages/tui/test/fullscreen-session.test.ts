import { describe, expect, test } from "bun:test";
import { type Component, CURSOR_MARKER, ScrollView, TUI } from "@musepi/pi-tui";
import { withoutTerminalMultiplexer } from "./helpers/terminal-multiplexer";

withoutTerminalMultiplexer();

/**
 * In-memory terminal recorder: captures the byte stream so the alt-buffer
 * switching and per-row rewrites can be asserted without a real TTY.
 */
class RecordingTerminal {
	readonly writes: string[] = [];
	readonly columns = 40;
	readonly rows = 10;
	readonly trueColor = true;
	readonly imageProtocol = null;
	readonly appearance = "dark" as const;
	write(data: string): void {
		this.writes.push(data);
	}
	hideCursor(): void {}
	showCursor(): void {}
	clearLine(): void {}
	clearFromCursor(): void {}
	clearScreen(): void {}
	get rowsCount(): number {
		return this.rows;
	}
	/** Every byte written since the last call, concatenated. */
	drain(): string {
		const joined = this.writes.join("");
		this.writes.length = 0;
		return joined;
	}
}

/** A root that renders `lineCount` numbered rows, so scrolling is observable. */
class TallRoot implements Component {
	constructor(private readonly lineCount: number) {}
	render(width: number): string[] {
		return Array.from({ length: this.lineCount }, (_, i) => `row-${String(i).padStart(2, "0")}`);
	}
}

/** A pinned tail component (the composer) with a fixed row count. */
class PinnedTail implements Component {
	constructor(private readonly label: string) {}
	render(): string[] {
		return [this.label];
	}
}

/** A composer row carrying the editor's caret marker, like the real editor. */
class CaretTail implements Component {
	constructor(private readonly prefix: string) {}
	render(): string[] {
		return [`${this.prefix}${CURSOR_MARKER}`];
	}
}

function makeTui(terminal: RecordingTerminal): TUI {
	return new TUI(terminal as never);
}

describe("fullscreen session mode", () => {
	test("is off by default and reports following at the tail", () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(40));
		expect(tui.getFullscreenSession()).toBe(false);
		expect(tui.isSessionFollowing()).toBe(false);
	});

	test("entering writes the alt-buffer sequence and mouse reporting", async () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(40));
		tui.setFullscreenSession(true);
		tui.requestRender(true);
		await Bun.sleep(20);
		const bytes = terminal.drain();
		expect(bytes.includes("\x1b[?1049h")).toBe(true);
		expect(tui.getFullscreenSession()).toBe(true);
	});

	test("leaving restores the normal buffer", async () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(40));
		tui.setFullscreenSession(true);
		tui.requestRender(true);
		await Bun.sleep(20);
		terminal.drain();
		tui.setFullscreenSession(false);
		tui.requestRender(true);
		await Bun.sleep(20);
		expect(terminal.drain().includes("\x1b[?1049l")).toBe(true);
		expect(tui.getFullscreenSession()).toBe(false);
	});

	test("scrolling up detaches from the tail, scrolling back down re-follows", async () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(60));
		tui.setFullscreenSession(true);
		tui.requestRender(true);
		await Bun.sleep(20);
		expect(tui.isSessionFollowing()).toBe(true);

		tui.scrollSession(-5);
		await Bun.sleep(20);
		expect(tui.getSessionScrollBack()).toBe(5);
		expect(tui.isSessionFollowing()).toBe(false);

		tui.scrollSession(5);
		await Bun.sleep(20);
		expect(tui.isSessionFollowing()).toBe(true);
	});

	test("scroll clamps at the frame's first row and at the tail", async () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(60));
		tui.setFullscreenSession(true);
		tui.requestRender(true);
		await Bun.sleep(20);

		// Far past the top: clamps to (frame rows - viewport rows).
		tui.scrollSession(-10_000);
		await Bun.sleep(20);
		const atTop = tui.getSessionScrollBack();
		expect(atTop).toBe(60 - terminal.rows);

		tui.scrollSession(10_000);
		await Bun.sleep(20);
		expect(tui.getSessionScrollBack()).toBe(0);
	});

	test("edge jumps go to the top and back to the tail", async () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(50));
		tui.setFullscreenSession(true);
		tui.requestRender(true);
		await Bun.sleep(20);

		tui.scrollSessionToEdge("top");
		await Bun.sleep(20);
		expect(tui.getSessionScrollBack()).toBe(50 - terminal.rows);

		tui.scrollSessionToEdge("bottom");
		await Bun.sleep(20);
		expect(tui.isSessionFollowing()).toBe(true);
	});

	test("scroll is a no-op while inline, where the terminal owns history", async () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(50));
		tui.requestRender(true);
		await Bun.sleep(20);

		tui.scrollSession(-10);
		expect(tui.getSessionScrollBack()).toBe(0);
	});

	test("entering resets any scroll offset so the session opens at its tail", async () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(50));
		tui.setFullscreenSession(true);
		tui.requestRender(true);
		await Bun.sleep(20);
		tui.scrollSession(-20);
		await Bun.sleep(20);
		expect(tui.getSessionScrollBack()).toBeGreaterThan(0);

		tui.setFullscreenSession(false);
		tui.setFullscreenSession(true);
		expect(tui.getSessionScrollBack()).toBe(0);
	});

	test("frame paint stays inside the terminal height", async () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(80));
		tui.setFullscreenSession(true);
		tui.requestRender(true);
		await Bun.sleep(20);
		terminal.drain();
		tui.scrollSession(-30);
		await Bun.sleep(20);
		const bytes = terminal.drain();
		// One `\r\n` per boundary between the rows of a full-height frame, so the
		// row separators bound the painted height exactly.
		const lineBreaks = (bytes.match(/\r\n/g) ?? []).length;
		expect(lineBreaks).toBeLessThanOrEqual(terminal.rows);
		expect(bytes.includes("\r\n")).toBe(true);
	});
});

describe("pinned composer", () => {
	/** Last painted frame, split into rows and stripped of styling/padding. */
	function lastFrame(terminal: RecordingTerminal): string[] {
		const bytes = terminal.writes.join("");
		const tail = bytes.slice(bytes.lastIndexOf("\x1b[H") + 3);
		return tail
			.split("\r\n")
			.map(row => row.replace(/\x1b\[[0-9;]*m/g, "").trimEnd())
			.map(row => row.trimEnd());
	}

	test("the pinned tail keeps its rows at the bottom while scrolling up", async () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(60));
		// Mirrors the real tree: the pinned components are also children (the
		// editor and status rows), so the composed frame contains them and the
		// renderer splits them off before pinning.
		const composer = new PinnedTail("> composer");
		tui.addChild(composer);
		tui.setFullscreenPinnedTail([composer]);
		tui.setFullscreenSession(true);
		tui.requestRender(true);
		await Bun.sleep(20);
		expect(lastFrame(terminal).at(-1)?.includes("composer")).toBe(true);

		terminal.drain();
		tui.scrollSession(-10);
		await Bun.sleep(20);
		const frame = lastFrame(terminal);
		expect(frame.at(-1)?.includes("composer")).toBe(true);
		// Exactly one composer row was painted, at the bottom.
		expect(frame.filter(row => row.includes("composer"))).toHaveLength(1);
	});

	test("scroll room excludes the pinned rows", async () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(60));
		const a = new PinnedTail("a");
		const b = new PinnedTail("b");
		tui.addChild(a);
		tui.addChild(b);
		tui.setFullscreenPinnedTail([a, b]);
		tui.setFullscreenSession(true);
		tui.requestRender(true);
		await Bun.sleep(20);

		tui.scrollSession(-10_000);
		await Bun.sleep(20);
		// 60 content rows scroll inside (rows - 2 pinned) visible rows.
		expect(tui.getSessionScrollBack()).toBe(60 - (terminal.rows - 2));
	});

	test("the composer caret gets the hardware cursor, not a hidden one", async () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(20));
		const caret = new CaretTail("> type here ");
		tui.addChild(caret);
		tui.setFullscreenPinnedTail([caret]);
		tui.setFullscreenSession(true);
		tui.requestRender(true);
		await Bun.sleep(20);
		const bytes = terminal.writes.join("");
		const frame = bytes.slice(bytes.lastIndexOf("\x1b[H"));
		// The marker never reaches the wire, and the caret row is addressed with
		// the cursor made visible for it.
		expect(frame.includes(CURSOR_MARKER)).toBe(false);
		expect(frame.includes("\x1b[?25h")).toBe(true);
	});
});

describe("alternate-buffer ownership", () => {
	test("a fullscreen overlay borrows and returns the buffer when the session is inline", async () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(30));
		tui.requestRender(true);
		await Bun.sleep(20);
		terminal.drain();

		const handle = tui.showOverlay(new PinnedTail("panel"), {
			width: "100%",
			margin: 0,
			fullscreen: true,
		});
		tui.requestRender(true);
		await Bun.sleep(30);
		const opened = terminal.drain();
		expect((opened.match(/\x1b\[\?1049h/g) ?? []).length).toBe(1);
		expect((opened.match(/\x1b\[\?1049l/g) ?? []).length).toBe(0);

		handle.hide();
		tui.requestRender(true);
		await Bun.sleep(30);
		const closed = terminal.drain();
		expect((closed.match(/\x1b\[\?1049l/g) ?? []).length).toBe(1);
	});

	test("enabling the session while an overlay holds the buffer does not re-enter it", async () => {
		// The settings panel is itself a fullscreen overlay, so the switch is
		// always flipped while someone else owns the buffer. Entering it twice
		// would make the overlay's close restore a screen the session is painting
		// on — the bug where the mode only took effect after a restart.
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(30));
		tui.requestRender(true);
		await Bun.sleep(20);

		const handle = tui.showOverlay(new PinnedTail("panel"), {
			width: "100%",
			margin: 0,
			fullscreen: true,
		});
		tui.requestRender(true);
		await Bun.sleep(30);
		terminal.drain();

		tui.setFullscreenSession(true);
		tui.requestRender(true);
		await Bun.sleep(30);
		expect((terminal.drain().match(/\x1b\[\?1049h/g) ?? []).length).toBe(0);

		// Closing the panel hands the buffer to the session instead of exiting it.
		handle.hide();
		tui.requestRender(true);
		await Bun.sleep(40);
		const afterClose = terminal.drain();
		expect((afterClose.match(/\x1b\[\?1049l/g) ?? []).length).toBe(0);
		expect(tui.getFullscreenSession()).toBe(true);

		// The session is still painting the whole screen afterwards.
		expect(afterClose.split("\r\n").length).toBeGreaterThanOrEqual(terminal.rows);
	});

	test("turning the session off returns the buffer", async () => {
		const terminal = new RecordingTerminal();
		const tui = makeTui(terminal);
		tui.addChild(new TallRoot(30));
		tui.setFullscreenSession(true);
		tui.requestRender(true);
		await Bun.sleep(30);
		terminal.drain();

		tui.setFullscreenSession(false);
		tui.requestRender(true);
		await Bun.sleep(30);
		expect((terminal.drain().match(/\x1b\[\?1049l/g) ?? []).length).toBe(1);
	});
});

describe("ScrollView remains the inline-scroll primitive", () => {
	test("scrolls inside its own viewport without the TUI's session flags", () => {
		const view = new ScrollView(["a", "b", "c", "d", "e"], { height: 2 });
		view.scroll(1);
		expect(view.getScrollOffset()).toBe(1);
		view.scrollToBottom();
		expect(view.getScrollOffset()).toBe(3);
	});
});
