import { describe, expect, it } from "bun:test";
import {
	askBtwTurn,
	clearBtwTurns,
	closeBtw,
	consumeBtwPendingQuestion,
	dockBtwToPanel,
	getBtwSessionState,
	openBtwFloating,
	popOutBtwToFloating,
	setBtwModelOverride,
	stopBtwTurn,
} from "../src/lib/btw-store";

describe("btw-store", () => {
	it("preserves turns and view transitions across floating ↔ docked handoff", () => {
		const sid = "sess-handoff-1";
		clearBtwTurns(sid);
		closeBtw(sid);

		openBtwFloating(sid, "  什么是 cacheRead?  ");
		const st = getBtwSessionState(sid);
		expect(st.viewMode).toBe("floating");
		expect(st.pendingQuestion).toBe("什么是 cacheRead?");

		expect(consumeBtwPendingQuestion(sid)).toBe("什么是 cacheRead?");
		expect(consumeBtwPendingQuestion(sid)).toBeNull();

		dockBtwToPanel(sid);
		expect(getBtwSessionState(sid).viewMode).toBe("docked");

		popOutBtwToFloating(sid);
		expect(getBtwSessionState(sid).viewMode).toBe("floating");

		closeBtw(sid);
		expect(getBtwSessionState(sid).viewMode).toBe("closed");
	});

	it("validates provider/id modelOverride and forwards optional model to session.ephemeralAsk", async () => {
		const sid = "sess-ask-1";
		clearBtwTurns(sid);
		setBtwModelOverride(sid, "bare-model-id");
		expect(getBtwSessionState(sid).modelOverride).toBeNull();

		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const rpc = {
			async request<T>(method: string, params?: unknown): Promise<T> {
				calls.push({ method, params: params as Record<string, unknown> });
				return { replyText: `answer-${calls.length}` } as T;
			},
		};

		await askBtwTurn(rpc, sid, "Q1", "unavailable", "failed");
		expect(calls[0]?.method).toBe("session.ephemeralAsk");
		expect("model" in (calls[0]?.params ?? {})).toBe(false);

		setBtwModelOverride(sid, "openai/gpt-5");
		await askBtwTurn(rpc, sid, "Q2", "unavailable", "failed");
		expect(calls[1]?.params.model).toBe("openai/gpt-5");
		expect(String(calls[1]?.params.promptText)).toContain("Q: Q1");
		expect(String(calls[1]?.params.promptText)).toContain("A: answer-1");
		expect(getBtwSessionState(sid).turns).toHaveLength(2);
		expect(getBtwSessionState(sid).turns[1]?.answer).toBe("answer-2");
		setBtwModelOverride(sid, null);
	});

	it("ignores stale replies after stopBtwTurn", async () => {
		const sid = "sess-stop-1";
		clearBtwTurns(sid);
		const deferred = Promise.withResolvers<{ replyText: string }>();
		const rpc = {
			request<T>(): Promise<T> {
				return deferred.promise as Promise<T>;
			},
		};

		const pending = askBtwTurn(rpc, sid, "slow question", "unavailable", "failed");
		expect(getBtwSessionState(sid).asking).toBe(true);
		stopBtwTurn(sid);
		expect(getBtwSessionState(sid).asking).toBe(false);

		deferred.resolve({ replyText: "late reply" });
		await pending;
		expect(getBtwSessionState(sid).turns[0]?.answer).toBe("");
		expect(getBtwSessionState(sid).asking).toBe(false);
	});
});
