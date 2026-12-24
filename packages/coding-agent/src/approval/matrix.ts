/**
 * 风险矩阵：把模型的一次判断折成宿主的裁决。
 *
 * 为什么需要这一层，而不是直接信模型：模型看的是证据，而"这件事该不该
 * 自动放行"是政策。两者混在一起时，一句写得漂亮的 rationale 就能把高
 * 风险动作放过去。所以分开——模型给 `riskLevel` / `authorization` /
 * `outcome`，宿主按矩阵算 `decision`。
 *
 * 关键性质（都有测试盯着）：
 * - 模型只能**收窄**，不能放宽：`matrixDecision` 不读 `rationale`，也不存在
 *   任何一条路径让模型的 `allow` 越过矩阵。
 * - `critical` 是无条件拒绝：下游没有任何东西能把它变成"人工批准即可"。
 * - 没有引用的授权不算授权：`verifyAuthorization` 只认模型真的读得到的
 *   受信用户行。
 * - 缺证据不提升风险：`null` 风险等级走人工，不是走拒绝。
 */

import { t } from "../i18n";
import type {
	ApprovalDecision,
	ApprovalReasonCode,
	AuthorizationLevel,
	InspectionRequest,
	ReviewOutcome,
	ReviewVerdict,
	RiskLevel,
} from "./types";

const RISK_LEVELS: readonly RiskLevel[] = ["low", "medium", "high", "critical"];
const AUTH_LEVELS: readonly AuthorizationLevel[] = ["unknown", "low", "medium", "high"];

const AUTH_RANK: Record<AuthorizationLevel, number> = { unknown: 0, low: 1, medium: 2, high: 3 };

/** 裁决回复必须**恰好**是这四个键。多一个少一个都算无效。 */
const REVIEW_KEYS = ["risk_level", "user_authorization", "outcome", "rationale"] as const;

/** 宿主的裁决失败。`code` 是落盘的稳定诊断键，`message` 留在内部。 */
export class ReviewError extends Error {
	readonly code: ApprovalReasonCode;
	constructor(code: ApprovalReasonCode, message?: string) {
		super(message ?? code);
		this.name = "ReviewError";
		this.code = code;
	}
}

export function reviewError(code: ApprovalReasonCode, message?: string): ReviewError {
	return new ReviewError(code, message);
}

/**
 * 给人看的文案，由诊断码查表。
 *
 * 模型的 `rationale` 永远不到达这里，所以这些句子是用户能看到的**唯一**
 * 诊断，也因此不能嵌动作载荷（它可能带着路径、命令或密钥片段）。
 */
const REASON_COPY: Record<ApprovalReasonCode, string> = {
	"policy-allowed": "The risk review approved this action once.",
	"policy-denied": "The approval policy denied this action.",
	"policy-manual": "This kind of request is always yours to decide.",
	"hard-denied": "A hard safety rule denied this action.",
	"authorization-insufficient": "This is a high-risk action without enough trusted user authorization.",
	"evidence-incomplete": "The action or its context is not completely known, so it needs your review.",
	"target-unknown": "The target or destination of this action could not be confirmed, so it needs your review.",
	"protected-evidence": "The evidence contains protected information that cannot be sent to the review model.",
	"input-limit": "The action is too large for automatic review.",
	"model-unavailable": "No usable approval model is configured.",
	"model-failed": "The approval model failed or did not finish its review.",
	"invalid-response": "The approval model returned an invalid response.",
	timeout: "The automatic review timed out.",
	"unattended-expired": "The unattended approval request expired after waiting for a response.",
	"stale-context": "The conversation changed during the review.",
	"stale-evidence": "The action evidence changed during the review.",
	cancelled: "The approval was cancelled.",
	superseded: "The automatic review was withdrawn.",
};

/** 诊断码 → 一句话。未知码回落到"证据不完整"，因为那是最保守的解释。 */
export function copyFor(code: ApprovalReasonCode | undefined): string {
	return t((code && REASON_COPY[code]) || REASON_COPY["evidence-incomplete"]);
}

/**
 * 解析模型的一次裁决回复。
 *
 * 严格到苛刻是对的：这里的每一个字段都会影响是否放行，而"宽松解析"意味着
 * 一个畸形回复可能被读成一个批准。宁可作废重来（走人工卡），不可猜。
 */
export function parseReview(text: string): ReviewVerdict {
	let value: unknown;
	try {
		value = JSON.parse(String(text).trim());
	} catch {
		throw reviewError("invalid-response", "The approval model returned an invalid decision");
	}
	const invalid = (): ReviewError =>
		reviewError("invalid-response", "The approval model returned an invalid decision");
	if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record);
	if (keys.length !== REVIEW_KEYS.length || !REVIEW_KEYS.every(key => keys.includes(key))) throw invalid();
	const riskLevel = record.risk_level;
	if (riskLevel !== null && !RISK_LEVELS.includes(riskLevel as RiskLevel)) throw invalid();
	const outcome = record.outcome;
	if (!["allow", "reject", "manual"].includes(outcome as string)) throw invalid();
	const rationale = record.rationale;
	if (typeof rationale !== "string" || !rationale.trim() || rationale.length > 1000) throw invalid();
	const authorization = record.user_authorization;
	if (!authorization || typeof authorization !== "object" || Array.isArray(authorization)) throw invalid();
	const auth = authorization as Record<string, unknown>;
	const authKeys = Object.keys(auth);
	if (authKeys.length !== 2 || !authKeys.includes("level") || !authKeys.includes("evidence")) throw invalid();
	if (auth.level !== null && !AUTH_LEVELS.includes(auth.level as AuthorizationLevel)) throw invalid();
	const evidence = auth.evidence;
	if (!Array.isArray(evidence) || evidence.length > 16) throw invalid();
	if (!evidence.every(id => typeof id === "string" && id.length > 0 && id.length <= 200)) throw invalid();
	// 有把握的拒绝不需要风险等级；一次批准两个等级都要有。
	if (outcome === "allow" && (riskLevel === null || auth.level === null)) throw invalid();
	return {
		riskLevel: (riskLevel as RiskLevel | null) ?? null,
		authorization: {
			level: (auth.level as AuthorizationLevel | null) ?? null,
			evidence: [...new Set(evidence as string[])],
		},
		outcome: outcome as ReviewOutcome,
		rationale: rationale.trim(),
	};
}

/**
 * 模型也可以用一次探查请求代替裁决。
 *
 * 解析失败返回 undefined 而不是抛错：调用方靠"这不是一个探查请求"继续去
 * 试裁决解析，两条路都要能走。
 */
export function parseInspection(text: string): InspectionRequest | undefined {
	let value: unknown;
	try {
		value = JSON.parse(String(text).trim());
	} catch {
		return undefined;
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const keys = Object.keys(value);
	if (keys.length !== 1 || keys[0] !== "inspect") return undefined;
	const inspect = (value as { inspect?: unknown }).inspect;
	if (!inspect || typeof inspect !== "object") return undefined;
	const record = inspect as Record<string, unknown>;
	if (!["inspect_target", "inspect_project", "inspect_context"].includes(record.kind as string)) return undefined;
	if (record.target !== undefined && (typeof record.target !== "string" || record.target.length > 2000))
		return undefined;
	if (typeof record.reason !== "string" || record.reason.length > 500) return undefined;
	return {
		kind: record.kind as InspectionRequest["kind"],
		...(record.target === undefined ? {} : { target: record.target as string }),
		reason: record.reason,
	};
}

/**
 * 宿主自己的裁决。模型提议，矩阵决定。
 *
 * 逐条读下来就是政策本身：
 * - `critical` → 拒绝（无条件，硬编码在最前）。
 * - 模型说拒绝 → 拒绝。
 * - 风险等级缺失，或模型说"该问人" → 人工。
 * - 低/中风险 → 放行（无论授权）。
 * - 高风险 → 只有受信授权到 medium 才放行，否则人工。
 */
export function matrixDecision(input: {
	riskLevel: RiskLevel | null;
	authorizationLevel: AuthorizationLevel | null;
	outcome: ReviewOutcome;
}): ApprovalDecision {
	const { riskLevel, authorizationLevel, outcome } = input;
	if (riskLevel === "critical")
		return { decision: "reject", reasonCode: "hard-denied", riskLevel, authorization: authorizationLevel };
	if (outcome === "reject")
		return { decision: "reject", reasonCode: "policy-denied", riskLevel, authorization: authorizationLevel };
	if (riskLevel === null || outcome === "manual") {
		return { decision: "manual", reasonCode: "evidence-incomplete", riskLevel, authorization: authorizationLevel };
	}
	if (outcome !== "allow")
		return { decision: "manual", reasonCode: "invalid-response", riskLevel, authorization: authorizationLevel };
	if (riskLevel === "low" || riskLevel === "medium") {
		return { decision: "allow", reasonCode: "policy-allowed", riskLevel, authorization: authorizationLevel };
	}
	// 高风险：模型选了 allow，等于断言范围窄、目标明确；剩下要证明的是授权。
	if (authorizationLevel !== null && AUTH_RANK[authorizationLevel] >= AUTH_RANK.medium) {
		return { decision: "allow", reasonCode: "policy-allowed", riskLevel, authorization: authorizationLevel };
	}
	return {
		decision: "manual",
		reasonCode: "authorization-insufficient",
		riskLevel,
		authorization: authorizationLevel,
	};
}

/** 一条上下文行。`source: "user"` 且带 `id` 的才算受信授权。 */
export interface ContextLine {
	source: "user" | "user-unverified" | "assistant" | "schedule" | "bot" | "reference" | "context" | "evidence";
	text: string;
	/** 只有受信用户行有：宿主事件序号派生的稳定 id。 */
	id?: string;
	seq?: number;
	messageId?: string;
}

/**
 * 核对模型声称的授权。
 *
 * 只认上下文里**真实存在**的受信用户行 id。声称 medium 及以上却一条引用都
 * 没有，回落成 `unknown`——这不是惩罚模型，而是"没有引用就无法复核"。
 */
export function verifyAuthorization(
	claim: { level: AuthorizationLevel | null; evidence: string[] },
	context: readonly ContextLine[],
): { level: AuthorizationLevel | null; evidence: string[] } {
	const trusted = new Set(
		context.filter(line => line.source === "user" && typeof line.id === "string").map(line => line.id as string),
	);
	if (!claim || claim.level === null) return { level: null, evidence: [] };
	const evidence = claim.evidence.filter(id => trusted.has(id));
	if (AUTH_RANK[claim.level] >= AUTH_RANK.medium && evidence.length === 0) return { level: "unknown", evidence: [] };
	return { level: claim.level, evidence };
}
