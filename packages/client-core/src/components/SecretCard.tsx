import { t } from "@musepi/client-core";
import { FoldHead } from "@musepi/client-core/src/components/DockFold";
import { useRevealOnHold } from "@musepi/client-core/src/lib/use-reveal-on-hold";
import { Checkbox, GuiSelect, Icon } from "@musepi/client-ui-primitives";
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
	 * `login` asks for a website sign-in, and `card` / `contact` ask for a
	 * payment card or contact form the agent will only ever have typed into a
	 * page after the person confirms each use.
	 */
	kind: "fill" | "allow" | "login" | "card" | "contact";
	/** How the value will reach the agent: env var, a private file or local HTTP header injection. */
	delivery?: "env" | "file" | "http";
	/** HTTP-injection config for an `http` fill; origins shown in the footer note. */
	http?: { scheme: "bearer" | "header" | "basic"; header?: string; username?: string; origins: string[] };
	/** For `login`: the site the agent is on, prefilled in the form. */
	site?: string;
	/** For `card`: saved contact names the card may bind as its billing contact. */
	billingContacts?: string[];
	/** For `card`: the billing contact the request proposes to preselect. */
	billing?: string;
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
	/** Asking session's bot, when it is a bot: the card defaults the grant to this bot. */
	botId?: string;
	botName?: string;
	/** For `login`: extra field labels the form should collect (labels only, no values). */
	extraFields?: Array<{ label: string; hidden?: boolean }>;
	/** For `login`: extra exact origins this login also fills on (read-only on the card). */
	alsoOn?: string[];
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

export interface SecretCardAnswer {
	number: string;
	expMonth: number;
	expYear: number;
	cvc?: string;
	name?: string;
	billing?: string;
}

export interface SecretContactAnswer {
	name?: string;
	line1?: string;
	line2?: string;
	city?: string;
	region?: string;
	postalCode?: string;
	country?: string;
	phone?: string;
	email?: string;
}

export interface SecretAnswer {
	requestId: string;
	action: SecretAction;
	value?: string;
	/** Chosen scope for `save`; `allow` uses the request's own workspace. */
	scope?: SecretScopeChoice;
	/** `save` records this delivery; `allow` and replace keep the entry's own. */
	delivery?: "env" | "file" | "http";
	/** HTTP-injection config for an `http` save; omitted keeps the request's. */
	http?: SecretHttpDelivery;
	/** For a bot-originated new fill/login entry: `[botId]` or every bot. */
	bots?: "all" | string[];
	/** For a login card: the sign-in the form collected. */
	login?: {
		site: string;
		username: string;
		totp?: string;
		exactHost?: boolean;
		hosts?: string[];
		/** Extra login fields collected by the card, in request order. */
		extraFields?: Array<{ label: string; value: string; hidden: boolean }>;
		/** Extra origins from the request, returned unchanged so the entry keeps them. */
		alsoOn?: string[];
	};
	/** For a card card: the payment card the form collected. */
	card?: SecretCardAnswer;
	/** For a contact card: the nine contact fields the form collected. */
	contact?: SecretContactAnswer;
	/** With `allow`: the saved entry the user picked instead of typing a value. */
	picked?: string;
}

const CONTACT_FIELD_KEYS = [
	"name",
	"line1",
	"line2",
	"city",
	"region",
	"postalCode",
	"country",
	"phone",
	"email",
] as const;

type ContactFieldKey = (typeof CONTACT_FIELD_KEYS)[number];
type ContactForm = Record<ContactFieldKey, string>;

const EMPTY_CONTACT: ContactForm = {
	name: "",
	line1: "",
	line2: "",
	city: "",
	region: "",
	postalCode: "",
	country: "",
	phone: "",
	email: "",
};

interface CardForm {
	number: string;
	expMonth: string;
	expYear: string;
	cvc: string;
	name: string;
	billing: string;
}

function emptyCardForm(billing = ""): CardForm {
	return { number: "", expMonth: "", expYear: "", cvc: "", name: "", billing };
}

function cardDigits(value: string): string {
	return value.replace(/\D/g, "");
}

/** Luhn checksum, mirroring the store's gate so a typo is caught before sending. */
function luhnOk(digits: string): boolean {
	let sum = 0;
	let double = false;
	for (let i = digits.length - 1; i >= 0; i--) {
		let digit = digits.charCodeAt(i) - 48;
		if (double) {
			digit *= 2;
			if (digit > 9) digit -= 9;
		}
		sum += digit;
		double = !double;
	}
	return sum % 10 === 0;
}

/** Brand preview shown next to the card number as the person types. */
function cardBrandPreview(value: string): string {
	const digits = cardDigits(value);
	if (digits.length < 2) return "";
	if (/^4/.test(digits)) return t("tools.cardBrandVisa");
	if (/^(5[1-5]|2[2-7])/.test(digits)) return t("tools.cardBrandMastercard");
	if (/^3[47]/.test(digits)) return t("tools.cardBrandAmex");
	if (/^62/.test(digits)) return t("tools.cardBrandUnionPay");
	if (/^(6011|64[4-9]|65)/.test(digits)) return t("tools.cardBrandDiscover");
	return "";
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

/** Short human label for the HTTP header scheme shown in the delivery note. */
export function secretHttpSchemeLabel(http: SecretHttpDelivery): string {
	if (http.scheme === "bearer") return t("tools.secretHttpSchemeBearer");
	if (http.scheme === "basic") {
		return http.username
			? t("tools.secretHttpSchemeBasicUser", { user: http.username })
			: t("tools.secretHttpSchemeBasic");
	}
	return http.header?.trim() || t("tools.secretHttpHeaderFallback");
}

/**
 * One extra login field (`extraFields`). It owns its reveal hook so masked
 * extras keep the same hold-to-reveal behaviour regardless of how many fields
 * the request carries; the value itself stays in the parent's state.
 */
function LoginExtraField({
	index,
	id,
	label,
	value,
	hidden,
	busy,
	placeholder,
	onChange,
	onKeyDown,
}: {
	index: number;
	id: string;
	label: string;
	value: string;
	hidden: boolean;
	busy: boolean;
	placeholder: string;
	onChange(value: string): void;
	onKeyDown(e: KeyboardEvent<HTMLInputElement>): void;
}): ReactNode {
	const reveal = useRevealOnHold(busy);
	const input = (
		<input
			id={id}
			ref={hidden ? maskStyle(!reveal.revealed) : undefined}
			className="gui-input w-full"
			type={hidden ? (reveal.revealed ? "text" : "password") : "text"}
			data-secret-field={`extra-${index}`}
			value={value}
			placeholder={placeholder}
			autoComplete="off"
			autoCorrect="off"
			autoCapitalize="off"
			spellCheck={false}
			disabled={busy}
			onChange={e => onChange(e.target.value)}
			onKeyDown={onKeyDown}
			{...(hidden ? { "data-1p-ignore": "", "data-lpignore": "true", "data-bwignore": "true" } : {})}
		/>
	);
	if (!hidden) return input;
	return (
		<span className="gui-secret-masked">
			{input}
			<button
				type="button"
				className="gui-secret-reveal"
				aria-label={t("tools.secretRevealHold")}
				title={t("tools.secretRevealHold")}
				aria-pressed={reveal.revealed}
				disabled={busy}
				{...reveal.handlers}
			>
				<Icon name={reveal.revealed ? "eye" : "eye-off"} className="h-3.5 w-3.5" />
			</button>
		</span>
	);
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
	// Extra login fields collected in payload order; like the password they stay
	// in component state only until the daemon accepts the answer.
	const [extraValues, setExtraValues] = useState<string[]>(() => (request.extraFields ?? []).map(() => ""));
	// Which bots may use a new entry saved from a bot session: only this bot by
	// default, or every bot.
	const [botScope, setBotScope] = useState<"bot" | "all">("bot");
	const extraFields = request.extraFields ?? [];
	const extraFieldCount = extraFields.length;
	const extraFieldKey = extraFields
		.map(field => `${field.label}\u0000${field.hidden === false ? "plain" : "hidden"}`)
		.join("\u0001");
	// Off by default, like the site-wide match it opts out of: a login fills on
	// the site's sign-in hosts unless the user names exactly one.
	const [loginExactHost, setLoginExactHost] = useState(false);
	// Card and contact forms: every collected value lives here only until the
	// daemon accepts the answer, then it is cleared (the form never keeps it).
	const [card, setCard] = useState<CardForm>(() => emptyCardForm(request.billing ?? ""));
	const [contact, setContact] = useState<ContactForm>(EMPTY_CONTACT);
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
	const revealCardNumber = useRevealOnHold(busy);
	const revealCardCvc = useRevealOnHold(busy);

	// A fresh request starts clean — never carry a previous value over.
	useEffect(() => {
		setValue("");
		setScope("all");
		setLoginSite(request.site ?? "");
		setLoginUsername("");
		setLoginTotp("");
		setLoginExactHost(false);
		setExtraValues(Array.from({ length: extraFieldCount }, () => ""));
		setBotScope("bot");
		setCard(emptyCardForm(request.billing ?? ""));
		setContact(EMPTY_CONTACT);
		setPicked(null);
		setBusy(false);
		setError("");
		setSettled(null);
		setReplacing(false);
	}, [request.requestId, request.site, request.billing, extraFieldCount, extraFieldKey]);

	const submit = async (action: SecretAction, pick?: string): Promise<void> => {
		if (busyRef.current) return;
		const answer: SecretAnswer = { requestId: request.requestId, action };
		if (action === "allow") {
			// A pick is the whole answer: the daemon extends that entry's scope and
			// the tool is told to use it by name, so nothing is copied.
			const chosen = pick ?? picked;
			if (chosen) answer.picked = chosen;
		}
		if (action === "save") {
			if (request.kind === "card") {
				const digits = cardDigits(card.number);
				const month = Number(card.expMonth);
				const year = Number(card.expYear);
				const cvc = card.cvc.trim();
				if (digits.length < 12 || digits.length > 19 || !luhnOk(digits)) {
					setError(t("tools.cardNumberInvalid"));
					return;
				}
				if (!Number.isInteger(month) || month < 1 || month > 12) {
					setError(t("tools.cardExpInvalid"));
					return;
				}
				if (!Number.isInteger(year) || year < 2000 || year > 2100) {
					setError(t("tools.cardExpInvalid"));
					return;
				}
				if (cvc !== "" && !/^\d{3,4}$/.test(cvc)) {
					setError(t("tools.cardCvcInvalid"));
					return;
				}
				answer.card = {
					number: digits,
					expMonth: month,
					expYear: year,
					...(cvc ? { cvc } : {}),
					...(card.name.trim() ? { name: card.name.trim() } : {}),
					...(card.billing ? { billing: card.billing } : {}),
				};
				if (!replacing) answer.scope = scope;
			} else if (request.kind === "contact") {
				const fields: SecretContactAnswer = {};
				for (const key of CONTACT_FIELD_KEYS) {
					const trimmed = contact[key].trim();
					if (trimmed !== "") fields[key] = trimmed;
				}
				if (Object.keys(fields).length === 0) {
					setError(t("tools.contactNeedsField"));
					return;
				}
				answer.contact = fields;
				if (!replacing) answer.scope = scope;
			} else {
				answer.value = value;
				// Replacing only changes the value: the entry keeps the scope the
				// reader granted it, which this card never asked them about.
				if (!replacing) {
					answer.scope = scope;
					// A new fill carries the delivery the request asked for, so the
					// daemon records it instead of falling back to its pending copy.
					// HTTP fills also echo the validated injection config shown on the
					// card; login/card/contact saves never carry a delivery.
					if (request.kind === "fill") {
						if (request.delivery !== undefined) answer.delivery = request.delivery;
						if (request.delivery === "http" && request.http !== undefined) answer.http = request.http;
					}
				}
				if (request.kind === "login") {
					const fields = request.extraFields ?? [];
					const collected = fields.map((field, index) => ({
						label: field.label,
						value: extraValues[index] ?? "",
						hidden: field.hidden !== false,
					}));
					// Every requested extra field is required before the login is saved.
					if (collected.some(field => field.value.trim() === "")) return;
					const alsoOn = request.alsoOn ?? [];
					answer.login = {
						site: loginSite.trim(),
						username: loginUsername.trim(),
						// The checked box narrows matching to the site itself; the host
						// list is what the store compares against.
						...(loginExactHost ? { exactHost: true, hosts: [loginSite.trim().toLowerCase()] } : {}),
						...(loginTotp.trim() ? { totp: loginTotp.trim() } : {}),
						...(fields.length > 0 ? { extraFields: collected } : {}),
						...(alsoOn.length > 0 ? { alsoOn: [...alsoOn] } : {}),
					};
				}
			}
			// A bot-originated new request entry defaults to granting only that
			// bot; "all" is the reader's explicit choice. An allow card never
			// offers the choice and a replace from allow never sends `bots` (the
			// daemon keeps the existing grantees and adds the asking bot).
			const botId = request.botId?.trim() ?? "";
			if (
				!replacing &&
				botId !== "" &&
				(request.kind === "fill" ||
					request.kind === "login" ||
					request.kind === "card" ||
					request.kind === "contact")
			) {
				answer.bots = botScope === "all" ? "all" : [botId];
			}
		}
		busyRef.current = true;
		setBusy(true);
		setError("");
		try {
			await onAnswer(answer);
			// Drop the value from component state as soon as the daemon has
			// accepted it — the transcript, stores and logs never see it.
			setValue("");
			setCard(emptyCardForm(request.billing ?? ""));
			setContact(EMPTY_CONTACT);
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
	const isCard = request.kind === "card";
	const isContact = request.kind === "contact";
	// An `allow` request for a saved login carries its site (a secret allow never
	// does); that is the signal used to give the card login language instead of
	// the "saved secret" wording.
	const isAllowLogin = request.kind === "allow" && typeof request.site === "string" && request.site.trim() !== "";
	const isLoginContext = isLogin || isAllowLogin;
	const isHttp = !isLogin && request.delivery === "http";
	const httpConfig =
		isHttp && request.http && Array.isArray(request.http.origins) && request.http.origins.length > 0
			? request.http
			: undefined;
	// Login, card and contact are fill cards: they collect fields rather than
	// confirming an existing entry.
	const isFill = request.kind === "fill" || isLogin || isCard || isContact || replacing;
	const insecurePage = isInsecurePage();
	const envVar = envVarName(request.name);
	const botId = request.botId?.trim() ?? "";
	const botName = request.botName?.trim() || botId || t("tools.secretThisBot");
	// The bot-grant choice belongs to new request cards (fill / login / card /
	// contact) only; an allow card (and a replace started from it) must never
	// offer or send it.
	const isBotGrantCard =
		botId !== "" &&
		(request.kind === "fill" || request.kind === "login" || request.kind === "card" || request.kind === "contact");
	const showBotControl = isBotGrantCard && !replacing;
	// Each surface shows only the dimension that applies to it: a bot session's
	// new request card keeps the bot grant and drops the workbench scope picker
	// (its answer still records scope "all", hidden from the workspace
	// restriction); a workbench card keeps the scope picker and shows no bot
	// choice. Allow/replace keep hiding scope on their own.
	const showScopeRow = !isBotGrantCard;
	const title = replacing
		? t("tools.secretReplaceTitle")
		: isFill
			? t(
					request.kind === "login"
						? "tools.loginTitle"
						: isCard
							? "tools.cardTitle"
							: isContact
								? "tools.contactTitle"
								: "tools.secretTitle",
				)
			: isAllowLogin
				? t("tools.loginAllowTitle")
				: t("tools.secretAllowTitle");
	// The second header line: the env var this credential reaches the agent as,
	// the login site host, or — for a card / contact — a short identity phrase.
	// It stays visible when the card is folded.
	const siteHost = secretSiteHost(loginSite) || secretSiteHost(request.site);
	const identity = isLoginContext
		? siteHost || "—"
		: isCard
			? t("tools.cardIdentity")
			: isContact
				? t("tools.contactIdentity")
				: isHttp
					? httpConfig
						? httpConfig.origins.join("、")
						: request.name
					: envVar;
	const monogram = secretSiteMonogram(loginSite || request.site);
	// One bottom lock line carries the facts a scope pick cannot: env/file/http
	// delivery, where allowing extends to, or that the daemon fills the page
	// itself. On a replace it says the grant is unchanged.
	const lockNote = isLogin
		? t("tools.loginScopeNote")
		: isCard
			? t("tools.cardScopeNote")
			: isContact
				? t("tools.contactScopeNote")
				: replacing
					? botId !== ""
						? t("tools.secretReplaceBotLocalNote")
						: t("tools.secretReplaceScopeNote")
					: isFill
						? request.delivery === "file"
							? t("tools.secretFileReachNote")
							: isHttp
								? httpConfig
									? t("tools.secretHttpReachNote", {
											origins: httpConfig.origins.join("、"),
											scheme: secretHttpSchemeLabel(httpConfig),
										})
									: t("tools.secretHttpGenericNote")
								: t("tools.secretHiddenNote", { env: envVar })
						: isAllowLogin
							? t("tools.loginAllowScopeNote")
							: t("tools.secretAllowWorkspace");
	const alsoOnOrigins = isLogin ? (request.alsoOn ?? []).filter(origin => origin.trim() !== "") : [];
	const alsoOnHosts = alsoOnOrigins.map(origin => secretSiteHost(origin) || origin.trim());
	const extraComplete = extraFields.every((_, index) => (extraValues[index] ?? "").trim() !== "");
	const tooShort = value.length > 0 && value.length < MIN_SECRET_VALUE_LENGTH;
	const cardDigitsOnly = cardDigits(card.number);
	const cardExpMonth = Number(card.expMonth);
	const cardExpYear = Number(card.expYear);
	const cardFormValid =
		cardDigitsOnly.length >= 12 &&
		cardDigitsOnly.length <= 19 &&
		luhnOk(cardDigitsOnly) &&
		Number.isInteger(cardExpMonth) &&
		cardExpMonth >= 1 &&
		cardExpMonth <= 12 &&
		Number.isInteger(cardExpYear) &&
		cardExpYear >= 2000 &&
		cardExpYear <= 2100 &&
		(card.cvc.trim() === "" || /^\d{3,4}$/.test(card.cvc.trim()));
	const contactAny = CONTACT_FIELD_KEYS.some(key => contact[key].trim() !== "");
	const canSave = busy
		? false
		: isCard
			? cardFormValid
			: isContact
				? contactAny
				: !tooShort && value.length >= MIN_SECRET_VALUE_LENGTH && (!isLogin || extraComplete);
	const helpHref = isFill && !isCard && !isContact ? secretHelpUrl(request.helpUrl) : undefined;
	const cardBrand = cardBrandPreview(card.number);
	const contactRows: ReadonlyArray<{
		key: ContactFieldKey;
		label: string;
		placeholder: string;
		type?: string;
		autoComplete?: string;
	}> = [
		{
			key: "name",
			label: t("tools.contactName"),
			placeholder: t("tools.contactNamePlaceholder"),
			autoComplete: "name",
		},
		{
			key: "email",
			label: t("tools.contactEmail"),
			placeholder: t("tools.contactEmailPlaceholder"),
			type: "email",
			autoComplete: "email",
		},
		{
			key: "phone",
			label: t("tools.contactPhone"),
			placeholder: t("tools.contactPhonePlaceholder"),
			type: "tel",
			autoComplete: "tel",
		},
		{
			key: "line1",
			label: t("tools.contactLine1"),
			placeholder: t("tools.contactLine1Placeholder"),
			autoComplete: "address-line1",
		},
		{
			key: "line2",
			label: t("tools.contactLine2"),
			placeholder: t("tools.contactLine2Placeholder"),
			autoComplete: "address-line2",
		},
		{
			key: "city",
			label: t("tools.contactCity"),
			placeholder: t("tools.contactCityPlaceholder"),
			autoComplete: "address-level2",
		},
		{
			key: "region",
			label: t("tools.contactRegion"),
			placeholder: t("tools.contactRegionPlaceholder"),
			autoComplete: "address-level1",
		},
		{
			key: "postalCode",
			label: t("tools.contactPostalCode"),
			placeholder: t("tools.contactPostalCodePlaceholder"),
			autoComplete: "postal-code",
		},
		{
			key: "country",
			label: t("tools.contactCountry"),
			placeholder: t("tools.contactCountryPlaceholder"),
			autoComplete: "country-name",
		},
	];
	const cardBillingOptions = [
		{ value: "", label: t("tools.cardBillingNone") },
		...[...new Set([...(request.billingContacts ?? []), ...(request.billing ? [request.billing] : [])])].map(
			name => ({ value: name, label: name }),
		),
	];

	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
		// Escape pressed inside the value field cancels the card and keeps the
		// key away from the turn-interrupt handler. Cards without a field
		// (allow) have no local Escape binding. Card/contact forms have no
		// Enter-to-submit binding (the confirm card is the same).
		if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			cancel();
			return;
		}
		if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !isCard && !isContact) {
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

	const botScopeRow = showBotControl ? (
		<div className="gui-secret-botrow" data-secret-bot-row>
			<span className="gui-secret-scope-label">{t("tools.secretBotScope")}</span>
			<div className="gui-secret-bot">
				<Segmented<"bot" | "all">
					value={botScope}
					options={[
						{ value: "bot", label: t("tools.secretBotOnly", { bot: botName }) },
						{ value: "all", label: t("tools.secretBotAll") },
					]}
					onChange={setBotScope}
					ariaLabel={t("tools.secretBotScope")}
					disabled={busy}
				/>
			</div>
		</div>
	) : null;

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
						<span
							className={`gui-secret-tile${isLoginContext ? " gui-secret-tile--site" : ""}`}
							aria-hidden="true"
						>
							{isLoginContext ? (
								<span className="gui-secret-monogram">{monogram}</span>
							) : isCard ? (
								<Icon name="briefcase" className="h-4 w-4" />
							) : isContact ? (
								<Icon name="user" className="h-4 w-4" />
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
									{t(isLoginContext ? "tools.secretUseSavedLogin" : "tools.secretUseSaved")}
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
											<Icon
												name={isLoginContext ? "user" : "key"}
												className="h-3 w-3 flex-none opacity-70"
											/>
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
						{isCard ? (
							<>
								<div className="gui-secret-fields" data-secret-form="card">
									<div className="gui-secret-field">
										<label className="gui-secret-field-label" htmlFor={`${fieldId}-card-number`}>
											{t("tools.cardNumber")}
										</label>
										<span className="gui-secret-masked">
											<input
												id={`${fieldId}-card-number`}
												ref={maskStyle(!revealCardNumber.revealed)}
												className="gui-input w-full"
												type={revealCardNumber.revealed ? "text" : "password"}
												inputMode="numeric"
												data-secret-field="card-number"
												value={card.number}
												placeholder={t("tools.cardNumberPlaceholder")}
												autoComplete="off"
												autoCorrect="off"
												autoCapitalize="off"
												spellCheck={false}
												data-1p-ignore=""
												data-lpignore="true"
												data-bwignore="true"
												disabled={busy}
												onChange={e => setCard(current => ({ ...current, number: e.target.value }))}
											/>
											{revealButton(revealCardNumber.revealed, revealCardNumber)}
										</span>
										<span className="gui-secret-field-hint">
											{cardBrand
												? t("tools.cardBrandDetected", { brand: cardBrand })
												: t("tools.cardNumberHint")}
										</span>
									</div>
									<div className="gui-secret-expiry">
										<div className="gui-secret-field">
											<label className="gui-secret-field-label" htmlFor={`${fieldId}-card-month`}>
												{t("tools.cardExpMonth")}
											</label>
											<input
												id={`${fieldId}-card-month`}
												className="gui-input w-full"
												inputMode="numeric"
												maxLength={2}
												data-secret-field="card-exp-month"
												value={card.expMonth}
												placeholder={t("tools.cardExpMonthPlaceholder")}
												autoComplete="off"
												disabled={busy}
												onChange={e => setCard(current => ({ ...current, expMonth: e.target.value }))}
											/>
										</div>
										<div className="gui-secret-field">
											<label className="gui-secret-field-label" htmlFor={`${fieldId}-card-year`}>
												{t("tools.cardExpYear")}
											</label>
											<input
												id={`${fieldId}-card-year`}
												className="gui-input w-full"
												inputMode="numeric"
												maxLength={4}
												data-secret-field="card-exp-year"
												value={card.expYear}
												placeholder={t("tools.cardExpYearPlaceholder")}
												autoComplete="off"
												disabled={busy}
												onChange={e => setCard(current => ({ ...current, expYear: e.target.value }))}
											/>
										</div>
									</div>
									<div className="gui-secret-field">
										<label className="gui-secret-field-label" htmlFor={`${fieldId}-card-cvc`}>
											{t("tools.cardCvc")}
										</label>
										<span className="gui-secret-masked">
											<input
												id={`${fieldId}-card-cvc`}
												ref={maskStyle(!revealCardCvc.revealed)}
												className="gui-input w-full"
												type={revealCardCvc.revealed ? "text" : "password"}
												inputMode="numeric"
												maxLength={4}
												data-secret-field="card-cvc"
												value={card.cvc}
												placeholder={t("tools.cardCvcPlaceholder")}
												autoComplete="off"
												autoCorrect="off"
												autoCapitalize="off"
												spellCheck={false}
												data-1p-ignore=""
												data-lpignore="true"
												data-bwignore="true"
												disabled={busy}
												onChange={e => setCard(current => ({ ...current, cvc: e.target.value }))}
											/>
											{revealButton(revealCardCvc.revealed, revealCardCvc)}
										</span>
										<span className="gui-secret-field-hint">{t("tools.cardCvcHint")}</span>
									</div>
									<div className="gui-secret-field">
										<label className="gui-secret-field-label" htmlFor={`${fieldId}-card-name`}>
											{t("tools.cardName")}
										</label>
										<input
											id={`${fieldId}-card-name`}
											className="gui-input w-full"
											data-secret-field="card-name"
											value={card.name}
											placeholder={t("tools.cardNamePlaceholder")}
											autoComplete="off"
											disabled={busy}
											onChange={e => setCard(current => ({ ...current, name: e.target.value }))}
										/>
									</div>
									<div className="gui-secret-field">
										<label className="gui-secret-field-label">{t("tools.cardBilling")}</label>
										<GuiSelect
											value={card.billing}
											onChange={next => setCard(current => ({ ...current, billing: next }))}
											ariaLabel={t("tools.cardBilling")}
											disabled={busy}
											options={cardBillingOptions}
										/>
										<span className="gui-secret-field-hint">{t("tools.cardBillingHint")}</span>
									</div>
								</div>
								{showScopeRow ? scopeRow : null}
								{botScopeRow}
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
										disabled={busy}
										onClick={() => void submit("save")}
									>
										{busy ? t("tools.secretSaving") : t("tools.cardSave")}
									</button>
								</div>
							</>
						) : isContact ? (
							<>
								<div className="gui-secret-fields" data-secret-form="contact">
									{contactRows.map(row => (
										<div className="gui-secret-field" key={row.key}>
											<label className="gui-secret-field-label" htmlFor={`${fieldId}-contact-${row.key}`}>
												{row.label}
											</label>
											<input
												id={`${fieldId}-contact-${row.key}`}
												className="gui-input w-full"
												type={row.type ?? "text"}
												data-secret-field={`contact-${row.key}`}
												value={contact[row.key]}
												placeholder={row.placeholder}
												autoComplete={row.autoComplete ?? "off"}
												disabled={busy}
												onChange={e => setContact(current => ({ ...current, [row.key]: e.target.value }))}
											/>
										</div>
									))}
								</div>
								{showScopeRow ? scopeRow : null}
								{botScopeRow}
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
										disabled={busy}
										onClick={() => void submit("save")}
									>
										{busy ? t("tools.secretSaving") : t("tools.contactSave")}
									</button>
								</div>
							</>
						) : isLogin ? (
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
									{extraFields.map((field, index) => {
										const id = `${fieldId}-extra-${index}`;
										return (
											<div
												className="gui-secret-field"
												key={`${index}-${field.label}`}
												data-secret-extra-field={field.label}
											>
												<label className="gui-secret-field-label" htmlFor={id}>
													{field.label}
												</label>
												<LoginExtraField
													index={index}
													id={id}
													label={field.label}
													value={extraValues[index] ?? ""}
													hidden={field.hidden !== false}
													busy={busy}
													placeholder={t("tools.loginExtraPlaceholder", { label: field.label })}
													onChange={next =>
														setExtraValues(current => {
															const updated = [...current];
															updated[index] = next;
															return updated;
														})
													}
													onKeyDown={onKeyDown}
												/>
											</div>
										);
									})}
								</div>
								{alsoOnHosts.length > 0 ? (
									<div className="gui-secret-alsoon" data-secret-also-on>
										<span className="gui-secret-alsoon-label">{t("tools.loginAlsoOn")}</span>
										<span className="gui-secret-alsoon-hosts">
											{alsoOnHosts.map((host, index) => (
												<span className="gui-secret-alsoon-chip" key={`${index}-${host}`}>
													{host}
												</span>
											))}
										</span>
									</div>
								) : null}
								{showScopeRow ? scopeRow : null}
								{botScopeRow}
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
								{replacing ? null : showScopeRow ? scopeRow : null}
								{botScopeRow}
								{replacing && botId !== "" ? (
									<p className="gui-secret-replacebot" data-secret-replace-bot>
										{t("tools.secretReplaceBotNote", { bot: botName })}
									</p>
								) : null}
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
								<p className="gui-secret-alreadysaved">
									{t(isAllowLogin ? "tools.loginAlreadySaved" : "tools.secretAlreadySaved")}
								</p>
								{request.botName?.trim() ? (
									<p className="gui-secret-allowbot" data-secret-allow-bot>
										{t(isAllowLogin ? "tools.loginAllowBotNote" : "tools.secretAllowBotNote", {
											bot: request.botName.trim(),
										})}
									</p>
								) : null}
								{foot}
								{errorLine}
								<div className="gui-ask-summary-actions gui-secret-actions">
									{isAllowLogin ? null : (
										<button
											type="button"
											className="gui-btn gui-btn-quiet gui-secret-replace"
											disabled={busy}
											onClick={() => setReplacing(true)}
										>
											{t("tools.secretReplaceValue")}
										</button>
									)}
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
