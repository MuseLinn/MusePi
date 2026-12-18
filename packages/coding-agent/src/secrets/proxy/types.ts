/**
 * Local credential proxy (`proxy` delivery) contracts shared by the proxy
 * server, the approval bridge and the daemon secret service.
 */
import type {
	SecretProxyApprovalPayload,
	SecretProxyConfig,
	SecretProxyMethod,
	SecretProxyProposedRule,
	SecretProxyRule,
	SecretProxyUseView,
} from "@musepi/pi-wire";

export type {
	SecretProxyApprovalPayload,
	SecretProxyConfig,
	SecretProxyMethod,
	SecretProxyProposedRule,
	SecretProxyRule,
	SecretProxyUseView,
};

/** Decision returned by the host approval surface; `timeout`/`cancelled` are bridge-owned. */
export type SecretProxyApprovalDecision = "once" | "add" | "deny" | "timeout" | "cancelled";

/** What the proxy server asks the session approval bridge. */
export interface SecretProxyApprovalRequest {
	grantId: string;
	sessionId: string;
	botId?: string;
	botName?: string;
	entryName: string;
	purpose?: string;
	method: SecretProxyMethod;
	host: string;
	/** Pathname only (no query/fragment), safe to show on the card. */
	path: string;
	proposedRule: SecretProxyProposedRule;
	timeoutMs: number;
	signal?: AbortSignal;
}

export interface SecretProxyApprovalResult {
	decision: SecretProxyApprovalDecision;
	approvalId?: string;
}

/**
 * UI-context extension implemented by the daemon approval bridge. Absence on a
 * host (TUI/print/headless) means every out-of-allowlist request is denied:
 * the fake value continues or the request is rejected per denyMode, and the
 * real value is never injected.
 */
export interface AgentSecretProxyApprovalUIContext {
	requestSecretProxyApproval?(request: SecretProxyApprovalRequest): Promise<SecretProxyApprovalResult>;
}

/** Typed failure: bash turns this into a ToolError instead of degrading to env. */
export class SecretProxyError extends Error {
	readonly code: "unavailable" | "config" | "grant";
	constructor(code: "unavailable" | "config" | "grant", message: string) {
		super(message);
		this.name = "SecretProxyError";
		this.code = code;
	}
}
