import { t } from "@musepi/client-core";
import { FoldHead } from "@musepi/client-core/src/components/DockFold";
import { Icon } from "@musepi/client-ui-primitives";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

/**
 * W537 — local credential proxy collision approval card (W535 §3.6).
 *
 * Shown when a shell request carries a proxy entry's fake value but its
 * target is outside that entry's allowlist. Three answers only: allow this
 * request once, persist this exact rule into the allowlist, or deny. Deny,
 * timeout and "nobody answered" never inject the real value and never fall
 * back to the real env value — the request continues with the fake value.
 *
 * Backend bridge (to wire once W536 lands): daemon pushes a pending approval
 * (`purpose/kind: "proxy-access"`) with this request shape; the host renders
 * this card and answers `secret.proxyApprovalAnswer { requestId, decision }`
 * with `"once" | "add" | "deny"`. Timeout is owned by the daemon
 * (`secrets.proxyApprovalTimeoutMs`, default 120 s); this component mirrors
 * the countdown and calls `onTimeout` so a fixture/UI can settle locally too.
 */

export const SECRET_PROXY_APPROVAL_TIMEOUT_MS = 120_000;

export type SecretProxyApprovalDecision = "once" | "add" | "deny";

export interface SecretProxyApprovalRule {
	host: string;
	pathPrefix?: string;
	methods: string[];
}

export interface SecretProxyApprovalRequest {
	requestId: string;
	grantId?: string;
	sessionId?: string;
	botId?: string;
	botName?: string;
	entryName: string;
	entryPurpose?: string;
	method: string;
	host: string;
	/** Path only — any query/fragment is stripped by the payload parser. */
	path: string;
	proposedRule: SecretProxyApprovalRule;
	existingRules?: SecretProxyApprovalRule[];
	timeoutMs?: number;
	/** Absolute expiry (ms). Wins over timeoutMs when present. */
	expiresAt?: number;
}

const PROXY_APPROVAL_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

function stringField(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** Safe path display: pathname only, never a query string or fragment. */
export function secretProxyApprovalPath(raw: unknown): string {
	let value = typeof raw === "string" ? raw.trim() : "";
	const cut = value.search(/[?#]/);
	if (cut >= 0) value = value.slice(0, cut);
	if (!value.startsWith("/")) value = `/${value}`;
	if (value.length > 2048) value = value.slice(0, 2048);
	return value;
}

function normalizeApprovalRule(raw: unknown): SecretProxyApprovalRule | null {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
	const obj = raw as Record<string, unknown>;
	const host = stringField(obj.host)?.toLowerCase();
	if (!host) return null;
	const methodsRaw = Array.isArray(obj.methods) ? obj.methods : [];
	const methods = PROXY_APPROVAL_METHODS.filter(method =>
		methodsRaw.some(item => typeof item === "string" && item.trim().toUpperCase() === method),
	);
	if (methods.length === 0) return null;
	let pathPrefix = "/";
	if (typeof obj.pathPrefix === "string" && obj.pathPrefix.trim() !== "") {
		pathPrefix = secretProxyApprovalPath(obj.pathPrefix);
	}
	return { host, pathPrefix, methods };
}

/** Narrow an untrusted pending-approval payload before it reaches the card. */
export function secretProxyApprovalFromPayload(raw: unknown): SecretProxyApprovalRequest | null {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
	const obj = raw as Record<string, unknown>;
	const requestId = stringField(obj.requestId);
	const entryName = stringField(obj.entryName);
	const host = stringField(obj.host)?.toLowerCase();
	const methodRaw = stringField(obj.method)?.toUpperCase();
	const method = methodRaw && PROXY_APPROVAL_METHODS.includes(methodRaw) ? methodRaw : undefined;
	if (!requestId || !entryName || !host || !method) return null;
	const proposed = normalizeApprovalRule(
		obj.proposedRule ?? { host, pathPrefix: secretProxyApprovalPath(obj.path), methods: [method] },
	);
	if (!proposed) return null;
	const existingRaw = Array.isArray(obj.existingRules) ? obj.existingRules : [];
	const existingRules = existingRaw
		.map(normalizeApprovalRule)
		.filter((rule): rule is SecretProxyApprovalRule => rule !== null)
		.slice(0, 20);
	const timeoutMs =
		typeof obj.timeoutMs === "number" && Number.isFinite(obj.timeoutMs) && obj.timeoutMs > 0
			? obj.timeoutMs
			: undefined;
	const createdAt =
		typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) && obj.createdAt > 0
			? obj.createdAt
			: undefined;
	const expiresAt =
		typeof obj.expiresAt === "number" && Number.isFinite(obj.expiresAt)
			? obj.expiresAt
			: createdAt !== undefined && timeoutMs !== undefined
				? createdAt + timeoutMs
				: undefined;
	const entryPurpose = stringField(obj.entryPurpose) ?? stringField(obj.purpose);
	const optional = {
		...(stringField(obj.grantId) ? { grantId: stringField(obj.grantId) } : {}),
		...(stringField(obj.sessionId) ? { sessionId: stringField(obj.sessionId) } : {}),
		...(stringField(obj.botId) ? { botId: stringField(obj.botId) } : {}),
		...(stringField(obj.botName) ? { botName: stringField(obj.botName) } : {}),
		...(entryPurpose ? { entryPurpose } : {}),
		...(existingRules.length > 0 ? { existingRules } : {}),
		...(timeoutMs !== undefined ? { timeoutMs } : {}),
		...(expiresAt !== undefined ? { expiresAt } : {}),
	};
	return {
		requestId,
		entryName,
		method,
		host,
		path: secretProxyApprovalPath(obj.path),
		proposedRule: proposed,
		...optional,
	};
}

function approvalRuleLine(rule: SecretProxyApprovalRule): string {
	const path = rule.pathPrefix && rule.pathPrefix !== "/" ? rule.pathPrefix : "/";
	return `${rule.host}  ${path}  ${rule.methods.join(",")}`;
}

function formatCountdown(ms: number): string {
	const total = Math.max(0, Math.ceil(ms / 1000));
	return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

// Mirrors SecretCard/ApprovalCard: fills the dock column but never wider than 460px.
const CARD_STYLE: CSSProperties = { width: "100%", maxWidth: 460, marginLeft: 0 };

export function ProxyApprovalCard({
	request,
	busy = false,
	onAnswer,
	onTimeout,
	now,
}: {
	request: SecretProxyApprovalRequest;
	busy?: boolean;
	onAnswer?(decision: SecretProxyApprovalDecision): void;
	/** Fired once when a live countdown reaches zero (past-due mounts do not fire). */
	onTimeout?(): void;
	/** Test/probe clock seam; defaults to Date.now. */
	now?: () => number;
}): ReactNode {
	const clock = now ?? Date.now;
	const [expiresAt] = useState(
		() => request.expiresAt ?? clock() + (request.timeoutMs ?? SECRET_PROXY_APPROVAL_TIMEOUT_MS),
	);
	const [nowMs, setNowMs] = useState(() => clock());
	const [timedOut, setTimedOut] = useState(() => expiresAt <= clock());
	const [picked, setPicked] = useState<SecretProxyApprovalDecision | null>(null);
	const firedTimeout = useRef(false);
	useEffect(() => {
		setPicked(null);
	}, [request.requestId]);
	useEffect(() => {
		if (timedOut) return;
		const tick = (): void => {
			const current = clock();
			setNowMs(current);
			if (current >= expiresAt && !firedTimeout.current) {
				firedTimeout.current = true;
				setTimedOut(true);
				onTimeout?.();
			}
		};
		const timer = setInterval(tick, 250);
		return () => clearInterval(timer);
	}, [clock, expiresAt, onTimeout, timedOut]);
	const remaining = Math.max(0, expiresAt - nowMs);
	const expired = timedOut || remaining <= 0;
	const countdown = formatCountdown(remaining);
	const title = request.botName
		? t("tools.proxyApprovalTitleBot", {
				bot: request.botName,
				entry: request.entryName,
				host: request.host,
			})
		: t("tools.proxyApprovalTitleUser", { entry: request.entryName, host: request.host });
	const purpose = request.entryPurpose?.trim();
	const rule = request.proposedRule;
	const rulePath = rule.pathPrefix && rule.pathPrefix !== "/" ? rule.pathPrefix : "/";
	const requestUrl = `https://${request.host}${request.path}`;
	const existing = request.existingRules ?? [];
	const disabled = busy || picked !== null || expired;
	const choose = (decision: SecretProxyApprovalDecision): void => {
		if (disabled) return;
		setPicked(decision);
		onAnswer?.(decision);
	};
	return (
		<div className="gui-approval-wrap">
			<div
				className="gui-ask-card gui-liquid-glass gui-ask-card--entered gui-secret-card gui-proxy-card"
				style={CARD_STYLE}
				role="alert"
				aria-label={title}
				data-proxy-approval-card={request.requestId}
				data-proxy-approval-expired={expired ? "true" : undefined}
			>
				<FoldHead
					collapsed={false}
					leading={
						<span className="gui-secret-tile" aria-hidden="true">
							<Icon name="shield-keyhole" className="h-4 w-4" />
						</span>
					}
					trailing={
						<span
							className={`gui-proxy-countdown${expired ? " gui-proxy-countdown--expired" : ""}`}
							data-proxy-countdown={expired ? "expired" : countdown}
							aria-live="polite"
						>
							{expired
								? t("tools.proxyApprovalTimesUp")
								: t("tools.proxyApprovalCountdown", { time: countdown })}
						</span>
					}
				>
					<span className="gui-secret-head">
						<span className="gui-secret-title">{title}</span>
					</span>
				</FoldHead>
				<div className="gui-secret-body">
					<div className="gui-proxy-credential">
						<span className="gui-proxy-credential-label">{t("tools.proxyApprovalCredential")}</span>
						<span className="gui-secret-name gui-proxy-entry" title={request.entryName}>
							{request.entryName}
						</span>
						<span className="gui-proxy-purpose">{purpose || t("tools.proxyApprovalNoPurpose")}</span>
					</div>
					<div className="gui-proxy-request" data-proxy-request="">
						<span className="gui-proxy-method">{request.method}</span>
						<code className="gui-proxy-url">{requestUrl}</code>
					</div>
					<div className="gui-proxy-rule-block" data-proxy-proposed-rule="">
						<span className="gui-proxy-rule-label">{t("tools.proxyApprovalProposedRule")}</span>
						<div className="gui-proxy-rule" title={approvalRuleLine(rule)}>
							<code data-proxy-proposed-host="">{rule.host}</code>
							<code data-proxy-proposed-path="">{rulePath}</code>
							<span data-proxy-proposed-methods="">{rule.methods.join(", ")}</span>
						</div>
					</div>
					{existing.length > 0 && (
						<p className="gui-proxy-existing" data-proxy-existing-rules="">
							{t("tools.proxyApprovalExistingRules", {
								rules:
									existing.slice(0, 3).map(approvalRuleLine).join(" · ") +
									(existing.length > 3 ? ` +${existing.length - 3}` : ""),
							})}
						</p>
					)}
					<p className="gui-proxy-explain">{t("tools.proxyApprovalExplanation")}</p>
					<p className="gui-secret-alts-hint gui-proxy-choice-note">{t("tools.proxyApprovalChoiceNote")}</p>
					{expired ? (
						<div className="gui-proxy-timeout" role="status" data-proxy-timeout="">
							<Icon name="lock" className="h-3 w-3 flex-none" />
							<span>{t("tools.proxyApprovalTimeout")}</span>
						</div>
					) : (
						<div className="gui-proxy-actions">
							<button
								type="button"
								className="gui-btn gui-btn-primary"
								data-proxy-approval-action="once"
								disabled={disabled}
								onClick={() => choose("once")}
							>
								{t("tools.proxyApprovalOnce")}
							</button>
							<button
								type="button"
								className="gui-btn"
								data-proxy-approval-action="add"
								disabled={disabled}
								onClick={() => choose("add")}
							>
								{t("tools.proxyApprovalAdd")}
							</button>
							<button
								type="button"
								className="gui-btn gui-btn-quiet"
								data-proxy-approval-action="deny"
								disabled={disabled}
								onClick={() => choose("deny")}
							>
								{t("tools.proxyApprovalDeny")}
							</button>
						</div>
					)}
					<div className="gui-secret-foot gui-proxy-foot">
						<p className="gui-secret-private-note">
							<Icon name="lock" className="h-3 w-3 flex-none" />
							<span>{t("tools.proxyApprovalDenyNote")}</span>
						</p>
					</div>
				</div>
			</div>
		</div>
	);
}
