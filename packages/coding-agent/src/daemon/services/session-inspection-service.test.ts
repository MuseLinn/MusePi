import { describe, expect, it } from "bun:test";
import { SessionInspectionService } from "./session-inspection-service";

/**
 * Non-live fallbacks (opencode-style pure reads): opening a history
 * session must not require activation just to answer thinking/context
 * status — the GUI fires both reads on every open.
 */

function serviceWith(snapshotState: Record<string, unknown>) {
	const host = {
		get: () => undefined,
		snapshot: async () => ({ state: snapshotState, entries: [] }),
		projectionsSnapshot: () => ({
			values: {
				contextUsage: { model: "p/m1", tokens: 42, contextWindow: 200, percent: 21 },
			},
		}),
	};
	return new SessionInspectionService(host as never);
}

describe("SessionInspectionService non-live fallbacks", () => {
	it("thinkingInfo answers level/model from persisted snapshot state", async () => {
		const svc = serviceWith({ model: { id: "m1", provider: "p", api: "openai-completions" }, thinkingLevel: "high" });
		const info = (await svc.thinkingInfo({ sessionId: "s1" })) as {
			level?: string;
			auto?: boolean;
			model?: { id?: string } | null;
		};
		expect(info.level).toBe("high");
		expect(info.auto).toBe(false);
		expect(info.model?.id).toBe("m1");
	});

	it("contextUsage answers from the persisted projection", async () => {
		const svc = serviceWith({});
		const usage = (await svc.contextUsage({ sessionId: "s1" })) as {
			tokens?: number;
			contextWindow?: number;
		} | null;
		expect(usage?.tokens).toBe(42);
		expect(usage?.contextWindow).toBe(200);
	});
});
