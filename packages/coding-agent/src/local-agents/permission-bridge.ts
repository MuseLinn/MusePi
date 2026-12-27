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
export type NormalizedApprovalMode = "always-ask" | "write" | "review" | "yolo";

const APPROVAL_MODE_RANK: Record<NormalizedApprovalMode, number> = {
	"always-ask": 0,
	write: 1,
	review: 2,
	yolo: 3,
};

/** Candidate ACP mode/config-option values per normalized approval mode (ds-bot parity).
 *  Only matched against options the CLI explicitly advertises; never guessed. */
export const ACP_PERMISSION_MODE_CANDIDATES: Readonly<Record<NormalizedApprovalMode, readonly string[]>> = {
	"always-ask": ["ask", "plan", "read-only", "readonly", "manual"],
	write: ["accept-edits", "accept_edits", "acceptEdits", "auto-edit", "auto_edit", "workspace-write"],
	review: ["accept-edits", "accept_edits", "acceptEdits", "ask", "default"],
	yolo: [
		"bypass",
		"bypassPermissions",
		"bypass-permissions",
		"yolo",
		"full-access",
		"full_access",
		"auto-approve",
		"auto_approve",
		"danger-full-access",
		"allow-all",
	],
};

const PERMISSION_OPTION_IDS = new Set(["permission_mode", "permissionmode", "approval_mode", "approvalmode"]);
const PERMISSION_OPTION_CATEGORIES = new Set(["permission_mode", "permission", "approval_mode", "approval"]);

/** Match an advertised ACP option value back to MusePi's normalized approval mode,
 *  or null when the value is custom/unknown (e.g. OpenCode's `build`). */
export function classifyAcpReportedPermissionMode(value: string | undefined): NormalizedApprovalMode | null {
	const normalized = value?.trim().toLowerCase();
	if (!normalized) return null;
	if (ACP_PERMISSION_MODE_CANDIDATES.yolo.some(candidate => candidate.toLowerCase() === normalized)) return "yolo";
	if (ACP_PERMISSION_MODE_CANDIDATES.write.some(candidate => candidate.toLowerCase() === normalized)) return "write";
	if (ACP_PERMISSION_MODE_CANDIDATES["always-ask"].some(candidate => candidate.toLowerCase() === normalized)) {
		return "always-ask";
	}
	return null;
}

/** Pick the first advertised option id matching `mode`'s conservative candidates. */
export function matchAcpPermissionOptionValue(
	mode: NormalizedApprovalMode,
	advertisedValues: readonly string[],
): string | undefined {
	if (advertisedValues.length === 0) return undefined;
	const byLower = new Map<string, string>();
	for (const raw of advertisedValues) {
		const trimmed = raw.trim();
		if (trimmed && !byLower.has(trimmed.toLowerCase())) {
			byLower.set(trimmed.toLowerCase(), trimmed);
		}
	}
	for (const candidate of ACP_PERMISSION_MODE_CANDIDATES[mode]) {
		const hit = byLower.get(candidate.toLowerCase());
		if (hit) return hit;
	}
	return undefined;
}

/** Dedicated permission selector check (preferred over generic `mode`). */
export function isDedicatedPermissionOption(id: string, category?: string): boolean {
	return (
		PERMISSION_OPTION_IDS.has(id.trim().toLowerCase()) ||
		PERMISSION_OPTION_CATEGORIES.has((category ?? "").trim().toLowerCase())
	);
}

/**
 * Fail-closed approval clamp (Orca `syncDeferredAcpCommandPermission` parity):
 * never auto-approve commands when either the user's pick or the driver's
 * enforced/pending permission mode is stricter or unknown.
 *
 * - `guardMode === undefined`: driver is not managing a CLI permission write
 *   (e.g. CLI has no matching permission selector) -> keep `userMode`.
 * - `guardMode === null`: write is in-flight, unanswered, or unconfirmed ->
 *   clamp `yolo` down to `always-ask`; keep stricter user picks as-is.
 * - Otherwise return the stricter of `userMode` and `guardMode`.
 */
export function clampApprovalModeForDriver(
	userMode: NormalizedApprovalMode,
	guardMode: NormalizedApprovalMode | null | undefined,
): NormalizedApprovalMode {
	if (guardMode === undefined) return userMode;
	if (guardMode === null) return userMode === "yolo" ? "always-ask" : userMode;
	return APPROVAL_MODE_RANK[userMode] <= APPROVAL_MODE_RANK[guardMode] ? userMode : guardMode;
}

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
	/** Read the live driver's fail-closed permission guard (`null` = pending/unanswered, `undefined` = unmanaged). */
	getPermissionGuardMode?(): NormalizedApprovalMode | null | undefined;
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
			const mode = clampApprovalModeForDriver(
				normalizeApprovalMode(opts.getApprovalMode()),
				opts.getPermissionGuardMode?.(),
			);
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
