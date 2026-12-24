/**
 * 审批裁决的公共类型。
 *
 * 三层分开，因为它们变化的理由不同：
 * - **风险与授权**是模型给的判断（可以错、可以缺）。
 * - **裁决**是宿主按矩阵算的（模型只能收窄，不能放宽）。
 * - **审计**是落盘的终态（一旦写下，后来的事件不能改写）。
 *
 * 类型放在这里而不是散在 review/ledger 里，是因为右侧面板、RPC 与账本
 * 三处都要读同一份形状——两份形状会让"界面上写的"和"盘上记的"分叉。
 */

/** 这次动作本身有多危险，与用户有没有授权无关。 */
export type RiskLevel = "low" | "medium" | "high" | "critical";

/**
 * 用户证据能覆盖到什么程度。
 *
 * 只认**受信**的用户行：`unknown` 表示没有任何受信用户证据与这次动作有关。
 * 权限放宽、长期运行、依赖安装、工作区外路径本身都不提升风险，也不构成授权。
 */
export type AuthorizationLevel = "unknown" | "low" | "medium" | "high";

/** 模型建议的走向。宿主的矩阵再据此算出最终裁决。 */
export type ReviewOutcome = "allow" | "reject" | "manual";

/** 最终裁决。`manual` 不是失败——它是"这件事该由人决定"。 */
type ApprovalDecisionKind = "allow" | "reject" | "manual";

/** 审批运行来源：区分交互式聊天与无人值守执行（定时任务、Webhook、委派、渠道消息）。 */
export type ApprovalRunOrigin = "interactive" | "routine" | "webhook" | "delegation" | "channel";

/** 一次审批请求的终态。`superseded`、`cancelled` 与 `expired` 也是终态，不是"还没定"。 */
export type ApprovalTerminalOutcome = "allowed-once" | "rejected" | "manual" | "cancelled" | "superseded" | "expired";

/**
 * 宿主的诊断码。
 *
 * 这是稳定键：落盘审计存它、卡片文案由它查表、测试断言它。模型给的
 * `rationale` 永远不会成为这里的值——那句话是诊断，不决定任何事。
 */
export type ApprovalReasonCode =
	| "policy-allowed"
	| "policy-denied"
	| "policy-manual"
	| "hard-denied"
	| "authorization-insufficient"
	| "evidence-incomplete"
	| "target-unknown"
	| "protected-evidence"
	| "input-limit"
	| "model-unavailable"
	| "model-failed"
	| "invalid-response"
	| "timeout"
	| "unattended-expired"
	| "stale-context"
	| "stale-evidence"
	| "cancelled"
	| "superseded";

/** 模型的一次裁决。字段是封闭的：多一个键、少一个键都算无效回复。 */
export interface ReviewVerdict {
	riskLevel: RiskLevel | null;
	authorization: { level: AuthorizationLevel | null; evidence: string[] };
	outcome: ReviewOutcome;
	rationale: string;
}

/** 宿主算出的裁决，连同它据以判断的东西。 */
export interface ApprovalDecision {
	decision: ApprovalDecisionKind;
	reasonCode: ApprovalReasonCode;
	riskLevel?: RiskLevel | null;
	authorization?: AuthorizationLevel | null;
	/** 只对模型写的裁决存在；硬地板拒绝时由宿主填一句话。 */
	rationale?: string;
	/** 硬地板命中：这个拒绝是确定的，后来的漂移不能把它翻成人工卡。 */
	hardFloor?: boolean;
}

/** 模型在裁决途中可以要求一次只读探查。 */
export interface InspectionRequest {
	kind: "inspect_target" | "inspect_project" | "inspect_context";
	target?: string;
	reason: string;
}

/**
 * 落盘的一行审计。
 *
 * `outcome` 是终态，不是"当前状态"：写下的那一行不会被后来的模型回复、
 * 用户点击或超时改写。要表达"后来又变了"，只能追加新行。
 */
export interface ApprovalAuditRecord {
	/** 一次审批请求的身份。同一次请求只有一行。 */
	id: string;
	/** 触发这次审批的工具名。 */
	tool: string;
	/** 落定时刻（毫秒）。 */
	at: number;
	outcome: ApprovalTerminalOutcome;
	reasonCode: ApprovalReasonCode;
	/** 宿主控制的一句话，不是模型的 rationale。 */
	reason: string;
	riskLevel?: RiskLevel | null;
	authorization?: AuthorizationLevel | null;
	/** 做出裁决的模型（`provider/model`）；人工裁决时缺席。 */
	model?: string;
	/** 审批发生在哪个会话。 */
	sessionId?: string;
	/** 当时的审批模式，方便事后解释"为什么这次没问"。 */
	mode?: string;
	/** 操作者的自由文本理由（人工批准/拒绝时）。 */
	note?: string;
}
