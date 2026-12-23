import { afterAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Transcript } from "../src/components/transcript/Transcript";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	GlobalRegistrator.unregister();
});

function usage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}

function turn(resultText: string): SessionEntry[] {
	return [
		{
			type: "message",
			id: "user-1",
			parentId: null,
			timestamp: "2026-07-09T00:00:00Z",
			message: { role: "user", content: "run it", timestamp: 1 },
		} as SessionEntry,
		{
			type: "message",
			id: "assistant-1",
			parentId: "user-1",
			timestamp: "2026-07-09T00:00:01Z",
			message: {
				role: "assistant",
				content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "echo" } }],
				model: "test/model",
				usage: usage(),
				stopReason: "toolUse",
				timestamp: 2,
			},
		} as SessionEntry,
		{
			type: "message",
			id: "result-1",
			parentId: "assistant-1",
			timestamp: "2026-07-09T00:00:02Z",
			message: {
				role: "toolResult",
				toolCallId: "c1",
				toolName: "bash",
				content: [{ type: "text", text: resultText }],
				isError: true,
				timestamp: 3,
			},
		} as unknown as SessionEntry,
	];
}

describe("Transcript structureRev content upserts", () => {
	it("shows a tool result that lands without a structure revision bump", async () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		const props = {
			stream: null,
			streamDone: true,
			activeTools: new Map(),
			working: true,
			structureRev: 4,
		};
		await act(async () => {
			root.render(createElement(Transcript, { ...props, entries: turn("partial-tool-output") }));
		});
		expect(container.textContent).toContain("partial-tool-output");
		await act(async () => {
			root.render(createElement(Transcript, { ...props, entries: turn("final-tool-output") }));
		});
		expect(container.textContent).toContain("final-tool-output");
		expect(container.textContent).not.toContain("partial-tool-output");
		await act(async () => {
			root.unmount();
		});
	});
});
