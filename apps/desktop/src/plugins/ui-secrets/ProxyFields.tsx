import { Segmented, type SegmentedOption, type TranslationKey, t } from "@musepi/client-core";
import { Checkbox, Icon } from "@musepi/client-ui-primitives";
import { Plus, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import {
	emptyProxyRuleDraft,
	PROXY_MAX_RULES,
	PROXY_METHODS,
	type ProxyDraftErrors,
	type ProxyFieldDraft,
	type ProxyRuleDraft,
	type ProxyRuleErrorCode,
	proxyHostError,
	proxyPathError,
	type SecretProxyMethod,
	type SecretProxyScheme,
} from "./proxy";

const RULE_ERROR_KEYS: Record<ProxyRuleErrorCode, TranslationKey> = {
	hostRequired: "settings.secretsProxyHostRequired",
	hostInvalid: "settings.secretsProxyHostInvalid",
	pathInvalid: "settings.secretsProxyPathInvalid",
	methodsRequired: "settings.secretsProxyMethodsRequired",
	duplicate: "settings.secretsProxyDuplicateRule",
};

function schemeOptions(): readonly SegmentedOption<SecretProxyScheme>[] {
	return [
		{ value: "bearer", label: t("settings.secretsHttpSchemeBearer") },
		{ value: "header", label: t("settings.secretsHttpSchemeHeader") },
		{ value: "basic", label: t("settings.secretsHttpSchemeBasic") },
	];
}

/** One human sentence for the first validation error (submitted summary). */
export function proxyFieldErrorSummary(errors: ProxyDraftErrors): string | null {
	if (errors.header === "headerRequired") return t("settings.secretsProxyHeaderRequired");
	if (errors.header === "headerInvalid") return t("settings.secretsProxyHeaderInvalid");
	if (errors.username === "usernameRequired") return t("settings.secretsProxyUsernameRequired");
	if (errors.username === "usernameInvalid") return t("settings.secretsProxyUsernameInvalid");
	if (errors.general === "rulesRequired") return t("settings.secretsProxyNoRules");
	if (errors.general === "rulesTooMany") return t("settings.secretsProxyMaxRules");
	for (const row of errors.rules) {
		if (row.host) return t(RULE_ERROR_KEYS[row.host]);
		if (row.path) return t(RULE_ERROR_KEYS[row.path]);
		if (row.methods) return t(RULE_ERROR_KEYS[row.methods]);
	}
	return null;
}

function toggleMethod(methods: SecretProxyMethod[], method: SecretProxyMethod, checked: boolean): SecretProxyMethod[] {
	const next = checked ? [...new Set([...methods, method])] : methods.filter(item => item !== method);
	return PROXY_METHODS.filter(item => next.includes(item));
}

/**
 * Vault proxy-delivery editor: authentication scheme + the per-entry host /
 * path-prefix / method allowlist (max 20 rules). Shared by the add/replace
 * form and the edit/authorize panel, so both share validation and errors.
 */
export function SecretProxyFields({
	idPrefix,
	draft,
	busy,
	showErrors,
	onChange,
}: {
	/** Data-attribute prefix: `add`, `replace`, or `edit`. */
	idPrefix: "add" | "replace" | "edit";
	draft: ProxyFieldDraft;
	busy: boolean;
	/** Show per-row validation errors (after a submit attempt). */
	showErrors: boolean;
	onChange(next: ProxyFieldDraft): void;
}): ReactNode {
	const updateRule = (index: number, patch: Partial<ProxyRuleDraft>): void => {
		onChange({ ...draft, rules: draft.rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)) });
	};
	const addRule = (): void => {
		if (draft.rules.length >= PROXY_MAX_RULES) return;
		onChange({ ...draft, rules: [...draft.rules, emptyProxyRuleDraft()] });
	};
	const removeRule = (index: number): void => {
		onChange({ ...draft, rules: draft.rules.filter((_, i) => i !== index) });
	};
	const ruleErrors = showErrors
		? draft.rules.map(rule => ({
				host: proxyHostError(rule.host),
				path: proxyPathError(rule.pathPrefix),
				methods: rule.methods.length === 0 ? ("methodsRequired" as const) : undefined,
			}))
		: draft.rules.map(() => ({ host: undefined, path: undefined, methods: undefined }));
	return (
		<div className="gui-secret-proxy-editor" data-secret-proxy-editor={idPrefix}>
			<div className="gui-settings-field gui-secret-field--segmented">
				<span className="gui-settings-field-label">{t("settings.secretsProxyAuth")}</span>
				<span className="gui-settings-field-control">
					<Segmented<SecretProxyScheme>
						className="gui-seg--wide"
						ariaLabel={t("settings.secretsProxyAuth")}
						value={draft.scheme}
						options={schemeOptions()}
						disabled={busy}
						onChange={value => onChange({ ...draft, scheme: value })}
					/>
				</span>
			</div>
			{draft.scheme === "header" && (
				<label className="gui-settings-field">
					<span className="gui-settings-field-label">{t("settings.secretsHttpHeader")}</span>
					<span className="gui-settings-field-control">
						<input
							className="gui-secret-input gui-secret-input--mono"
							data-secret-field={`${idPrefix}-proxy-header`}
							value={draft.header}
							placeholder={t("settings.secretsHttpHeaderPlaceholder")}
							spellCheck={false}
							autoComplete="off"
							disabled={busy}
							aria-invalid={showErrors && draft.header.trim() === "" ? true : undefined}
							onChange={event => onChange({ ...draft, header: event.target.value })}
						/>
					</span>
					{showErrors && draft.header.trim() === "" && (
						<span className="gui-field-error" role="alert" data-secret-proxy-error="header">
							{t("settings.secretsProxyHeaderRequired")}
						</span>
					)}
					{showErrors &&
						draft.header.trim() !== "" &&
						!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(draft.header.trim()) && (
							<span className="gui-field-error" role="alert" data-secret-proxy-error="header">
								{t("settings.secretsProxyHeaderInvalid")}
							</span>
						)}
				</label>
			)}
			{draft.scheme === "basic" && (
				<label className="gui-settings-field">
					<span className="gui-settings-field-label">{t("settings.secretsHttpUsername")}</span>
					<span className="gui-settings-field-control">
						<input
							className="gui-secret-input"
							data-secret-field={`${idPrefix}-proxy-username`}
							value={draft.username}
							spellCheck={false}
							autoComplete="off"
							disabled={busy}
							aria-invalid={showErrors && draft.username.trim() === "" ? true : undefined}
							onChange={event => onChange({ ...draft, username: event.target.value })}
						/>
					</span>
					{showErrors && draft.username.trim() === "" && (
						<span className="gui-field-error" role="alert" data-secret-proxy-error="username">
							{t("settings.secretsProxyUsernameRequired")}
						</span>
					)}
				</label>
			)}

			<div className="gui-secret-proxy-rules" data-secret-proxy-rules="">
				<div className="gui-secret-proxy-rules-head">
					<span className="gui-settings-field-label">{t("settings.secretsProxyRules")}</span>
					<span className="gui-secret-proxy-rules-meta">
						<span className="gui-settings-field-hint">
							{t("settings.secretsProxyRulesCount", { count: draft.rules.length, max: PROXY_MAX_RULES })}
						</span>
						<button
							type="button"
							className="gui-btn gui-btn--sm"
							data-secret-proxy-add-rule=""
							disabled={busy || draft.rules.length >= PROXY_MAX_RULES}
							onClick={addRule}
						>
							<Plus size={12} aria-hidden="true" /> {t("settings.secretsProxyAddRule")}
						</button>
					</span>
				</div>
				{showErrors && draft.rules.length === 0 && (
					<p className="gui-field-error" role="alert" data-secret-proxy-error="rules">
						{t("settings.secretsProxyNoRules")}
					</p>
				)}
				<ul className="gui-secret-proxy-rule-list">
					{draft.rules.map((rule, index) => {
						const errors = ruleErrors[index] ?? {};
						return (
							<li className="gui-secret-proxy-rule" key={index} data-secret-proxy-rule={index}>
								<div className="gui-secret-proxy-rule-row">
									<label className="gui-secret-proxy-rule-field gui-secret-proxy-rule-field--host">
										<span className="gui-settings-field-hint">{t("settings.secretsProxyHost")}</span>
										<input
											className="gui-secret-input gui-secret-input--mono"
											data-secret-field={`${idPrefix}-proxy-rule-${index}-host`}
											value={rule.host}
											placeholder={t("settings.secretsProxyHostPlaceholder")}
											spellCheck={false}
											autoComplete="off"
											disabled={busy}
											aria-invalid={errors.host ? true : undefined}
											onChange={event => updateRule(index, { host: event.target.value })}
										/>
									</label>
									<label className="gui-secret-proxy-rule-field gui-secret-proxy-rule-field--path">
										<span className="gui-settings-field-hint">{t("settings.secretsProxyPath")}</span>
										<input
											className="gui-secret-input gui-secret-input--mono"
											data-secret-field={`${idPrefix}-proxy-rule-${index}-path`}
											value={rule.pathPrefix}
											placeholder={t("settings.secretsProxyPathPlaceholder")}
											spellCheck={false}
											autoComplete="off"
											disabled={busy}
											aria-invalid={errors.path ? true : undefined}
											onChange={event => updateRule(index, { pathPrefix: event.target.value })}
										/>
									</label>
									<button
										type="button"
										className="gui-btn gui-btn-ghost gui-btn-icon gui-secret-proxy-rule-remove"
										data-secret-proxy-remove-rule={index}
										aria-label={`${t("settings.secretsProxyRemoveRule")} ${index + 1}`}
										title={t("settings.secretsProxyRemoveRule")}
										disabled={busy}
										onClick={() => removeRule(index)}
									>
										<Trash2 size={13} aria-hidden="true" />
									</button>
								</div>
								<div
									className="gui-secret-proxy-methods"
									role="group"
									aria-label={t("settings.secretsProxyMethods")}
								>
									{PROXY_METHODS.map(method => (
										<Checkbox
											key={method}
											checked={rule.methods.includes(method)}
											onChange={next =>
												updateRule(index, { methods: toggleMethod(rule.methods, method, next) })
											}
											disabled={busy}
											label={<span className="gui-secret-proxy-method-label">{method}</span>}
											dataAttrs={{
												"data-secret-proxy-method": method,
												"data-secret-proxy-method-rule": String(index),
											}}
										/>
									))}
								</div>
								{(errors.host || errors.path || errors.methods) && (
									<div
										className="gui-secret-proxy-rule-errors"
										role="alert"
										data-secret-proxy-rule-error={index}
									>
										{[errors.host, errors.path, errors.methods].filter(Boolean).map((code, i) => (
											<span key={`${code}-${i}`}>{t(RULE_ERROR_KEYS[code as ProxyRuleErrorCode])}</span>
										))}
									</div>
								)}
							</li>
						);
					})}
				</ul>
				{draft.rules.length === 0 && !showErrors && (
					<p className="gui-note" data-secret-proxy-empty="">
						{t("settings.secretsProxyNoRules")}
					</p>
				)}
			</div>

			<div className="gui-secret-proxy-note" data-secret-proxy-note="">
				<p className="gui-secret-proxy-note-lead">
					<Icon name="lock" className="gui-secret-proxy-note-icon h-3.5 w-3.5" />
					<span>{t("settings.secretsProxyNoteLead")}</span>
				</p>
				<p className="gui-secret-proxy-note-limits">{t("settings.secretsProxyNoteLimits")}</p>
			</div>
		</div>
	);
}
