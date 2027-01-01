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
import type { ExtensionAskDialogOption, ExtensionAskDialogQuestion } from "../extensibility/extensions/types";
import type {
	ClientBridge,
	ClientBridgeElicitationPropertySchema,
	ClientBridgeElicitationRequest,
	ClientBridgeElicitationResponse,
	ClientBridgeElicitationValue,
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

export function pickAllowOutcome(
	options: readonly ClientBridgePermissionOption[],
	preferAlways = false,
): ClientBridgePermissionOutcome {
	const preferred = preferAlways
		? (options.find(option => option.kind === "allow_always") ??
			options.find(option => option.kind === "allow_once") ??
			options[0])
		: (options.find(option => option.kind === "allow_once") ??
			options.find(option => option.kind === "allow_always") ??
			options[0]);
	if (!preferred) return { outcome: "cancelled" };
	return { outcome: "selected", optionId: preferred.optionId, kind: preferred.kind };
}

export function pickRejectOutcome(
	options: readonly ClientBridgePermissionOption[],
	preferAlways = false,
): ClientBridgePermissionOutcome {
	const preferred = preferAlways
		? (options.find(option => option.kind === "reject_always") ??
			options.find(option => option.kind === "reject_once"))
		: (options.find(option => option.kind === "reject_once") ??
			options.find(option => option.kind === "reject_always"));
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
const MAX_ELICITATION_FIELDS = 8;
const ELICITATION_OTHER_SUFFIXES = ["__other", "_other", "_custom"] as const;

interface ElicitationChoice {
	label: string;
	value: string;
}

function elicitationChoicesFor(schema: ClientBridgeElicitationPropertySchema): ElicitationChoice[] | undefined {
	if (schema.type === "boolean") {
		return [
			{ label: "Yes", value: "true" },
			{ label: "No", value: "false" },
		];
	}
	if (Array.isArray(schema.enum) && schema.enum.length > 0) {
		const names = Array.isArray(schema.enumNames) ? schema.enumNames : [];
		return schema.enum.map((value, idx) => ({
			label: typeof names[idx] === "string" && names[idx].trim() ? names[idx].trim() : String(value),
			value: String(value),
		}));
	}
	if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
		const out: ElicitationChoice[] = [];
		for (const item of schema.oneOf) {
			if (!item || typeof item !== "object") continue;
			const rec = item as { const?: unknown; title?: unknown };
			if (rec.const === undefined) continue;
			const value = String(rec.const);
			const label = typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : value;
			out.push({ label, value });
		}
		if (out.length > 0) return out;
	}
	if (schema.type === "array" && schema.items && typeof schema.items === "object") {
		return elicitationChoicesFor(schema.items as ClientBridgeElicitationPropertySchema);
	}
	return undefined;
}

function isPlainCompanionString(
	schema: ClientBridgeElicitationPropertySchema | undefined,
	required: ReadonlySet<string>,
	key: string,
): boolean {
	if (!schema || required.has(key)) return false;
	return (
		schema.type === "string" &&
		!Array.isArray(schema.enum) &&
		!Array.isArray(schema.oneOf) &&
		schema.format === undefined
	);
}

function coerceScalarValue(
	schema: ClientBridgeElicitationPropertySchema,
	raw: string,
): ClientBridgeElicitationValue | undefined {
	if (schema.type === "boolean") {
		if (raw === "true" || raw.toLowerCase() === "yes") return true;
		if (raw === "false" || raw.toLowerCase() === "no") return false;
		return undefined;
	}
	if (schema.type === "number" || schema.type === "integer") {
		const num = Number(raw.trim());
		if (!Number.isFinite(num)) return undefined;
		if (schema.type === "integer" && !Number.isInteger(num)) return undefined;
		return num;
	}
	return raw;
}

function raceWithAbort<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T | undefined> {
	if (!signal) return work;
	if (signal.aborted) return Promise.resolve(undefined);
	let onAbort: (() => void) | undefined;
	return Promise.race([
		work,
		new Promise<undefined>(resolve => {
			onAbort = () => resolve(undefined);
			signal.addEventListener("abort", onAbort, { once: true });
		}),
	]).finally(() => {
		if (onAbort) signal.removeEventListener("abort", onAbort);
	});
}

export function createDaemonPermissionBridge(opts: DaemonPermissionBridgeOptions): ClientBridge {
	const alwaysDecisions = new Map<string, "allow" | "reject">();
	const hasElicitationUi = Boolean(
		opts.externalBridge?.requestElicitation ||
		opts.approvals?.uiContext?.askDialog ||
		opts.approvals?.uiContext?.select,
	);
	return {
		capabilities: {
			requestPermission: true,
			...(hasElicitationUi ? { elicitation: true } : {}),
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
			const remembered = alwaysDecisions.get(toolToken);
			if (remembered === "allow") return pickAllowOutcome(options, true);
			if (remembered === "reject") return pickRejectOutcome(options, true);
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
				toolName: sanitizeToolToken(toolCall.toolName || toolCall.title || toolCall.toolCallId),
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
				if (answer === "Always Allow") {
					alwaysDecisions.set(toolToken, "allow");
					return pickAllowOutcome(options, true);
				}
				if (answer === "Always Deny") {
					alwaysDecisions.set(toolToken, "reject");
					return pickRejectOutcome(options, true);
				}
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
		async requestElicitation(
			request: ClientBridgeElicitationRequest,
			signal?: AbortSignal,
		): Promise<ClientBridgeElicitationResponse> {
			if (signal?.aborted) return { action: "cancel" };
			if (opts.externalBridge?.requestElicitation) {
				return opts.externalBridge.requestElicitation(request, signal);
			}
			const ui = opts.approvals?.uiContext;
			if (!ui) return { action: "decline" };

			if (request.mode === "url") {
				const rawUrl = typeof request.url === "string" ? request.url.trim() : "";
				let parsed: URL;
				try {
					parsed = new URL(rawUrl);
				} catch {
					return { action: "decline" };
				}
				if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
					return { action: "decline" };
				}
				if (!ui.select) return { action: "decline" };
				const prompt = [request.message.trim(), `URL: ${parsed.toString()}`].filter(Boolean).join("\n");
				const picked = await raceWithAbort(
					ui.select(prompt, ["Continue", "Decline"], { ...(signal ? { signal } : {}) }),
					signal,
				);
				if (signal?.aborted || picked === undefined) return { action: "cancel" };
				if (picked === "Continue") return { action: "accept", content: {} };
				return { action: "decline" };
			}

			if (request.mode !== "form" || !request.requestedSchema?.properties) {
				return { action: "decline" };
			}
			const properties = request.requestedSchema.properties;
			const required = new Set(request.requestedSchema.required ?? []);
			for (const reqKey of required) {
				if (!Object.hasOwn(properties, reqKey)) return { action: "decline" };
			}
			const allKeys = Object.keys(properties);
			if (allKeys.length === 0) return { action: "decline" };

			// Pair optional plain-string companion fields (e.g. `choice__other`) with their primary choice field.
			const otherKeys = new Map<string, string>();
			const consumedCompanions = new Set<string>();
			for (const key of allKeys) {
				if (!elicitationChoicesFor(properties[key]!)) continue;
				for (const suffix of ELICITATION_OTHER_SUFFIXES) {
					const candidate = `${key}${suffix}`;
					if (
						Object.hasOwn(properties, candidate) &&
						isPlainCompanionString(properties[candidate], required, candidate)
					) {
						otherKeys.set(key, candidate);
						consumedCompanions.add(candidate);
						break;
					}
				}
			}
			const primaryKeys = allKeys.filter(key => !consumedCompanions.has(key));
			// Fail-closed rather than silently dropping required fields (Orca `acpFormShowsEveryField` parity).
			if (primaryKeys.length === 0 || primaryKeys.length > MAX_ELICITATION_FIELDS) {
				return { action: "decline" };
			}

			// Single plain text/number field: prefer `ui.input` when available.
			if (primaryKeys.length === 1) {
				const onlyKey = primaryKeys[0]!;
				const schema = properties[onlyKey]!;
				const choices = elicitationChoicesFor(schema);
				if (!choices && typeof ui.input === "function") {
					const title = [request.message.trim(), schema.title?.trim() || onlyKey].filter(Boolean).join(" — ");
					const placeholder = typeof schema.description === "string" ? schema.description : undefined;
					const text = await raceWithAbort(
						ui.input(title, placeholder, { ...(signal ? { signal } : {}) }),
						signal,
					);
					if (signal?.aborted || text === undefined) return { action: "cancel" };
					const trimmed = text.trim();
					if (!trimmed) {
						return required.has(onlyKey) ? { action: "cancel" } : { action: "accept", content: {} };
					}
					const coerced = coerceScalarValue(schema, text);
					if (coerced === undefined) return { action: "decline" };
					return { action: "accept", content: { [onlyKey]: coerced } };
				}
			}

			if (typeof ui.askDialog !== "function") return { action: "decline" };
			const choiceLookup = new Map<string, Map<string, string>>();
			const questions: ExtensionAskDialogQuestion[] = primaryKeys.map(key => {
				const schema = properties[key]!;
				const choices = elicitationChoicesFor(schema);
				if (choices) {
					const byLabel = new Map<string, string>();
					const options: ExtensionAskDialogOption[] = choices.map(choice => {
						byLabel.set(choice.label, choice.value);
						return { label: choice.label };
					});
					choiceLookup.set(key, byLabel);
					return {
						id: key,
						header: schema.title?.trim() || key,
						question: schema.description?.trim() || schema.title?.trim() || key,
						options,
						...(schema.type === "array" ? { multi: true } : {}),
					};
				}
				return {
					id: key,
					header: schema.title?.trim() || key,
					question: schema.description?.trim() || schema.title?.trim() || key,
					options: [{ label: "Enter value" }],
				};
			});

			const result = await raceWithAbort(
				ui.askDialog(questions, {
					...(signal ? { signal } : {}),
					...(request.message.trim() ? { helpText: request.message.trim() } : {}),
				}),
				signal,
			);
			if (signal?.aborted || !result || result.kind !== "submit") {
				return { action: "cancel" };
			}
			const content: Record<string, ClientBridgeElicitationValue> = {};
			for (const item of result.results) {
				const schema = properties[item.id];
				if (!schema) continue;
				const byLabel = choiceLookup.get(item.id);
				const custom = item.customInput?.trim();
				if (schema.type === "array") {
					const mapped = item.selectedOptions.map(label => byLabel?.get(label) ?? label);
					if (custom) mapped.push(custom);
					if (mapped.length > 0) content[item.id] = mapped;
					continue;
				}
				if (byLabel) {
					const selectedLabel = item.selectedOptions[0];
					if (selectedLabel !== undefined) {
						const rawVal = byLabel.get(selectedLabel) ?? selectedLabel;
						const coerced = coerceScalarValue(schema, rawVal);
						if (coerced !== undefined) content[item.id] = coerced;
					} else if (custom) {
						const coerced = coerceScalarValue(schema, custom);
						if (coerced !== undefined) content[item.id] = coerced;
					}
					const companionKey = otherKeys.get(item.id);
					if (companionKey && custom) {
						content[companionKey] = custom;
					}
					continue;
				}
				const text = custom || item.note?.trim() || "";
				if (text) {
					const coerced = coerceScalarValue(schema, text);
					if (coerced === undefined) return { action: "decline" };
					content[item.id] = coerced;
				}
			}
			for (const reqKey of required) {
				if (content[reqKey] === undefined) return { action: "cancel" };
			}
			return { action: "accept", content };
		},
	};
}
