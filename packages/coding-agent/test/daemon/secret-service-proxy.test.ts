import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getProxyAuditPath } from "@musepi/pi-utils";
import {
	type ApprovalBridge,
	createApprovalBridge,
	type PendingProxyApproval,
	secretProxyApprovalPayload,
} from "../../src/daemon/approval-bridge";
import { SecretService } from "../../src/daemon/services/secret-service";
import type { AgentSecretUIContext } from "../../src/secrets/agent-store";
import { AgentSecretStore } from "../../src/secrets/agent-store";
import { ProxyAuditLedger } from "../../src/secrets/proxy/audit";
import type { AgentSecretProxyApprovalUIContext } from "../../src/secrets/proxy/types";

const VALUE = "sk-proxy-service-secret-1234";
const noop = (): void => {};

const PROXY = {
	scheme: "bearer" as const,
	rules: [{ host: "api.good.test", pathPrefix: "/v1", methods: ["GET" as const] }],
};

function setup(): {
	dir: string;
	store: AgentSecretStore;
	bridge: ApprovalBridge;
	service: SecretService;
	events: PendingProxyApproval[];
	ends: string[];
} {
	const dir = mkdtempSync(join(tmpdir(), "musepi-proxy-service-"));
	const store = new AgentSecretStore(dir);
	const events: PendingProxyApproval[] = [];
	const ends: string[] = [];
	const bridge = createApprovalBridge(noop, noop, undefined, undefined, {
		onProxyApprovalRequest: record => events.push(record),
		onProxyApprovalResolved: requestId => ends.push(requestId),
	});
	const live = { approvals: bridge };
	const service = new SecretService({
		agentDir: () => dir,
		get: sessionId => (sessionId === "session-1" ? live : undefined),
		allSessions: () => [live][Symbol.iterator](),
	});
	return { dir, store, bridge, service, events, ends };
}

async function startProxyApproval(
	bridge: ApprovalBridge,
	overrides: Partial<Parameters<NonNullable<AgentSecretProxyApprovalUIContext["requestSecretProxyApproval"]>>[0]> = {},
): Promise<{ requestId: string; promise: Promise<{ decision: string; approvalId?: string }> }> {
	const ui = bridge.uiContext as unknown as AgentSecretProxyApprovalUIContext;
	const promise = ui.requestSecretProxyApproval!({
		grantId: "grant-1",
		sessionId: "session-1",
		botId: "bot-1",
		botName: "Bot One",
		entryName: "PROXY_TOKEN",
		purpose: "API token",
		method: "POST",
		host: "api.good.test",
		path: "/new",
		proposedRule: { host: "api.good.test", pathPrefix: "/new", methods: ["POST"] },
		timeoutMs: 5_000,
		...overrides,
	});
	const requestId = [...bridge.pendingProxyApprovals.keys()][0]!;
	return { requestId, promise };
}

describe("SecretService proxy delivery and approval RPCs (W536)", () => {
	it("sets/updates proxy metadata, keeps value out of lists, and rejects proxy on non-secret deliveries", async () => {
		const { service, store } = setup();
		const created = await service.set({
			name: "PROXY_TOKEN",
			value: VALUE,
			purpose: "API token",
			delivery: "proxy",
			proxy: PROXY,
		});
		expect(created.entry.delivery).toBe("proxy");
		expect(created.entry.proxy).toEqual(PROXY);
		expect(JSON.stringify(created)).not.toContain(VALUE);
		expect(JSON.stringify(await service.list())).not.toContain(VALUE);
		expect(await store.getValue("PROXY_TOKEN")).toBe(VALUE);
		expect(await store.filePath("PROXY_TOKEN")).not.toBe("");
		expect(fs.existsSync(store.filePath("PROXY_TOKEN"))).toBe(false);

		const updated = await service.update({
			name: "PROXY_TOKEN",
			proxy: { scheme: "header", header: "X-Api-Key", rules: [{ host: "api.other.test", methods: ["POST"] }] },
		});
		expect(updated.entry.proxy).toEqual({
			scheme: "header",
			header: "X-Api-Key",
			rules: [{ host: "api.other.test", pathPrefix: "/", methods: ["POST"] }],
		});
		expect(await store.getValue("PROXY_TOKEN")).toBe(VALUE);

		await expect(service.set({ name: "ENV_TOKEN", value: VALUE, delivery: "env", proxy: PROXY })).rejects.toThrow(
			/only valid for delivery "proxy"/,
		);
		await expect(service.set({ name: "BAD_PROXY", value: VALUE, delivery: "proxy" })).rejects.toThrow(
			/proxy configuration/,
		);
		await expect(
			service.set({
				name: "LOGIN_TOKEN",
				value: VALUE,
				kind: "login",
				login: { site: "example.com", username: "bot" },
				delivery: "proxy",
				proxy: PROXY,
			}),
		).rejects.toThrow(/only available for plain secret/);
		await expect(service.update({ name: "MISSING", proxy: PROXY })).rejects.toThrow(/not stored/);
	});

	it("secret.answer accepts proxy delivery+config and rejects mismatched metadata", async () => {
		const { service, bridge, store } = setup();
		const ui = bridge.uiContext as unknown as AgentSecretUIContext;
		const pending = ui.requestSecret!({
			name: "CARD_TOKEN",
			purpose: "card saved proxy",
			kind: "fill",
			delivery: "env",
			workspace: "/tmp/workspace",
		});
		const requestId = [...bridge.pendingSecrets.keys()][0]!;
		await expect(service.answer({ requestId, action: "save", value: VALUE, delivery: "proxy" })).rejects.toThrow(
			/proxy configuration/,
		);
		expect(bridge.pendingSecrets.has(requestId)).toBe(true);
		await expect(
			service.answer({ requestId, action: "save", value: VALUE, delivery: "env", proxy: PROXY }),
		).rejects.toThrow(/only valid for delivery "proxy"/);
		await service.answer({ requestId, action: "save", value: VALUE, delivery: "proxy", proxy: PROXY });
		expect((await pending)?.action).toBe("save");
		const entry = await store.getEntry("CARD_TOKEN");
		expect(entry?.delivery).toBe("proxy");
		expect(entry?.proxy).toEqual(PROXY);
		expect(await store.getValue("CARD_TOKEN")).toBe(VALUE);
		expect(bridge.pendingSecrets.size).toBe(0);
	});

	it("proxyApprovalAnswer persists 'add' before settling, handles once/deny and fails closed on add error", async () => {
		const { service, bridge, store, events, ends } = setup();
		await service.set({ name: "PROXY_TOKEN", value: VALUE, delivery: "proxy", proxy: PROXY });
		const request = await startProxyApproval(bridge);
		expect(events).toHaveLength(1);
		expect(secretProxyApprovalPayload(events[0]!)).toMatchObject({
			grantId: "grant-1",
			sessionId: "session-1",
			botId: "bot-1",
			botName: "Bot One",
			entryName: "PROXY_TOKEN",
			method: "POST",
			host: "api.good.test",
			path: "/new",
			proposedRule: { host: "api.good.test", pathPrefix: "/new", methods: ["POST"] },
			timeoutMs: 5_000,
		});
		expect(JSON.stringify(secretProxyApprovalPayload(events[0]!))).not.toContain(VALUE);
		expect(await service.proxyApprovalAnswer({ requestId: request.requestId, decision: "add" })).toEqual({
			ok: true,
		});
		expect((await request.promise).decision).toBe("add");
		expect(ends).toEqual([request.requestId]);
		expect(bridge.pendingProxyApprovals.size).toBe(0);
		const added = await store.getEntry("PROXY_TOKEN");
		expect(added?.proxy?.rules).toHaveLength(2);
		expect(added?.proxy?.rules[1]).toEqual({ host: "api.good.test", pathPrefix: "/new", methods: ["POST"] });
		await expect(service.proxyApprovalAnswer({ requestId: request.requestId, decision: "deny" })).rejects.toThrow(
			/Unknown proxy approval/,
		);

		const deny = await startProxyApproval(bridge, { path: "/deny" });
		await service.proxyApprovalAnswer({ requestId: deny.requestId, decision: "deny" });
		expect((await deny.promise).decision).toBe("deny");
		expect((await store.getEntry("PROXY_TOKEN"))?.proxy?.rules).toHaveLength(2);

		const once = await startProxyApproval(bridge, { path: "/once" });
		await service.proxyApprovalAnswer({ requestId: once.requestId, decision: "once" });
		expect((await once.promise).decision).toBe("once");
		expect((await store.getEntry("PROXY_TOKEN"))?.proxy?.rules).toHaveLength(2);

		// A duplicate proposed rule makes the atomic add fail: the card settles deny
		// and no rule is written (the RPC reports the error).
		const duplicate = await startProxyApproval(bridge, {
			path: "/v1",
			proposedRule: { host: "api.good.test", pathPrefix: "/v1", methods: ["GET"] },
		});
		await expect(service.proxyApprovalAnswer({ requestId: duplicate.requestId, decision: "add" })).rejects.toThrow(
			/duplicate/,
		);
		expect((await duplicate.promise).decision).toBe("deny");
		expect(bridge.pendingProxyApprovals.size).toBe(0);
	});

	it("bridge proxy approval handles timeout, abort cancellation, recent replay and validates decisions", async () => {
		const { bridge, service } = setup();
		const ui = bridge.uiContext as unknown as AgentSecretProxyApprovalUIContext;
		const timed = await ui.requestSecretProxyApproval!({
			grantId: "g",
			sessionId: "session-1",
			entryName: "E",
			method: "GET",
			host: "api.good.test",
			path: "/timeout",
			proposedRule: { host: "api.good.test", pathPrefix: "/timeout", methods: ["GET"] },
			timeoutMs: 25,
		});
		expect(timed.decision).toBe("timeout");
		expect(bridge.pendingProxyApprovals.size).toBe(0);
		expect(bridge.recentResolutions().proxyApprovals.length).toBe(1);

		const controller = new AbortController();
		const ui2 = bridge.uiContext as unknown as AgentSecretProxyApprovalUIContext;
		const pending = ui2.requestSecretProxyApproval!({
			grantId: "g",
			sessionId: "session-1",
			entryName: "E",
			method: "GET",
			host: "api.good.test",
			path: "/cancel",
			proposedRule: { host: "api.good.test", pathPrefix: "/cancel", methods: ["GET"] },
			timeoutMs: 5_000,
			signal: controller.signal,
		});
		const requestId = [...bridge.pendingProxyApprovals.keys()][0]!;
		controller.abort();
		expect((await pending).decision).toBe("cancelled");
		expect(bridge.pendingProxyApprovals.size).toBe(0);
		await expect(
			service.proxyApprovalAnswer({
				requestId,
				decision: "bogus" as unknown as "once",
			}),
		).rejects.toThrow(/Invalid proxy approval decision/);
		await expect(service.proxyApprovalAnswer({} as never)).rejects.toThrow(/Missing proxy requestId/);
	});

	it("secret.proxyUses is a read-only ledger query and filters by entry", async () => {
		const { service, dir } = setup();
		const dbPath = getProxyAuditPath(dir);
		expect(await service.proxyUses({})).toEqual({ uses: [] });
		expect(fs.existsSync(dbPath)).toBe(false);
		const ledger = new ProxyAuditLedger(dbPath);
		const a = ledger.beginAttempt({
			grantId: "g1",
			sessionId: "s1",
			actorKind: "bot",
			entryName: "PROXY_TOKEN",
			scheme: "bearer",
			host: "api.good.test",
			port: 443,
			method: "GET",
			path: "/v1/echo?secretquery=1",
		});
		ledger.finish(a, { outcome: "injected", statusCode: 200, durationMs: 5 });
		const b = ledger.beginAttempt({
			grantId: "g2",
			sessionId: "s2",
			actorKind: "user",
			entryName: "OTHER_TOKEN",
			host: "api.other.test",
			port: 443,
			method: "POST",
			path: "/other",
		});
		ledger.finish(b, { outcome: "denied", statusCode: 403 });
		ledger.close();
		const result = await service.proxyUses({ entry: "PROXY_TOKEN", limit: 10 });
		expect(result.uses).toHaveLength(1);
		expect(result.uses[0]).toMatchObject({
			entryName: "PROXY_TOKEN",
			host: "api.good.test",
			path: "/v1/echo",
			outcome: "injected",
			statusCode: 200,
			actorKind: "bot",
		});
		const all = await service.proxyUses({ limit: 10 });
		expect(all.uses).toHaveLength(2);
	});
});
