/**
 * 一个 Bot 的权限档位，以及它的审批记录。
 *
 * 为什么把「权限」放在 Bot 面板里而不是只留在全局设置：一个 Bot 是独立
 * 身份，它跑在什么权限下是它的一部分。主号可以随手放行，而一个会碰生产
 * 环境的 Bot 应该一直走审查——这两件事同时成立，只有身份级设置能做到。
 *
 * 面板显示的是**结果**，不是开关：每一档写清它放的到底是什么（读？写？
 * 执行？），因为"review"和"yolo"这两个词本身不说明任何行为。
 *
 * 审批记录读的是落盘账本，不是内存 pending 表。区别很重要：pending 是
 * "还没定"，账本是"怎么定的"——而人来看这一块，问的永远是后者。
 */

import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { availableLevels } from "@musepi/pi-coding-agent/tools/approval-tiers";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type BotChoiceOption, BotChoicePicker } from "./model-picker";

/** The levels a bot may pin. The list itself lives in `approval-tiers`; re-exported
 *  here so existing importers keep working, and so this file cannot drift from it.
 *  `undefined` means the bot pins nothing and the session keeps the global level. */
type BotPermission = "always-ask" | "write" | "review" | "yolo";

interface PermissionChoice {
	/** null = 跟随全局。 */
	value: BotPermission | null;
	label: string;
	detail: string;
	tone: "strict" | "normal" | "loose";
}

type GlobalRulePolicy = "allow" | "prompt" | "deny";

interface GlobalRuleEntry {
	tool: string;
	policy: GlobalRulePolicy;
}

interface RulePreviewState {
	tool: string;
	policy: GlobalRulePolicy;
	source?: "tool" | "bot" | "user" | "mode";
}

interface PermissionRow {
	id: string;
	tool: string;
	at: number;
	outcome: "allowed-once" | "rejected" | "manual" | "cancelled" | "superseded" | "expired";
	reasonCode: string;
	reason: string;
	riskLevel?: string | null;
	authorization?: string | null;
	model?: string;
}

interface BotPermissionPaneProps {
	rpc: RpcClient;
	botId: string;
	/** 当前存档值；`undefined` = 跟随全局。 */
	value: BotPermission | undefined;
	/** 会话 id：审批记录按会话读；缺席时读全局最近记录。 */
	sessionId?: string;
	/** 是否已经配置了审批模型（决定 review 档能不能选）。 */
	reviewAvailable?: boolean;
	busy?: boolean;
	onChange(next: BotPermission | undefined): void;
}

/** Per-level copy. The LEVELS come from the shared list; only the wording is here. */
const LEVEL_COPY: Record<
	"always-ask" | "write" | "review" | "yolo",
	{ label: string; detail: string; tone: "strict" | "normal" | "loose" }
> = {
	"always-ask": {
		label: t("agents.botManagePermissionAlwaysAsk"),
		detail: t("agents.botManagePermissionAlwaysAskDetail"),
		tone: "strict",
	},
	write: {
		label: t("agents.botManagePermissionWrite"),
		detail: t("agents.botManagePermissionWriteDetail"),
		tone: "normal",
	},
	review: {
		label: t("agents.botManagePermissionReview"),
		detail: t("agents.botManagePermissionReviewDetail"),
		tone: "normal",
	},
	yolo: {
		label: t("agents.botManagePermissionYolo"),
		detail: t("agents.botManagePermissionYoloDetail"),
		tone: "loose",
	},
};

/**
 * The rows: "pin nothing" first, then the offerable levels in the shared order.
 *
 * A host without an approval reviewer is not offered `review` at all rather than shown a
 * disabled row: a level that cannot take effect should not read as one that can.
 */
function choices(reviewAvailable: boolean): PermissionChoice[] {
	return [
		{
			value: null,
			label: t("agents.botManagePermissionInherit"),
			detail: t("agents.botManagePermissionInheritDetail"),
			tone: "normal",
		},
		...availableLevels(reviewAvailable).map(
			(tier): PermissionChoice => ({
				value: tier.value,
				...LEVEL_COPY[tier.value],
			}),
		),
	];
}

/** 终态 → 一句话。未知码不猜，原样显示——它本身是诊断信息。 */
function outcomeLabel(outcome: PermissionRow["outcome"]): string {
	switch (outcome) {
		case "allowed-once":
			return t("agents.botManagePermissionOutcomeAllowed");
		case "rejected":
			return t("agents.botManagePermissionOutcomeRejected");
		case "manual":
			return t("agents.botManagePermissionOutcomeManual");
		case "cancelled":
			return t("agents.botManagePermissionOutcomeCancelled");
		case "superseded":
			return t("agents.botManagePermissionOutcomeSuperseded");
		case "expired":
			return t("agents.botManagePermissionOutcomeExpired");
		default:
			return outcome;
	}
}

/** 相对时间：账本里存的是毫秒，人读的是"几分钟前"。 */
function relativeTime(at: number, now: number): string {
	const delta = Math.max(0, now - at);
	const minutes = Math.floor(delta / 60_000);
	if (minutes < 1) return "<1m";
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	return `${Math.floor(hours / 24)}d`;
}

export function BotPermissionPane({
	rpc,
	botId,
	value,
	sessionId,
	reviewAvailable = true,
	busy = false,
	onChange,
}: BotPermissionPaneProps): ReactNode {
	const [rows, setRows] = useState<PermissionRow[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [grants, setGrants] = useState<Array<{ dir: string; createdAt: number }> | null>(null);
	const [rules, setRules] = useState<GlobalRuleEntry[] | null>(null);
	const [ruleToolInput, setRuleToolInput] = useState("");
	const [rulePolicyInput, setRulePolicyInput] = useState<GlobalRulePolicy>("deny");
	const [rulePreview, setRulePreview] = useState<RulePreviewState | null>(null);
	const [rulesBusy, setRulesBusy] = useState(false);
	const [rulesError, setRulesError] = useState(false);
	const auditReqRef = useRef(0);
	const grantsReqRef = useRef(0);
	const rulesReqRef = useRef(0);
	const previewReqRef = useRef(0);

	const loadGrants = useCallback(async (): Promise<void> => {
		const reqId = ++grantsReqRef.current;
		try {
			const res = await rpc.request<{ grants?: Array<{ dir: string; createdAt: number }> }>("bot.grants", {
				id: botId,
			});
			if (reqId !== grantsReqRef.current) return;
			setGrants(Array.isArray(res?.grants) ? res.grants : []);
		} catch {
			if (reqId !== grantsReqRef.current) return;
			setGrants([]);
		}
	}, [rpc, botId]);

	const revokeGrant = useCallback(
		async (dir: string): Promise<void> => {
			const reqId = ++grantsReqRef.current;
			try {
				const res = await rpc.request<{ grants?: Array<{ dir: string; createdAt: number }> }>("bot.grantRevoke", {
					id: botId,
					dir,
				});
				if (reqId !== grantsReqRef.current) return;
				setGrants(Array.isArray(res?.grants) ? res.grants : []);
			} catch {
				// Keep the list as-is; the next load reconciles.
			}
		},
		[rpc, botId],
	);

	const loadRules = useCallback(async (): Promise<void> => {
		const reqId = ++rulesReqRef.current;
		try {
			const res = await rpc.request<{ entries?: GlobalRuleEntry[] }>("approval.rules.list", {});
			if (reqId !== rulesReqRef.current) return;
			setRules(Array.isArray(res?.entries) ? res.entries : []);
			setRulesError(false);
		} catch {
			if (reqId !== rulesReqRef.current) return;
			setRules([]);
		}
	}, [rpc]);

	const saveRule = useCallback(
		async (tool: string, policy: GlobalRulePolicy): Promise<boolean> => {
			const trimmed = tool.trim();
			if (!trimmed) return false;
			const reqId = ++rulesReqRef.current;
			setRulesBusy(true);
			setRulesError(false);
			try {
				const res = await rpc.request<{ entries?: GlobalRuleEntry[] }>("approval.rules.set", {
					tool: trimmed,
					policy,
				});
				if (reqId !== rulesReqRef.current) return false;
				setRules(Array.isArray(res?.entries) ? res.entries : []);
				return true;
			} catch {
				if (reqId === rulesReqRef.current) setRulesError(true);
				return false;
			} finally {
				if (reqId === rulesReqRef.current) setRulesBusy(false);
			}
		},
		[rpc],
	);

	const removeRule = useCallback(
		async (tool: string): Promise<void> => {
			const reqId = ++rulesReqRef.current;
			setRulesBusy(true);
			setRulesError(false);
			try {
				const res = await rpc.request<{ entries?: GlobalRuleEntry[] }>("approval.rules.remove", { tool });
				if (reqId !== rulesReqRef.current) return;
				setRules(Array.isArray(res?.entries) ? res.entries : []);
			} catch {
				if (reqId === rulesReqRef.current) setRulesError(true);
			} finally {
				if (reqId === rulesReqRef.current) setRulesBusy(false);
			}
		},
		[rpc],
	);
	const now = Date.now();

	const load = useCallback(async (): Promise<void> => {
		const reqId = ++auditReqRef.current;
		try {
			const res = await rpc.request<{ records?: PermissionRow[] }>("approval.audit", {
				...(sessionId ? { sessionId } : {}),
				limit: 20,
			});
			if (reqId !== auditReqRef.current) return;
			setRows(Array.isArray(res?.records) ? res.records : []);
			setFailed(false);
		} catch {
			if (reqId !== auditReqRef.current) return;
			setRows([]);
			setFailed(true);
		}
	}, [rpc, sessionId]);

	useEffect(() => {
		void load();
		void loadGrants();
		void loadRules();
		return () => {
			auditReqRef.current += 1;
			grantsReqRef.current += 1;
			rulesReqRef.current += 1;
			previewReqRef.current += 1;
		};
	}, [load, loadGrants, loadRules]);

	useEffect(() => {
		const trimmed = ruleToolInput.trim();
		if (!trimmed) {
			previewReqRef.current += 1;
			setRulePreview(null);
			return;
		}
		const reqId = ++previewReqRef.current;
		void rpc
			.request<{ resolved?: { policy?: GlobalRulePolicy; source?: "tool" | "bot" | "user" | "mode" } }>(
				"approval.rules.preview",
				{
					tool: trimmed,
					...(value ? { mode: value } : {}),
				},
			)
			.then(res => {
				if (reqId !== previewReqRef.current) return;
				const policy = res?.resolved?.policy;
				if (policy === "allow" || policy === "prompt" || policy === "deny") {
					setRulePreview({
						tool: trimmed,
						policy,
						...(res?.resolved?.source ? { source: res.resolved.source } : {}),
					});
				} else {
					setRulePreview(null);
				}
			})
			.catch(() => {
				if (reqId === previewReqRef.current) setRulePreview(null);
			});
	}, [rpc, ruleToolInput, value, rules]);

	const all = useMemo(() => choices(reviewAvailable === true), [reviewAvailable]);
	const current = value ?? null;
	const selected = all.find(choice => choice.value === current);

	return (
		<div className="bm-page" data-bot-permission={botId}>
			<section className="bm-section">
				<div className="bm-section-label">{t("agents.botManagePermission")}</div>
				{/* A dropdown, not a spread list (DS parity): label + control is
				 * the whole hierarchy — the loose tier tints red, the selected
				 * level's one-line consequence sits under the control. */}
				<div className="bm-card">
					<div className="bm-row bm-row--field" data-bot-permission-picker="" data-tone={selected?.tone}>
						<BotChoicePicker
							field="permission"
							value={current ?? ""}
							options={all
								.filter(choice => choice.value !== null)
								.map(
									(choice): BotChoiceOption => ({
										value: choice.value as string,
										label: choice.label,
									}),
								)}
							onChange={next => onChange(next === "" ? undefined : (next as BotPermission))}
							inheritLabel={t("agents.botManagePermissionInherit")}
							placeholder={t("agents.botManagePermissionInherit")}
							searchPlaceholder={t("agents.botManagePermission")}
							emptyLabel={t("agents.botManagePermission")}
							ariaLabel={t("agents.botManagePermission")}
							disabled={busy}
						/>
					</div>
				</div>
				{(() => {
					if (!selected) return null;
					// `review` 需要审批模型。没有模型时不隐藏它——那样用户会
					// 以为没有这个能力；这里如实说它会退回哪一档。
					const needsModel = selected.value === "review" && !reviewAvailable;
					return (
						<p className="bm-permission-hint" data-permission-detail={selected.value ?? "inherit"}>
							{needsModel ? t("agents.botManagePermissionReviewNeedsModel") : selected.detail}
						</p>
					);
				})()}
			</section>

			<section className="bm-section">
				<div className="bm-section-label">{t("agents.botManageApprovalGrants")}</div>
				{grants === null ? null : grants.length === 0 ? (
					<p className="bm-empty">{t("agents.botManageApprovalGrantsEmpty")}</p>
				) : (
					<div className="bm-card">
						<ul className="bm-audit-list">
							{grants.map(grant => (
								<li key={grant.dir} className="bm-audit-row" data-approval-grant={grant.dir}>
									<span className="bm-audit-tool">{grant.dir}</span>
									<button
										type="button"
										className="gui-btn gui-btn-quiet"
										disabled={busy}
										onClick={() => void revokeGrant(grant.dir)}
									>
										{t("agents.botManageApprovalGrantRevoke")}
									</button>
								</li>
							))}
						</ul>
					</div>
				)}
			</section>

			<section className="bm-section" data-global-approval-rules="">
				<div className="bm-section-label">{t("agents.botManageGlobalRules")}</div>
				<p className="bm-permission-hint">{t("agents.botManageGlobalRulesHint")}</p>
				<div className="bm-card">
					<form
						className="bm-rules-add"
						onSubmit={event => {
							event.preventDefault();
							void saveRule(ruleToolInput, rulePolicyInput).then(ok => {
								if (ok) setRuleToolInput("");
							});
						}}
					>
						<input
							type="text"
							className="bm-rules-input"
							value={ruleToolInput}
							onChange={e => setRuleToolInput(e.target.value)}
							placeholder={t("agents.botManageGlobalRulesPlaceholder")}
							aria-label={t("agents.botManageGlobalRulesPlaceholder")}
							disabled={busy || rulesBusy}
							data-rule-tool-input=""
						/>
						<select
							className="bm-rules-select"
							value={rulePolicyInput}
							onChange={e => setRulePolicyInput(e.target.value as GlobalRulePolicy)}
							disabled={busy || rulesBusy}
							data-rule-policy-input=""
						>
							<option value="deny">{t("agents.botManageGlobalRulesDeny")}</option>
							<option value="prompt">{t("agents.botManageGlobalRulesPrompt")}</option>
							<option value="allow">{t("agents.botManageGlobalRulesAllow")}</option>
						</select>
						<button
							type="submit"
							className="gui-btn gui-btn-quiet"
							disabled={busy || rulesBusy || !ruleToolInput.trim()}
							data-rule-add=""
						>
							{t("agents.botManageGlobalRulesAdd")}
						</button>
					</form>
					{rulePreview ? (
						<p
							className="bm-rules-preview"
							data-rule-preview=""
							data-preview-policy={rulePreview.policy}
							data-preview-source={rulePreview.source}
						>
							{t("agents.botManageGlobalRulesPreview", {
								policy:
									rulePreview.policy === "deny"
										? t("agents.botManageGlobalRulesDeny")
										: rulePreview.policy === "allow"
											? t("agents.botManageGlobalRulesAllow")
											: t("agents.botManageGlobalRulesPrompt"),
								source:
									rulePreview.source === "user"
										? t("agents.botManageGlobalRulesSourceUser")
										: rulePreview.source === "bot"
											? t("agents.botManageGlobalRulesSourceBot")
											: rulePreview.source === "tool"
												? t("agents.botManageGlobalRulesSourceTool")
												: t("agents.botManageGlobalRulesSourceMode"),
							})}
						</p>
					) : null}
					{rules && rules.length > 0 ? (
						<ul className="bm-audit-list">
							{rules.map(entry => (
								<li
									key={entry.tool}
									className="bm-audit-row"
									data-global-rule={entry.tool}
									data-rule-policy={entry.policy}
								>
									<span className="bm-audit-tool">{entry.tool}</span>
									<select
										className="bm-rules-select"
										value={entry.policy}
										aria-label={entry.tool}
										disabled={busy || rulesBusy}
										onChange={e => void saveRule(entry.tool, e.target.value as GlobalRulePolicy)}
									>
										<option value="deny">{t("agents.botManageGlobalRulesDeny")}</option>
										<option value="prompt">{t("agents.botManageGlobalRulesPrompt")}</option>
										<option value="allow">{t("agents.botManageGlobalRulesAllow")}</option>
									</select>
									<button
										type="button"
										className="gui-btn gui-btn-quiet"
										disabled={busy || rulesBusy}
										data-rule-remove={entry.tool}
										onClick={() => void removeRule(entry.tool)}
									>
										{t("agents.botManageGlobalRulesRemove")}
									</button>
								</li>
							))}
						</ul>
					) : rules !== null ? (
						<p className="bm-empty bm-rules-empty">{t("agents.botManageGlobalRulesEmpty")}</p>
					) : null}
				</div>
				{rulesError ? (
					<p className="bm-activity-error" role="alert" data-rules-error="">
						{t("agents.botManageGlobalRulesError")}
					</p>
				) : null}
			</section>

			<section className="bm-section">
				<div className="bm-section-label">{t("agents.botManagePermissionAudit")}</div>
				{rows === null ? (
					<p className="bm-empty">{t("agents.botManagePermissionAuditLoading")}</p>
				) : failed ? (
					<div className="bm-audit-error-row" role="alert" data-audit-error="">
						<span className="bm-activity-error">{t("agents.botManagePermissionAuditError")}</span>
						<button type="button" className="bm-activity-more" onClick={() => void load()}>
							{t("agents.botActivityRetry")}
						</button>
					</div>
				) : rows.length === 0 ? (
					<p className="bm-empty">{t("agents.botManagePermissionAuditEmpty")}</p>
				) : (
					<div className="bm-card">
						<ul className="bm-audit-list">
							{rows.map(row => (
								<li key={row.id} className="bm-audit-row" data-outcome={row.outcome}>
									<span className="bm-audit-tool">{row.tool}</span>
									<span className="bm-audit-outcome">{outcomeLabel(row.outcome)}</span>
									{row.riskLevel ? (
										<span className="bm-audit-risk" data-risk={row.riskLevel}>
											{row.riskLevel}
										</span>
									) : null}
									<span className="bm-audit-when" title={row.reason}>
										{relativeTime(row.at, now)}
									</span>
								</li>
							))}
						</ul>
					</div>
				)}
			</section>
		</div>
	);
}
