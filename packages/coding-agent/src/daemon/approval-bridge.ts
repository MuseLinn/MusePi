/**
 * Daemon approval bridge — the GUI's tool-approval gate.
 *
 * The agent runtime pauses tool execution on `ExtensionUIContext.select`
 * (extensions/wrapper.ts approval gate, "Approve"/"Deny" pair). This module
 * provides that UI context for daemon sessions: the approval select records
 * a pending request and returns a promise that only resolves when a GUI
 * client answers via `tool.approve` / `tool.deny` (daemon RPC → resolve).
 *
 * Only the approval select, generic ask prompts and the agent-secret card are
 * implemented; every other UI-context method is a no-op so interactive-only
 * tools degrade to "no UI" behaviour instead of hanging. (The wrapper also
 * emits `tool_approval_requested` before select, but the ExtensionRunner is
 * internal to session creation — the daemon cannot subscribe, so the request
 * carries the rendered prompt only.)
 */

import { realpathSync } from "node:fs";
import * as path from "node:path";
import type { SecretProviderSource } from "@musepi/pi-wire";
import {
	type ApprovalGrant,
	dirContains,
	fileToolTargetPaths,
	GRANTABLE_FILE_TOOLS,
	isInsideRoots,
	normalizeGrantTarget,
} from "../approval/grants";
import type { ContextLine } from "../approval/matrix";
import { copyFor } from "../approval/matrix";
import type {
	ApprovalAuditRecord,
	ApprovalReasonCode,
	ApprovalRunOrigin,
	ApprovalTerminalOutcome,
	AuthorizationLevel,
	RiskLevel,
} from "../approval/types";
import type { ComputerHandoffUIContext } from "../computer/handoff-ui";
import type {
	ExtensionAskDialogQuestion,
	ExtensionAskDialogResult,
	ExtensionUIContext,
} from "../extensibility/extensions/types";
import type { AgentMailUIContext } from "../mail/ui-context";
import type { Theme } from "../render/theme/theme";
import type {
	AgentSecretAnswer,
	AgentSecretRequest,
	AgentSecretUIContext,
	SecretDelivery,
	SecretHttpConfig,
	SecretProxyConfig,
} from "../secrets/agent-store";
import type { OneTimeCodeAskResult, OneTimeCodeUIContext } from "../secrets/one-time-code-ui";
import { getOneTimeCodeVault } from "../secrets/one-time-code-vault";
import type {
	AgentSecretProxyApprovalUIContext,
	SecretProxyApprovalDecision,
	SecretProxyApprovalPayload,
	SecretProxyApprovalRequest,
	SecretProxyApprovalResult,
	SecretProxyMethod,
	SecretProxyProposedRule,
} from "../secrets/proxy/types";
import type {
	CredentialUseAsk,
	CredentialUseDecision,
	CredentialUseUIContext,
} from "../tools/browser/credential-use-ui";
import type { BrowserHandoffUIContext } from "../tools/browser/handoff-ui";

export interface PendingApproval {
	requestId: string;
	tool: string;
	prompt: string;
	/** 触发这次审批的原始参数。裁决要拿它看动作本身，卡片也据此显示细节。 */
	args?: unknown;
	/**
	 * Persistent folder-grant offer (#W360 item 1): present only for a direct
	 * bot/group file-tool request whose targets escape the workspace roots.
	 * The card shows "Always allow" only when this is set; answering it
	 * settles the request once AND persists the grant (see
	 * {@link ApprovalBridgebridgeOptions.grants}).
	 */
	alwaysAllow?: { dirs: string[]; scope: "bot" | "group"; roomId?: string };
	/** Optional automatic-review summary displayed on the manual approval card. */
	review?: {
		decision: "manual" | "reject";
		reasonCode: string;
		reason: string;
		riskLevel?: RiskLevel | null;
		model?: string;
	};
	/** Two-phase grant preparation for an always-allow answer (bridge-internal;
	 *  set at record creation when an alwaysAllow offer exists). */
	prepareAlways?: () => Promise<{ verifySync(): boolean; commit(): Promise<void> }>;
	/** True while an always-allow answer is in its prepare phase: plain
	 *  approve/deny are refused until it settles or fails. */
	answering?: boolean;
	/** Set by resolveAlways before settling, so the select path's own audit
	 *  row is suppressed (one request, one terminal audit row). */
	alwaysSettled?: boolean;
	/** Set by the timeout/expiry handler before settling so the select path
	 *  does not write a duplicate rejected audit row. */
	expiredSettled?: boolean;
	/** Run origin that triggered this approval (interactive vs unattended). */
	origin?: ApprovalRunOrigin;
	/** Epoch ms when this pending approval expires, when a timeout is active. */
	expiresAt?: number;
	/** Safety ceiling: this call requires one-time approval only (no session
	 *  or persistent always-allow). */
	onceOnly?: boolean;
	/** `note` is the operator's free-text reason (TUI ask-dialog "✎ note"
	 *  parity). On DENY it becomes part of the denial the agent sees;
	 *  on approve it is recorded on the request only (the approval label
	 *  contract has no room for it — see the throw path in `select`). */
	resolve(approved: boolean, note?: string): void;
}

/** Multi-question ask dialog answer (TUI askDialog parity): submit carries
 *  per-question results, chat hands off to the chat loop, undefined cancels.
 *  Single select/input modes answer with a plain label/text string. */
export type PendingAskAnswer = string | ExtensionAskDialogResult | undefined;

export interface PendingAsk {
	requestId: string;
	title: string;
	/** Option labels (select mode) or null (input mode). */
	options: string[] | null;
	/** True for checkbox multi-select (ask `multi: true`). */
	multi: boolean;
	mode: "select" | "input" | "dialog";
	/** Multi-question dialog payload (mode === "dialog"): the questions the
	 *  GUI card renders as tabs; single-select/input modes leave this null. */
	questions: ExtensionAskDialogQuestion[] | null;
	/** Caller-requested UI timeout (dialogOptions.timeout), when set. The GUI
	 *  owns the countdown and submits fallback answers at expiry (TUI dialog
	 *  parity); the bridge timer below is only a backstop at
	 *  timeout + ASK_TIMEOUT_GRACE_MS in case no client ever answers. */
	timeoutMs?: number;
	/** Initial cursor position (select mode, dialogOptions.initialIndex):
	 *  also the timeout fallback choice on surfaces without a cursor. */
	initialIndex?: number;
	/** Caller footer hint (dialogOptions.helpText), rendered muted under
	 *  the card title on surfaces that support it. */
	helpText?: string;
	/** Option indices that cannot be selected (select mode): sanitized to
	 *  in-range integers at record creation. */
	disabledIndices?: readonly number[];
	resolve(choice: PendingAskAnswer): void;
}

/** Grace after a caller-requested ask timeout before the bridge backstop
 *  cancels the pending ask itself (the GUI submits fallback answers at the
 *  deadline; this covers a dead/absent GUI). */
export const ASK_TIMEOUT_GRACE_MS = 5_000;

/**
 * A `request_secret` call parked on user input. `name`/`purpose` come from the
 * tool; the value never enters this record. The daemon's SecretService answers
 * it (persisting a `save` itself), then resolves the promise the tool awaits.
 */
export interface PendingSecret {
	requestId: string;
	name: string;
	purpose: string;
	/** `fill` collects a value; `allow` extends scope; `login`/`card`/`contact` collect a credential. */
	kind: "fill" | "allow" | "login" | "card" | "contact";
	/** Delivery a new save should use. */
	delivery: SecretDelivery;
	/** HTTP-injection configuration when `delivery` is `http`. */
	http?: SecretHttpConfig;
	/** Proxy routing metadata when `delivery` is `proxy`. */
	proxy?: SecretProxyConfig;
	/** For `login`: the site the agent is on. */
	site?: string;
	/** Optional https:// page where the user can obtain the credential. */
	helpUrl?: string;
	/** For `login`: extra field labels the card should collect (labels only, never values). */
	extraFields?: Array<{ label: string; hidden?: boolean }>;
	/** For `login`: extra exact origins this login also fills on. */
	alsoOn?: string[];
	/** For `card`: saved contacts the card may bind as its billing contact. */
	billingContacts?: string[];
	/** For `card`: a billing contact the request proposes to preselect. */
	billing?: string;
	/** The asking session's bot, when it is a bot (shown on the card, default grant). */
	botId?: string;
	botName?: string;
	/** Optional empty-state hint when no external provider entry is available. */
	providerHint?: string;
	/** Entries the user may reuse instead of retyping a value. */
	alternatives?: Array<{
		name: string;
		purpose: string;
		site?: string;
		username?: string;
		source?: SecretProviderSource;
		readOnly?: boolean;
	}>;
	/** Asking session's working directory, in the tool's own form. */
	workspace?: string;
	resolve(answer: AgentSecretAnswer): void;
}

/** Wire payload for a `secret-request` push; shared by live broadcast and replay. */
export function secretRequestPayload(record: PendingSecret): {
	requestId: string;
	name: string;
	purpose: string;
	kind: "fill" | "allow" | "login" | "card" | "contact";
	delivery: SecretDelivery;
	http?: SecretHttpConfig;
	proxy?: SecretProxyConfig;
	site?: string;
	helpUrl?: string;
	extraFields?: Array<{ label: string; hidden?: boolean }>;
	alsoOn?: string[];
	billingContacts?: string[];
	billing?: string;
	botId?: string;
	botName?: string;
	providerHint?: string;
	alternatives?: Array<{
		name: string;
		purpose: string;
		site?: string;
		username?: string;
		source?: SecretProviderSource;
		readOnly?: boolean;
	}>;
} {
	return {
		requestId: record.requestId,
		name: record.name,
		purpose: record.purpose,
		kind: record.kind,
		delivery: record.delivery,
		...(record.http ? { http: record.http } : {}),
		...(record.proxy ? { proxy: record.proxy } : {}),
		...(record.site ? { site: record.site } : {}),
		...(record.helpUrl ? { helpUrl: record.helpUrl } : {}),
		...(record.extraFields?.length ? { extraFields: record.extraFields } : {}),
		...(record.alsoOn?.length ? { alsoOn: record.alsoOn } : {}),
		...(record.billingContacts?.length ? { billingContacts: record.billingContacts } : {}),
		...(record.billing ? { billing: record.billing } : {}),
		...(record.botId ? { botId: record.botId } : {}),
		...(record.botName ? { botName: record.botName } : {}),
		...(record.providerHint ? { providerHint: record.providerHint } : {}),
		...(record.alternatives?.length ? { alternatives: record.alternatives } : {}),
	};
}

/** One out-of-allowlist proxy request parked on a person's decision card. */
export interface PendingProxyApproval {
	requestId: string;
	grantId: string;
	sessionId: string;
	botId?: string;
	botName?: string;
	entryName: string;
	purpose?: string;
	method: SecretProxyMethod;
	host: string;
	path: string;
	proposedRule: SecretProxyProposedRule;
	timeoutMs: number;
	createdAt: number;
	resolve(decision: SecretProxyApprovalDecision): void;
}

/** Wire payload for a `secret-proxy-approval` push; shared by live broadcast and replay. */
export function secretProxyApprovalPayload(record: PendingProxyApproval): SecretProxyApprovalPayload {
	return {
		requestId: record.requestId,
		grantId: record.grantId,
		sessionId: record.sessionId,
		...(record.botId ? { botId: record.botId } : {}),
		...(record.botName ? { botName: record.botName } : {}),
		entryName: record.entryName,
		...(record.purpose ? { purpose: record.purpose } : {}),
		method: record.method,
		host: record.host,
		path: record.path,
		proposedRule: {
			host: record.proposedRule.host,
			pathPrefix: record.proposedRule.pathPrefix,
			methods: [...record.proposedRule.methods],
		},
		timeoutMs: record.timeoutMs,
		createdAt: record.createdAt,
	};
}

/** Resolve the raw tool name for an approval select, preferring structured
 *  `dialogOptions.toolName` over parsing a localized prompt header. */
function extractApprovalToolName(title: string, explicitToolName?: string): string | undefined {
	const direct = typeof explicitToolName === "string" ? explicitToolName.trim() : "";
	if (direct) return direct;
	return /^(?:Allow tool|允许工具)\s*[:：]\s*(\S+)/.exec(title)?.[1];
}

/** Wire payload for an `approval-request` push. Shared by the live broadcast,
 *  the subscribe-time replay and the resume snapshot so all three surfaces
 *  carry the same shape. */
export function approvalRequestPayload(record: PendingApproval): {
	requestId: string;
	tool: string;
	args: unknown;
	prompt?: string;
	alwaysAllow?: { dirs: string[]; scope: "bot" | "group"; roomId?: string };
	review?: {
		decision: "manual" | "reject";
		reasonCode: string;
		reason: string;
		riskLevel?: RiskLevel | null;
		model?: string;
	};
	origin?: ApprovalRunOrigin;
	expiresAt?: number;
	onceOnly?: boolean;
} {
	return {
		requestId: record.requestId,
		tool: record.tool,
		args: null,
		prompt: record.prompt,
		...(record.alwaysAllow ? { alwaysAllow: record.alwaysAllow } : {}),
		...(record.review ? { review: record.review } : {}),
		...(record.origin ? { origin: record.origin } : {}),
		...(record.expiresAt !== undefined ? { expiresAt: record.expiresAt } : {}),
		...(record.onceOnly ? { onceOnly: true } : {}),
	};
}

/** One parked `connector_catalog` action `request`, waiting for the user. */
export interface PendingConnectorRequest {
	requestId: string;
	/** Catalog id, exactly as the catalog reports it. */
	id: string;
	name: string;
	/** Why the agent wants it, in its own words. */
	purpose: string;
	/** How this connector signs in, so the card can say what the click does. */
	authMode: "oauth" | "none" | "token";
	resolve(decision: "connect" | "decline"): void;
}

/** What the tool asks the host for; mirrors `AgentSecretUIContext`. */
export interface ConnectorRequestAsk {
	id: string;
	name: string;
	purpose: string;
	authMode: "oauth" | "none" | "token";
}

/**
 * Duck-typed extension of the host UI context used by the daemon bridge.
 *
 * The answer is only the user's decision. Enabling the connector happens in
 * the service, so a card cannot put the session in a state the settings page
 * could not reach.
 */
export interface ConnectorRequestUIContext {
	requestConnector?(ask: ConnectorRequestAsk): Promise<"connect" | "decline">;
}

/** Wire payload for a `connector-request` push; shared by live broadcast and replay. */
export function connectorRequestPayload(record: PendingConnectorRequest): {
	requestId: string;
	id: string;
	name: string;
	purpose: string;
	authMode: "oauth" | "none" | "token";
} {
	return {
		requestId: record.requestId,
		id: record.id,
		name: record.name,
		purpose: record.purpose,
		authMode: record.authMode,
	};
}

/** One parked `mail_send`, waiting for the person's confirmation card. */
export interface PendingMailSend {
	requestId: string;
	accountKind: "user" | "bot";
	from: string;
	to: string[];
	subject: string;
	text: string;
	tag?: string;
	attachmentNames: string[];
	botId?: string;
	resolve(decision: "send" | "decline"): void;
}

/** Wire payload for a `mail-send-request` push; shared by live broadcast and replay. */
export function mailSendRequestPayload(record: PendingMailSend): {
	requestId: string;
	accountKind: "user" | "bot";
	from: string;
	to: string[];
	subject: string;
	text: string;
	tag?: string;
	attachmentNames: string[];
	botId?: string;
} {
	return {
		requestId: record.requestId,
		accountKind: record.accountKind,
		from: record.from,
		to: record.to,
		subject: record.subject,
		text: record.text,
		...(record.tag ? { tag: record.tag } : {}),
		attachmentNames: record.attachmentNames,
		...(record.botId ? { botId: record.botId } : {}),
	};
}

/** One parked computer hand-off, waiting for the person to finish a step. */
export interface PendingComputerHandoff {
	requestId: string;
	reason: string;
	botId?: string;
	resolve(decision: "done" | "decline"): void;
}

/** Wire payload for a `computer-handoff-request` push. */
export function computerHandoffRequestPayload(record: PendingComputerHandoff): {
	requestId: string;
	reason: string;
	botId?: string;
} {
	return {
		requestId: record.requestId,
		reason: record.reason,
		...(record.botId ? { botId: record.botId } : {}),
	};
}

/** One parked one-time-code request. The code itself is never stored here —
 *  the bridge only carries the wait; the in-memory vault holds the value after
 *  `code.answer` validated it. */
export interface PendingOneTimeCode {
	requestId: string;
	purpose: string;
	origin: string;
	botId?: string;
	/** Internal routing key (`bot:<id>` / `session:<id>`); never on the wire. */
	ownerKey: string;
	resolve(result: OneTimeCodeAskResult): void;
}

/** Wire payload for a `code-request` push. */
export function oneTimeCodeRequestPayload(record: PendingOneTimeCode): {
	requestId: string;
	purpose: string;
	origin: string;
	botId?: string;
} {
	return {
		requestId: record.requestId,
		purpose: record.purpose,
		origin: record.origin,
		...(record.botId ? { botId: record.botId } : {}),
	};
}

/** One parked browser hand-off, waiting for the person to take over a tab. */
export interface PendingBrowserHandoff {
	requestId: string;
	reason: string;
	origin?: string;
	botId?: string;
	resolve(decision: "done" | "decline"): void;
}

/** Wire payload for a `browser-handoff` push. */
export function browserHandoffRequestPayload(record: PendingBrowserHandoff): {
	requestId: string;
	reason: string;
	origin?: string;
	botId?: string;
} {
	return {
		requestId: record.requestId,
		reason: record.reason,
		...(record.origin ? { origin: record.origin } : {}),
		...(record.botId ? { botId: record.botId } : {}),
	};
}

/**
 * One parked per-use confirmation before `fill_card` / `fill_contact` types a
 * saved card or contact into the page. No value is stored here — only the
 * non-sensitive summary and field labels shown on the card. Every call creates
 * a fresh record; there is no "always allow" state.
 */
export interface PendingCredentialUse {
	requestId: string;
	kind: "card" | "contact";
	name: string;
	origin: string;
	summary: string;
	fields: string[];
	botId?: string;
	resolve(decision: CredentialUseDecision): void;
}

/** Wire payload for a `credential-use-request` push (never carries a value). */
export function credentialUseRequestPayload(record: PendingCredentialUse): {
	requestId: string;
	kind: "card" | "contact";
	name: string;
	origin: string;
	summary: string;
	fields: string[];
	botId?: string;
} {
	return {
		requestId: record.requestId,
		kind: record.kind,
		name: record.name,
		origin: record.origin,
		summary: record.summary,
		fields: [...record.fields],
		...(record.botId ? { botId: record.botId } : {}),
	};
}

/** Outcome of a parked mail-connect request, settled by the card/centre. */
export type MailConnectResult = { status: "connected"; accountId: string; address: string } | { status: "cancelled" };

/**
 * One parked `mail_connect` call: the bot asked to connect a mailbox and
 * waits while the person signs in (browser OAuth) or types credentials
 * (password card). The actual account write happens in the mail service
 * (`mail.connect` / `mail.connectOAuth`); this record only carries the
 * wait — resolving it never connects anything by itself.
 */
export interface PendingMailConnect {
	requestId: string;
	mode: "oauth" | "password";
	provider?: "google" | "microsoft";
	kind?: "user" | "bot";
	botId?: string;
	clientId?: string;
	resolve(result: MailConnectResult): void;
}

/** Wire payload for a `mail-connect-request` push. */
export function mailConnectRequestPayload(record: PendingMailConnect): {
	requestId: string;
	mode: "oauth" | "password";
	provider?: "google" | "microsoft";
	kind?: "user" | "bot";
	botId?: string;
	clientId?: string;
} {
	return {
		requestId: record.requestId,
		mode: record.mode,
		...(record.provider ? { provider: record.provider } : {}),
		...(record.kind ? { kind: record.kind } : {}),
		...(record.botId ? { botId: record.botId } : {}),
		...(record.clientId ? { clientId: record.clientId } : {}),
	};
}

/** Wire payload for an `ask-request` push. Multi-question dialogs carry the
 *  questions array; single select/input keep the flat title/options shape. */
export function askRequestPayload(record: PendingAsk):
	| {
			requestId: string;
			title: string;
			options: string[] | null;
			multi: boolean;
			mode: "select" | "input";
			timeoutMs?: number;
			initialIndex?: number;
			helpText?: string;
			disabledIndices?: readonly number[];
	  }
	| {
			requestId: string;
			title: string;
			mode: "dialog";
			questions: PendingAsk["questions"];
			timeoutMs?: number;
			helpText?: string;
	  } {
	const timeout = record.timeoutMs && record.timeoutMs > 0 ? { timeoutMs: record.timeoutMs } : {};
	const help = record.helpText ? { helpText: record.helpText } : {};
	return record.mode === "dialog"
		? {
				requestId: record.requestId,
				title: record.title,
				mode: "dialog",
				questions: record.questions,
				...timeout,
				...help,
			}
		: {
				requestId: record.requestId,
				title: record.title,
				options: record.options,
				multi: record.multi,
				mode: record.mode,
				...timeout,
				...help,
				...(record.initialIndex !== undefined ? { initialIndex: record.initialIndex } : {}),
				...(record.disabledIndices?.length ? { disabledIndices: record.disabledIndices } : {}),
			};
}

/** Sanitize caller-supplied disabled indices to in-range unique integers. */
function sanitizeDisabledIndices(raw: readonly number[] | undefined, count: number): readonly number[] | undefined {
	if (!raw?.length) return undefined;
	const clean = [...new Set(raw.filter(i => Number.isInteger(i) && i >= 0 && i < count))].sort((a, b) => a - b);
	return clean.length > 0 ? clean : undefined;
}

export interface RecentApprovalResolution {
	requestId: string;
	approved: boolean;
	note?: string;
	at: number;
}

export interface ApprovalBridge {
	/** UI context injected into the session (approval + ask + secret). */
	uiContext: ExtensionUIContext;
	/** Active approval requests keyed by requestId. */
	pending: Map<string, PendingApproval>;
	/** Answer a pending request. Returns false when unknown/already resolved.
	 *  `note` is the operator's free-text reason. */
	resolve(requestId: string, approved: boolean, note?: string): boolean;
	/** Answer with "always allow": prepare the folder grant first, settle
	 *  allowed-once, then commit the grant. Throws coded errors
	 *  (`bot/refused` unavailable/failed validation, `bot/stale` gone). */
	resolveAlways(requestId: string): Promise<void>;
	/** Tool names this session has chosen to stop asking about.
	 *
	 *  Session-scoped on purpose: "always allow this tool" is a decision about the
	 *  work in front of the user, not a standing policy — the persistent form of
	 *  that decision is `tools.approvalMode`, and mixing the two would let one
	 *  click quietly widen every later session. */
	allowedTools: Set<string>;
	/** Observe additions and resolutions of the authoritative pending table. */
	subscribe(listener: () => void): () => void;
	/** Active ask requests keyed by requestId. */
	pendingAsks: Map<string, PendingAsk>;
	/** Answer a pending ask. Returns false when unknown/already resolved.
	 *  select/input modes take a label/text (string, null cancels); dialog
	 *  mode takes the full ExtensionAskDialogResult shape. */
	resolveAsk(requestId: string, answer: string | ExtensionAskDialogResult | null): boolean;
	/** Active secret requests keyed by requestId. */
	pendingSecrets: Map<string, PendingSecret>;
	/** Active credential-proxy out-of-allowlist approvals keyed by requestId. */
	pendingProxyApprovals: Map<string, PendingProxyApproval>;
	/** Answer a pending secret request. Persistence happens in SecretService
	 *  before this settlement; the tool only learns which action won. */
	resolveSecret(requestId: string, action: AgentSecretAnswer["action"], picked?: string): boolean;
	/** Answer a pending proxy approval. `add` rules are persisted by SecretService before this. */
	resolveProxyApproval(requestId: string, decision: "once" | "add" | "deny"): boolean;
	/** Active connector requests keyed by requestId. */
	pendingConnectors: Map<string, PendingConnectorRequest>;
	/** Answer a pending connector request. The card decides connect-or-decline;
	 *  enabling happens in the service, so this only settles the wait. */
	resolveConnector(requestId: string, decision: "connect" | "decline"): boolean;
	/** Active mail-send confirmations keyed by requestId. */
	pendingMailSends: Map<string, PendingMailSend>;
	/** Answer a pending mail send. Sending itself happens in the mail
	 *  service once this settles "send"; this only settles the wait. */
	resolveMailSend(requestId: string, decision: "send" | "decline"): boolean;
	/** Active computer hand-offs keyed by requestId. */
	pendingComputerHandoffs: Map<string, PendingComputerHandoff>;
	/** Answer a pending computer hand-off. The person finishing the step in
	 *  the computer pane settles "done"; the parked tool call then resumes. */
	resolveComputerHandoff(requestId: string, decision: "done" | "decline"): boolean;
	/** Active one-time-code requests keyed by requestId. */
	pendingOneTimeCodes?: Map<string, PendingOneTimeCode>;
	/** Settle a one-time-code wait. The vault write/clear already happened in
	 *  the answering service; this only wakes the parked tool. */
	resolveOneTimeCode?(requestId: string, result: OneTimeCodeAskResult): boolean;
	/** Active browser hand-off requests keyed by requestId. */
	pendingBrowserHandoffs?: Map<string, PendingBrowserHandoff>;
	resolveBrowserHandoff?(requestId: string, decision: "done" | "decline"): boolean;
	/** Active per-use confirmations for saved cards/contacts, keyed by requestId. */
	pendingCredentialUses?: Map<string, PendingCredentialUse>;
	/** Settle a per-use confirmation ("allow" | "deny"); the fill itself runs in the tool. */
	resolveCredentialUse?(requestId: string, decision: CredentialUseDecision): boolean;
	/** Active mail-connect requests keyed by requestId. */
	pendingMailConnects: Map<string, PendingMailConnect>;
	/** Settle a mail-connect wait. The account write already happened
	 *  daemon-side (connect/connectOAuth) before this is called with
	 *  "connected"; this only wakes the parked tool. */
	resolveMailConnect(requestId: string, result: MailConnectResult): boolean;
	/** Recently settled requests (bounded TTL). A client that fetched a
	 *  snapshot before attaching its stream replays these to clear cards that
	 *  were resolved in the snapshot→subscribe window. */
	recentResolutions(): {
		approvals: RecentApprovalResolution[];
		asks: string[];
		secrets: string[];
		proxyApprovals: string[];
		connectors: string[];
		mailSends: string[];
		computerHandoffs: string[];
		oneTimeCodes: string[];
		browserHandoffs: string[];
		credentialUses: string[];
		mailConnects: string[];
	};
}

let counter = 0;

/** Default human-decision budget. A tool call parked on an approval must not
 *  wait forever when every client disconnects or the user walks away. */
export const DEFAULT_APPROVAL_TIMEOUT_MS = 10 * 60_000;

/** Default timeout for unattended runs (routine / webhook / delegation / channel):
 *  30 minutes before an unanswered approval automatically expires. */
export const DEFAULT_UNATTENDED_APPROVAL_TIMEOUT_MS = 30 * 60_000;

/** Environment variable overriding the unattended approval expiration window (ms). */
export const UNATTENDED_APPROVAL_TIMEOUT_ENV = "MUSEPI_UNATTENDED_APPROVAL_TIMEOUT_MS";

export function isUnattendedApprovalOrigin(origin: ApprovalRunOrigin | undefined): boolean {
	return origin !== undefined && origin !== "interactive";
}

export function resolveApprovalTimeoutMs(input: {
	origin?: ApprovalRunOrigin;
	explicitTimeoutMs?: number;
	unattendedTimeoutMs?: number;
	env?: Record<string, string | undefined>;
}): number {
	if (typeof input.explicitTimeoutMs === "number" && Number.isFinite(input.explicitTimeoutMs)) {
		return Math.max(0, Math.floor(input.explicitTimeoutMs));
	}
	if (isUnattendedApprovalOrigin(input.origin)) {
		if (typeof input.unattendedTimeoutMs === "number" && Number.isFinite(input.unattendedTimeoutMs)) {
			return Math.max(0, Math.floor(input.unattendedTimeoutMs));
		}
		const rawEnv = input.env?.[UNATTENDED_APPROVAL_TIMEOUT_ENV]?.trim();
		if (rawEnv) {
			const parsed = Number(rawEnv);
			if (Number.isFinite(parsed) && parsed >= 0) {
				return Math.floor(parsed);
			}
		}
		return DEFAULT_UNATTENDED_APPROVAL_TIMEOUT_MS;
	}
	if (input.origin === "interactive") {
		return 0;
	}
	return DEFAULT_APPROVAL_TIMEOUT_MS;
}

export interface ApprovalBridgeOptions {
	/** 0 disables the timeout (tests and deliberate always-wait setups). */
	timeoutMs?: number;
	/** Run origin for approvals on this bridge (interactive vs unattended). */
	origin?: ApprovalRunOrigin | (() => ApprovalRunOrigin);
	/** Custom expiration window (ms) for unattended approvals; defaults to 30 minutes. */
	unattendedTimeoutMs?: number | (() => number | undefined);
	/** Backstop grace after a caller-requested ask timeout before the bridge
	 *  cancels the pending ask itself. Defaults to ASK_TIMEOUT_GRACE_MS. */
	askTimeoutGraceMs?: number;
	/** Push a newly parked secret request to subscribers. */
	onSecretRequest?: (record: PendingSecret) => void;
	/** Called after a secret request settles, including the timeout cancel. */
	onSecretResolved?: (requestId: string) => void;
	/** Push a newly parked proxy access approval to subscribers. */
	onProxyApprovalRequest?: (record: PendingProxyApproval) => void;
	/** Called after a proxy approval settles, including timeout/cancel. */
	onProxyApprovalResolved?: (requestId: string) => void;
	/** Push a newly parked connector request to subscribers. */
	onConnectorRequest?: (record: PendingConnectorRequest) => void;
	/** Called after a connector request settles, including the timeout decline. */
	onConnectorResolved?: (requestId: string) => void;
	/** Push a newly parked mail-send confirmation to subscribers. */
	onMailSendRequest?: (record: PendingMailSend) => void;
	/** Called after a mail-send confirmation settles, including the timeout decline. */
	onMailSendResolved?: (requestId: string) => void;
	/** Push a newly parked computer hand-off to subscribers. */
	onComputerHandoffRequest?: (record: PendingComputerHandoff) => void;
	/** Called after a computer hand-off settles, including the timeout decline. */
	onComputerHandoffResolved?: (requestId: string) => void;
	/** Push a newly parked one-time-code request to subscribers. */
	onOneTimeCodeRequest?: (record: PendingOneTimeCode) => void;
	/** Called after a one-time-code request settles, including timeout cancel. */
	onOneTimeCodeResolved?: (requestId: string) => void;
	/** Push a newly parked browser hand-off to subscribers. */
	onBrowserHandoffRequest?: (record: PendingBrowserHandoff) => void;
	/** Called after a browser hand-off settles, including timeout decline. */
	onBrowserHandoffResolved?: (requestId: string) => void;
	/** Push a newly parked per-use card/contact confirmation to subscribers. */
	onCredentialUseRequest?: (record: PendingCredentialUse) => void;
	/** Called after a per-use confirmation settles, including timeout deny. */
	onCredentialUseResolved?: (requestId: string) => void;
	/** Push a newly parked mail-connect request to subscribers. */
	onMailConnectRequest?: (record: PendingMailConnect) => void;
	/** Called after a mail-connect request settles, including the timeout cancel. */
	onMailConnectResolved?: (requestId: string) => void;
	/**
	 * Automatic review for `tools.approvalMode: review` sessions.
	 *
	 * The wrapper calls this before it ever shows a card. Absent means the
	 * session has no reviewer — which reads as `manual`, so a review-mode
	 * session without one behaves exactly like `write`. That direction matters:
	 * a missing reviewer must never look like an approval.
	 */
	review?: ApprovalReviewer;
	/** Called after every settled approval so the host can write its audit row. */
	onAudited?: (record: ApprovalAuditRecord) => void;
	/**
	 * Persistent folder grants (#W360 item 1). Supplied only for sessions
	 * whose owner is a bot or a group: the bridge then (a) auto-approves a
	 * direct file-tool request fully covered by a stored grant, and
	 * (b) offers "always allow" on an escaping request by preparing the
	 * grant BEFORE settling allowed-once (two-phase: prepare validates,
	 * then the answer commits — a prepare failure leaves the card open).
	 * `owner()` is read lazily per request (the bridge is constructed
	 * before the live session exists); `null` means workbench — no grants.
	 */
	grants?: {
		owner(): { kind: "bot" | "group"; id: string } | null;
		/** Workspace roots a target inside of needs no grant (session cwd + owner dir). */
		roots(owner: { kind: "bot" | "group"; id: string }): string[];
		list(owner: { kind: "bot" | "group"; id: string }): ApprovalGrant[];
		prepare(
			owner: { kind: "bot" | "group"; id: string },
			dirs: string[],
		): Promise<{ verifySync(): boolean; commit(): Promise<void> }>;
	};
}

/** What the bridge needs from a reviewer. Structural, so tests pass a stub. */
export type ApprovalReviewer = (input: {
	tool: string;
	args: unknown;
	prompt: string;
	reason?: string;
	sessionId?: string;
	signal?: AbortSignal;
}) => Promise<{
	decision: "allow" | "reject" | "manual";
	reasonCode: ApprovalReasonCode;
	reason: string;
	riskLevel?: RiskLevel | null;
	authorization?: AuthorizationLevel | null;
	model?: string;
	hardFloor?: boolean;
	context?: ContextLine[];
}>;

export function createApprovalBridge(
	onRequest: (record: PendingApproval) => void,
	onAsk: (record: PendingAsk) => void,
	/** Called after an approval is settled. A second resolve on the same
	 *  request never reaches it (the record is already gone). */
	onResolved?: (requestId: string, approved: boolean, note?: string) => void,
	/** Called after an ask is settled, including a cancel (`answer: null`). */
	onAskResolved?: (requestId: string) => void,
	options: ApprovalBridgeOptions = {},
): ApprovalBridge {
	// `select()`'s own parameter is also named `options` (the choices list) —
	// capture the bridge options under a name the shadow cannot reach.
	const bridgeOptions = options;
	const pending = new Map<string, PendingApproval>();
	/** Tools allowed for the rest of this session (see `ApprovalBridge`). */
	const allowedTools = new Set<string>();
	const pendingAsks = new Map<string, PendingAsk>();
	const pendingSecrets = new Map<string, PendingSecret>();
	const pendingProxyApprovals = new Map<string, PendingProxyApproval>();
	const pendingConnectors = new Map<string, PendingConnectorRequest>();
	const pendingMailSends = new Map<string, PendingMailSend>();
	const pendingComputerHandoffs = new Map<string, PendingComputerHandoff>();
	const pendingOneTimeCodes = new Map<string, PendingOneTimeCode>();
	const pendingBrowserHandoffs = new Map<string, PendingBrowserHandoff>();
	const pendingCredentialUses = new Map<string, PendingCredentialUse>();
	const pendingMailConnects = new Map<string, PendingMailConnect>();
	const listeners = new Set<() => void>();
	const timeoutMs = options.timeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
	const askTimeoutGraceMs = options.askTimeoutGraceMs ?? ASK_TIMEOUT_GRACE_MS;
	const timers = new Map<string, ReturnType<typeof setTimeout>>();
	const recentApprovals = new Map<string, RecentApprovalResolution>();
	const recentAsks = new Map<string, number>();
	const recentSecrets = new Map<string, number>();
	const recentProxyApprovals = new Map<string, number>();
	const recentConnectors = new Map<string, number>();
	const recentMailSends = new Map<string, number>();
	const recentComputerHandoffs = new Map<string, number>();
	const recentOneTimeCodes = new Map<string, number>();
	const recentBrowserHandoffs = new Map<string, number>();
	const recentCredentialUses = new Map<string, number>();
	const recentMailConnects = new Map<string, number>();
	const RECENT_TTL_MS = 60_000;
	const RECENT_MAX = 64;
	const pruneRecent = (): void => {
		const cutoff = Date.now() - RECENT_TTL_MS;
		for (const [requestId, record] of recentApprovals) {
			if (record.at < cutoff) recentApprovals.delete(requestId);
		}
		for (const [requestId, at] of recentAsks) {
			if (at < cutoff) recentAsks.delete(requestId);
		}
		for (const [requestId, at] of recentSecrets) {
			if (at < cutoff) recentSecrets.delete(requestId);
		}
		for (const [requestId, at] of recentProxyApprovals) {
			if (at < cutoff) recentProxyApprovals.delete(requestId);
		}
		for (const [requestId, at] of recentConnectors) {
			if (at < cutoff) recentConnectors.delete(requestId);
		}
		for (const [requestId, at] of recentMailSends) {
			if (at < cutoff) recentMailSends.delete(requestId);
		}
		for (const [requestId, at] of recentComputerHandoffs) {
			if (at < cutoff) recentComputerHandoffs.delete(requestId);
		}
		for (const [requestId, at] of recentOneTimeCodes) {
			if (at < cutoff) recentOneTimeCodes.delete(requestId);
		}
		for (const [requestId, at] of recentBrowserHandoffs) {
			if (at < cutoff) recentBrowserHandoffs.delete(requestId);
		}
		for (const [requestId, at] of recentCredentialUses) {
			if (at < cutoff) recentCredentialUses.delete(requestId);
		}
		for (const [requestId, at] of recentMailConnects) {
			if (at < cutoff) recentMailConnects.delete(requestId);
		}
		while (recentApprovals.size > RECENT_MAX) {
			const oldest = recentApprovals.keys().next().value;
			if (oldest === undefined) break;
			recentApprovals.delete(oldest);
		}
		while (recentAsks.size > RECENT_MAX) {
			const oldest = recentAsks.keys().next().value;
			if (oldest === undefined) break;
			recentAsks.delete(oldest);
		}
		while (recentSecrets.size > RECENT_MAX) {
			const oldest = recentSecrets.keys().next().value;
			if (oldest === undefined) break;
			recentSecrets.delete(oldest);
		}
		while (recentProxyApprovals.size > RECENT_MAX) {
			const oldest = recentProxyApprovals.keys().next().value;
			if (oldest === undefined) break;
			recentProxyApprovals.delete(oldest);
		}
		while (recentConnectors.size > RECENT_MAX) {
			const oldest = recentConnectors.keys().next().value;
			if (oldest === undefined) break;
			recentConnectors.delete(oldest);
		}
		while (recentMailSends.size > RECENT_MAX) {
			const oldest = recentMailSends.keys().next().value;
			if (oldest === undefined) break;
			recentMailSends.delete(oldest);
		}
		while (recentComputerHandoffs.size > RECENT_MAX) {
			const oldest = recentComputerHandoffs.keys().next().value;
			if (oldest === undefined) break;
			recentComputerHandoffs.delete(oldest);
		}
		while (recentOneTimeCodes.size > RECENT_MAX) {
			const oldest = recentOneTimeCodes.keys().next().value;
			if (oldest === undefined) break;
			recentOneTimeCodes.delete(oldest);
		}
		while (recentBrowserHandoffs.size > RECENT_MAX) {
			const oldest = recentBrowserHandoffs.keys().next().value;
			if (oldest === undefined) break;
			recentBrowserHandoffs.delete(oldest);
		}
		while (recentCredentialUses.size > RECENT_MAX) {
			const oldest = recentCredentialUses.keys().next().value;
			if (oldest === undefined) break;
			recentCredentialUses.delete(oldest);
		}
		while (recentMailConnects.size > RECENT_MAX) {
			const oldest = recentMailConnects.keys().next().value;
			if (oldest === undefined) break;
			recentMailConnects.delete(oldest);
		}
	};
	const rememberApproval = (requestId: string, approved: boolean, note?: string): void => {
		recentApprovals.set(requestId, { requestId, approved, ...(note ? { note } : {}), at: Date.now() });
		pruneRecent();
	};
	const rememberAsk = (requestId: string): void => {
		recentAsks.set(requestId, Date.now());
		pruneRecent();
	};
	const rememberSecret = (requestId: string): void => {
		recentSecrets.set(requestId, Date.now());
		pruneRecent();
	};
	const rememberProxyApproval = (requestId: string): void => {
		recentProxyApprovals.set(requestId, Date.now());
		pruneRecent();
	};
	const rememberConnector = (requestId: string): void => {
		recentConnectors.set(requestId, Date.now());
		pruneRecent();
	};
	const rememberMailSend = (requestId: string): void => {
		recentMailSends.set(requestId, Date.now());
		pruneRecent();
	};
	const rememberComputerHandoff = (requestId: string): void => {
		recentComputerHandoffs.set(requestId, Date.now());
		pruneRecent();
	};
	const rememberOneTimeCode = (requestId: string): void => {
		recentOneTimeCodes.set(requestId, Date.now());
		pruneRecent();
	};
	const rememberBrowserHandoff = (requestId: string): void => {
		recentBrowserHandoffs.set(requestId, Date.now());
		pruneRecent();
	};
	const rememberCredentialUse = (requestId: string): void => {
		recentCredentialUses.set(requestId, Date.now());
		pruneRecent();
	};
	const rememberMailConnect = (requestId: string): void => {
		recentMailConnects.set(requestId, Date.now());
		pruneRecent();
	};
	const notifyApprovals = (): void => {
		for (const listener of listeners) listener();
	};

	/**
	 * 写下一条审计。宿主侧只关心"终态是什么"，行本身由 `onAudited` 落盘。
	 *
	 * 为什么审计写在桥里而不是宿主里：桥是唯一知道"这次审批真正怎么结束"
	 * 的地方——超时、用户点了什么、模型判了什么，都在它的 settle 路径上。
	 * 让宿主去猜只会让账本与事实分叉。
	 */
	const audit = (input: {
		id: string;
		tool: string;
		outcome: ApprovalTerminalOutcome;
		reasonCode: ApprovalReasonCode;
		reason: string;
		riskLevel?: RiskLevel | null;
		authorization?: AuthorizationLevel | null;
		model?: string;
		note?: string;
	}): void => {
		options.onAudited?.({
			id: input.id,
			tool: input.tool,
			at: Date.now(),
			outcome: input.outcome,
			reasonCode: input.reasonCode,
			reason: input.reason,
			...(input.riskLevel ? { riskLevel: input.riskLevel } : {}),
			...(input.authorization ? { authorization: input.authorization } : {}),
			...(input.model ? { model: input.model } : {}),
			...(input.note ? { note: input.note } : {}),
		});
	};

	const makeAskId = (): string => `daemon-ask-${Date.now()}-${++counter}`;
	const clearTimer = (requestId: string): void => {
		const timer = timers.get(requestId);
		if (timer !== undefined) clearTimeout(timer);
		timers.delete(requestId);
	};
	/** Arm the pending-request timer. `ms` overrides the bridge-global budget
	 *  (per-request ask timeouts arm their backstop at timeout + grace, so a
	 *  live GUI always answers first); omitted uses the global timeoutMs. */
	const armTimeout = (requestId: string, onTimeout: () => void, ms?: number): void => {
		const effective = ms ?? timeoutMs;
		if (effective <= 0) return;
		const timer = setTimeout(() => {
			timers.delete(requestId);
			onTimeout();
		}, effective);
		timer.unref?.();
		timers.set(requestId, timer);
	};
	const askBackstopMs = (record: PendingAsk): number | undefined =>
		record.timeoutMs && record.timeoutMs > 0 ? record.timeoutMs + askTimeoutGraceMs : undefined;

	const uiContext: ExtensionUIContext &
		AgentSecretUIContext &
		AgentSecretProxyApprovalUIContext &
		ConnectorRequestUIContext &
		AgentMailUIContext &
		ComputerHandoffUIContext &
		OneTimeCodeUIContext &
		BrowserHandoffUIContext &
		CredentialUseUIContext = {
		// A page that holds the turn is answered through the GUI's widget card.
		widgetAnswers: true,
		// The approval gate awaits this exact select; any OTHER select (ask
		// tool questions, plan pickers) routes to the GUI ask card.
		async select(title, options, dialogOptions) {
			const labels = options.map(o => (typeof o === "string" ? o : (o.label ?? "")));
			// The caller states intent; the labels are display text and may be in any
			// language. Sniffing "Approve"/"Deny" made translating them a breaking
			// change — a translated approval would have arrived as an ordinary ask.
			if (dialogOptions?.purpose !== "approval") {
				if (dialogOptions?.signal?.aborted) return undefined;
				const requestId = makeAskId();
				const { promise, resolve } = Promise.withResolvers<string | undefined>();
				const disabledIndices = sanitizeDisabledIndices(dialogOptions?.disabledIndices, labels.length);
				const record: PendingAsk = {
					requestId,
					title,
					options: labels,
					multi: false,
					mode: "select",
					questions: null,
					...(dialogOptions?.timeout && dialogOptions.timeout > 0 ? { timeoutMs: dialogOptions.timeout } : {}),
					...(dialogOptions?.initialIndex !== undefined ? { initialIndex: dialogOptions.initialIndex } : {}),
					...(dialogOptions?.helpText ? { helpText: dialogOptions.helpText } : {}),
					...(disabledIndices ? { disabledIndices } : {}),
					resolve: (answer: PendingAskAnswer) => {
						if (!pendingAsks.has(requestId)) return;
						pendingAsks.delete(requestId);
						// select/input paths only ever answer with a single label.
						resolve(typeof answer === "string" && answer.length > 0 ? answer : undefined);
					},
				};
				pendingAsks.set(requestId, record);
				armTimeout(
					requestId,
					() => {
						if (!pendingAsks.has(requestId)) return;
						dialogOptions?.onTimeout?.();
						record.resolve(undefined);
						onAskResolved?.(requestId);
						rememberAsk(requestId);
						notifyApprovals();
					},
					askBackstopMs(record),
				);
				const onAbort = (): void => {
					if (!pendingAsks.has(requestId)) return;
					clearTimer(requestId);
					record.resolve(undefined);
					onAskResolved?.(requestId);
					rememberAsk(requestId);
					notifyApprovals();
				};
				dialogOptions?.signal?.addEventListener("abort", onAbort, { once: true });
				onAsk(record);
				notifyApprovals();
				return await promise;
			}
			const isOnceOnly = dialogOptions?.onceOnly === true;
			// A tool this session already allowed answers without a card unless the
			// action carries a onceOnly safety ceiling. The decision is still recorded
			// so the transcript shows why it passed.
			const allowedTool = extractApprovalToolName(title, dialogOptions?.toolName);
			if (!isOnceOnly && allowedTool && allowedTools.has(allowedTool)) {
				rememberApproval(`session-allow-${allowedTool}`, true, "allowed for this session");
				return "Approve";
			}
			// Folder grants (#W360 item 1): a direct bot/group file-tool request
			// whose every target already sits under a stored grant settles
			// without a card. Anything uncovered falls through to the card,
			// carrying an always-allow offer for the escaping dirs. Skipped for
			// onceOnly actions so persistent grants never bypass per-call consent.
			const grantOwner = !isOnceOnly ? (bridgeOptions.grants?.owner() ?? null) : null;
			const grantTool = allowedTool ?? "";
			const grantTargets =
				grantOwner && GRANTABLE_FILE_TOOLS.has(grantTool)
					? fileToolTargetPaths(grantTool, dialogOptions?.toolArgs)
					: [];
			const realpathOrSelf = (p: string): string => {
				try {
					return realpathSync(p);
				} catch {
					return p;
				}
			};
			const grantCwd = grantOwner ? (bridgeOptions.grants?.roots(grantOwner)?.[0] ?? "") : "";
			const normalizedTargets = grantTargets
				.map(target => normalizeGrantTarget(target, grantCwd, realpathOrSelf))
				.filter((target): target is string => target !== null);
			let alwaysOffer: { dirs: string[]; scope: "bot" | "group"; roomId?: string } | undefined;
			if (grantOwner && normalizedTargets.length > 0) {
				const stored = bridgeOptions.grants!.list(grantOwner);
				const covered = normalizedTargets.every(target =>
					stored.some(
						grant =>
							grant.scope === grantOwner.kind &&
							(grant.scope === "bot" || grant.roomId === grantOwner.id) &&
							dirContains(grant.dir, target),
					),
				);
				if (covered) {
					rememberApproval(`grant-allow-${grantTool}`, true, "allowed by folder grant");
					audit({
						id: `grant-allow-${grantTool}`,
						tool: grantTool,
						outcome: "allowed-once",
						reasonCode: "policy-allowed",
						reason: "allowed by a persistent folder grant",
					});
					return "Approve";
				}
				const roots = bridgeOptions.grants!.roots(grantOwner);
				const escaping = [
					...new Set(
						normalizedTargets
							.map(target => (isInsideRoots(target, roots) ? null : path.dirname(target)))
							.filter((dir): dir is string => dir !== null),
					),
				];
				if (escaping.length > 0) {
					alwaysOffer = {
						dirs: escaping,
						scope: grantOwner.kind,
						...(grantOwner.kind === "group" ? { roomId: grantOwner.id } : {}),
					};
				}
			}
			const currentOrigin =
				typeof bridgeOptions.origin === "function" ? bridgeOptions.origin() : bridgeOptions.origin;
			const configuredUnattendedTimeoutMs =
				typeof bridgeOptions.unattendedTimeoutMs === "function"
					? bridgeOptions.unattendedTimeoutMs()
					: bridgeOptions.unattendedTimeoutMs;
			const approvalTimeoutMs = resolveApprovalTimeoutMs({
				origin: currentOrigin,
				explicitTimeoutMs: bridgeOptions.timeoutMs,
				unattendedTimeoutMs: configuredUnattendedTimeoutMs,
				env: process.env,
			});
			const now = Date.now();
			const expiresAt = approvalTimeoutMs > 0 ? now + approvalTimeoutMs : undefined;
			const requestId = `daemon-approval-${now}-${++counter}`;
			const { promise, resolve } = Promise.withResolvers<{ approved: boolean; note?: string }>();
			// Prefer structured `dialogOptions.toolName` over parsing localized prompt text.
			const record: PendingApproval = {
				requestId,
				tool: allowedTool ?? "unknown",
				prompt: title,
				args: dialogOptions?.toolArgs,
				...(currentOrigin ? { origin: currentOrigin } : {}),
				...(expiresAt !== undefined ? { expiresAt } : {}),
				...(isOnceOnly ? { onceOnly: true } : {}),
				...(alwaysOffer ? { alwaysAllow: alwaysOffer } : {}),
				...(dialogOptions?.review ? { review: dialogOptions.review } : {}),
				...(alwaysOffer && grantOwner && bridgeOptions.grants
					? { prepareAlways: () => bridgeOptions.grants!.prepare(grantOwner, alwaysOffer.dirs) }
					: {}),
				resolve: (approved: boolean, note?: string) => {
					if (!pending.has(requestId)) return;
					pending.delete(requestId);
					notifyApprovals();
					resolve(note ? { approved, note } : { approved });
				},
			};
			pending.set(requestId, record);
			if (approvalTimeoutMs > 0) {
				armTimeout(
					requestId,
					() => {
						if (!pending.has(requestId)) return;
						record.expiredSettled = true;
						const unattended = isUnattendedApprovalOrigin(currentOrigin);
						const note = unattended ? "unattended approval expired" : "approval timed out";
						record.resolve(false, note);
						onResolved?.(requestId, false, note);
						rememberApproval(requestId, false, note);
						audit({
							id: requestId,
							tool: record.tool,
							outcome: unattended ? "expired" : "cancelled",
							reasonCode: unattended ? "unattended-expired" : "timeout",
							reason: unattended ? copyFor("unattended-expired") : "the approval request timed out",
						});
					},
					approvalTimeoutMs,
				);
			}
			onRequest(record);
			notifyApprovals();
			const answer = await promise;
			// Audit the human decision once, on the settle path, so the panel can
			// answer "who decided this" for every request that ever showed a card.
			// The always-allow and timeout/expiry paths already wrote their own terminal row.
			if (!record.alwaysSettled && !record.expiredSettled)
				audit({
					id: requestId,
					tool: record.tool,
					outcome: answer.approved ? "allowed-once" : "rejected",
					reasonCode: answer.approved ? "policy-manual" : "policy-denied",
					reason: answer.approved ? "you approved this action once" : "you denied this action",
					...(answer.note ? { note: answer.note } : {}),
				});
			if (!answer.approved && answer.note) {
				// The label contract has no room for a reason, so a noted denial
				// travels as the rejection error instead: the wrapper's catch
				// emits it as the resolved reason and rethrows it, which is the
				// message the agent actually reads.
				throw new Error(`Tool call denied by user: ${record.tool}\n\nUser note: ${answer.note}`);
			}
			return answer.approved ? "Approve" : "Deny";
		},
		// Automatic review: the wrapper asks before it shows a card. The result is
		// a *decision*, never an implicit approval — `manual` means "open the
		// card", and a reviewer that throws is turned into `manual` here rather
		// than propagating, because a broken reviewer must degrade to the human
		// path, not to a failed tool call.
		async reviewApproval(input) {
			const reviewer = options.review;
			if (!reviewer) {
				return {
					decision: "manual" as const,
					reasonCode: "model-unavailable" as const,
					reason: copyFor("model-unavailable"),
				};
			}
			const reviewId = `daemon-review-${Date.now()}-${++counter}`;
			let result: Awaited<ReturnType<ApprovalReviewer>>;
			try {
				result = await reviewer({
					tool: input.tool,
					args: input.args,
					prompt: input.prompt,
					...(input.reason ? { reason: input.reason } : {}),
					...(input.signal ? { signal: input.signal } : {}),
				});
			} catch (error) {
				const code = (error as { code?: ApprovalReasonCode })?.code ?? "model-failed";
				audit({
					id: reviewId,
					tool: input.tool,
					outcome: "manual",
					reasonCode: code,
					reason: copyFor(code),
				});
				return { decision: "manual" as const, reasonCode: code, reason: copyFor(code) };
			}
			const outcome: ApprovalTerminalOutcome =
				result.decision === "allow" ? "allowed-once" : result.decision === "reject" ? "rejected" : "manual";
			audit({
				id: reviewId,
				tool: input.tool,
				outcome,
				reasonCode: result.reasonCode,
				reason: result.reason || copyFor(result.reasonCode),
				...(result.riskLevel ? { riskLevel: result.riskLevel } : {}),
				...(result.authorization ? { authorization: result.authorization } : {}),
				...(result.model ? { model: result.model } : {}),
			});
			return {
				decision: result.decision,
				reasonCode: result.reasonCode,
				reason: result.reason || copyFor(result.reasonCode),
				...(result.riskLevel !== undefined ? { riskLevel: result.riskLevel } : {}),
				...(result.model ? { model: result.model } : {}),
				...(result.hardFloor ? { hardFloor: true } : {}),
			};
		},
		confirm: () => Promise.resolve(false),
		// Generic ask path: `ui.input` (custom text for "Other", direct
		// prompts) — send an ask-request and wait for session.askAnswer.
		async input(title, _placeholder, dialogOptions) {
			if (dialogOptions?.signal?.aborted) return undefined;
			const requestId = makeAskId();
			const { promise, resolve } = Promise.withResolvers<string | undefined>();
			const record: PendingAsk = {
				requestId,
				title,
				options: null,
				multi: false,
				mode: "input",
				questions: null,
				...(dialogOptions?.timeout && dialogOptions.timeout > 0 ? { timeoutMs: dialogOptions.timeout } : {}),
				...(dialogOptions?.helpText ? { helpText: dialogOptions.helpText } : {}),
				resolve: (answer: PendingAskAnswer) => {
					if (!pendingAsks.has(requestId)) return;
					pendingAsks.delete(requestId);
					resolve(typeof answer === "string" && answer.length > 0 ? answer : undefined);
				},
			};
			pendingAsks.set(requestId, record);
			armTimeout(
				requestId,
				() => {
					if (!pendingAsks.has(requestId)) return;
					dialogOptions?.onTimeout?.();
					record.resolve(undefined);
					onAskResolved?.(requestId);
					rememberAsk(requestId);
					notifyApprovals();
				},
				askBackstopMs(record),
			);
			const onAbort = (): void => {
				if (!pendingAsks.has(requestId)) return;
				clearTimer(requestId);
				record.resolve(undefined);
				onAskResolved?.(requestId);
				rememberAsk(requestId);
				notifyApprovals();
			};
			dialogOptions?.signal?.addEventListener("abort", onAbort, { once: true });
			onAsk(record);
			notifyApprovals();
			return await promise;
		},
		notify: () => {},
		onTerminalInput: () => () => {},
		setStatus: () => {},
		setWorkingMessage: () => {},
		setWidget: () => {},
		setFooter: () => {},
		setHeader: () => {},
		setTitle: () => {},
		custom: () => Promise.resolve(undefined as never),
		// Rich multi-question ask dialog (TUI askDialog parity): the GUI card
		// renders each question as a tab plus a Submit tab; the answer is the
		// full ExtensionAskDialogResult (submit per-question results, or chat
		// redirect), undefined cancels.
		async askDialog(questions, dialogOptions) {
			const requestId = makeAskId();
			const { promise, resolve } = Promise.withResolvers<ExtensionAskDialogResult | undefined>();
			const record: PendingAsk = {
				requestId,
				title: questions[0]?.question ?? "询问",
				options: null,
				multi: false,
				mode: "dialog",
				questions,
				...(dialogOptions?.timeout && dialogOptions.timeout > 0 ? { timeoutMs: dialogOptions.timeout } : {}),
				...(dialogOptions?.helpText ? { helpText: dialogOptions.helpText } : {}),
				resolve: (answer: PendingAskAnswer) => {
					if (!pendingAsks.has(requestId)) return;
					pendingAsks.delete(requestId);
					// dialog mode answers are always ExtensionAskDialogResult
					// (submit/chat) or undefined (cancel) — never a bare string.
					resolve(typeof answer === "string" || Array.isArray(answer) ? undefined : answer);
				},
			};
			pendingAsks.set(requestId, record);
			// The GUI owns the countdown and submits fallback answers at the
			// deadline (TUI parity); this arm is the backstop for a dead GUI.
			armTimeout(
				requestId,
				() => {
					if (!pendingAsks.has(requestId)) return;
					dialogOptions?.onTimeout?.();
					record.resolve(undefined);
					onAskResolved?.(requestId);
					rememberAsk(requestId);
					notifyApprovals();
				},
				askBackstopMs(record),
			);
			onAsk(record);
			notifyApprovals();
			return await promise;
		},
		async requestSecret(request: AgentSecretRequest) {
			const requestId = `daemon-secret-${Date.now()}-${++counter}`;
			const { promise, resolve } = Promise.withResolvers<AgentSecretAnswer | undefined>();
			const record: PendingSecret = {
				requestId,
				name: request.name,
				purpose: request.purpose,
				kind: request.kind,
				delivery: request.delivery ?? "env",
				...(request.http ? { http: request.http } : {}),
				...(request.proxy ? { proxy: request.proxy } : {}),
				...(request.site ? { site: request.site } : {}),
				...(request.helpUrl ? { helpUrl: request.helpUrl } : {}),
				...(request.extraFields?.length ? { extraFields: request.extraFields } : {}),
				...(request.alsoOn?.length ? { alsoOn: request.alsoOn } : {}),
				...(request.billingContacts?.length ? { billingContacts: request.billingContacts } : {}),
				...(request.billing ? { billing: request.billing } : {}),
				...(request.botId ? { botId: request.botId } : {}),
				...(request.botName ? { botName: request.botName } : {}),
				...(request.providerHint ? { providerHint: request.providerHint } : {}),
				...(request.alternatives?.length ? { alternatives: request.alternatives } : {}),
				...(request.workspace ? { workspace: request.workspace } : {}),
				resolve: answer => {
					if (!pendingSecrets.has(requestId)) return;
					pendingSecrets.delete(requestId);
					notifyApprovals();
					resolve(answer);
				},
			};
			pendingSecrets.set(requestId, record);
			armTimeout(requestId, () => {
				// Walking away is a cancel, never an implicit save.
				if (!pendingSecrets.has(requestId)) return;
				record.resolve({ action: "cancel" });
				options.onSecretResolved?.(requestId);
				rememberSecret(requestId);
			});
			options.onSecretRequest?.(record);
			notifyApprovals();
			return await promise;
		},
		async requestSecretProxyApproval(request: SecretProxyApprovalRequest) {
			const requestId = `daemon-proxy-${Date.now()}-${++counter}`;
			const { promise, resolve } = Promise.withResolvers<SecretProxyApprovalResult>();
			let settled = false;
			const onAbort = (): void => settle("cancelled");
			const settle = (decision: SecretProxyApprovalDecision): void => {
				if (settled) return;
				settled = true;
				clearTimer(requestId);
				if (pendingProxyApprovals.has(requestId)) {
					pendingProxyApprovals.delete(requestId);
				}
				request.signal?.removeEventListener("abort", onAbort);
				notifyApprovals();
				options.onProxyApprovalResolved?.(requestId);
				rememberProxyApproval(requestId);
				resolve({ decision, approvalId: requestId });
			};
			const record: PendingProxyApproval = {
				requestId,
				grantId: request.grantId,
				sessionId: request.sessionId,
				...(request.botId ? { botId: request.botId } : {}),
				...(request.botName ? { botName: request.botName } : {}),
				entryName: request.entryName,
				...(request.purpose ? { purpose: request.purpose } : {}),
				method: request.method,
				host: request.host,
				path: request.path,
				proposedRule: {
					host: request.proposedRule.host,
					pathPrefix: request.proposedRule.pathPrefix,
					methods: [...request.proposedRule.methods],
				},
				timeoutMs: request.timeoutMs,
				createdAt: Date.now(),
				resolve: decision => settle(decision),
			};
			pendingProxyApprovals.set(requestId, record);
			armTimeout(
				requestId,
				() => {
					if (!pendingProxyApprovals.has(requestId)) return;
					settle("timeout");
				},
				Math.max(1, Math.floor(request.timeoutMs > 0 ? request.timeoutMs : 120_000)),
			);
			if (request.signal?.aborted) {
				settle("cancelled");
			} else {
				request.signal?.addEventListener("abort", onAbort, { once: true });
			}
			options.onProxyApprovalRequest?.(record);
			notifyApprovals();
			return await promise;
		},
		async requestConnector(ask) {
			const requestId = `daemon-connector-${Date.now()}-${++counter}`;
			const { promise, resolve } = Promise.withResolvers<"connect" | "decline">();
			const record: PendingConnectorRequest = {
				requestId,
				id: ask.id,
				name: ask.name,
				purpose: ask.purpose,
				authMode: ask.authMode,
				resolve: decision => {
					if (!pendingConnectors.has(requestId)) return;
					pendingConnectors.delete(requestId);
					notifyApprovals();
					resolve(decision);
				},
			};
			pendingConnectors.set(requestId, record);
			armTimeout(requestId, () => {
				// Walking away is a decline, never an implicit connect.
				if (!pendingConnectors.has(requestId)) return;
				record.resolve("decline");
				options.onConnectorResolved?.(requestId);
				rememberConnector(requestId);
			});
			options.onConnectorRequest?.(record);
			notifyApprovals();
			return await promise;
		},
		async requestMailSend(request) {
			const requestId = `daemon-mail-${Date.now()}-${++counter}`;
			const { promise, resolve } = Promise.withResolvers<"send" | "decline">();
			const record: PendingMailSend = {
				requestId,
				accountKind: request.accountKind,
				from: request.from,
				to: request.to,
				subject: request.subject,
				text: request.text,
				...(request.tag ? { tag: request.tag } : {}),
				attachmentNames: request.attachmentNames,
				...(request.botId ? { botId: request.botId } : {}),
				resolve: decision => {
					if (!pendingMailSends.has(requestId)) return;
					pendingMailSends.delete(requestId);
					notifyApprovals();
					resolve(decision);
				},
			};
			pendingMailSends.set(requestId, record);
			armTimeout(requestId, () => {
				// Walking away is a decline, never an implicit send.
				if (!pendingMailSends.has(requestId)) return;
				record.resolve("decline");
				options.onMailSendResolved?.(requestId);
				rememberMailSend(requestId);
			});
			options.onMailSendRequest?.(record);
			notifyApprovals();
			return await promise;
		},
		async requestComputerHandoff(request) {
			const requestId = `daemon-handoff-${Date.now()}-${++counter}`;
			const { promise, resolve } = Promise.withResolvers<"done" | "decline">();
			const record: PendingComputerHandoff = {
				requestId,
				reason: request.reason,
				...(request.botId ? { botId: request.botId } : {}),
				resolve: decision => {
					if (!pendingComputerHandoffs.has(requestId)) return;
					pendingComputerHandoffs.delete(requestId);
					notifyApprovals();
					resolve(decision);
				},
			};
			pendingComputerHandoffs.set(requestId, record);
			armTimeout(requestId, () => {
				// Walking away hands control straight back: the bot resumes
				// knowing the step was not done for it.
				if (!pendingComputerHandoffs.has(requestId)) return;
				record.resolve("decline");
				options.onComputerHandoffResolved?.(requestId);
				rememberComputerHandoff(requestId);
			});
			options.onComputerHandoffRequest?.(record);
			notifyApprovals();
			return await promise;
		},
		async requestOneTimeCode(ask) {
			// A new request replaces any held code or pending request for the same owner.
			getOneTimeCodeVault().clear(ask.ownerKey);
			for (const [oldId, old] of [...pendingOneTimeCodes]) {
				if (old.ownerKey !== ask.ownerKey) continue;
				clearTimer(oldId);
				// record.resolve removes itself from the map; deleting first would
				// make its has() guard return early and strand the parked tool.
				old.resolve({ status: "cancelled" });
				options.onOneTimeCodeResolved?.(oldId);
				rememberOneTimeCode(oldId);
			}
			const requestId = `daemon-code-${Date.now()}-${++counter}`;
			const { promise, resolve } = Promise.withResolvers<OneTimeCodeAskResult>();
			const record: PendingOneTimeCode = {
				requestId,
				purpose: ask.purpose,
				origin: ask.origin,
				ownerKey: ask.ownerKey,
				...(ask.botId ? { botId: ask.botId } : {}),
				resolve: result => {
					if (!pendingOneTimeCodes.has(requestId)) return;
					pendingOneTimeCodes.delete(requestId);
					notifyApprovals();
					resolve(result);
				},
			};
			pendingOneTimeCodes.set(requestId, record);
			armTimeout(requestId, () => {
				if (!pendingOneTimeCodes.has(requestId)) return;
				record.resolve({ status: "cancelled" });
				options.onOneTimeCodeResolved?.(requestId);
				rememberOneTimeCode(requestId);
			});
			options.onOneTimeCodeRequest?.(record);
			notifyApprovals();
			return await promise;
		},
		async requestBrowserHandoff(ask) {
			const requestId = `daemon-browser-handoff-${Date.now()}-${++counter}`;
			const { promise, resolve } = Promise.withResolvers<"done" | "decline">();
			const record: PendingBrowserHandoff = {
				requestId,
				reason: ask.reason,
				...(ask.origin ? { origin: ask.origin } : {}),
				...(ask.botId ? { botId: ask.botId } : {}),
				resolve: decision => {
					if (!pendingBrowserHandoffs.has(requestId)) return;
					pendingBrowserHandoffs.delete(requestId);
					notifyApprovals();
					resolve(decision);
				},
			};
			pendingBrowserHandoffs.set(requestId, record);
			armTimeout(requestId, () => {
				// Walking away leaves the step undone: decline, never an implicit done.
				if (!pendingBrowserHandoffs.has(requestId)) return;
				record.resolve("decline");
				options.onBrowserHandoffResolved?.(requestId);
				rememberBrowserHandoff(requestId);
			});
			options.onBrowserHandoffRequest?.(record);
			notifyApprovals();
			return await promise;
		},
		async requestCredentialUse(ask: CredentialUseAsk) {
			// A fresh record every time: nothing is cached and there is no
			// "always allow", so the person confirms each card/contact fill.
			const requestId = `daemon-credential-use-${Date.now()}-${++counter}`;
			const { promise, resolve } = Promise.withResolvers<CredentialUseDecision>();
			const record: PendingCredentialUse = {
				requestId,
				kind: ask.kind,
				name: ask.name,
				origin: ask.origin,
				summary: ask.summary,
				fields: [...ask.fields],
				...(ask.botId ? { botId: ask.botId } : {}),
				resolve: decision => {
					if (!pendingCredentialUses.has(requestId)) return;
					pendingCredentialUses.delete(requestId);
					notifyApprovals();
					resolve(decision);
				},
			};
			pendingCredentialUses.set(requestId, record);
			armTimeout(requestId, () => {
				// Walking away or a dead client is a deny, never an implicit allow.
				if (!pendingCredentialUses.has(requestId)) return;
				record.resolve("deny");
				options.onCredentialUseResolved?.(requestId);
				rememberCredentialUse(requestId);
			});
			options.onCredentialUseRequest?.(record);
			notifyApprovals();
			return await promise;
		},
		async requestMailConnect(request) {
			const requestId = `daemon-mail-connect-${Date.now()}-${++counter}`;
			const { promise, resolve } = Promise.withResolvers<MailConnectResult>();
			const record: PendingMailConnect = {
				requestId,
				mode: request.mode,
				...(request.provider ? { provider: request.provider } : {}),
				...(request.kind ? { kind: request.kind } : {}),
				...(request.botId ? { botId: request.botId } : {}),
				...(request.clientId ? { clientId: request.clientId } : {}),
				resolve: result => {
					if (!pendingMailConnects.has(requestId)) return;
					pendingMailConnects.delete(requestId);
					notifyApprovals();
					resolve(result);
				},
			};
			pendingMailConnects.set(requestId, record);
			armTimeout(requestId, () => {
				// Walking away cancels the connect; nothing was stored.
				if (!pendingMailConnects.has(requestId)) return;
				record.resolve({ status: "cancelled" });
				options.onMailConnectResolved?.(requestId);
				rememberMailConnect(requestId);
			});
			options.onMailConnectRequest?.(record);
			notifyApprovals();
			return await promise;
		},
		setEditorText: () => {},
		pasteToEditor: () => {},
		getEditorText: () => "",
		editor: () => Promise.resolve(undefined),
		addAutocompleteProvider: () => {},
		setEditorComponent: () => {},
		theme: {} as Theme,
		getAllThemes: () => Promise.resolve([]),
		getTheme: () => Promise.resolve(undefined),
		setTheme: () => Promise.resolve({ success: false, error: "no UI" }),
		getToolsExpanded: () => false,
		setToolsExpanded: () => {},
	};

	return {
		uiContext,
		pending,
		allowedTools,
		resolve(requestId, approved, note) {
			const record = pending.get(requestId);
			if (!record) return false;
			// An always-allow answer in its prepare phase owns the record:
			// plain approve/deny are refused until it settles or fails.
			if (record.answering) return false;
			// The record's own resolve() deletes from pending before settling
			// the select promise (double-resolve guard lives there).
			clearTimer(requestId);
			record.resolve(approved, note);
			onResolved?.(requestId, approved, note);
			rememberApproval(requestId, approved, note);
			return true;
		},
		async resolveAlways(requestId) {
			const record = pending.get(requestId);
			if (record?.onceOnly || !record?.alwaysAllow || typeof record.prepareAlways !== "function") {
				throw Object.assign(new Error("Always allow is not available for this request"), { code: "bot/refused" });
			}
			if (record.answering) {
				throw Object.assign(new Error("This approval is no longer open"), { code: "bot/stale" });
			}
			record.answering = true;
			let prepared: Awaited<ReturnType<NonNullable<PendingApproval["prepareAlways"]>>>;
			try {
				prepared = await record.prepareAlways();
			} catch (error) {
				record.answering = false;
				throw error;
			}
			if (!pending.has(requestId)) {
				throw Object.assign(new Error("This approval is no longer open"), { code: "bot/stale" });
			}
			if (!prepared.verifySync()) {
				record.answering = false;
				throw Object.assign(new Error("Always allow is not available for this request"), {
					code: "bot/refused",
				});
			}
			record.answering = false;
			record.alwaysSettled = true;
			clearTimer(requestId);
			record.resolve(true);
			onResolved?.(requestId, true);
			rememberApproval(requestId, true, "allowed by folder grant (always allow)");
			audit({
				id: requestId,
				tool: record.tool,
				outcome: "allowed-once",
				reasonCode: "policy-allowed",
				reason: "allowed by a persistent folder grant (always allow)",
			});
			await prepared.commit();
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		pendingAsks,
		resolveAsk(requestId, answer) {
			const record = pendingAsks.get(requestId);
			if (!record) return false;
			// dialog mode: the full ExtensionAskDialogResult (submit with
			// per-question results, or chat redirect); null/undefined cancels.
			// select/input modes: a single label/text; null/empty cancels.
			const choice: PendingAskAnswer =
				record.mode === "dialog"
					? (answer ?? undefined)
					: typeof answer === "string" && answer.length > 0
						? answer
						: undefined;
			clearTimer(requestId);
			record.resolve(choice);
			onAskResolved?.(requestId);
			rememberAsk(requestId);
			notifyApprovals();
			return true;
		},
		pendingSecrets,
		pendingProxyApprovals,
		resolveSecret(requestId, action, picked) {
			const record = pendingSecrets.get(requestId);
			if (!record) return false;
			clearTimer(requestId);
			record.resolve({ action, ...(picked ? { picked } : {}) });
			options.onSecretResolved?.(requestId);
			rememberSecret(requestId);
			return true;
		},
		resolveProxyApproval(requestId, decision) {
			const record = pendingProxyApprovals.get(requestId);
			if (!record) return false;
			record.resolve(decision);
			return true;
		},
		pendingConnectors,
		resolveConnector(requestId, decision) {
			const record = pendingConnectors.get(requestId);
			if (!record) return false;
			clearTimer(requestId);
			record.resolve(decision);
			options.onConnectorResolved?.(requestId);
			rememberConnector(requestId);
			return true;
		},
		pendingMailSends,
		resolveMailSend(requestId, decision) {
			const record = pendingMailSends.get(requestId);
			if (!record) return false;
			clearTimer(requestId);
			record.resolve(decision);
			options.onMailSendResolved?.(requestId);
			rememberMailSend(requestId);
			return true;
		},
		pendingComputerHandoffs,
		resolveComputerHandoff(requestId, decision) {
			const record = pendingComputerHandoffs.get(requestId);
			if (!record) return false;
			clearTimer(requestId);
			record.resolve(decision);
			options.onComputerHandoffResolved?.(requestId);
			rememberComputerHandoff(requestId);
			return true;
		},
		pendingOneTimeCodes,
		resolveOneTimeCode(requestId, result) {
			const record = pendingOneTimeCodes.get(requestId);
			if (!record) return false;
			clearTimer(requestId);
			record.resolve(result);
			options.onOneTimeCodeResolved?.(requestId);
			rememberOneTimeCode(requestId);
			return true;
		},
		pendingBrowserHandoffs,
		resolveBrowserHandoff(requestId, decision) {
			const record = pendingBrowserHandoffs.get(requestId);
			if (!record) return false;
			clearTimer(requestId);
			record.resolve(decision);
			options.onBrowserHandoffResolved?.(requestId);
			rememberBrowserHandoff(requestId);
			return true;
		},
		pendingCredentialUses,
		resolveCredentialUse(requestId, decision) {
			const record = pendingCredentialUses.get(requestId);
			if (!record) return false;
			clearTimer(requestId);
			record.resolve(decision);
			options.onCredentialUseResolved?.(requestId);
			rememberCredentialUse(requestId);
			return true;
		},
		pendingMailConnects,
		resolveMailConnect(requestId, result) {
			const record = pendingMailConnects.get(requestId);
			if (!record) return false;
			clearTimer(requestId);
			record.resolve(result);
			options.onMailConnectResolved?.(requestId);
			rememberMailConnect(requestId);
			return true;
		},
		recentResolutions() {
			pruneRecent();
			return {
				approvals: [...recentApprovals.values()],
				asks: [...recentAsks.keys()],
				secrets: [...recentSecrets.keys()],
				proxyApprovals: [...recentProxyApprovals.keys()],
				connectors: [...recentConnectors.keys()],
				mailSends: [...recentMailSends.keys()],
				computerHandoffs: [...recentComputerHandoffs.keys()],
				oneTimeCodes: [...recentOneTimeCodes.keys()],
				browserHandoffs: [...recentBrowserHandoffs.keys()],
				credentialUses: [...recentCredentialUses.keys()],
				mailConnects: [...recentMailConnects.keys()],
			};
		},
	};
}
