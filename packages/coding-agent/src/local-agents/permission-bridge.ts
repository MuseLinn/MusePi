/**
 * Daemon approval-bridge adapter for local-agent drivers (ACP / Codex / Claude).
 *
 * Local drivers receive server->client permission requests (ACP
 * `session/request_permission`, Codex `requestApproval`, Claude `can_use_tool`)
 * over a `ClientBridge`. In IDE-hosted ACP server mode, `AgentSession` already
 * holds a `ClientBridge`; in daemon / desktop / bot sessions that bridge is
 * absent, so every permission request previously auto-cancelled even under
 * `yolo` or when a GUI subscriber was ready to answer an approval card.
 *
 * This bridge honors the session's live `tools.approvalMode` (`always-ask`,
 * `write`, `review`, `yolo`, plus legacy aliases `read` / `full`) and routes
 * interactive decisions into the session's `ApprovalBridge` so real MusePi
 * approval cards open and settle without hanging.
 */
import type { ApprovalBridge } from "../daemon/approval-bridge";
import type {
	ClientBridge,
	ClientBridgePermissionOption,
	ClientBridgePermissionOutcome,
	ClientBridgePermissionToolCall,
} from "../session/client-bridge";

const READ_ONLY_KINDS = new Set(["read", "search", "think", "switch_mode"]);
const WRITE_KINDS = new Set(["edit", "delete", "move"]);

type ToolTier = "read" | "write" | "exec";
type NormalizedApprovalMode = "always-ask" | "write" | "review" | "yolo";

export function normalizeApprovalMode(raw: unknown): NormalizedApprovalMode {
	const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
	if (value === "yolo" || value === "full") return "yolo";
	if (value === "always-ask" || value === "read" || value === "read-only") return "always-ask";
	if (value === "write") return "write";
	return "review";
}

function classifyToolTier(toolCall: ClientBridgePermissionToolCall): ToolTier {
	const kind = toolCall.kind?.trim().toLowerCase();
	if (kind && READ_ONLY_KINDS.has(kind)) return "read";
	if (kind && WRITE_KINDS.has(kind)) return "write";
	return "exec";
}

function pickAllowOutcome(options: readonly ClientBridgePermissionOption[]): ClientBridgePermissionOutcome {
	const preferred =
		options.find(option => option.kind === "allow_once") ??
		options.find(option => option.kind === "allow_always") ??
		options[0];
	if (!preferred) return { outcome: "cancelled" };
	return { outcome: "selected", optionId: preferred.optionId, kind: preferred.kind };
}

function pickRejectOutcome(options: readonly ClientBridgePermissionOption[]): ClientBridgePermissionOutcome {
	const preferred =
		options.find(option => option.kind === "reject_once") ?? options.find(option => option.kind === "reject_always");
	if (!preferred) return { outcome: "cancelled" };
	return { outcome: "selected", optionId: preferred.optionId, kind: preferred.kind };
}

function sanitizeToolToken(raw: string): string {
	const token = raw
		.trim()
		.replace(/\s+/g, "_")
		.replace(/[^A-Za-z0-9._:/-]/g, "");
	return token || "local_tool";
}

function formatPermissionPrompt(toolCall: ClientBridgePermissionToolCall): string {
	const toolToken = sanitizeToolToken(toolCall.toolName || toolCall.title || toolCall.toolCallId);
	const lines: string[] = [`Allow tool: ${toolToken}`];
	if (toolCall.title && toolCall.title !== toolToken) {
		lines.push(`Action: ${toolCall.title}`);
	}
	if (toolCall.kind) {
		lines.push(`Kind: ${toolCall.kind}`);
	}
	if (toolCall.locations && toolCall.locations.length > 0) {
		const paths = toolCall.locations
			.slice(0, 5)
			.map(loc => (loc.line != null ? `${loc.path}:${loc.line}` : loc.path))
			.join(", ");
		lines.push(`Locations: ${paths}`);
	}
	if (toolCall.rawInput !== undefined) {
		let preview = "";
		try {
			preview = typeof toolCall.rawInput === "string" ? toolCall.rawInput : JSON.stringify(toolCall.rawInput);
		} catch {
			preview = String(toolCall.rawInput);
		}
		if (preview) {
			lines.push(`Args: ${preview.length > 400 ? `${preview.slice(0, 400)}…` : preview}`);
		}
	}
	return lines.join("\n");
}

export interface DaemonPermissionBridgeOptions {
	/** Read the session's live `tools.approvalMode` setting (updated live on bot permission refresh). */
	getApprovalMode(): unknown;
	/** Session's daemon ApprovalBridge (pushes GUI approval cards). */
	approvals?: Pick<ApprovalBridge, "uiContext">;
	/** Existing external ClientBridge (e.g. IDE ACP host) — takes precedence when wired. */
	externalBridge?: ClientBridge;
}

/**
 * Create a `ClientBridge` that enforces MusePi's approval tier policy and
 * delegates interactive confirmations to the session's daemon `ApprovalBridge`.
 */
export function createDaemonPermissionBridge(opts: DaemonPermissionBridgeOptions): ClientBridge {
	return {
		capabilities: {
			requestPermission: true,
		},
		async requestPermission(
			toolCall: ClientBridgePermissionToolCall,
			options: ClientBridgePermissionOption[],
			signal?: AbortSignal,
		): Promise<ClientBridgePermissionOutcome> {
			if (signal?.aborted) return { outcome: "cancelled" };
			if (opts.externalBridge?.requestPermission) {
				return opts.externalBridge.requestPermission(toolCall, options, signal);
			}
			const mode = normalizeApprovalMode(opts.getApprovalMode());
			const tier = classifyToolTier(toolCall);
			if (mode === "yolo") {
				return pickAllowOutcome(options);
			}
			if (tier === "read") {
				return pickAllowOutcome(options);
			}
			if (tier === "write" && (mode === "write" || mode === "review")) {
				return pickAllowOutcome(options);
			}
			const ui = opts.approvals?.uiContext;
			if (!ui?.select) {
				// Fail-closed when no approval UI is available for a gated action.
				return { outcome: "cancelled" };
			}
			const prompt = formatPermissionPrompt(toolCall);
			const toolToken = sanitizeToolToken(toolCall.toolName || toolCall.title || toolCall.toolCallId);
			let reviewSummary:
				| {
						decision: "manual" | "reject";
						reasonCode: string;
						reason: string;
						riskLevel?: "low" | "medium" | "high" | "critical" | null;
						model?: string;
				  }
				| undefined;
			if (mode === "review" && typeof ui.reviewApproval === "function") {
				try {
					const reviewed = await ui.reviewApproval({
						tool: toolToken,
						args: toolCall.rawInput,
						prompt,
						signal,
					});
					if (reviewed.decision === "allow") {
						return pickAllowOutcome(options);
					}
					if (reviewed.decision === "reject") {
						return pickRejectOutcome(options);
					}
					reviewSummary = {
						decision: "manual",
						reasonCode: reviewed.reasonCode,
						reason: reviewed.reason,
						...(reviewed.riskLevel !== undefined ? { riskLevel: reviewed.riskLevel } : {}),
						...(reviewed.model ? { model: reviewed.model } : {}),
					};
				} catch {
					// Reviewer failure degrades to manual approval card.
				}
			}
			if (signal?.aborted) return { outcome: "cancelled" };
			const selectPromise = ui.select(prompt, ["Approve", "Deny"], {
				purpose: "approval",
				toolArgs: toolCall.rawInput,
				...(signal ? { signal } : {}),
				...(reviewSummary ? { review: reviewSummary } : {}),
			});
			let onAbort: (() => void) | undefined;
			const answerPromise: Promise<string | undefined> = signal
				? Promise.race([
						selectPromise,
						new Promise<undefined>(resolve => {
							onAbort = () => resolve(undefined);
							signal.addEventListener("abort", onAbort, { once: true });
						}),
					])
				: selectPromise;
			try {
				const answer = await answerPromise;
				if (signal?.aborted) return { outcome: "cancelled" };
				if (answer === "Approve") return pickAllowOutcome(options);
				if (answer === "Deny") return pickRejectOutcome(options);
				return { outcome: "cancelled" };
			} catch {
				// `approval-bridge.ts` throws on denied-with-note so the agent sees the denial.
				return pickRejectOutcome(options);
			} finally {
				if (signal && onAbort) signal.removeEventListener("abort", onAbort);
			}
		},
	};
}
