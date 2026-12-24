/**
 * Tool approval resolution.
 *
 * Approval policy is declared by each tool. This module only knows how to:
 * - normalize user `tools.approval.<tool>: allow | deny | prompt` overrides,
 * - compare a tool capability tier against the active approval mode,
 * - format the generic approval prompt body.
 *
 * Terminology: the tiers here are TOOL capability tiers (read/write/exec).
 * Approval LEVELS (always-ask/write/review/yolo) are defined in
 * `approval-tiers.ts` — see its naming note; the two "tier" concepts are
 * unrelated and must not be conflated.
 */
import type { AgentTool, ToolApprovalDecision, ToolTier } from "@musepi/pi-agent-core";
import { t } from "../i18n";

export type { ToolApproval, ToolApprovalDecision, ToolTier } from "@musepi/pi-agent-core";

export type ApprovalPolicy = "allow" | "deny" | "prompt";

/**
 * How much a session asks before a tool runs.
 *
 * - `always-ask` auto-approves read only.
 * - `write` auto-approves read and write.
 * - `review` auto-approves read and write, and hands exec calls to the
 *   approval model: a graded action runs, anything it cannot grade asks.
 * - `yolo` auto-approves every tier.
 */
export type ApprovalMode = "always-ask" | "write" | "review" | "yolo";

type ApprovalSubject = Pick<AgentTool, "name" | "approval" | "formatApprovalDetails">;

export interface ResolvedApproval {
	policy: ApprovalPolicy;
	tier: ToolTier;
	reason?: string;
	override: boolean;
	/** Safety ceiling: in non-yolo modes, global allow rules and session-wide
	 *  allowlists cannot bypass per-call confirmation. */
	onceOnly?: boolean;
	source?: "tool" | "bot" | "user" | "mode";
	/** User-policy key that produced `source: "user"` (defaults to the tool name). */
	policyKey?: string;
}

export interface ResolveApprovalOptions {
	/** Per-bot disabled tool names / policy keys; blocked before user allow rules. */
	disabledTools?: readonly string[];
}

const POLICY_VALUES: ReadonlySet<ApprovalPolicy> = new Set(["allow", "deny", "prompt"]);
const TIER_VALUES: ReadonlySet<ToolTier> = new Set(["read", "write", "exec"]);

const TIER_RANK: Record<ToolTier, number> = {
	read: 0,
	write: 1,
	exec: 2,
};

const APPROVAL_MODE_MAX_TIER: Record<ApprovalMode, ToolTier> = {
	"always-ask": "read",
	write: "write",
	// `review` auto-approves up to write exactly like `write`; the difference is
	// what happens to an exec call — the wrapper hands it to the approval model
	// instead of the card. Keeping the tier ceiling here means a review-mode
	// session never *silently* runs an exec call: the tier still fails this
	// check and the wrapper decides.
	review: "write",
	yolo: "exec",
};

const DEFAULT_PROMPT_TRUNCATE_CHARS = 2000;

/** Best-effort conversion of an arbitrary user-supplied value to a policy. */
export function normalizeApprovalPolicy(value: unknown): ApprovalPolicy | undefined {
	if (typeof value !== "string") return undefined;
	const lowered = value.trim().toLowerCase();
	return POLICY_VALUES.has(lowered as ApprovalPolicy) ? (lowered as ApprovalPolicy) : undefined;
}

function isToolTier(value: unknown): value is ToolTier {
	return typeof value === "string" && TIER_VALUES.has(value as ToolTier);
}

function normalizeDecision(value: unknown): Omit<ResolvedApproval, "policy"> & { policy?: ApprovalPolicy } {
	if (isToolTier(value)) {
		return { tier: value, override: false };
	}

	if (value && typeof value === "object" && !Array.isArray(value)) {
		const record = value as Record<string, unknown>;
		const tier = isToolTier(record.tier) ? record.tier : "exec";
		const reason = typeof record.reason === "string" && record.reason.length > 0 ? record.reason : undefined;
		const policy = normalizeApprovalPolicy(record.policy);
		const policyKey =
			typeof record.policyKey === "string" && record.policyKey.length > 0 ? record.policyKey : undefined;
		const onceOnly = record.onceOnly === true;
		return {
			tier,
			override: record.override === true,
			...(onceOnly ? { onceOnly: true } : {}),
			...(policy ? { policy } : {}),
			...(reason ? { reason } : {}),
			...(policyKey ? { policyKey } : {}),
		};
	}

	return { tier: "exec", override: false };
}

function getToolDecision(
	tool: ApprovalSubject,
	args: unknown,
): Omit<ResolvedApproval, "policy"> & { policy?: ApprovalPolicy } {
	const approval = tool.approval;
	const decision: ToolApprovalDecision | undefined = typeof approval === "function" ? approval(args) : approval;
	return normalizeDecision(decision);
}

/**
 * Evaluate a tool's own approval declaration against `args` and return the
 * resulting capability tier, defaulting to `exec` when the tool omits an
 * approval. Unlike reading `tool.approval` directly, this runs function-valued
 * approvals — the write tool's `xd://` gate uses it to take a mounted device's
 * argument-dependent tier instead of falling back to `exec`.
 */
export function resolveToolTier(tool: ApprovalSubject, args: unknown): ToolTier {
	return getToolDecision(tool, args).tier;
}

function modeApprovesTier(mode: ApprovalMode, tier: ToolTier): boolean {
	return TIER_RANK[tier] <= TIER_RANK[APPROVAL_MODE_MAX_TIER[mode]];
}

/**
 * Resolve approval policy for a tool call.
 *
 * Resolution order:
 *  1. Tool hard `deny` (`decision.policy === "deny"`).
 *  2. Per-bot `disabledTools` (when provided via `options.disabledTools`).
 *  3. User global `deny` (`tools.approval.<policyKey>` or fallback `<tool.name>`),
 *     enforced in EVERY mode including `yolo`.
 *  4. In `yolo` mode: tool policy / user policy / default `allow`.
 *  5. Tool `onceOnly: true` safety ceiling (non-`yolo`): ignores user `allow`
 *     overrides and forces per-call confirmation (`policy: "prompt"`, `onceOnly: true`).
 *  6. Tool `override` or explicit tool policy (`allow` / `prompt`).
 *  7. User global `allow` / `prompt` override.
 *  8. Active mode tier comparison.
 */
export function resolveApproval(
	tool: ApprovalSubject,
	args: unknown,
	mode: ApprovalMode,
	userConfig: Record<string, unknown> = {},
	options?: ResolveApprovalOptions,
): ResolvedApproval {
	const decision = getToolDecision(tool, args);
	const policyKey = decision.policyKey ?? tool.name;
	const userPolicy = Object.hasOwn(userConfig, policyKey) ? normalizeApprovalPolicy(userConfig[policyKey]) : undefined;
	const fallbackPolicy =
		policyKey !== tool.name && userPolicy === undefined && Object.hasOwn(userConfig, tool.name)
			? normalizeApprovalPolicy(userConfig[tool.name])
			: undefined;
	const effectiveUserPolicy = userPolicy ?? fallbackPolicy;
	const userPolicyKey = userPolicy !== undefined ? policyKey : tool.name;

	if (decision.policy === "deny") {
		return {
			policy: "deny",
			tier: decision.tier,
			override: decision.override,
			...(decision.onceOnly ? { onceOnly: true } : {}),
			source: "tool",
			...(decision.policyKey ? { policyKey: decision.policyKey } : {}),
			...(decision.reason ? { reason: decision.reason } : {}),
		};
	}

	if (options?.disabledTools?.length) {
		const disabledKey = options.disabledTools.includes(policyKey)
			? policyKey
			: options.disabledTools.includes(tool.name)
				? tool.name
				: undefined;
		if (disabledKey) {
			return {
				policy: "deny",
				tier: decision.tier,
				override: decision.override,
				source: "bot",
				policyKey: disabledKey,
				reason: `Tool "${disabledKey}" is disabled for this bot.`,
			};
		}
	}

	if (effectiveUserPolicy === "deny") {
		return {
			policy: "deny",
			tier: decision.tier,
			override: decision.override,
			...(decision.onceOnly ? { onceOnly: true } : {}),
			source: "user",
			policyKey: userPolicyKey,
		};
	}

	if (mode === "yolo") {
		if (decision.policy) {
			return {
				policy: decision.policy,
				tier: decision.tier,
				override: false,
				...(decision.onceOnly ? { onceOnly: true } : {}),
				source: "tool",
				...(decision.policyKey ? { policyKey: decision.policyKey } : {}),
				...(decision.reason ? { reason: decision.reason } : {}),
			};
		}
		return {
			policy: effectiveUserPolicy ?? "allow",
			tier: decision.tier,
			override: false,
			...(decision.onceOnly ? { onceOnly: true } : {}),
			source: effectiveUserPolicy ? "user" : "mode",
			...(effectiveUserPolicy ? { policyKey: userPolicyKey } : {}),
		};
	}

	if (decision.onceOnly) {
		return {
			policy: "prompt",
			tier: decision.tier,
			override: true,
			onceOnly: true,
			source: "tool",
			...(decision.policyKey ? { policyKey: decision.policyKey } : {}),
			...(decision.reason ? { reason: decision.reason } : {}),
		};
	}

	if (decision.override) {
		return {
			policy: decision.policy === "allow" ? "allow" : "prompt",
			tier: decision.tier,
			override: true,
			source: "tool",
			...(decision.policyKey ? { policyKey: decision.policyKey } : {}),
			...(decision.reason ? { reason: decision.reason } : {}),
		};
	}

	if (decision.policy === "allow" || decision.policy === "prompt") {
		return {
			policy: decision.policy,
			tier: decision.tier,
			override: false,
			source: "tool",
			...(decision.policyKey ? { policyKey: decision.policyKey } : {}),
			...(decision.reason ? { reason: decision.reason } : {}),
		};
	}

	if (effectiveUserPolicy) {
		return {
			policy: effectiveUserPolicy,
			tier: decision.tier,
			override: false,
			source: "user",
			policyKey: userPolicyKey,
		};
	}

	if (modeApprovesTier(mode, decision.tier)) {
		return { policy: "allow", tier: decision.tier, override: false, source: "mode" };
	}

	return {
		policy: "prompt",
		tier: decision.tier,
		override: false,
		source: "mode",
		...(decision.reason ? { reason: decision.reason } : {}),
	};
}

/**
 * Preview the effective approval policy for a tool name under a given mode,
 * global `tools.approval` map, optional per-bot disabled list, and `onceOnly`
 * ceiling. Shared by `approval.rules.preview` RPC so UI previews match runtime.
 */
export function previewApprovalPolicy(input: {
	tool: string;
	tier?: ToolTier;
	mode: ApprovalMode;
	userConfig?: Record<string, unknown>;
	disabledTools?: readonly string[];
	onceOnly?: boolean;
}): ResolvedApproval {
	const tier: ToolTier = input.tier ?? "exec";
	const approval: ToolApprovalDecision = input.onceOnly ? { tier, onceOnly: true } : tier;
	return resolveApproval(
		{ name: input.tool, approval },
		{},
		input.mode,
		input.userConfig ?? {},
		input.disabledTools ? { disabledTools: input.disabledTools } : undefined,
	);
}

/**
 * Check if a tool call requires user approval.
 *
 * @throws Error if policy is 'deny'
 * @returns Object with required flag and optional reason for the prompt
 */
export function requiresApproval(
	tool: ApprovalSubject,
	args: unknown,
	mode: ApprovalMode,
	userConfig: Record<string, unknown> = {},
	options?: ResolveApprovalOptions,
): { required: boolean; reason?: string; onceOnly?: boolean } {
	const { policy, reason, source, policyKey, onceOnly } = resolveApproval(tool, args, mode, userConfig, options);

	if (policy === "deny") {
		if (source === "tool") {
			throw new Error(`Tool "${tool.name}" is blocked by tool policy.${reason ? `\nReason: ${reason}` : ""}`);
		}
		if (source === "bot") {
			throw new Error(`Tool "${policyKey ?? tool.name}" is disabled for this bot.`);
		}
		throw new Error(
			`Tool "${policyKey ?? tool.name}" is blocked by user policy.\n` +
				`To allow: remove "tools.approval.${policyKey ?? tool.name}: deny" from config.`,
		);
	}

	if (policy === "prompt") {
		return {
			required: true,
			...(reason ? { reason } : {}),
			...(onceOnly ? { onceOnly: true } : {}),
		};
	}
	return { required: false };
}

export function truncateForPrompt(value: string, maxChars = DEFAULT_PROMPT_TRUNCATE_CHARS): string {
	if (value.length <= maxChars) return value;
	const omitted = value.length - maxChars;
	return `${value.slice(0, maxChars)}[…${omitted}ch elided…]`;
}

/**
 * Format the approval prompt body shown to the user.
 */
export function formatApprovalPrompt(tool: ApprovalSubject, args: unknown, reason?: string): string {
	// Labels follow the interface language; the tool name and the detail values do
	// not. Callers must not parse this string — `purpose: "approval"` is how a host
	// recognises the dialog, and the tool name travels on the request record.
	const lines = [`${t("Allow tool")}: ${tool.name}`];

	if (tool.name.startsWith("mcp__") && tool.approval === undefined) {
		lines.push(t("Origin: MCP server tool"));
	}

	if (reason) {
		lines.push(`${t("Reason")}: ${reason}`);
	}

	const details = tool.formatApprovalDetails?.(args);
	for (const detail of typeof details === "string" ? [details] : (details ?? [])) {
		if (detail.length > 0) lines.push(translateDetailLabel(detail));
	}

	return lines.join("\n");
}

/**
 * Translate a detail line's label, keeping the value as data.
 *
 * Tools own their detail lines (`Command:`, `File:`, `Action:`, …) and emit them
 * in one place each; translating inside every tool would spread the same decision
 * over a dozen files and let them drift. The prompt is the single surface that
 * renders these lines to a person, so the label is translated here — the part
 * after the colon is a tool name, a path or a command and is never touched.
 */
function translateDetailLabel(detail: string): string {
	const colon = detail.indexOf(": ");
	if (colon <= 0) return t(detail);
	return `${t(detail.slice(0, colon))}: ${detail.slice(colon + 2)}`;
}
