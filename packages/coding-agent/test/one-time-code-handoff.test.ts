/**
 * W502 backend contract: in-memory one-time-code vault, request_one_time_code
 * ↔ code.answer, browser fill_code (CDP mocked at the module boundary),
 * browser_handoff ↔ browser.handoffAnswer, and their approval-bridge timeouts.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
	browserHandoffRequestPayload,
	createApprovalBridge,
	oneTimeCodeRequestPayload,
} from "../src/daemon/approval-bridge";
import { ApprovalService } from "../src/daemon/services/approval-service";
import { notifyOneTimeCodeSaved, registerAgentSecretObfuscator } from "../src/secrets/agent-runtime";
import { clearExactSecretsForTests, redactExactSecrets } from "../src/secrets/exact-guard";
import { SecretObfuscator } from "../src/secrets/obfuscator";
import {
	getOneTimeCodeVault,
	normalizeOneTimeCode,
	normalizeOneTimeCodeOrigin,
	ONE_TIME_CODE_TTL_MS,
	OneTimeCodeError,
	OneTimeCodeVault,
	setOneTimeCodeVaultForTest,
} from "../src/secrets/one-time-code-vault";
import { BrowserTool } from "../src/tools/browser";
import * as oneTimeCodeFill from "../src/tools/browser/one-time-code-fill";
import { getTabsMapForTest } from "../src/tools/browser/tab-supervisor";
import { BrowserHandoffTool } from "../src/tools/browser-handoff";
import type { ToolSession } from "../src/tools/contract";
import { RequestOneTimeCodeTool } from "../src/tools/request-one-time-code";

const noop = (): void => {};

function serviceFor(bridge: ReturnType<typeof createApprovalBridge>): ApprovalService {
	return new ApprovalService({
		get: () => undefined,
		allSessions: () => [{ approvals: bridge }],
	});
}

function codeSession(uiContext: unknown, extra: Record<string, unknown> = {}): ToolSession {
	return {
		cwd: "/tmp",
		hasUI: true,
		settings: { get: () => undefined },
		uiContext,
		botLane: true,
		botId: "bot-a",
		getSessionId: () => "s1",
		...extra,
	} as unknown as ToolSession;
}

function hookBridge(options: Parameters<typeof createApprovalBridge>[4] = {}) {
	const codeRequests: ReturnType<typeof oneTimeCodeRequestPayload>[] = [];
	const codeEnds: string[] = [];
	const handoffRequests: ReturnType<typeof browserHandoffRequestPayload>[] = [];
	const handoffEnds: string[] = [];
	const bridge = createApprovalBridge(noop, noop, undefined, undefined, {
		timeoutMs: 0,
		...options,
		onOneTimeCodeRequest: record => {
			options.onOneTimeCodeRequest?.(record);
			codeRequests.push(oneTimeCodeRequestPayload(record));
		},
		onOneTimeCodeResolved: requestId => {
			options.onOneTimeCodeResolved?.(requestId);
			codeEnds.push(requestId);
		},
		onBrowserHandoffRequest: record => {
			options.onBrowserHandoffRequest?.(record);
			handoffRequests.push(browserHandoffRequestPayload(record));
		},
		onBrowserHandoffResolved: requestId => {
			options.onBrowserHandoffResolved?.(requestId);
			handoffEnds.push(requestId);
		},
	});
	return { bridge, codeRequests, codeEnds, handoffRequests, handoffEnds };
}

function resultJson(result: { content: readonly unknown[] }): Record<string, unknown> {
	const first = result.content[0] as { text?: string } | undefined;
	return JSON.parse(first?.text ?? "{}") as Record<string, unknown>;
}

function seedTab(name: string, url: string, extra: Record<string, unknown> = {}): Map<string, unknown> {
	const tabs = getTabsMapForTest() as unknown as Map<string, unknown>;
	tabs.set(name, {
		name,
		state: "alive",
		ownerSessionId: "s1",
		ownerAgentId: "Main",
		info: { url },
		browser: { kind: { kind: "connected", cdpUrl: "http://127.0.0.1:9222" } },
		...extra,
	});
	return tabs;
}

let cleanupTabs: Array<{ tabs: Map<string, unknown>; name: string }> = [];
let restoreSpies: Array<() => void> = [];

beforeEach(() => {
	setOneTimeCodeVaultForTest(new OneTimeCodeVault());
	clearExactSecretsForTests();
});

afterEach(() => {
	for (const { tabs, name } of cleanupTabs) tabs.delete(name);
	cleanupTabs = [];
	for (const restore of restoreSpies) restore();
	restoreSpies = [];
	setOneTimeCodeVaultForTest(undefined);
});

describe("one-time-code origin/code normalization", () => {
	test("normalizes strict https origins; refuses http/other schemes/credentials", () => {
		expect(normalizeOneTimeCodeOrigin("https://Example.COM:8443/auth?x=1#y")).toBe("https://example.com:8443");
		expect(() => normalizeOneTimeCodeOrigin("http://localhost:3000/login")).toThrow(/https URL/);
		expect(() => normalizeOneTimeCodeOrigin("http://127.0.0.1:8080/")).toThrow(/https URL/);
		expect(() => normalizeOneTimeCodeOrigin("http://example.com")).toThrow(/https URL/);
		expect(() => normalizeOneTimeCodeOrigin("https://user:pass@example.com")).toThrow(/credentials/);
		expect(() => normalizeOneTimeCodeOrigin("javascript:alert(1)")).toThrow(/https URL/);
		expect(() => normalizeOneTimeCodeOrigin("")).toThrow(/https URL/);
	});

	test("strips whitespace, allows single hyphens between alphanumeric segments, 4–12 letters/digits", () => {
		expect(normalizeOneTimeCode(" AB-12 34 ")).toBe("AB1234");
		expect(normalizeOneTimeCode("12-34")).toBe("1234");
		expect(() => normalizeOneTimeCode("12--34")).toThrow(/single hyphens/);
		expect(() => normalizeOneTimeCode("12-3")).toThrow(/4–12/);
		expect(() => normalizeOneTimeCode("1234567890123")).toThrow(/4–12/);
		expect(() => normalizeOneTimeCode("12_34")).toThrow(/single hyphens/);
		expect(() => normalizeOneTimeCode(undefined)).toThrow(/4–12/);
	});
});

describe("OneTimeCodeVault", () => {
	test("holds a code in memory, binds origin, expires after 10 minutes, and is single-use (atomic claim)", () => {
		let now = 1_000_000;
		const vault = new OneTimeCodeVault({ now: () => now });
		const expiresAt = vault.issue("bot:a", "https://login.example.com/path", "12-34 56");
		expect(expiresAt).toBe(now + ONE_TIME_CODE_TTL_MS);
		expect(vault.inspect("bot:a", "https://login.example.com").expiresAt).toBe(expiresAt);
		// Origin mismatch neither leaks nor consumes the code.
		expect(() => vault.claim("bot:a", "https://other.example")).toThrow(OneTimeCodeError);
		expect(vault.has("bot:a")).toBe(true);
		const claim = vault.claim("bot:a", "https://login.example.com");
		expect(claim.code).toBe("123456");
		expect(vault.has("bot:a")).toBe(false);
		// Concurrent/second caller loses the atomic claim.
		expect(() => vault.claim("bot:a", "https://login.example.com")).toThrow(/already used/);
		// An explicit page failure can restore the SAME claim; a stale claim id cannot.
		expect(vault.restore("bot:a", "https://login.example.com", "stale")).toBe(false);
		expect(vault.restore("bot:a", "https://login.example.com", claim.claimId)).toBe(true);
		const second = vault.claim("bot:a", "https://login.example.com");
		expect(vault.finish("bot:a", second.claimId)).toBe(true);
		expect(vault.stateOf("bot:a")).toBe("spent");
		expect(() => vault.claim("bot:a", "https://login.example.com")).toThrow(/already used/);
		// restore cannot bring back a spent code.
		expect(vault.restore("bot:a", "https://login.example.com", second.claimId)).toBe(false);

		vault.issue("bot:a", "https://login.example.com", "ABCD");
		now += ONE_TIME_CODE_TTL_MS + 1;
		expect(() => vault.inspect("bot:a", "https://login.example.com")).toThrow(/expired/);
		expect(vault.has("bot:a")).toBe(false);
	});

	test("a new issue for the owner replaces the previous code (in-memory only, no files)", () => {
		const vault = new OneTimeCodeVault({ now: () => 10 });
		vault.issue("session:s1", "https://a.example", "1111");
		vault.issue("session:s1", "https://b.example", "2222");
		expect(() => vault.claim("session:s1", "https://a.example")).toThrow(/bound to https:\/\/b\.example/);
		expect(vault.claim("session:s1", "https://b.example").code).toBe("2222");
	});
});

describe("request_one_time_code + code.answer", () => {
	test("save raises expiresAt, never exposes the value, and answer validates/cancels", async () => {
		const { bridge, codeRequests, codeEnds } = hookBridge();
		const service = serviceFor(bridge);
		const tool = new RequestOneTimeCodeTool(codeSession(bridge.uiContext));
		const running = tool.execute("1", { origin: "https://Example.com:8443/auth", purpose: "Sign in" });
		await Bun.sleep(0);
		expect(codeRequests).toHaveLength(1);
		expect(codeRequests[0]).toMatchObject({
			purpose: "Sign in",
			origin: "https://example.com:8443",
			botId: "bot-a",
		});
		expect(JSON.stringify(codeRequests[0])).not.toContain("ownerKey");
		const requestId = codeRequests[0]!.requestId;

		// Invalid code is refused and leaves the request parked on the card.
		expect(() => service.codeAnswer({ requestId, action: "save", value: "12" })).toThrow(/4–12/);
		expect(bridge.pendingOneTimeCodes?.has(requestId)).toBe(true);

		service.codeAnswer({ requestId, action: "save", value: " 12-34 56 " });
		const result = await running;
		const parsed = resultJson(result);
		expect(parsed.status).toBe("received");
		expect(parsed.origin).toBe("https://example.com:8443");
		expect(typeof parsed.expiresAt).toBe("number");
		const text = (result.content[0] as { text?: string } | undefined)?.text ?? "";
		expect(text).not.toContain("123456");
		expect(text).not.toContain("12-34 56");
		expect(text).toContain("fill_code");
		expect(getOneTimeCodeVault().stateOf("bot:bot-a")).toBe("held");
		expect(codeEnds).toEqual([requestId]);
		expect(bridge.pendingOneTimeCodes?.size).toBe(0);
		// Second answer on the settled request is refused.
		expect(() => service.codeAnswer({ requestId, action: "cancel" })).toThrow(/Unknown one-time-code request/);

		const cancelledRun = tool.execute("2", { origin: "https://example.com:8443", purpose: "Another" });
		await Bun.sleep(0);
		const secondId = codeRequests[1]!.requestId;
		service.codeAnswer({ requestId: secondId, action: "cancel" });
		const cancelled = resultJson(await cancelledRun);
		expect(cancelled.status).toBe("cancelled");
		expect(getOneTimeCodeVault().has("bot:bot-a")).toBe(false);
	});

	test("registers the saved code for session output redaction and exact-value sinks", async () => {
		const obfuscator = new SecretObfuscator([]);
		registerAgentSecretObfuscator(`/tmp/w502-redact-${Date.now()}`, obfuscator);
		const { bridge, codeRequests } = hookBridge();
		const service = serviceFor(bridge);
		const tool = new RequestOneTimeCodeTool(codeSession(bridge.uiContext));
		const running = tool.execute("1", { origin: "https://redact.example", purpose: "Sign in" });
		await Bun.sleep(0);
		service.codeAnswer({ requestId: codeRequests[0]!.requestId, action: "save", value: "98-76 54" });
		await running;
		expect(obfuscator.obfuscate("leaked 987654 here")).not.toContain("987654");
		expect(redactExactSecrets("local sink 987654")).toBe("local sink [REDACTED]");
		// The helper registers even when called directly (already stored codes).
		notifyOneTimeCodeSaved("554433");
		expect(redactExactSecrets("again 554433")).toBe("again [REDACTED]");
	});

	test("a new request for the same owner replaces the pending one and clears its held code", async () => {
		const { bridge, codeRequests, codeEnds } = hookBridge();
		const service = serviceFor(bridge);
		const tool = new RequestOneTimeCodeTool(codeSession(bridge.uiContext));
		const first = tool.execute("1", { origin: "https://a.example", purpose: "First" });
		await Bun.sleep(0);
		const firstId = codeRequests[0]!.requestId;
		const second = tool.execute("2", { origin: "https://b.example", purpose: "Second" });
		await Bun.sleep(0);
		const secondId = codeRequests[1]!.requestId;
		expect(secondId).not.toBe(firstId);
		expect(resultJson(await first).status).toBe("cancelled");
		expect(codeEnds).toContain(firstId);
		expect(bridge.pendingOneTimeCodes?.size).toBe(1);
		expect(bridge.pendingOneTimeCodes?.has(secondId)).toBe(true);
		service.codeAnswer({ requestId: secondId, action: "cancel" });
		expect(resultJson(await second).status).toBe("cancelled");
	});

	test("timeout settles the request as cancelled (card cleared, nothing held)", async () => {
		const { bridge, codeEnds } = hookBridge({ timeoutMs: 25 });
		const tool = new RequestOneTimeCodeTool(codeSession(bridge.uiContext));
		const result = await tool.execute("1", { origin: "https://login.example.com", purpose: "Sign in" });
		expect(resultJson(result).status).toBe("cancelled");
		expect(codeEnds).toHaveLength(1);
		expect(bridge.pendingOneTimeCodes?.size).toBe(0);
		expect(getOneTimeCodeVault().has("bot:bot-a")).toBe(false);
	});

	test("without a UI surface it returns cancelled; bad input is refused", async () => {
		const noUi = new RequestOneTimeCodeTool(codeSession(undefined));
		const result = resultJson(await noUi.execute("1", { origin: "https://login.example.com", purpose: "Sign in" }));
		expect(result.status).toBe("cancelled");
		expect(String(result.note)).toMatch(/cannot collect/);
		const { bridge } = hookBridge();
		const tool = new RequestOneTimeCodeTool(codeSession(bridge.uiContext));
		await expect(tool.execute("1", { origin: "http://example.com", purpose: "x" })).rejects.toThrow(/origin/);
		await expect(tool.execute("1", { origin: "https://ok.example", purpose: "   " })).rejects.toThrow(/purpose/);
	});
});

describe("browser fill_code", () => {
	const tabName = "w502-code-tab";

	test("fills the bound code via CDP, consumes it, and never returns the value", async () => {
		const tabs = seedTab(tabName, "https://login.example.com/step2", { ownerSessionId: "other" });
		cleanupTabs.push({ tabs, name: tabName });
		getOneTimeCodeVault().issue("session:s1", "https://login.example.com", "AB-12 34");
		const calls: Array<{ cdpUrl: string; origin: string; code: string }> = [];
		const spy = spyOn(oneTimeCodeFill, "fillOneTimeCodeIntoPage").mockImplementation(async (cdpUrl, origin, code) => {
			calls.push({ cdpUrl, origin, code });
			return { filled: true, submitted: true };
		});
		restoreSpies.push(() => spy.mockRestore());
		const tool = new BrowserTool(codeSession(undefined, { botLane: false, botId: undefined }));
		const result = await tool.execute("1", { action: "fill_code", name: tabName });
		expect(calls).toEqual([{ cdpUrl: "http://127.0.0.1:9222", origin: "https://login.example.com", code: "AB1234" }]);
		const text = result.content.map(part => ("text" in part ? part.text : "")).join("\n");
		expect(text).toContain("https://login.example.com");
		expect(text).not.toContain("AB1234");
		expect(text).not.toContain("AB-12 34");
		expect(getOneTimeCodeVault().has("session:s1")).toBe(false);
		// Single-use: a second fill_code is refused as already used.
		await expect(tool.execute("2", { action: "fill_code", name: tabName })).rejects.toThrow(/already used/);
		expect(calls).toHaveLength(1);
	});

	test("a tab on a different exact origin is refused and leaves the code held", async () => {
		const tabs = seedTab(tabName, "https://other.example/login", { ownerSessionId: "other" });
		cleanupTabs.push({ tabs, name: tabName });
		getOneTimeCodeVault().issue("session:s1", "https://login.example.com", "123456");
		const spy = spyOn(oneTimeCodeFill, "fillOneTimeCodeIntoPage").mockResolvedValue({
			filled: true,
			submitted: true,
		});
		restoreSpies.push(() => spy.mockRestore());
		const tool = new BrowserTool(codeSession(undefined, { botLane: false, botId: undefined }));
		await expect(tool.execute("1", { action: "fill_code", name: tabName })).rejects.toThrow(
			/bound to https:\/\/login\.example\.com/,
		);
		expect(spy).not.toHaveBeenCalled();
		expect(getOneTimeCodeVault().stateOf("session:s1")).toBe("held");
	});

	test("a page that explicitly did not fill restores the claim for retry; expiry refuses and clears", async () => {
		const tabs = seedTab(tabName, "https://login.example.com/login", { ownerSessionId: "other" });
		cleanupTabs.push({ tabs, name: tabName });
		getOneTimeCodeVault().issue("session:s1", "https://login.example.com", "123456");
		const spy = spyOn(oneTimeCodeFill, "fillOneTimeCodeIntoPage")
			.mockRejectedValueOnce(
				new oneTimeCodeFill.OneTimeCodeFillError("This page has no one-time-code input field.", true),
			)
			.mockResolvedValueOnce({ filled: true, submitted: true });
		restoreSpies.push(() => spy.mockRestore());
		const tool = new BrowserTool(codeSession(undefined, { botLane: false, botId: undefined }));
		await expect(tool.execute("1", { action: "fill_code", name: tabName })).rejects.toThrow(/no one-time-code input/);
		expect(getOneTimeCodeVault().stateOf("session:s1")).toBe("held");
		// Restored claim can be filled once; the second success consumes it.
		await tool.execute("2", { action: "fill_code", name: tabName });
		expect(getOneTimeCodeVault().stateOf("session:s1")).toBe("spent");
		expect(spy).toHaveBeenCalledTimes(2);

		let now = 500;
		const vault = new OneTimeCodeVault({ now: () => now });
		setOneTimeCodeVaultForTest(vault);
		vault.issue("session:s1", "https://login.example.com", "123456");
		now += ONE_TIME_CODE_TTL_MS + 1;
		await expect(tool.execute("3", { action: "fill_code", name: tabName })).rejects.toThrow(/expired/);
		expect(vault.has("session:s1")).toBe(false);
	});

	test("an uncertain fill (CDP error) keeps the code used and never replays it", async () => {
		const tabs = seedTab(tabName, "https://login.example.com/login", { ownerSessionId: "other" });
		cleanupTabs.push({ tabs, name: tabName });
		getOneTimeCodeVault().issue("session:s1", "https://login.example.com", "123456");
		const spy = spyOn(oneTimeCodeFill, "fillOneTimeCodeIntoPage").mockRejectedValue(
			new oneTimeCodeFill.OneTimeCodeFillError("CDP dropped mid-call.", false),
		);
		restoreSpies.push(() => spy.mockRestore());
		const tool = new BrowserTool(codeSession(undefined, { botLane: false, botId: undefined }));
		await expect(tool.execute("1", { action: "fill_code", name: tabName })).rejects.toThrow(/CDP dropped/);
		expect(getOneTimeCodeVault().stateOf("session:s1")).toBe("spent");
		await expect(tool.execute("2", { action: "fill_code", name: tabName })).rejects.toThrow(/already used/);
		expect(spy).toHaveBeenCalledTimes(1);
	});

	test("two concurrent fills: only one claims the code and reaches the page", async () => {
		const tabs = seedTab(tabName, "https://login.example.com/login", { ownerSessionId: "other" });
		cleanupTabs.push({ tabs, name: tabName });
		getOneTimeCodeVault().issue("session:s1", "https://login.example.com", "123456");
		const { promise, resolve } = Promise.withResolvers<{ filled: boolean; submitted: boolean }>();
		const spy = spyOn(oneTimeCodeFill, "fillOneTimeCodeIntoPage").mockReturnValue(promise);
		restoreSpies.push(() => spy.mockRestore());
		const tool = new BrowserTool(codeSession(undefined, { botLane: false, botId: undefined }));
		const first = tool.execute("1", { action: "fill_code", name: tabName });
		const second = tool.execute("2", { action: "fill_code", name: tabName });
		await expect(second).rejects.toThrow(/already used/);
		expect(spy).toHaveBeenCalledTimes(1);
		resolve({ filled: true, submitted: true });
		await first;
		expect(getOneTimeCodeVault().stateOf("session:s1")).toBe("spent");
	});
});

describe("browser_handoff + browser.handoffAnswer", () => {
	test("done resumes with handedBack:true and re-check guidance; decline is NOT done", async () => {
		const { bridge, handoffRequests, handoffEnds } = hookBridge();
		const service = serviceFor(bridge);
		const tool = new BrowserHandoffTool(codeSession(bridge.uiContext));
		const doneRun = tool.execute("1", { reason: "Complete the captcha", url: "https://example.com/a?x=1" });
		await Bun.sleep(0);
		expect(handoffRequests[0]).toMatchObject({
			reason: "Complete the captcha",
			origin: "https://example.com",
			botId: "bot-a",
		});
		const doneId = handoffRequests[0]!.requestId;
		service.browserHandoffAnswer({ requestId: doneId, decision: "done" });
		const done = resultJson(await doneRun);
		expect(done.ok).toBe(true);
		expect(done.handedBack).toBe(true);
		expect(String(done.note)).toMatch(/re-check/i);
		expect(handoffEnds).toEqual([doneId]);

		const declineRun = tool.execute("2", { reason: "Pay the invoice" });
		await Bun.sleep(0);
		const declineId = handoffRequests[1]!.requestId;
		service.browserHandoffAnswer({ requestId: declineId, decision: "decline" });
		const declined = resultJson(await declineRun);
		expect(declined.ok).toBe(true);
		expect(declined.handedBack).toBe(false);
		expect(String(declined.note)).toMatch(/NOT done/);
		expect(() => service.browserHandoffAnswer({ requestId: declineId, decision: "done" })).toThrow(
			/Unknown browser hand-off request/,
		);
	});

	test("timeout is a decline (never handedBack:true) and clears the pending card", async () => {
		const { bridge, handoffEnds } = hookBridge({ timeoutMs: 25 });
		const tool = new BrowserHandoffTool(codeSession(bridge.uiContext));
		const decision = resultJson(await tool.execute("1", { reason: "Take over" }));
		expect(decision.ok).toBe(true);
		expect(decision.handedBack).toBe(false);
		expect(String(decision.note)).toMatch(/NOT done/);
		expect(handoffEnds).toHaveLength(1);
		expect(bridge.pendingBrowserHandoffs?.size).toBe(0);
	});

	test("prefers the live bot tab's origin over the supplied url; bad url/reason refused", async () => {
		const tabs = seedTab("w502-handoff-tab", "https://active.example/checkout", {
			ownerSessionId: "s1",
			ownerAgentId: "Main",
		});
		cleanupTabs.push({ tabs, name: "w502-handoff-tab" });
		const { bridge, handoffRequests } = hookBridge();
		const tool = new BrowserHandoffTool(codeSession(bridge.uiContext));
		const run = tool.execute("1", { reason: "Finish payment", url: "https://other.example/pay" });
		await Bun.sleep(0);
		expect(handoffRequests[0]?.origin).toBe("https://active.example");
		bridge.resolveBrowserHandoff?.(handoffRequests[0]!.requestId, "decline");
		await run;
		await expect(tool.execute("2", { reason: "x", url: "not a url" })).rejects.toThrow(/url is invalid/);
		await expect(tool.execute("2", { reason: "  " })).rejects.toThrow(/needs a reason/);
	});

	test("without a handoff surface it reports unavailable instead of hanging", async () => {
		const tool = new BrowserHandoffTool(codeSession(undefined));
		const result = resultJson(await tool.execute("1", { reason: "Take over" }));
		expect(result.ok).toBe(false);
		expect(String(result.error)).toMatch(/cannot hand the browser/);
	});
});
