import { describe, expect, it } from "bun:test";
import { askRequestPayload, createApprovalBridge, type PendingAsk } from "./approval-bridge";

/**
 * Per-request ask timeout plumbing: the caller's dialogOptions.timeout
 * rides the wire so the GUI owns the countdown and submits fallback
 * answers at expiry; the bridge timer is only a backstop at
 * timeout + grace (a dead GUI must not park the tool call forever).
 */

function setup() {
	const asks: PendingAsk[] = [];
	const bridge = createApprovalBridge(
		() => {},
		record => asks.push(record),
		undefined,
		undefined,
		{ timeoutMs: 0, askTimeoutGraceMs: 30 },
	);
	return { bridge, asks };
}

describe("approval bridge ask timeout", () => {
	it("carries timeout + initialIndex on select payloads and backstops after timeout+grace", async () => {
		const { bridge, asks } = setup();
		let timedOut = false;
		const pending = bridge.uiContext.select("Pick?", ["A", "B"], {
			timeout: 40,
			initialIndex: 1,
			onTimeout: () => {
				timedOut = true;
			},
		});
		expect(asks).toHaveLength(1);
		expect(askRequestPayload(asks[0])).toMatchObject({ mode: "select", timeoutMs: 40, initialIndex: 1 });

		const answer = await pending;
		expect(answer).toBeUndefined();
		expect(timedOut).toBe(true);
		expect(bridge.pendingAsks.size).toBe(0);
	});

	it("a GUI answer before the backstop wins and cancels the timer", async () => {
		const { bridge, asks } = setup();
		let timedOut = false;
		const pending = bridge.uiContext.select("Pick?", ["A", "B"], {
			timeout: 40,
			onTimeout: () => {
				timedOut = true;
			},
		});
		expect(bridge.resolveAsk(asks[0].requestId, "B")).toBe(true);
		expect(await pending).toBe("B");
		// Past the backstop deadline: nothing fires late.
		await Bun.sleep(120);
		expect(timedOut).toBe(false);
	});

	it("carries timeoutMs on dialog payloads", async () => {
		const { bridge, asks } = setup();
		const pending = bridge.uiContext.askDialog!([{ id: "q1", question: "先做哪块？", options: [{ label: "A" }] }], {
			timeout: 60,
		});
		expect(askRequestPayload(asks[0])).toMatchObject({ mode: "dialog", timeoutMs: 60 });

		bridge.resolveAsk(asks[0].requestId, {
			kind: "submit",
			results: [{ id: "q1", question: "先做哪块？", options: ["A"], multi: false, selectedOptions: ["A"] }],
		});
		const answer = await pending;
		expect(answer?.kind).toBe("submit");
	});

	it("omits timeout fields when the caller set none", async () => {
		const { bridge, asks } = setup();
		const pending = bridge.uiContext.select("Pick?", ["A"]);
		const payload = askRequestPayload(asks[0]);
		expect("timeoutMs" in payload).toBe(false);
		expect("initialIndex" in payload).toBe(false);
		bridge.resolveAsk(asks[0].requestId, "A");
		expect(await pending).toBe("A");
	});

	it("abort signal removes the pending card and resolves undefined", async () => {
		const asks: PendingAsk[] = [];
		const resolved: string[] = [];
		const bridge = createApprovalBridge(
			() => {},
			record => asks.push(record),
			undefined,
			requestId => resolved.push(requestId),
			{ timeoutMs: 0 },
		);
		const controller = new AbortController();
		const pending = bridge.uiContext.select("Allow computer use to access Editor?", ["Allow", "Deny"], {
			signal: controller.signal,
			timeout: 500,
		});
		expect(asks).toHaveLength(1);
		controller.abort();
		expect(await pending).toBeUndefined();
		expect(bridge.pendingAsks.size).toBe(0);
		expect(resolved).toEqual([asks[0]!.requestId]);
	});
});
