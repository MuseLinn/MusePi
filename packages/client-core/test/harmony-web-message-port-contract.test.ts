import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

interface BridgePolicyModule {
	BRIDGE_HANDSHAKE_TYPE: string;
	HARMONY_BRIDGE_ACTIONS: readonly string[];
	MAX_BRIDGE_MESSAGE_BYTES: number;
	MAX_PENDING_REQUESTS: number;
	normalizeExactOrigin: (raw: string) => string | null;
	isTrustedBridgeOrigin: (candidateOrigin: string, expectedOrigin: string) => boolean;
	isAllowlistedBridgeAction: (action: string) => boolean;
	utf8ByteLength: (text: string) => number;
	parseBridgeRequest: (raw: string) => {
		ok: boolean;
		request?: { id: string; action: string; params: Record<string, string | undefined> };
		errorCode?: string;
	};
	formatBridgeReply: (id: string, ok: boolean, resultOrError: string) => string;
	formatBridgeEvent: (event: string, payloadJson: string) => string;
	buildPagePortAdapterScript: (expectedOrigin: string, initToken: string) => string;
}

const HARMONY = join(import.meta.dir, "../../../apps/harmony/entry/src/main/ets");
const POLICY_SRC = readFileSync(join(HARMONY, "common/bridge-policy.ets"), "utf8");
const CONTROLLER_SRC = readFileSync(join(HARMONY, "common/web-bridge-controller.ets"), "utf8");
const INDEX_SRC = readFileSync(join(HARMONY, "pages/Index.ets"), "utf8");

const transpiler = new Bun.Transpiler({ loader: "ts" });
const policyJs = transpiler.transformSync(POLICY_SRC);
const policyModule = (await import(
	`data:text/javascript;base64,${Buffer.from(policyJs, "utf8").toString("base64")}`
)) as BridgePolicyModule;

const {
	BRIDGE_HANDSHAKE_TYPE,
	buildPagePortAdapterScript,
	formatBridgeEvent,
	formatBridgeReply,
	HARMONY_BRIDGE_ACTIONS,
	isAllowlistedBridgeAction,
	isTrustedBridgeOrigin,
	MAX_BRIDGE_MESSAGE_BYTES,
	MAX_PENDING_REQUESTS,
	normalizeExactOrigin,
	parseBridgeRequest,
	utf8ByteLength,
} = policyModule;

const SHELL_ORIGIN = `${"https"}://musepi.local`;
const LOOPBACK_ORIGIN = `${"http"}://127.0.0.1:3080`;

describe("HarmonyOS exact-origin WebMessagePort policy", () => {
	test("normalizes exact origins and rejects wildcards, paths, userinfo, and non-loopback http", () => {
		expect(normalizeExactOrigin(`${"https"}://MusePi.Local/`)).toBe(SHELL_ORIGIN);
		expect(normalizeExactOrigin(`${SHELL_ORIGIN}:443`)).toBe(SHELL_ORIGIN);
		expect(normalizeExactOrigin(`${SHELL_ORIGIN}:8443/`)).toBe(`${SHELL_ORIGIN}:8443`);
		expect(normalizeExactOrigin(LOOPBACK_ORIGIN)).toBe(LOOPBACK_ORIGIN);
		expect(normalizeExactOrigin(`${"http"}://localhost:80`)).toBe(`${"http"}://localhost`);

		expect(normalizeExactOrigin("*")).toBeNull();
		expect(normalizeExactOrigin("")).toBeNull();
		expect(normalizeExactOrigin(`${"https"}://*.musepi.local`)).toBeNull();
		expect(normalizeExactOrigin(`${SHELL_ORIGIN}/index.html`)).toBeNull();
		expect(normalizeExactOrigin(`${"https"}://user@musepi.local`)).toBeNull();
		expect(normalizeExactOrigin(`${"http"}://untrusted.invalid`)).toBeNull();
		expect(normalizeExactOrigin(`${"file"}:///index.html`)).toBeNull();
	});

	test("enforces exact-origin equality without prefix or port spoofing", () => {
		expect(isTrustedBridgeOrigin(`${SHELL_ORIGIN}/`, SHELL_ORIGIN)).toBe(true);
		expect(isTrustedBridgeOrigin(`${SHELL_ORIGIN}.untrusted.invalid`, SHELL_ORIGIN)).toBe(false);
		expect(isTrustedBridgeOrigin(`${SHELL_ORIGIN}:8443`, SHELL_ORIGIN)).toBe(false);
		expect(isTrustedBridgeOrigin("*", SHELL_ORIGIN)).toBe(false);
	});

	test("validates allowlisted actions, UTF-8 byte cap, and structured request envelopes", () => {
		expect(HARMONY_BRIDGE_ACTIONS.length).toBeGreaterThanOrEqual(6);
		expect(isAllowlistedBridgeAction("credential.put")).toBe(true);
		expect(isAllowlistedBridgeAction("shell.exec")).toBe(false);

		const ok = parseBridgeRequest(
			JSON.stringify({ id: "req-1", action: "credential.put", params: { key: "k", secret: "s" } }),
		);
		expect(ok.ok).toBe(true);
		expect(ok.request).toEqual({
			id: "req-1",
			action: "credential.put",
			params: { text: undefined, key: "k", secret: "s", title: undefined, json: undefined, requestId: undefined },
		});

		expect(parseBridgeRequest("").errorCode).toBe("empty_message");
		expect(parseBridgeRequest("{bad").errorCode).toBe("invalid_json");
		expect(parseBridgeRequest(JSON.stringify({ action: "clipboard.write" })).errorCode).toBe("invalid_id");
		expect(parseBridgeRequest(JSON.stringify({ id: "req-2", action: "eval.js" })).errorCode).toBe(
			"disallowed_action",
		);

		const huge = JSON.stringify({
			id: "req-big",
			action: "clipboard.write",
			params: { text: "a".repeat(MAX_BRIDGE_MESSAGE_BYTES) },
		});
		expect(utf8ByteLength(huge)).toBeGreaterThan(MAX_BRIDGE_MESSAGE_BYTES);
		expect(parseBridgeRequest(huge).errorCode).toBe("payload_too_large");
	});

	test("formats replies/events and builds a single-use exact-origin adapter script", () => {
		expect(JSON.parse(formatBridgeReply("r1", true, "true"))).toEqual({
			type: "reply",
			id: "r1",
			ok: true,
			result: "true",
		});
		expect(JSON.parse(formatBridgeEvent("colorMode", '"dark"'))).toEqual({
			type: "event",
			event: "colorMode",
			payload: '"dark"',
		});

		expect(() => buildPagePortAdapterScript("*", "0123456789abcdef")).toThrow();
		expect(() => buildPagePortAdapterScript(SHELL_ORIGIN, "short")).toThrow();

		const script = buildPagePortAdapterScript(`${SHELL_ORIGIN}/`, "0123456789abcdef0123456789abcdef");
		expect(script).toContain(JSON.stringify(SHELL_ORIGIN));
		expect(script).toContain(`"${BRIDGE_HANDSHAKE_TYPE}"`);
		expect(script).toContain(`maxPending = ${MAX_PENDING_REQUESTS}`);
		expect(script).toContain("ev.origin !== expectedOrigin");
		expect(script).toContain("window.removeEventListener('message', onInitMessage)");
	});

	test("WebBridgeController and Index.ets wire exact-origin WebMessagePort lifecycle without wildcard postMessage", () => {
		expect(CONTROLLER_SRC).toContain("this.controller.createWebMessagePorts(false)");
		expect(CONTROLLER_SRC).toContain("this.controller.postMessage(handshakePayload, [pagePort], normalizedOrigin)");
		expect(CONTROLLER_SRC).not.toMatch(/postMessage\s*\([^)]*,\s*['"]\*['"]\s*\)/);

		expect(INDEX_SRC).toContain("import { WebBridgeController } from '../common/web-bridge-controller'");
		expect(INDEX_SRC).toContain(".onPageBegin(() => {");
		expect(INDEX_SRC).toContain("this.webBridge?.detach();");
		expect(INDEX_SRC).toContain("this.webBridge.attach(this.origin);");
	});
});
