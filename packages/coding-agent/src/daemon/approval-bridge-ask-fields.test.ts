import { describe, expect, it } from "bun:test";
import { askRequestPayload, createApprovalBridge, type PendingAsk } from "./approval-bridge";

/**
 * Ask wire fields beyond timeout: caller footer hints and disabled option
 * indices ride the payload (sanitized at the bridge), so every surface
 * renders the same card the TUI selector would.
 */

function setup() {
	const asks: PendingAsk[] = [];
	const bridge = createApprovalBridge(
		() => {},
		record => asks.push(record),
		undefined,
		undefined,
		{
			timeoutMs: 0,
		},
	);
	return { bridge, asks };
}

describe("approval bridge ask fields", () => {
	it("carries helpText and sanitized disabledIndices on select payloads", async () => {
		const { bridge, asks } = setup();
		const pending = bridge.uiContext.select("Pick?", ["A", "B", "C"], {
			helpText: "Only A and C are ready",
			disabledIndices: [1, 1, 99, -1, 1.5],
		});
		expect(askRequestPayload(asks[0])).toMatchObject({
			mode: "select",
			helpText: "Only A and C are ready",
			disabledIndices: [1],
		});
		bridge.resolveAsk(asks[0].requestId, "A");
		expect(await pending).toBe("A");
	});

	it("carries helpText on dialog payloads", async () => {
		const { bridge, asks } = setup();
		const pending = bridge.uiContext.askDialog!([{ id: "q1", question: "先做哪块？", options: [{ label: "A" }] }], {
			helpText: "可以多选",
		});
		expect(askRequestPayload(asks[0])).toMatchObject({ mode: "dialog", helpText: "可以多选" });
		bridge.resolveAsk(asks[0].requestId, {
			kind: "submit",
			results: [{ id: "q1", question: "先做哪块？", options: ["A"], multi: false, selectedOptions: ["A"] }],
		});
		expect((await pending)?.kind).toBe("submit");
	});

	it("omits the fields entirely when the caller set none", async () => {
		const { bridge, asks } = setup();
		const pending = bridge.uiContext.select("Pick?", ["A"]);
		const payload = askRequestPayload(asks[0]);
		expect("helpText" in payload).toBe(false);
		expect("disabledIndices" in payload).toBe(false);
		bridge.resolveAsk(asks[0].requestId, "A");
		expect(await pending).toBe("A");
	});
});
