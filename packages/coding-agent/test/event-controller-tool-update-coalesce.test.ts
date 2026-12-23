import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { resetSettingsForTest, Settings, settings } from "@musepi/pi-coding-agent/config/settings";
import { EventController } from "@musepi/pi-coding-agent/modes/controllers/event-controller";
import type { InteractiveModeContext } from "@musepi/pi-coding-agent/modes/types";
import type { AgentSessionEvent } from "@musepi/pi-coding-agent/session/agent-session";
import type { TUI } from "@musepi/pi-tui";

function toolUpdate(text: string): Extract<AgentSessionEvent, { type: "tool_execution_update" }> {
	return {
		type: "tool_execution_update",
		toolCallId: "bash-1",
		args: { command: "echo" },
		partialResult: { content: [{ type: "text", text }] },
	} as unknown as Extract<AgentSessionEvent, { type: "tool_execution_update" }>;
}

function createFixture() {
	const listeners: Array<(event: AgentSessionEvent) => void> = [];
	const updateResult = vi.fn();
	const ui = {
		requestRender: vi.fn(),
		requestComponentRender: vi.fn(),
	} as unknown as TUI;
	const ctx = {
		isInitialized: true,
		init: vi.fn(async () => {}),
		ui,
		settings,
		chatContainer: { addChild: vi.fn(), children: [] },
		pendingTools: new Map([["bash-1", { updateResult }]]),
		transcriptMessageComponents: new WeakMap(),
		streamingComponent: {
			setHideThinkingBlock: vi.fn(),
			markTranscriptBlockFinalized: vi.fn(),
			updateContent: vi.fn(),
		},
		noteDisplayableThinkingContent: vi.fn(() => false),
		ensureLoadingAnimation: vi.fn(),
		statusLine: { invalidate: vi.fn() },
		updateEditorTopBorder: vi.fn(),
		setWorkingMessage: vi.fn(),
		viewSession: { isStreaming: true, getToolByName: () => undefined },
		session: {
			subscribe: (listener: (event: AgentSessionEvent) => void) => {
				listeners.push(listener);
				return () => {};
			},
		} as unknown as InteractiveModeContext["session"],
	} as unknown as InteractiveModeContext;
	const controller = new EventController(ctx);
	controller.subscribeToAgent();
	const emit = (event: AgentSessionEvent) => {
		for (const listener of listeners) void listener(event);
	};
	return { ctx, ui, emit, updateResult };
}

async function flushMicrotasks(): Promise<void> {
	for (let i = 0; i < 12; i++) await Promise.resolve();
}

describe("EventController tool_execution_update coalescing", () => {
	beforeEach(async () => {
		resetSettingsForTest();
		await Settings.init({ inMemory: true });
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		resetSettingsForTest();
	});

	it("applies only the latest partial for a call once per window", async () => {
		const { emit, updateResult } = createFixture();
		emit(toolUpdate("a"));
		emit(toolUpdate("ab"));
		emit(toolUpdate("abc"));
		expect(updateResult).not.toHaveBeenCalled();
		vi.advanceTimersByTime(33);
		await flushMicrotasks();
		expect(updateResult).toHaveBeenCalledTimes(1);
		expect(updateResult.mock.calls[0]?.[0]).toMatchObject({
			content: [{ type: "text", text: "abc" }],
		});
	});

	it("flushes the pending partial before tool_execution_end", async () => {
		const { emit, updateResult } = createFixture();
		emit(toolUpdate("partial"));
		emit({
			type: "tool_execution_end",
			toolCallId: "bash-1",
			result: { content: [{ type: "text", text: "done" }] },
			isError: false,
		} as unknown as AgentSessionEvent);
		await flushMicrotasks();
		expect(updateResult).toHaveBeenCalled();
		expect(updateResult.mock.calls[0]?.[0]).toMatchObject({
			content: [{ type: "text", text: "partial" }],
		});
	});
});
