import { t } from "@musepi/client-core";
import { FoldHead } from "@musepi/client-core/src/components/DockFold";
import { useRevealOnHold } from "@musepi/client-core/src/lib/use-reveal-on-hold";
import { Checkbox, Icon } from "@musepi/client-ui-primitives";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { Segmented } from "./shell/Segmented";

/**
 * Secret request contract (tower-pinned for M35; M34 implements the daemon
 * side): the daemon pushes `secret-request`, the card answers with
 * `secret.answer`. The value travels one way and is never echoed back — it
 * exists only in this component's input state until the answer is sent.
 *
 * TODO(M34): re-export these from the wire package once it publishes them.
 */
export interface SecretRequest {
	requestId: string;
	name: string;
	purpose: string;
	/**
	 * `fill` asks for a new value, `allow` re-confirms an already saved one,
	 * and `login` asks for a website sign-in the agent will only ever fill.
	 */
	kind: "fill" | "allow" | "login";
	/** How the value will reach the agent: env var, private file or local HTTP header injection. */
	delivery?: "env" | "file" | "http";
	/** HTTP-injection config for an `http` fill; origins shown in the footer note. */
	http?: { scheme: "bearer" | "header" | "basic"; header?: string; username?: string; origins: string[] };
	/** For `login`: the site the agent is on, prefilled in the form. */
	site?: string;
	/** Saved entries the user may pick instead of typing a new value. */
	alternatives?: Array<{
		name: string;
		purpose: string;
		site?: string;
		username?: string;
		/** Read-only external provider source shown beside the label. */
		source?: { provider: string; label: string; vault?: string };
		readOnly?: boolean;
	}>;
	/** Optional/provider-empty hint shown under the card body. */
	providerHint?: string;
	/** Optional HTTPS/HTTP page explaining where the value can be obtained. */
	helpUrl?: string;
}

export type SecretHttpDelivery = NonNullable<SecretRequest["http"]>;

/** Validate the non-secret HTTP block a daemon push carries before it reaches the card. */
export function secretHttpFromPayload(raw: unknown): SecretHttpDelivery | undefined {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
	const value = raw as { scheme?: unknown; header?: unknown; username?: unknown; origins?: unknown };
	if (value.scheme !== "bearer" && value.scheme !== "header" && value.scheme !== "basic") return undefined;
	if (!Array.isArray(value.origins) || value.origins.length === 0) return undefined;
	const origins = value.origins.filter((origin): origin is string => typeof origin === "string");
	if (origins.length === 0) return undefined;
	return {
		scheme: value.scheme,
		...(typeof value.header === "string" && value.header !== "" ? { header: value.header } : {}),
		...(typeof value.username === "string" && value.username !== "" ? { username: value.username } : {}),
		origins,
	};
}

type SecretAction = "save" | "allow" | "cancel";

/** Every session, or only the asking session's workspace. */
type SecretScopeChoice = "all" | "workspace";

export interface SecretAnswer {
	requestId: string;
	action: SecretAction;
	value?: string;
	/** Chosen scope for `save`; `allow` uses the request's own workspace. */
	scope?: SecretScopeChoice;
	/** For a login card: the sign-in the form collected. */
	login?: {
		site: string;
		username: string;
		totp?: string;
	};
	/** With `allow`: the saved entry the user picked instead of typing a value. */
	picked?: string;
}

/** Values this short are redacted only where they stand alone; the card holds
 *  the store's floor so a saved value is never rejected after the fact. */
const MIN_SECRET_VALUE_LENGTH = 4;

/** Flush-left with the composer column: overrides the ask card's inset. */
const CARD_STYLE: CSSProperties = { width: "100%", maxWidth: 460, marginLeft: 0 };

/**
 * Mask the field through `-webkit-text-security` so a browser that does not
 * honour `type=password`'s masking on a text input still hides it. The caller
 * passes whether the value should be masked right now: this attribute wins over
 * `type`, so leaving it set would also hide a revealed value.
 */
function maskStyle(masked: boolean): (el: HTMLInputElement | null) => void {
	return el => {
		if (!el) return;
		if (masked) el.setAttribute("style", "-webkit-text-security: disc");
		else el.removeAttribute("style");
	};
}

function envVarName(name: string): string {
	return `$MUSEPI_SECRET_${name}`;
}

/**
 * The host a login card is for. Accepts a bare host (`author.ieee.org`), a
 * full page URL or text with a scheme, and returns the lowercased host without
 * a leading `www.` so the identity line and tile monogram agree.
 */
export function secretSiteHost(site?: string): string {
	const raw = (site ?? "").trim();
	if (!raw) return "";
	const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
	try {
		return new URL(candidate).host.toLowerCase().replace(/^www\./, "");
	} catch {
		return raw
			.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
			.split(/[/?#]/)[0]!
			.toLowerCase()
			.replace(/^www\./, "");
	}
}

/**
 * A short monogram for a login tile, derived only from the site the request
 * names (never fetched from the network). The registrable label — the one
 * before the TLD — supplies the first two letters: `author.ieee.org` → `IE`,
 * `github.com` → `GI`. A bare host or an IP falls back to its first label.
 */
export function secretSiteMonogram(site?: string): string {
	const host = secretSiteHost(site);
	if (!host) return "?";
	const labels = host.split(".").filter(Boolean);
	const numeric = labels.length > 0 && labels.every(label => /^\d+$/.test(label));
	const brand = labels.length >= 2 && !numeric ? labels[labels.length - 2]! : (labels[0] ?? "");
	const cleaned = Array.from(brand.replace(/[^\p{L}\p{N}]/gu, ""));
	return cleaned.slice(0, 2).join("").toUpperCase() || "?";
}

/**
 * Only a web link is rendered for "where to get it": anything else (including
 * `javascript:` URLs from a malformed request) is dropped rather than shown as
 * an anchor. The caller maps `helpUrl` through the wire; this is the local
 * safety net so the card can never become an injection point.
 */
export function secretHelpUrl(raw?: string): string | undefined {
	const candidate = (raw ?? "").trim();
	if (!candidate) return undefined;
	try {
		const parsed = new URL(candidate);
		return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : undefined;
	} catch {
		return undefined;
	}
}

/**
 * A page served over plain HTTP off this machine sends the value in clear.
 *
 * Loopback is exempt: a local host does not cross a network. Desktop builds run
 * on `file:`/`app:` origins and never match this, so the warning only appears
 * where it can actually be true.
 */
function isInsecurePage(): boolean {
	if (typeof location === "undefined") return false;
	if (location.protocol !== "http:") return false;
	return !/^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/.test(location.hostname);
}

/**
 * Credential request card, hosted beside the ask/approval cards above the
 * composer. One hierarchy for every shape:
 * - a header tile (key glyph, or the login site's monogram), a 15.5px title,
 *   and the credential identity on its own mono line beneath the title;
 * - the model's purpose as 13px body text;
 * - the shape body: one masked input with inline Save/Cancel for `fill`, the
 *   grouped sign-in fields for `login`, the already-saved line and actions for
 *   `allow`, and the same fill body after `Replace value`;
 * - shared `Segmented` for scope, one lock-note footer (delivery facts, scope
 *   note or login privacy note, with the short-value complaint folded in), and
 *   the optional "where to get it" link;
 * - one primary button per state.
 *
 * Success collapses the whole card into a single compact status bar
 * ("Saved · NAME" / "Allowed · NAME" + Vault link + close). Cancel clears at
 * once. A failed answer keeps the full card, shows the daemon's message in
 * `role="alert"`, and the still-masked input for a retry.
 */
export function SecretCard({
	request,
	onAnswer,
	onSettled,
	onOpenVault,
	collapsed = false,
	onToggleCollapsed,
	badge,
}: {
	request: SecretRequest;
	/** Resolves after the daemon accepts the answer; rejects with an Error
	 *  whose message is shown verbatim. */
	onAnswer(answer: SecretAnswer): Promise<void>;
	/** Called once the outcome line has been shown — the host clears it. */
	onSettled?(requestId: string): void;
	/** Open the vault where the saved entry lives. Absent hides the way in. */
	onOpenVault?(): void;
	/** Fold the body behind the one-line header. Pending cards start open. */
	collapsed?: boolean;
	/** Present when the header is clickable to fold/unfold. */
	onToggleCollapsed?(): void;
	/** Optional queue marker ("2 / 3") shown beside the title. */
	badge?: string;
}): ReactNode {
	const [value, setValue] = useState("");
	const [scope, setScope] = useState<SecretScopeChoice>("all");
	// Login-only fields: the site, the username and an optional setup key. The
	// password travels in `value`, so it shares the same clear-on-submit path.
	const [loginSite, setLoginSite] = useState(request.site ?? "");
	const [loginUsername, setLoginUsername] = useState("");
	const [loginTotp, setLoginTotp] = useState("");
	// Off by default, like the site-wide match it opts out of: a login fills on
	// the site's sign-in hosts unless the user names exactly one.
	const [loginExactHost, setLoginExactHost] = useState(false);
	// A saved entry the user picked instead of typing a value. Held apart from
	// the form so picking clears the form rather than filling in the fields.
	const [picked, setPicked] = useState<string | null>(null);
	const alternatives = request.alternatives ?? [];
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [settled, setSettled] = useState<SecretAction | null>(null);
	// An `allow` card can turn into a fill card: the reader may replace the saved
	// value instead of only permitting it. Nothing is sent until they save.
	const [replacing, setReplacing] = useState(false);
	const fieldId = useId();
	// onSettled identity changes every parent render; bind once via ref so
	// the linger timer never fires a stale callback.
	const onSettledRef = useRef(onSettled);
	onSettledRef.current = onSettled;
	const busyRef = useRef(busy);
	busyRef.current = busy;
	// Hold-to-reveal, one per masked field: releasing re-masks, so a value is
	// never left readable on screen after the reader looked at it.
	const revealPw = useRevealOnHold(busy);
	const revealTotp = useRevealOnHold(busy);

	// A fresh request starts clean — never carry a previous value over.
	useEffect(() => {
		setValue("");
		setScope("all");
		setLoginSite(request.site ?? "");
		setLoginUsername("");
		setLoginTotp("");
		setLoginExactHost(false);
		setPicked(null);
		setBusy(false);
		setError("");
		setSettled(null);
		setReplacing(false);
	}, [request.requestId, request.site]);

	const submit = async (action: SecretAction, pick?: string): Promise<void> => {
		if (busyRef.current) return;
		busyRef.current = true;
		setBusy(true);
		setError("");
		const answer: SecretAnswer = { requestId: request.requestId, action };
		if (action === "allow") {
			// A pick is the whole answer: the daemon extends that entry's scope and
			// the tool is told to use it by name, so nothing is copied.
			const chosen = pick ?? picked;
			if (chosen) answer.picked = chosen;
		}
		if (action === "save") {
			answer.value = value;
			// Replacing only changes the value: the entry keeps the scope the
			// reader granted it, which this card never asked them about.
			if (!replacing) answer.scope = scope;
			if (request.kind === "login") {
				answer.login = {
					site: loginSite.trim(),
					username: loginUsername.trim(),
					// The checked box narrows matching to the site itself; the host
					// list is what the store compares against.
					...(loginExactHost ? { exactHost: true, hosts: [loginSite.trim().toLowerCase()] } : {}),
					...(loginTotp.trim() ? { totp: loginTotp.trim() } : {}),
				};
			}
		}
		try {
			await onAnswer(answer);
			// Drop the value from component state as soon as the daemon has
			// accepted it — the transcript, stores and logs never see it.
			setValue("");
			setSettled(action);
			// Nothing was saved on a cancel, so it leaves no status bar behind and
			// clears at once; the host is told to drop the request too.
			if (action === "cancel") onSettledRef.current?.(request.requestId);
		} catch (err) {
			// A failed pick restores the chips so another saved entry can be tried.
			setPicked(null);
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			busyRef.current = false;
			setBusy(false);
		}
	};

	const cancel = (): void => {
		if (!busyRef.current) void submit("cancel");
	};

	if (settled) {
		// A cancelled request is gone the moment the daemon accepts it — no
		// lingering status bar for something that was never saved.
		if (settled === "cancel") return null;
		const line =
			settled === "save"
				? t("tools.secretSavedLine", { name: request.name })
				: t("tools.secretAllowedLine", { name: request.name });
		return (
			<div className="gui-approval-wrap">
				<div
					className="gui-ask-card gui-liquid-glass gui-ask-card--entered gui-secret-card gui-secret-card--settled"
					style={CARD_STYLE}
					role="status"
					aria-live="polite"
				>
					<span className="gui-secret-settled-icon" aria-hidden="true">
						<Icon name="check" className="h-3.5 w-3.5" />
					</span>
					<span className="gui-secret-settled-text" title={line}>
						{line}
					</span>
					{onOpenVault ? (
						<button type="button" className="gui-secret-settled-link" onClick={() => onOpenVault()}>
							{t("tools.secretHoverOpen")}
						</button>
					) : null}
					<button
						type="button"
						className="gui-ask-card-x gui-secret-settled-close"
						aria-label={t("tools.secretDismiss")}
						title={t("tools.secretDismiss")}
						onClick={() => onSettledRef.current?.(request.requestId)}
					>
						<Icon name="close" className="h-3 w-3" />
					</button>
				</div>
			</div>
		);
	}

	const isLogin = request.kind === "login";
	const isHttp = !isLogin && request.delivery === "http";
	// A login is a fill card: it collects fields rather than confirming an
	// existing entry.
	const isFill = request.kind === "fill" || isLogin || replacing;
	const insecurePage = isInsecurePage();
	const envVar = envVarName(request.name);
	const title = replacing
		? t("tools.secretReplaceTitle")
		: isFill
			? t(request.kind === "login" ? "tools.loginTitle" : "tools.secretTitle")
			: t("tools.secretAllowTitle");
	// The second header line: the env var this credential reaches the agent as,
	// or — for a login — the site host the entry is for. It stays visible when
	// the card is folded, so the reader always knows which credential waits.
	const siteHost = secretSiteHost(loginSite) || secretSiteHost(request.site);
	const identity = isLogin ? siteHost || "—" : isHttp ? (request.http?.origins.join("、") ?? request.name) : envVar;
	const monogram = secretSiteMonogram(loginSite || request.site);
	// One bottom lock line carries the facts a scope pick cannot: env/file
	// delivery, where allowing extends to, or that the daemon fills the page
	// itself. On a replace it says the grant is unchanged.
	const lockNote = isLogin
		? t("tools.loginScopeNote")
		: replacing
			? t("tools.secretReplaceScopeNote")
			: isFill
				? request.delivery === "file"
					? t("tools.secretFileReachNote")
					: isHttp
						? t("tools.secretHttpReachNote", { origins: request.http?.origins.join("、") ?? "" })
						: t("tools.secretHiddenNote", { env: envVar })
				: t("tools.secretAllowWorkspace");
	const tooShort = value.length > 0 && value.length < MIN_SECRET_VALUE_LENGTH;
	const canSave = !tooShort && value.length >= MIN_SECRET_VALUE_LENGTH && !busy;
	const helpHref = isFill ? secretHelpUrl(request.helpUrl) : undefined;

	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
		// Escape pressed inside the value field cancels the card and keeps the
		// key away from the turn-interrupt handler. Cards without a field
		// (allow) have no local Escape binding.
		if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			cancel();
			return;
		}
		if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
			e.preventDefault();
			if (isFill && canSave) void submit("save");
		}
	};

	const revealButton = (revealed: boolean, reveal: ReturnType<typeof useRevealOnHold>): ReactNode => (
		<button
			type="button"
			className="gui-secret-reveal"
			aria-label={t("tools.secretRevealHold")}
			title={t("tools.secretRevealHold")}
			aria-pressed={revealed}
			disabled={busy}
			{...reveal.handlers}
		>
			<Icon name={revealed ? "eye" : "eye-off"} className="h-3.5 w-3.5" />
		</button>
	);

	const scopeRow = (
		<div className="gui-secret-scope-row">
			<span className="gui-secret-scope-label">{t(isLogin ? "tools.loginScope" : "tools.secretScope")}</span>
			<div className="gui-secret-scope">
				<Segmented<SecretScopeChoice>
					value={scope}
					options={[
						{ value: "workspace", label: t("tools.secretScopeWorkspace") },
						{ value: "all", label: t("tools.secretScopeAllSessions") },
					]}
					onChange={setScope}
					ariaLabel={t(isLogin ? "tools.loginScope" : "tools.secretScope")}
					disabled={busy}
				/>
			</div>
		</div>
	);

	const errorLine = error ? (
		<p className="gui-error gui-secret-error" role="alert">
			{error}
		</p>
	) : null;

	const foot = (
		<div className="gui-secret-foot">
			<p className="gui-secret-private-note">
				<Icon name="lock" className="h-3 w-3 flex-none" />
				<span>
					{lockNote}
					{tooShort ? (
						<span className="gui-error"> · {t("tools.secretMinLength", { count: MIN_SECRET_VALUE_LENGTH })}</span>
					) : null}
				</span>
			</p>
			{helpHref ? (
				<a className="gui-secret-help" href={helpHref} target="_blank" rel="noopener noreferrer">
					{t("tools.secretHelpLink")}
					<Icon name="external-link" className="h-3 w-3 flex-none" />
				</a>
			) : null}
		</div>
	);

	return (
		<div className="gui-approval-wrap">
			<div
				className="gui-ask-card gui-liquid-glass gui-ask-card--entered gui-secret-card"
				style={CARD_STYLE}
				role="group"
				aria-label={title}
			>
				<FoldHead
					collapsed={collapsed}
					onToggleCollapsed={onToggleCollapsed}
					badge={badge}
					leading={
						<span className={`gui-secret-tile${isLogin ? " gui-secret-tile--site" : ""}`} aria-hidden="true">
							{isLogin ? (
								<span className="gui-secret-monogram">{monogram}</span>
							) : (
								<Icon name="key" className="h-4 w-4" />
							)}
						</span>
					}
					trailing={
						<button
							type="button"
							className="gui-ask-card-x"
							aria-label={t("settings.cancel")}
							title={t("settings.cancel")}
							disabled={busy}
							onClick={cancel}
						>
							<Icon name="close" className="h-3 w-3" />
						</button>
					}
				>
					<span className="gui-secret-head">
						<span className="gui-secret-title">{title}</span>
						<span className="gui-secret-identity" title={identity}>
							{identity}
						</span>
					</span>
				</FoldHead>
				{collapsed ? null : (
					<div className="gui-secret-body">
						<p className="gui-secret-purpose">{request.purpose}</p>
						{alternatives.length > 0 && !picked ? (
							<div className="gui-secret-alts">
								<span className="gui-secret-alts-label">
									{t(isLogin ? "tools.secretUseSavedLogin" : "tools.secretUseSaved")}
								</span>
								{/* Chips, not a list: picking one IS the answer, exactly as the
								 *  reference does it. A selected row plus a second confirm button
								 *  made the reader take the same decision twice. */}
								<div className="gui-secret-alt-chips">
									{alternatives.map(option => (
										<button
											key={option.name}
											type="button"
											className="gui-secret-alt-chip"
											disabled={busy}
											title={
												option.site
													? `${option.site}${option.username ? ` · ${option.username}` : ""}`
													: option.source
														? `${option.purpose}${option.source.label ? ` · ${option.source.label}` : ""}`
														: option.purpose
											}
											onClick={() => {
												setPicked(option.name);
												// Answer immediately: the daemon extends that entry's
												// scope and the tool is told to use it by name.
												void submit("allow", option.name);
											}}
										>
											<Icon name={isLogin ? "user" : "key"} className="h-3 w-3 flex-none opacity-70" />
											<span className="gui-secret-alt-name">{option.name}</span>
											{option.site ? <span className="gui-secret-alt-provider">· {option.site}</span> : null}
											{option.source ? (
												<span
													className="gui-secret-alt-provider"
													data-secret-alt-source={option.source.provider}
												>
													· {option.source.label}
												</span>
											) : null}
										</button>
									))}
								</div>
								<span className="gui-secret-alts-hint">{t("tools.secretUseSavedHint")}</span>
							</div>
						) : null}
						{request.providerHint && !picked ? (
							<p className="gui-secret-alts-hint" data-secret-provider-hint>
								{request.providerHint}
							</p>
						) : null}
						{isLogin ? (
							<>
								<div className="gui-secret-fields">
									<div className="gui-secret-field">
										<label className="gui-secret-field-label" htmlFor={`${fieldId}-site`}>
											{t("tools.loginSite")}
										</label>
										<input
											id={`${fieldId}-site`}
											className="gui-input w-full"
											value={loginSite}
											placeholder={t("tools.loginSitePlaceholder")}
											spellCheck={false}
											autoComplete="off"
											disabled={busy}
											onChange={e => setLoginSite(e.target.value)}
										/>
										<div className="gui-secret-exact">
											<Checkbox
												checked={loginExactHost}
												onChange={setLoginExactHost}
												disabled={busy}
												label={t("tools.loginExactHost")}
											/>
										</div>
									</div>
									<div className="gui-secret-field">
										<label className="gui-secret-field-label" htmlFor={`${fieldId}-username`}>
											{t("tools.loginUsername")}
										</label>
										<input
											id={`${fieldId}-username`}
											className="gui-input w-full"
											value={loginUsername}
											placeholder={t("tools.loginUsernamePlaceholder")}
											autoComplete="off"
											disabled={busy}
											onChange={e => setLoginUsername(e.target.value)}
										/>
									</div>
									<div className="gui-secret-field">
										<label className="gui-secret-field-label" htmlFor={`${fieldId}-password`}>
											{t("tools.loginPassword")}
										</label>
										<span className="gui-secret-masked">
											<input
												id={`${fieldId}-password`}
												ref={maskStyle(!revealPw.revealed)}
												className="gui-input w-full"
												type={revealPw.revealed ? "text" : "password"}
												value={value}
												placeholder={t("tools.loginPasswordPlaceholder")}
												autoComplete="off"
												autoCorrect="off"
												autoCapitalize="off"
												spellCheck={false}
												data-1p-ignore=""
												data-lpignore="true"
												data-bwignore="true"
												disabled={busy}
												onChange={e => setValue(e.target.value)}
												onKeyDown={onKeyDown}
											/>
											{revealButton(revealPw.revealed, revealPw)}
										</span>
									</div>
									<div className="gui-secret-field">
										<label className="gui-secret-field-label" htmlFor={`${fieldId}-totp`}>
											{t("tools.loginTotp")}
										</label>
										<span className="gui-secret-masked">
											<input
												id={`${fieldId}-totp`}
												ref={maskStyle(!revealTotp.revealed)}
												className="gui-input w-full"
												type={revealTotp.revealed ? "text" : "password"}
												value={loginTotp}
												placeholder={t("tools.loginTotpPlaceholder")}
												autoComplete="off"
												spellCheck={false}
												disabled={busy}
												onChange={e => setLoginTotp(e.target.value)}
											/>
											{revealButton(revealTotp.revealed, revealTotp)}
										</span>
										<span className="gui-secret-field-hint">{t("tools.loginTotpHint")}</span>
									</div>
								</div>
								{scopeRow}
								{insecurePage ? (
									<p className="gui-secret-insecure" role="note">
										<Icon name="alert" className="h-3 w-3 flex-none" />
										<span>{t("tools.secretInsecureWarn")}</span>
									</p>
								) : null}
								{foot}
								{errorLine}
								<div className="gui-ask-summary-actions gui-secret-actions">
									<button
										type="button"
										className="gui-btn gui-btn-quiet gui-secret-cancel"
										disabled={busy}
										onClick={cancel}
									>
										{t("settings.cancel")}
									</button>
									<button
										type="button"
										className="gui-btn gui-btn-primary"
										disabled={!canSave}
										onClick={() => void submit("save")}
									>
										{busy ? t("tools.secretSaving") : t("tools.loginSave")}
									</button>
								</div>
							</>
						) : isFill ? (
							<>
								<div className="gui-secret-inputrow">
									<span className="gui-secret-masked">
										<input
											ref={maskStyle(!revealPw.revealed)}
											className="gui-input w-full"
											type={revealPw.revealed ? "text" : "password"}
											value={value}
											placeholder={t("tools.secretValuePlaceholder")}
											aria-label={t("tools.secretValuePlaceholder")}
											autoComplete="off"
											autoCorrect="off"
											autoCapitalize="off"
											spellCheck={false}
											data-1p-ignore=""
											data-lpignore="true"
											data-bwignore="true"
											disabled={busy}
											onChange={e => setValue(e.target.value)}
											onKeyDown={onKeyDown}
										/>
										{revealButton(revealPw.revealed, revealPw)}
									</span>
									<div className="gui-secret-inputactions">
										<button
											type="button"
											className="gui-btn gui-btn-quiet gui-secret-cancel"
											disabled={busy}
											onClick={cancel}
										>
											{t("settings.cancel")}
										</button>
										<button
											type="button"
											className="gui-btn gui-btn-primary gui-secret-save"
											disabled={!canSave}
											onClick={() => void submit("save")}
										>
											{busy ? t("tools.secretSaving") : t("tools.secretSave")}
										</button>
									</div>
								</div>
								{errorLine}
								{replacing ? null : scopeRow}
								{insecurePage ? (
									<p className="gui-secret-insecure" role="note">
										<Icon name="alert" className="h-3 w-3 flex-none" />
										<span>{t("tools.secretInsecureWarn")}</span>
									</p>
								) : null}
								{foot}
							</>
						) : (
							<>
								<p className="gui-secret-alreadysaved">{t("tools.secretAlreadySaved")}</p>
								{foot}
								{errorLine}
								<div className="gui-ask-summary-actions gui-secret-actions">
									<button
										type="button"
										className="gui-btn gui-btn-quiet gui-secret-replace"
										disabled={busy}
										onClick={() => setReplacing(true)}
									>
										{t("tools.secretReplaceValue")}
									</button>
									<button
										type="button"
										className="gui-btn gui-btn-quiet gui-secret-cancel"
										disabled={busy}
										onClick={cancel}
									>
										{t("settings.cancel")}
									</button>
									<button
										type="button"
										className="gui-btn gui-btn-primary"
										disabled={busy}
										onClick={() => void submit("allow")}
									>
										{busy ? t("tools.secretAllowing") : t("tools.secretAllow")}
									</button>
								</div>
							</>
						)}
					</div>
				)}
			</div>
		</div>
	);
}
