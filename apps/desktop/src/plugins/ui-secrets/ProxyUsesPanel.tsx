import { type TranslationKey, t } from "@musepi/client-core";
import { Button } from "@musepi/client-ui-primitives";
import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import type { SecretProxyUse } from "./proxy";

const OUTCOME_KEYS: Record<string, TranslationKey> = {
	injected: "settings.secretsProxyOutcomeInjected",
	allowed_once: "settings.secretsProxyOutcomeAllowedOnce",
	rule_added: "settings.secretsProxyOutcomeRuleAdded",
	denied: "settings.secretsProxyOutcomeDenied",
	timeout: "settings.secretsProxyOutcomeTimeout",
	no_rule_forward_fake: "settings.secretsProxyOutcomeNoRule",
	ambiguous: "settings.secretsProxyOutcomeAmbiguous",
	unavailable: "settings.secretsProxyOutcomeUnavailable",
	upstream_error: "settings.secretsProxyOutcomeUpstream",
	response_blocked: "settings.secretsProxyOutcomeBlocked",
	unsupported_response_encoding: "settings.secretsProxyOutcomeEncoding",
	audit_failed: "settings.secretsProxyOutcomeAuditFailed",
	redirected: "settings.secretsProxyOutcomeRedirected",
	other: "settings.secretsProxyOutcomeOther",
};

function outcomeTone(outcome: string): "ok" | "warn" | "bad" | "quiet" {
	if (outcome === "injected" || outcome === "allowed_once" || outcome === "rule_added") return "ok";
	if (outcome === "no_rule_forward_fake" || outcome === "redirected" || outcome === "attempt") return "quiet";
	if (outcome === "denied" || outcome === "timeout" || outcome === "ambiguous") return "warn";
	if (
		outcome === "unavailable" ||
		outcome === "upstream_error" ||
		outcome === "response_blocked" ||
		outcome === "audit_failed"
	)
		return "bad";
	return "quiet";
}

function outcomeText(outcome: string): string {
	const key = OUTCOME_KEYS[outcome];
	return key ? t(key) : outcome;
}

function formatUseTime(ts: number): string {
	try {
		return new Intl.DateTimeFormat(undefined, {
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hour12: false,
		}).format(new Date(ts));
	} catch {
		return new Date(ts).toISOString().slice(5, 19).replace("T", " ");
	}
}

function sourceSummary(use: SecretProxyUse): string {
	const bot = use.botName?.trim() || use.botId?.trim();
	let actor: string;
	if (bot) actor = t("settings.secretsProxyUsesBot", { bot });
	else if (use.actorKind === "user") actor = t("settings.secretsProxyUsesUser");
	else if (use.actorKind === "subagent") actor = t("settings.secretsProxyUsesSubagent");
	else if (use.actorKind === "bot") actor = t("settings.secretsProxyUsesBotUnknown");
	else actor = t("settings.secretsProxyUsesUnknown");
	const session = use.sessionId?.trim();
	return session ? `${actor} · ${t("settings.secretsProxyUsesSession", { id: session.slice(0, 8) })}` : actor;
}

/**
 * Read-only proxy usage log (W537 / W535 §3.8). The page feeds it from
 * `secret.proxyUses`; the fixture probe mounts it directly. Rows only know the
 * already-narrowed SecretProxyUse columns: no value, query, header or body
 * field exists to render, and extra payload keys never reach this component.
 */
export function SecretProxyUsesPanel({
	uses,
	error,
	onRetry,
}: {
	uses: SecretProxyUse[];
	error?: string | null;
	onRetry?: () => void;
}): ReactNode {
	return (
		<section
			className="gui-secret-proxy-uses"
			data-secret-proxy-uses=""
			aria-label={t("settings.secretsProxyUsesTitle")}
		>
			<div className="gui-secret-proxy-uses-head">
				<div className="gui-secret-proxy-uses-heading">
					<span className="gui-secret-proxy-uses-title">{t("settings.secretsProxyUsesTitle")}</span>
					<span className="gui-settings-field-hint">{t("settings.secretsProxyUsesHint")}</span>
				</div>
				{error && onRetry && (
					<Button
						variant="ghost"
						size="sm"
						leadingIcon={<RefreshCw size={12} aria-hidden="true" />}
						onClick={onRetry}
					>
						{t("settings.secretsRetry")}
					</Button>
				)}
			</div>
			{error ? (
				<div className="gui-secret-form-error" role="alert">
					{t("settings.secretsProxyUsesFailed", { error })}
				</div>
			) : uses.length === 0 ? (
				<p className="gui-note gui-secret-proxy-uses-empty">{t("settings.secretsProxyUsesEmpty")}</p>
			) : (
				<ul className="gui-secret-proxy-use-list">
					{uses.map((use, index) => (
						<li
							key={`${use.ts}-${use.entryName}-${use.host}-${use.method}-${index}`}
							className="gui-secret-proxy-use"
							data-proxy-use-entry={use.entryName}
							data-proxy-use-host={use.host}
							data-proxy-use-method={use.method}
							data-proxy-use-outcome={use.outcome}
						>
							<div className="gui-secret-proxy-use-main">
								<span className="gui-secret-proxy-use-method">{use.method}</span>
								<span className="gui-secret-proxy-use-host" title={use.host}>
									{use.host}
								</span>
								<span className="gui-secret-proxy-use-entry" title={use.entryName}>
									{use.entryName}
								</span>
							</div>
							<div className="gui-secret-proxy-use-sub">
								<time dateTime={new Date(use.ts).toISOString()} title={new Date(use.ts).toISOString()}>
									{formatUseTime(use.ts)}
								</time>
								<span aria-hidden="true">·</span>
								<span className="gui-secret-proxy-use-source" title={use.sessionId ?? undefined}>
									{sourceSummary(use)}
								</span>
							</div>
							<span
								className={`gui-secret-proxy-outcome gui-secret-proxy-outcome--${outcomeTone(use.outcome)}`}
								data-proxy-outcome-tone={outcomeTone(use.outcome)}
							>
								{outcomeText(use.outcome)}
							</span>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
