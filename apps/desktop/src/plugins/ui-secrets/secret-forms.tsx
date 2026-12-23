/**
 * Vault add/edit forms. Values stay in masked inputs owned by the form state
 * and are dropped when the form closes; the page owns submit and RPC.
 */

import { Segmented, type SegmentedOption, t } from "@musepi/client-core";
import { Checkbox, GuiSelect } from "@musepi/client-ui-primitives";
import { Plus, RefreshCw, X } from "lucide-react";
import type { ReactNode } from "react";
import { SecretProxyFields } from "./ProxyFields";
import {
	type BotOption,
	type CardFormState,
	CONTACT_FIELD_UI,
	type ContactFormState,
	cardBrandLabel,
	cardBrandPreview,
	deliveryHint,
	deliveryOptions,
	type EditFormState,
	entryKind,
	httpSchemeOptions,
	type LoginExtraRow,
	type LoginFormState,
	MAX_LOGIN_ALSO_ON,
	MAX_LOGIN_EXTRA_FIELDS,
	type SecretFormState,
} from "./secret-model";

export function WarningLine({ message, onRetry }: { message: string; onRetry?: () => void }): ReactNode {
	return (
		<div className="gui-secret-warning">
			<span className="gui-secret-warning-text">{message}</span>
			{onRetry && (
				<button type="button" className="gui-btn gui-btn-ghost gui-btn-icon" onClick={onRetry}>
					<RefreshCw size={12} aria-hidden="true" /> {t("settings.secretsRetry")}
				</button>
			)}
		</div>
	);
}

/** Add and replace share one masked field set; replace keeps the stored name
 *  and purpose so the upsert only touches the value. */
export function SecretForm({
	form,
	busy,
	locked,
	error,
	proxyShowErrors,
	onChange,
	onCancel,
	onSubmit,
}: {
	form: SecretFormState;
	busy: boolean;
	locked: boolean;
	error: string | null;
	proxyShowErrors: boolean;
	onChange(patch: Partial<SecretFormState>): void;
	onCancel(): void;
	onSubmit(): void;
}): ReactNode {
	return (
		<form
			className="gui-agent-card gui-secret-form"
			data-secret-form={form.mode}
			aria-busy={busy}
			onSubmit={event => {
				event.preventDefault();
				onSubmit();
			}}
			onKeyDown={event => {
				if (event.key !== "Escape" || busy) return;
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}}
		>
			<div className="gui-secret-form-head">
				<span className="gui-secret-form-title">
					{form.mode === "add" ? t("settings.secretsAddTitle") : t("settings.secretsReplaceTitle")}
				</span>
				{form.mode === "replace" && <span className="gui-secret-name">{form.name}</span>}
			</div>
			{form.mode === "add" && (
				<label className="gui-settings-field">
					<span className="gui-settings-field-label">{t("settings.secretsName")}</span>
					<span className="gui-settings-field-hint">{t("settings.secretsNameHint")}</span>
					<span className="gui-settings-field-control">
						<input
							className="gui-secret-input gui-secret-input--mono"
							data-secret-field="name"
							value={form.name}
							placeholder={t("settings.secretsNamePlaceholder")}
							spellCheck={false}
							autoComplete="off"
							autoFocus
							disabled={busy}
							onChange={event => onChange({ name: event.target.value.toUpperCase() })}
						/>
					</span>
				</label>
			)}
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsValue")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsValueHint")}</span>
				<span className="gui-settings-field-control">
					<input
						// Masked control; no reveal affordance on this page.
						type="password"
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field="value"
						value={form.value}
						placeholder={t("settings.secretsValuePlaceholder")}
						spellCheck={false}
						autoComplete="new-password"
						autoFocus={form.mode === "replace"}
						disabled={busy}
						onChange={event => onChange({ value: event.target.value })}
					/>
				</span>
			</label>
			{form.mode === "add" && (
				<label className="gui-settings-field">
					<span className="gui-settings-field-label">{t("settings.secretsPurpose")}</span>
					<span className="gui-settings-field-control">
						<input
							className="gui-secret-input"
							data-secret-field="purpose"
							value={form.purpose}
							placeholder={t("settings.secretsPurposePlaceholder")}
							disabled={busy}
							onChange={event => onChange({ purpose: event.target.value })}
						/>
					</span>
				</label>
			)}
			{/* Scope is fixed on this page: `secret.set` accepts "workspace" only from
			 *  a secret-request card, which is the surface that knows which session
			 *  asked. It is stated as one sentence rather than a dead control, so
			 *  the form does not offer a choice it cannot honour. */}
			<div className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsScope")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsScopeAllHint")}</span>
			</div>
			<div className="gui-settings-field gui-secret-field--segmented">
				<span className="gui-settings-field-label">{t("settings.secretsDelivery")}</span>
				<span className="gui-settings-field-hint">{deliveryHint(form.delivery)}</span>
				<span className="gui-settings-field-control">
					<Segmented
						className="gui-seg--wide"
						ariaLabel={t("settings.secretsDelivery")}
						value={form.delivery}
						options={deliveryOptions()}
						disabled={busy || locked}
						onChange={value => onChange({ delivery: value })}
					/>
				</span>
			</div>
			{form.delivery === "http" && (
				<>
					<div className="gui-settings-field gui-secret-field--segmented gui-secret-field--scheme">
						<span className="gui-settings-field-label">{t("settings.secretsHttpScheme")}</span>
						<span className="gui-settings-field-control">
							<Segmented
								className="gui-seg--wide"
								ariaLabel={t("settings.secretsHttpScheme")}
								value={form.httpScheme}
								options={httpSchemeOptions()}
								disabled={busy || locked}
								onChange={value => onChange({ httpScheme: value })}
							/>
						</span>
					</div>
					{form.httpScheme === "header" && (
						<label className="gui-settings-field">
							<span className="gui-settings-field-label">{t("settings.secretsHttpHeader")}</span>
							<span className="gui-settings-field-control">
								<input
									className="gui-secret-input gui-secret-input--mono"
									data-secret-field="http-header"
									value={form.httpHeader}
									placeholder={t("settings.secretsHttpHeaderPlaceholder")}
									spellCheck={false}
									autoComplete="off"
									disabled={busy || locked}
									onChange={event => onChange({ httpHeader: event.target.value })}
								/>
							</span>
						</label>
					)}
					{form.httpScheme === "basic" && (
						<label className="gui-settings-field">
							<span className="gui-settings-field-label">{t("settings.secretsHttpUsername")}</span>
							<span className="gui-settings-field-control">
								<input
									className="gui-secret-input"
									data-secret-field="http-username"
									value={form.httpUsername}
									spellCheck={false}
									autoComplete="off"
									disabled={busy || locked}
									onChange={event => onChange({ httpUsername: event.target.value })}
								/>
							</span>
						</label>
					)}
					<label className="gui-settings-field gui-secret-field--segmented">
						<span className="gui-settings-field-label">{t("settings.secretsHttpOrigins")}</span>
						<span className="gui-settings-field-hint">{t("settings.secretsHttpOriginsHint")}</span>
						<span className="gui-settings-field-control">
							<input
								className="gui-secret-input gui-secret-input--mono"
								data-secret-field="http-origins"
								value={form.httpOrigins}
								placeholder={t("settings.secretsHttpOriginsPlaceholder")}
								spellCheck={false}
								autoComplete="off"
								disabled={busy || locked}
								onChange={event => onChange({ httpOrigins: event.target.value })}
							/>
						</span>
					</label>
				</>
			)}
			{form.delivery === "proxy" && (
				<SecretProxyFields
					idPrefix={form.mode === "add" ? "add" : "replace"}
					draft={form.proxy}
					busy={busy || locked}
					showErrors={proxyShowErrors}
					onChange={proxy => onChange({ proxy })}
				/>
			)}
			<div className="gui-secret-form-foot">
				<div className="gui-secret-form-actions">
					<button type="button" className="gui-btn" onClick={onCancel} disabled={busy}>
						{t("settings.cancel")}
					</button>
					<button type="submit" className="gui-btn gui-btn-primary" disabled={busy || locked}>
						{busy ? t("settings.secretsSaving") : t("general.save")}
					</button>
				</div>
			</div>
			{error && (
				<div className="gui-secret-form-error" role="alert">
					{error}
				</div>
			)}
		</form>
	);
}

/** Extra login-form fields: label + value (masked unless unchecked) + hidden. */
function LoginExtrasEditor({
	idPrefix,
	rows,
	busy,
	onChange,
}: {
	/** `login` in the add form, `edit` in the edit panel: drives data attributes. */
	idPrefix: "login" | "edit";
	rows: LoginExtraRow[];
	busy: boolean;
	onChange(next: LoginExtraRow[]): void;
}): ReactNode {
	const update = (index: number, patch: Partial<LoginExtraRow>): void => {
		onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
	};
	return (
		<div className="gui-secret-extra-block" data-secret-extra-block={idPrefix}>
			<div className="gui-secret-extra-head">
				<span className="gui-settings-field-label">{t("settings.secretsLoginExtraFields")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsLoginExtraFieldsHint")}</span>
			</div>
			{rows.map((row, index) => (
				<div className="gui-secret-extra-row" key={index} data-secret-extra-row={`${idPrefix}:${index}`}>
					<input
						className="gui-secret-input"
						data-secret-field={`${idPrefix}-extra-label`}
						aria-label={t("settings.secretsLoginExtraLabel")}
						placeholder={t("settings.secretsLoginExtraLabelPlaceholder")}
						value={row.label}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => update(index, { label: event.target.value })}
					/>
					<input
						className="gui-secret-input gui-secret-input--mono"
						type={row.hidden ? "password" : "text"}
						data-secret-field={`${idPrefix}-extra-value`}
						aria-label={t("settings.secretsLoginExtraValue")}
						placeholder={
							idPrefix === "edit" && row.originalLabel !== undefined
								? t("settings.secretsLoginExtraKeepPlaceholder")
								: t("settings.secretsLoginExtraValuePlaceholder")
						}
						value={row.value}
						spellCheck={false}
						autoComplete={row.hidden ? "new-password" : "off"}
						disabled={busy}
						onChange={event => update(index, { value: event.target.value })}
					/>
					<Checkbox
						checked={row.hidden}
						onChange={next => update(index, { hidden: next })}
						disabled={busy}
						label={t("settings.secretsLoginExtraHidden")}
						dataAttrs={{ "data-secret-field": `${idPrefix}-extra-hidden` }}
					/>
					<button
						type="button"
						className="gui-btn gui-btn-ghost gui-btn-icon"
						data-secret-action={`${idPrefix}-extra-remove`}
						aria-label={`${t("settings.secretsLoginExtraRemove")} ${row.label || index + 1}`}
						disabled={busy}
						onClick={() => onChange(rows.filter((_, i) => i !== index))}
					>
						<X size={13} aria-hidden="true" />
					</button>
				</div>
			))}
			<div className="gui-secret-extra-add">
				<button
					type="button"
					className="gui-btn"
					data-secret-action={`${idPrefix}-extra-add`}
					disabled={busy || rows.length >= MAX_LOGIN_EXTRA_FIELDS}
					onClick={() => onChange([...rows, { label: "", value: "", hidden: true }])}
				>
					<Plus size={13} aria-hidden="true" /> {t("settings.secretsLoginExtraAdd")}
				</button>
			</div>
		</div>
	);
}

/** Extra exact origins a login also fills on (never subdomains). */
function AlsoOnEditor({
	idPrefix,
	origins,
	busy,
	onChange,
}: {
	idPrefix: "login" | "edit";
	origins: string[];
	busy: boolean;
	onChange(next: string[]): void;
}): ReactNode {
	return (
		<div className="gui-secret-extra-block" data-secret-also-on-block={idPrefix}>
			<div className="gui-secret-extra-head">
				<span className="gui-settings-field-label">{t("settings.secretsLoginAlsoOn")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsLoginAlsoOnHint")}</span>
			</div>
			{origins.map((origin, index) => (
				<div className="gui-secret-also-row" key={index} data-secret-also-row={`${idPrefix}:${index}`}>
					<input
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field={`${idPrefix}-also-on`}
						aria-label={t("settings.secretsLoginAlsoOn")}
						placeholder={t("settings.secretsLoginAlsoOnPlaceholder")}
						value={origin}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => onChange(origins.map((item, i) => (i === index ? event.target.value : item)))}
					/>
					<button
						type="button"
						className="gui-btn gui-btn-ghost gui-btn-icon"
						data-secret-action={`${idPrefix}-also-on-remove`}
						aria-label={`${t("settings.secretsLoginAlsoOnRemove")} ${index + 1}`}
						disabled={busy}
						onClick={() => onChange(origins.filter((_, i) => i !== index))}
					>
						<X size={13} aria-hidden="true" />
					</button>
				</div>
			))}
			<div className="gui-secret-extra-add">
				<button
					type="button"
					className="gui-btn"
					data-secret-action={`${idPrefix}-also-on-add`}
					disabled={busy || origins.length >= MAX_LOGIN_ALSO_ON}
					onClick={() => onChange([...origins, ""])}
				>
					<Plus size={13} aria-hidden="true" /> {t("settings.secretsLoginAlsoOnAdd")}
				</button>
			</div>
		</div>
	);
}

/** Add a login directly from Settings → Vault. Mirrors the request card's
 *  login fields (site, username, password, optional TOTP key, exact-host) and
 *  the add-secret form's row syntax; the password and TOTP key are masked and
 *  never rendered as text. */
export function SecretLoginForm({
	form,
	busy,
	locked,
	error,
	onChange,
	onCancel,
	onSubmit,
}: {
	form: LoginFormState;
	busy: boolean;
	locked: boolean;
	error: string | null;
	onChange(patch: Partial<LoginFormState>): void;
	onCancel(): void;
	onSubmit(): void;
}): ReactNode {
	return (
		<form
			className="gui-agent-card gui-secret-form"
			data-secret-form="login"
			aria-busy={busy}
			onSubmit={event => {
				event.preventDefault();
				onSubmit();
			}}
			onKeyDown={event => {
				if (event.key !== "Escape" || busy) return;
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}}
		>
			<div className="gui-secret-form-head">
				<span className="gui-secret-form-title">{t("settings.secretsAddLogin")}</span>
			</div>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsName")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsLoginNameHint")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field="login-name"
						value={form.name}
						placeholder={t("settings.secretsNamePlaceholder")}
						spellCheck={false}
						autoComplete="off"
						autoFocus
						disabled={busy}
						onChange={event => onChange({ name: event.target.value.toUpperCase() })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsLoginSite")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsLoginSiteHint")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input"
						data-secret-field="login-site"
						value={form.site}
						placeholder={t("settings.secretsLoginSitePlaceholder")}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => onChange({ site: event.target.value })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsLoginUsername")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input"
						data-secret-field="login-username"
						value={form.username}
						placeholder={t("settings.secretsLoginUsernamePlaceholder")}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => onChange({ username: event.target.value })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsLoginPassword")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsValueHint")}</span>
				<span className="gui-settings-field-control">
					<input
						// Masked control; no reveal affordance on this page.
						type="password"
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field="login-password"
						value={form.password}
						placeholder={t("settings.secretsLoginPasswordPlaceholder")}
						spellCheck={false}
						autoComplete="new-password"
						disabled={busy}
						onChange={event => onChange({ password: event.target.value })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsLoginTotp")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsLoginTotpHint")}</span>
				<span className="gui-settings-field-control">
					<input
						type="password"
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field="login-totp"
						value={form.totp}
						placeholder={t("settings.secretsLoginTotpPlaceholder")}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => onChange({ totp: event.target.value })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsPurpose")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input"
						data-secret-field="login-purpose"
						value={form.purpose}
						placeholder={t("settings.secretsPurposePlaceholder")}
						disabled={busy}
						onChange={event => onChange({ purpose: event.target.value })}
					/>
				</span>
			</label>
			{/* Settings page has no asking-session workspace, so every entry it
			 *  saves is usable by all sessions (same fact as the add-secret form). */}
			<div className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsScope")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsScopeAllHint")}</span>
			</div>
			<div className="gui-secret-login-exact">
				<Checkbox
					checked={form.exactHost}
					onChange={next => onChange({ exactHost: next })}
					disabled={busy}
					label={t("settings.secretsLoginExactHost")}
					dataAttrs={{ "data-secret-field": "exact-host" }}
				/>
				<span className="gui-settings-field-hint">{t("settings.secretsLoginExactHostHint")}</span>
			</div>
			<LoginExtrasEditor
				idPrefix="login"
				rows={form.extraFields}
				busy={busy}
				onChange={extraFields => onChange({ extraFields })}
			/>
			<AlsoOnEditor idPrefix="login" origins={form.alsoOn} busy={busy} onChange={alsoOn => onChange({ alsoOn })} />
			<div className="gui-secret-form-foot">
				<div className="gui-secret-form-actions">
					<button type="button" className="gui-btn" onClick={onCancel} disabled={busy}>
						{t("settings.cancel")}
					</button>
					<button type="submit" className="gui-btn gui-btn-primary" disabled={busy || locked}>
						{busy ? t("settings.secretsSaving") : t("general.save")}
					</button>
				</div>
			</div>
			{error && (
				<div className="gui-secret-form-error" role="alert">
					{error}
				</div>
			)}
		</form>
	);
}

/** Add or replace a payment card from Settings → Vault. The number and CVC are
 *  masked inputs owned by the form state and cleared after a successful save. */
export function SecretCardForm({
	form,
	contacts,
	busy,
	locked,
	error,
	onChange,
	onCancel,
	onSubmit,
}: {
	form: CardFormState;
	contacts: string[];
	busy: boolean;
	locked: boolean;
	error: string | null;
	onChange(patch: Partial<CardFormState>): void;
	onCancel(): void;
	onSubmit(): void;
}): ReactNode {
	const brand = cardBrandPreview(form.number);
	const billingOptions = [
		{ value: "", label: t("settings.secretsCardBillingNone") },
		...[...new Set([...contacts, ...(form.billing ? [form.billing] : [])])].map(name => ({
			value: name,
			label: name,
		})),
	];
	return (
		<form
			className="gui-agent-card gui-secret-form"
			data-secret-form="card"
			aria-busy={busy}
			onSubmit={event => {
				event.preventDefault();
				onSubmit();
			}}
			onKeyDown={event => {
				if (event.key !== "Escape" || busy) return;
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}}
		>
			<div className="gui-secret-form-head">
				<span className="gui-secret-form-title">
					{form.mode === "add"
						? t("settings.secretsAddCard")
						: t("settings.secretsReplaceCardTitle", { name: form.name })}
				</span>
				{form.mode === "replace" && <span className="gui-secret-name">{form.name}</span>}
			</div>
			{form.mode === "add" && (
				<label className="gui-settings-field">
					<span className="gui-settings-field-label">{t("settings.secretsName")}</span>
					<span className="gui-settings-field-hint">{t("settings.secretsCardNameHint")}</span>
					<span className="gui-settings-field-control">
						<input
							className="gui-secret-input gui-secret-input--mono"
							data-secret-field="card-name"
							value={form.name}
							placeholder={t("settings.secretsCardNamePlaceholder")}
							spellCheck={false}
							autoComplete="off"
							autoFocus
							disabled={busy}
							onChange={event => onChange({ name: event.target.value.toUpperCase() })}
						/>
					</span>
				</label>
			)}
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsCardNumber")}</span>
				<span className="gui-settings-field-hint">
					{brand
						? t("settings.secretsCardBrandDetected", { brand: cardBrandLabel(brand) })
						: t("settings.secretsCardNumberHint")}
				</span>
				<span className="gui-settings-field-control">
					<input
						type="password"
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field="card-number"
						inputMode="numeric"
						value={form.number}
						placeholder={t("settings.secretsCardNumberPlaceholder")}
						spellCheck={false}
						autoComplete="new-password"
						autoFocus={form.mode === "replace"}
						disabled={busy}
						onChange={event => onChange({ number: event.target.value })}
					/>
				</span>
			</label>
			<div className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsCardExpiry")}</span>
				<span className="gui-settings-field-control gui-secret-card-expiry">
					<input
						type="text"
						className="gui-secret-input"
						data-secret-field="card-exp-month"
						inputMode="numeric"
						maxLength={2}
						value={form.expMonth}
						placeholder={t("settings.secretsCardExpMonthPlaceholder")}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => onChange({ expMonth: event.target.value })}
					/>
					<input
						type="text"
						className="gui-secret-input"
						data-secret-field="card-exp-year"
						inputMode="numeric"
						maxLength={4}
						value={form.expYear}
						placeholder={t("settings.secretsCardExpYearPlaceholder")}
						spellCheck={false}
						autoComplete="off"
						disabled={busy}
						onChange={event => onChange({ expYear: event.target.value })}
					/>
				</span>
			</div>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsCardCvc")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsCardCvcHint")}</span>
				<span className="gui-settings-field-control">
					<input
						type="password"
						className="gui-secret-input gui-secret-input--mono"
						data-secret-field="card-cvc"
						inputMode="numeric"
						maxLength={4}
						value={form.cvc}
						placeholder={t("settings.secretsCardCvcPlaceholder")}
						spellCheck={false}
						autoComplete="new-password"
						disabled={busy}
						onChange={event => onChange({ cvc: event.target.value })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsCardHolder")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input"
						data-secret-field="card-holder"
						value={form.holder}
						placeholder={t("settings.secretsCardHolderPlaceholder")}
						disabled={busy}
						onChange={event => onChange({ holder: event.target.value })}
					/>
				</span>
			</label>
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsPurpose")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input"
						data-secret-field="card-purpose"
						value={form.purpose}
						placeholder={t("settings.secretsPurposePlaceholder")}
						disabled={busy}
						onChange={event => onChange({ purpose: event.target.value })}
					/>
				</span>
			</label>
			<div className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsCardBilling")}</span>
				<span className="gui-settings-field-hint">{t("settings.secretsCardBillingHint")}</span>
				<span className="gui-settings-field-control">
					<GuiSelect
						value={form.billing}
						onChange={next => onChange({ billing: next })}
						ariaLabel={t("settings.secretsCardBilling")}
						disabled={busy}
						options={billingOptions}
					/>
				</span>
			</div>
			<div className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsScope")}</span>
				<span className="gui-settings-field-hint">
					{form.mode === "replace" ? t("settings.secretsCardReplaceHint") : t("settings.secretsScopeAllHint")}
				</span>
			</div>
			<div className="gui-secret-form-foot">
				<div className="gui-secret-form-actions">
					<button type="button" className="gui-btn" onClick={onCancel} disabled={busy}>
						{t("settings.cancel")}
					</button>
					<button type="submit" className="gui-btn gui-btn-primary" disabled={busy || locked}>
						{busy ? t("settings.secretsSaving") : t("general.save")}
					</button>
				</div>
			</div>
			{error && (
				<div className="gui-secret-form-error" role="alert">
					{error}
				</div>
			)}
		</form>
	);
}

export function SecretContactForm({
	form,
	busy,
	locked,
	error,
	onChange,
	onCancel,
	onSubmit,
}: {
	form: ContactFormState;
	busy: boolean;
	locked: boolean;
	error: string | null;
	onChange(patch: Partial<ContactFormState>): void;
	onCancel(): void;
	onSubmit(): void;
}): ReactNode {
	return (
		<form
			className="gui-agent-card gui-secret-form"
			data-secret-form="contact"
			aria-busy={busy}
			onSubmit={event => {
				event.preventDefault();
				onSubmit();
			}}
			onKeyDown={event => {
				if (event.key !== "Escape" || busy) return;
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}}
		>
			<div className="gui-secret-form-head">
				<span className="gui-secret-form-title">
					{form.mode === "add"
						? t("settings.secretsAddContact")
						: t("settings.secretsReplaceContactTitle", { name: form.name })}
				</span>
				{form.mode === "replace" && <span className="gui-secret-name">{form.name}</span>}
			</div>
			{form.mode === "add" && (
				<label className="gui-settings-field">
					<span className="gui-settings-field-label">{t("settings.secretsName")}</span>
					<span className="gui-settings-field-hint">{t("settings.secretsContactNameHint")}</span>
					<span className="gui-settings-field-control">
						<input
							className="gui-secret-input gui-secret-input--mono"
							data-secret-field="contact-entry-name"
							value={form.name}
							placeholder={t("settings.secretsContactNamePlaceholder")}
							spellCheck={false}
							autoComplete="off"
							autoFocus
							disabled={busy}
							onChange={event => onChange({ name: event.target.value.toUpperCase() })}
						/>
					</span>
				</label>
			)}
			{CONTACT_FIELD_UI.map(field => (
				<label className="gui-settings-field" key={field.key}>
					<span className="gui-settings-field-label">{t(field.labelKey)}</span>
					<span className="gui-settings-field-control">
						<input
							className="gui-secret-input"
							type={field.type ?? "text"}
							data-secret-field={`contact-${field.key}`}
							value={form.fields[field.key]}
							placeholder={t(field.placeholderKey)}
							autoComplete={field.autoComplete ?? "off"}
							disabled={busy}
							onChange={event => onChange({ fields: { ...form.fields, [field.key]: event.target.value } })}
						/>
					</span>
				</label>
			))}
			<label className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsPurpose")}</span>
				<span className="gui-settings-field-control">
					<input
						className="gui-secret-input"
						data-secret-field="contact-purpose"
						value={form.purpose}
						placeholder={t("settings.secretsPurposePlaceholder")}
						disabled={busy}
						onChange={event => onChange({ purpose: event.target.value })}
					/>
				</span>
			</label>
			<div className="gui-settings-field">
				<span className="gui-settings-field-label">{t("settings.secretsScope")}</span>
				<span className="gui-settings-field-hint">
					{form.mode === "replace" ? t("settings.secretsContactReplaceHint") : t("settings.secretsScopeAllHint")}
				</span>
			</div>
			<div className="gui-secret-form-foot">
				<div className="gui-secret-form-actions">
					<button type="button" className="gui-btn" onClick={onCancel} disabled={busy}>
						{t("settings.cancel")}
					</button>
					<button type="submit" className="gui-btn gui-btn-primary" disabled={busy || locked}>
						{busy ? t("settings.secretsSaving") : t("general.save")}
					</button>
				</div>
			</div>
			{error && (
				<div className="gui-secret-form-error" role="alert">
					{error}
				</div>
			)}
		</form>
	);
}

function botsModeOptions(): readonly SegmentedOption<"all" | "some">[] {
	return [
		{ value: "all", label: t("settings.secretsBotsAll") },
		{ value: "some", label: t("settings.secretsBotsSome") },
	];
}

/** Edit/authorize panel: which bots may use the entry, plus (for a login) its
 *  non-secret metadata and extra-field list. The password is never here. */
export function SecretEditPanel({
	form,
	botOptions,
	contactOptions,
	busy,
	error,
	proxyShowErrors,
	onChange,
	onCancel,
	onSubmit,
}: {
	form: EditFormState;
	botOptions: BotOption[];
	/** Saved contact names the card's billing contact picker offers. */
	contactOptions: string[];
	busy: boolean;
	error: string | null;
	proxyShowErrors: boolean;
	onChange(patch: Partial<EditFormState>): void;
	onCancel(): void;
	onSubmit(): void;
}): ReactNode {
	const isProvider = form.entry.readOnly === true && form.entry.source !== undefined;
	const kind = entryKind(form.entry);
	const isLogin = !isProvider && kind === "login";
	const isCard = !isProvider && kind === "card";
	const isContact = !isProvider && kind === "contact";
	const isProxyEntry =
		!isProvider && kind === "secret" && (form.entry.delivery === "proxy" || form.entry.proxy !== undefined);
	const cardBillingOptions = [
		{ value: "", label: t("settings.secretsCardBillingNone") },
		...[...new Set([...contactOptions, ...(form.cardBilling ? [form.cardBilling] : [])])].map(name => ({
			value: name,
			label: name,
		})),
	];
	// Known bots plus any stored id the roster no longer has (a deleted bot), so
	// an existing grant stays visible and can be removed.
	const choices: BotOption[] = [...botOptions];
	for (const id of form.botIds) {
		if (!choices.some(bot => bot.id === id)) choices.push({ id, name: id });
	}
	const toggleBot = (id: string, allowed: boolean): void => {
		onChange({
			botIds: allowed ? [...form.botIds.filter(item => item !== id), id] : form.botIds.filter(item => item !== id),
		});
	};
	return (
		<form
			className="gui-agent-card gui-secret-form"
			data-secret-edit-form={form.entry.name}
			data-secret-edit-provider={isProvider ? "true" : undefined}
			aria-busy={busy}
			onSubmit={event => {
				event.preventDefault();
				onSubmit();
			}}
			onKeyDown={event => {
				if (event.key !== "Escape" || busy) return;
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}}
		>
			<div className="gui-secret-form-head">
				<span className="gui-secret-form-title">{t("settings.secretsEditTitle", { name: form.entry.name })}</span>
			</div>
			<div className="gui-secret-extra-block" data-secret-bots-block>
				<div className="gui-secret-extra-head">
					<span className="gui-settings-field-label">{t("settings.secretsBotsLabel")}</span>
					<span className="gui-settings-field-hint">{t("settings.secretsBotsHint")}</span>
				</div>
				<Segmented<"all" | "some">
					className="gui-seg--compact"
					ariaLabel={t("settings.secretsBotsLabel")}
					value={form.botsMode}
					options={botsModeOptions()}
					disabled={busy}
					onChange={next => onChange({ botsMode: next })}
				/>
				{form.botsMode === "some" &&
					(choices.length === 0 ? (
						<p className="gui-note">{t("settings.secretsBotsEmpty")}</p>
					) : (
						<div className="gui-secret-bot-list">
							{choices.map(bot => (
								<Checkbox
									key={bot.id}
									checked={form.botIds.includes(bot.id)}
									onChange={next => toggleBot(bot.id, next)}
									disabled={busy}
									label={
										<span className="gui-secret-bot-label">
											<span className="gui-secret-bot-name">{bot.name}</span>
											<span className="gui-secret-bot-id">{bot.id}</span>
										</span>
									}
									dataAttrs={{ "data-secret-bot": bot.id }}
								/>
							))}
						</div>
					))}
			</div>
			{isProxyEntry && (
				<div className="gui-secret-proxy-block" data-secret-edit-proxy={form.entry.name}>
					<div className="gui-secret-extra-head">
						<span className="gui-settings-field-label">{t("settings.secretsProxyEditTitle")}</span>
						<span className="gui-settings-field-hint">{t("settings.secretsProxyEditHint")}</span>
					</div>
					<SecretProxyFields
						idPrefix="edit"
						draft={form.proxy}
						busy={busy}
						showErrors={proxyShowErrors}
						onChange={proxy => onChange({ proxy })}
					/>
				</div>
			)}
			{isCard && (
				<>
					<div className="gui-settings-field">
						<span className="gui-settings-field-label">{t("settings.secretsCardExpiry")}</span>
						<span className="gui-settings-field-control gui-secret-card-expiry">
							<input
								type="text"
								className="gui-secret-input"
								data-secret-field="edit-card-exp-month"
								inputMode="numeric"
								maxLength={2}
								value={form.cardExpMonth}
								placeholder={t("settings.secretsCardExpMonthPlaceholder")}
								spellCheck={false}
								autoComplete="off"
								disabled={busy}
								onChange={event => onChange({ cardExpMonth: event.target.value })}
							/>
							<input
								type="text"
								className="gui-secret-input"
								data-secret-field="edit-card-exp-year"
								inputMode="numeric"
								maxLength={4}
								value={form.cardExpYear}
								placeholder={t("settings.secretsCardExpYearPlaceholder")}
								spellCheck={false}
								autoComplete="off"
								disabled={busy}
								onChange={event => onChange({ cardExpYear: event.target.value })}
							/>
						</span>
					</div>
					<label className="gui-settings-field">
						<span className="gui-settings-field-label">{t("settings.secretsCardHolder")}</span>
						<span className="gui-settings-field-control">
							<input
								className="gui-secret-input"
								data-secret-field="edit-card-holder"
								value={form.cardHolder}
								placeholder={t("settings.secretsCardHolderPlaceholder")}
								autoComplete="off"
								disabled={busy}
								onChange={event => onChange({ cardHolder: event.target.value })}
							/>
						</span>
					</label>
					<div className="gui-settings-field">
						<span className="gui-settings-field-label">{t("settings.secretsCardBilling")}</span>
						<span className="gui-settings-field-hint">{t("settings.secretsCardBillingHint")}</span>
						<span className="gui-settings-field-control">
							<GuiSelect
								value={form.cardBilling}
								onChange={next => onChange({ cardBilling: next })}
								ariaLabel={t("settings.secretsCardBilling")}
								disabled={busy}
								options={cardBillingOptions}
							/>
						</span>
					</div>
					<p className="gui-note">{t("settings.secretsEditCardNote")}</p>
				</>
			)}
			{isContact && (
				<>
					{CONTACT_FIELD_UI.map(field => {
						const clear = form.contactClears[field.key];
						return (
							<div className="gui-settings-field" key={field.key} data-secret-contact-row={field.key}>
								<span className="gui-settings-field-label">{t(field.labelKey)}</span>
								<span className="gui-settings-field-control">
									<input
										className="gui-secret-input"
										type={field.type ?? "text"}
										data-secret-field={`edit-contact-${field.key}`}
										value={form.contactValues[field.key]}
										placeholder={t("settings.secretsContactKeepPlaceholder")}
										autoComplete="off"
										disabled={busy || clear}
										onChange={event =>
											onChange({
												contactValues: { ...form.contactValues, [field.key]: event.target.value },
											})
										}
									/>
									<Checkbox
										checked={clear}
										onChange={next =>
											onChange({
												contactClears: { ...form.contactClears, [field.key]: next },
												...(next
													? {
															contactValues: { ...form.contactValues, [field.key]: "" },
														}
													: {}),
											})
										}
										disabled={busy}
										label={t("settings.secretsContactClearField")}
										dataAttrs={{ "data-secret-field": `edit-contact-clear-${field.key}` }}
									/>
								</span>
							</div>
						);
					})}
					<p className="gui-note">{t("settings.secretsEditContactNote")}</p>
				</>
			)}
			{isLogin && (
				<>
					<label className="gui-settings-field">
						<span className="gui-settings-field-label">{t("settings.secretsLoginSite")}</span>
						<span className="gui-settings-field-control">
							<input
								className="gui-secret-input"
								data-secret-field="edit-site"
								value={form.site}
								placeholder={t("settings.secretsLoginSitePlaceholder")}
								spellCheck={false}
								autoComplete="off"
								disabled={busy}
								onChange={event => onChange({ site: event.target.value })}
							/>
						</span>
					</label>
					<label className="gui-settings-field">
						<span className="gui-settings-field-label">{t("settings.secretsLoginUsername")}</span>
						<span className="gui-settings-field-control">
							<input
								className="gui-secret-input"
								data-secret-field="edit-username"
								value={form.username}
								placeholder={t("settings.secretsLoginUsernamePlaceholder")}
								spellCheck={false}
								autoComplete="off"
								disabled={busy}
								onChange={event => onChange({ username: event.target.value })}
							/>
						</span>
					</label>
					<div className="gui-secret-login-exact">
						<Checkbox
							checked={form.exactHost}
							onChange={next => onChange({ exactHost: next })}
							disabled={busy}
							label={t("settings.secretsLoginExactHost")}
							dataAttrs={{ "data-secret-field": "edit-exact-host" }}
						/>
						<span className="gui-settings-field-hint">{t("settings.secretsLoginExactHostHint")}</span>
					</div>
					<LoginExtrasEditor
						idPrefix="edit"
						rows={form.extraFields}
						busy={busy}
						onChange={extraFields => onChange({ extraFields })}
					/>
					<AlsoOnEditor
						idPrefix="edit"
						origins={form.alsoOn}
						busy={busy}
						onChange={alsoOn => onChange({ alsoOn })}
					/>
					{form.entry.login?.hasTotp === true && (
						<Checkbox
							checked={form.clearTotp}
							onChange={next => onChange({ clearTotp: next })}
							disabled={busy}
							label={t("settings.secretsLoginClearTotp")}
							dataAttrs={{ "data-secret-field": "edit-clear-totp" }}
						/>
					)}
					<p className="gui-note">{t("settings.secretsEditPasswordNote")}</p>
				</>
			)}
			<div className="gui-secret-form-foot">
				<div className="gui-secret-form-actions">
					<button type="button" className="gui-btn" onClick={onCancel} disabled={busy}>
						{t("settings.cancel")}
					</button>
					<button type="submit" className="gui-btn gui-btn-primary" disabled={busy}>
						{busy ? t("settings.secretsSaving") : t("general.save")}
					</button>
				</div>
			</div>
			{error && (
				<div className="gui-secret-form-error" role="alert">
					{error}
				</div>
			)}
		</form>
	);
}
