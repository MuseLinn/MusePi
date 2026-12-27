/**
 * Headless per-session interactive request/card stream controller.
 *
 * Framework-agnostic: zero React or DOM imports. Replaces duplicate
 * `rpc.addEventListener` + `useState` + `answered*Ref` blocks across ChatView
 * and SideSessionView with one multiplexed stream listener per `(rpc, sessionId)`
 * and pure protocol decoders/transitions.
 */

import type { BrowserHandoffRequest } from "../components/BrowserHandoffCard";
import type { ComputerHandoffRequest } from "../components/ComputerHandoffCard";
import type { ConnectorRequest } from "../components/ConnectorRequestCard";
import type { CredentialUseRequest } from "../components/CredentialUseCard";
import type { HelperCardData } from "../components/HelperCard";
import type { MailConnectRequest } from "../components/MailConnectCard";
import type { MailSendRequest } from "../components/MailSendCard";
import type { OneTimeCodeRequest } from "../components/OneTimeCodeCard";
import type { SecretProxyApprovalRequest } from "../components/ProxyApprovalCard";
import type { SecretRequest } from "../components/SecretCard";

export type SessionRequestFamily =
	| "secret"
	| "connector"
	| "mailSend"
	| "computerHandoff"
	| "oneTimeCode"
	| "browserHandoff"
	| "credentialUse"
	| "proxyApproval"
	| "mailConnect";

export interface SessionRequestStreamEvent {
	readonly kind?: string;
	readonly sessionId?: string;
	readonly payload?: unknown;
}

export interface SessionRequestsRpc {
	request<T = unknown>(method: string, params?: unknown): Promise<T>;
	addEventListener?(listener: (event: SessionRequestStreamEvent) => void): () => void;
}

export interface SessionRequestsSnapshot {
	readonly secretRequests: readonly SecretRequest[];
	readonly connectorRequests: readonly ConnectorRequest[];
	readonly mailSendRequests: readonly MailSendRequest[];
	readonly computerHandoffs: readonly ComputerHandoffRequest[];
	readonly oneTimeCodeRequests: readonly OneTimeCodeRequest[];
	readonly browserHandoffs: readonly BrowserHandoffRequest[];
	readonly credentialUseRequests: readonly CredentialUseRequest[];
	readonly proxyApprovals: readonly SecretProxyApprovalRequest[];
	readonly helperCards: readonly HelperCardData[];
	readonly mailConnectRequests: readonly MailConnectRequest[];
}

export interface SessionRequestsDecoders {
	decodeSecretRequest?(raw: unknown): SecretRequest | undefined;
	decodeProxyApproval?(raw: unknown): SecretProxyApprovalRequest | null;
}

export interface SessionRequestsSideEffects {
	onSecretRequest?(request: SecretRequest): void;
	onSecretRequestEnd?(requestId: string): void;
	onConnectorRequest?(request: ConnectorRequest): void;
	onConnectorRequestEnd?(requestId: string): void;
	onMailSendRequest?(request: MailSendRequest): void;
	onMailSendRequestEnd?(requestId: string): void;
	onComputerHandoff?(request: ComputerHandoffRequest): void;
	onComputerHandoffEnd?(requestId: string): void;
	onBrowserHandoffEnd?(requestId: string): void;
	onMailConnectRequest?(request: MailConnectRequest): void;
	onMailConnectRequestEnd?(requestId: string): void;
}

export interface SessionRequestsController {
	subscribe(listener: () => void): () => void;
	getSnapshot(): SessionRequestsSnapshot;
	attachDecoders(decoders: SessionRequestsDecoders): () => void;
	attachSideEffects(effects: SessionRequestsSideEffects): () => void;
	/** Dismiss a card from the local list and drop any local answered guard. */
	dismiss(family: SessionRequestFamily, requestId: string): void;
	/**
	 * Track an in-flight local answer before sending the RPC so an echoed
	 * `*-end` broadcast never cuts short card linger feedback. Failure rolls
	 * the guard back.
	 */
	settle<T>(
		family: SessionRequestFamily,
		requestId: string,
		run: () => Promise<T>,
		opts?: { removeOnSuccess?: boolean; onSuccess?: (value: T) => void },
	): Promise<T>;
}

export const EMPTY_SESSION_REQUESTS_SNAPSHOT: SessionRequestsSnapshot = {
	secretRequests: [],
	connectorRequests: [],
	mailSendRequests: [],
	computerHandoffs: [],
	oneTimeCodeRequests: [],
	browserHandoffs: [],
	credentialUseRequests: [],
	proxyApprovals: [],
	helperCards: [],
	mailConnectRequests: [],
};

const controllersByRpc = new WeakMap<SessionRequestsRpc, Map<string, SessionRequestsController>>();

function readEndRequestId(payload: unknown): string | null {
	const requestId = (payload as { requestId?: unknown } | undefined)?.requestId;
	return typeof requestId === "string" ? requestId : null;
}

function appendUnique<T extends { requestId: string }>(current: readonly T[], next: T): readonly T[] {
	return current.some(item => item.requestId === next.requestId) ? current : [...current, next];
}

function removeById<T extends { requestId: string }>(current: readonly T[], requestId: string): readonly T[] {
	const filtered = current.filter(item => item.requestId !== requestId);
	return filtered.length === current.length ? current : filtered;
}

export function decodeConnectorRequest(raw: unknown): ConnectorRequest | null {
	const payload = raw as Partial<ConnectorRequest> | undefined;
	if (
		!payload ||
		typeof payload.requestId !== "string" ||
		typeof payload.id !== "string" ||
		typeof payload.name !== "string" ||
		typeof payload.purpose !== "string" ||
		(payload.authMode !== "oauth" && payload.authMode !== "none" && payload.authMode !== "token")
	) {
		return null;
	}
	return {
		requestId: payload.requestId,
		id: payload.id,
		name: payload.name,
		purpose: payload.purpose,
		authMode: payload.authMode,
	};
}

export function decodeMailSendRequest(raw: unknown): MailSendRequest | null {
	const payload = raw as Partial<MailSendRequest> | undefined;
	if (
		!payload ||
		typeof payload.requestId !== "string" ||
		typeof payload.from !== "string" ||
		typeof payload.subject !== "string" ||
		typeof payload.text !== "string" ||
		!Array.isArray(payload.to)
	) {
		return null;
	}
	return {
		requestId: payload.requestId,
		accountKind: payload.accountKind === "bot" ? "bot" : "user",
		from: payload.from,
		to: payload.to.filter((address): address is string => typeof address === "string"),
		subject: payload.subject,
		text: payload.text,
		...(typeof payload.tag === "string" ? { tag: payload.tag } : {}),
		attachmentNames: Array.isArray(payload.attachmentNames)
			? payload.attachmentNames.filter((name): name is string => typeof name === "string")
			: [],
		...(typeof payload.botId === "string" ? { botId: payload.botId } : {}),
	};
}

export function decodeComputerHandoffRequest(raw: unknown): ComputerHandoffRequest | null {
	const payload = raw as Partial<ComputerHandoffRequest> | undefined;
	if (!payload || typeof payload.requestId !== "string" || typeof payload.reason !== "string") return null;
	return {
		requestId: payload.requestId,
		reason: payload.reason,
		...(typeof payload.botId === "string" ? { botId: payload.botId } : {}),
	};
}

export function decodeOneTimeCodeRequest(raw: unknown): OneTimeCodeRequest | null {
	const payload = raw as Partial<OneTimeCodeRequest> | undefined;
	if (
		!payload ||
		typeof payload.requestId !== "string" ||
		typeof payload.purpose !== "string" ||
		typeof payload.origin !== "string"
	) {
		return null;
	}
	return {
		requestId: payload.requestId,
		purpose: payload.purpose,
		origin: payload.origin,
	};
}

export function decodeBrowserHandoffRequest(raw: unknown): BrowserHandoffRequest | null {
	const payload = raw as Partial<BrowserHandoffRequest> | undefined;
	if (!payload || typeof payload.requestId !== "string" || typeof payload.reason !== "string") return null;
	return {
		requestId: payload.requestId,
		reason: payload.reason,
		...(typeof payload.origin === "string" ? { origin: payload.origin } : {}),
		...(typeof payload.botId === "string" ? { botId: payload.botId } : {}),
	};
}

export function decodeCredentialUseRequest(raw: unknown): CredentialUseRequest | null {
	const payload = raw as Partial<CredentialUseRequest> | undefined;
	if (
		!payload ||
		typeof payload.requestId !== "string" ||
		(payload.kind !== "card" && payload.kind !== "contact") ||
		typeof payload.name !== "string" ||
		typeof payload.origin !== "string" ||
		typeof payload.summary !== "string" ||
		!Array.isArray(payload.fields)
	) {
		return null;
	}
	return {
		requestId: payload.requestId,
		kind: payload.kind,
		name: payload.name,
		origin: payload.origin,
		summary: payload.summary,
		fields: payload.fields.filter((field): field is string => typeof field === "string"),
	};
}

export function decodeHelperCardData(raw: unknown): HelperCardData | null {
	const payload = raw as Partial<HelperCardData> | undefined;
	if (
		!payload ||
		typeof payload.helperId !== "string" ||
		!payload.helperId ||
		typeof payload.name !== "string" ||
		typeof payload.task !== "string" ||
		(payload.status !== "running" &&
			payload.status !== "completed" &&
			payload.status !== "failed" &&
			payload.status !== "stopped")
	) {
		return null;
	}
	return {
		helperId: payload.helperId,
		name: payload.name,
		task: payload.task,
		status: payload.status,
		...(typeof payload.progress === "string" ? { progress: payload.progress } : {}),
		...(typeof payload.result === "string" ? { result: payload.result } : {}),
	};
}

export function decodeMailConnectRequest(raw: unknown): MailConnectRequest | null {
	const payload = raw as Partial<MailConnectRequest> | undefined;
	if (!payload || typeof payload.requestId !== "string") return null;
	return {
		requestId: payload.requestId,
		mode: payload.mode === "password" ? "password" : "oauth",
		...(payload.provider ? { provider: payload.provider } : {}),
		...(payload.kind ? { kind: payload.kind } : {}),
		...(payload.botId ? { botId: payload.botId } : {}),
		...(payload.clientId ? { clientId: payload.clientId } : {}),
	};
}

function upsertHelperCard(current: readonly HelperCardData[], next: HelperCardData): readonly HelperCardData[] {
	const index = current.findIndex(item => item.helperId === next.helperId);
	if (index < 0) return [...current, next];
	// A late progress frame must never reopen a settled card.
	if (current[index]!.status !== "running" && next.status === "running") return current;
	const copy = current.slice();
	copy[index] = next;
	return copy;
}

const FAMILY_FIELD: Record<SessionRequestFamily, Exclude<keyof SessionRequestsSnapshot, "helperCards">> = {
	secret: "secretRequests",
	connector: "connectorRequests",
	mailSend: "mailSendRequests",
	computerHandoff: "computerHandoffs",
	oneTimeCode: "oneTimeCodeRequests",
	browserHandoff: "browserHandoffs",
	credentialUse: "credentialUseRequests",
	proxyApproval: "proxyApprovals",
	mailConnect: "mailConnectRequests",
};

function createSessionRequestsController(
	rpc: SessionRequestsRpc,
	sessionId: string,
	onIdle: () => void,
): SessionRequestsController {
	let snapshot: SessionRequestsSnapshot = EMPTY_SESSION_REQUESTS_SNAPSHOT;
	const listeners = new Set<() => void>();
	const decoderSets: SessionRequestsDecoders[] = [];
	const sideEffects = new Set<SessionRequestsSideEffects>();
	const answered: Record<SessionRequestFamily, Set<string>> = {
		secret: new Set(),
		connector: new Set(),
		mailSend: new Set(),
		computerHandoff: new Set(),
		oneTimeCode: new Set(),
		browserHandoff: new Set(),
		credentialUse: new Set(),
		proxyApproval: new Set(),
		mailConnect: new Set(),
	};
	let unlistenStream: (() => void) | null = null;

	const emit = (next: SessionRequestsSnapshot): void => {
		if (next === snapshot) return;
		snapshot = next;
		for (const listener of listeners) listener();
	};

	const decodeSecret = (raw: unknown): SecretRequest | undefined => {
		for (let i = decoderSets.length - 1; i >= 0; i--) {
			const decoder = decoderSets[i]?.decodeSecretRequest;
			if (decoder) return decoder(raw);
		}
		return undefined;
	};

	const decodeProxy = (raw: unknown): SecretProxyApprovalRequest | null => {
		for (let i = decoderSets.length - 1; i >= 0; i--) {
			const decoder = decoderSets[i]?.decodeProxyApproval;
			if (decoder) return decoder(raw);
		}
		return null;
	};

	const removeCard = (family: SessionRequestFamily, requestId: string): void => {
		const field = FAMILY_FIELD[family];
		const current = snapshot[field] as readonly { requestId: string }[];
		const nextList = removeById(current, requestId);
		if (nextList === current) return;
		emit({ ...snapshot, [field]: nextList });
	};

	const handleEvent = (event: SessionRequestStreamEvent): void => {
		if (event.sessionId !== sessionId) return;
		switch (event.kind) {
			case "secret-request": {
				const next = decodeSecret(event.payload);
				if (!next) return;
				const secretRequests = appendUnique(snapshot.secretRequests, next);
				if (secretRequests !== snapshot.secretRequests) emit({ ...snapshot, secretRequests });
				for (const fx of sideEffects) fx.onSecretRequest?.(next);
				return;
			}
			case "secret-request-end": {
				const id = readEndRequestId(event.payload);
				if (!id || answered.secret.has(id)) return;
				removeCard("secret", id);
				for (const fx of sideEffects) fx.onSecretRequestEnd?.(id);
				return;
			}
			case "connector-request": {
				const next = decodeConnectorRequest(event.payload);
				if (!next) return;
				const connectorRequests = appendUnique(snapshot.connectorRequests, next);
				if (connectorRequests !== snapshot.connectorRequests) emit({ ...snapshot, connectorRequests });
				for (const fx of sideEffects) fx.onConnectorRequest?.(next);
				return;
			}
			case "connector-request-end": {
				const id = readEndRequestId(event.payload);
				if (!id || answered.connector.has(id)) return;
				removeCard("connector", id);
				for (const fx of sideEffects) fx.onConnectorRequestEnd?.(id);
				return;
			}
			case "mail-send-request": {
				const next = decodeMailSendRequest(event.payload);
				if (!next) return;
				const mailSendRequests = appendUnique(snapshot.mailSendRequests, next);
				if (mailSendRequests !== snapshot.mailSendRequests) emit({ ...snapshot, mailSendRequests });
				for (const fx of sideEffects) fx.onMailSendRequest?.(next);
				return;
			}
			case "mail-send-request-end": {
				const id = readEndRequestId(event.payload);
				if (!id || answered.mailSend.has(id)) return;
				removeCard("mailSend", id);
				for (const fx of sideEffects) fx.onMailSendRequestEnd?.(id);
				return;
			}
			case "computer-handoff-request": {
				const next = decodeComputerHandoffRequest(event.payload);
				if (!next) return;
				const computerHandoffs = appendUnique(snapshot.computerHandoffs, next);
				if (computerHandoffs !== snapshot.computerHandoffs) emit({ ...snapshot, computerHandoffs });
				for (const fx of sideEffects) fx.onComputerHandoff?.(next);
				return;
			}
			case "computer-handoff-request-end": {
				const id = readEndRequestId(event.payload);
				if (!id || answered.computerHandoff.has(id)) return;
				removeCard("computerHandoff", id);
				for (const fx of sideEffects) fx.onComputerHandoffEnd?.(id);
				return;
			}
			case "code-request": {
				const next = decodeOneTimeCodeRequest(event.payload);
				if (!next) return;
				const oneTimeCodeRequests = appendUnique(snapshot.oneTimeCodeRequests, next);
				if (oneTimeCodeRequests !== snapshot.oneTimeCodeRequests) emit({ ...snapshot, oneTimeCodeRequests });
				return;
			}
			case "code-request-end": {
				const id = readEndRequestId(event.payload);
				if (!id || answered.oneTimeCode.has(id)) return;
				removeCard("oneTimeCode", id);
				return;
			}
			case "browser-handoff": {
				const next = decodeBrowserHandoffRequest(event.payload);
				if (!next) return;
				const browserHandoffs = appendUnique(snapshot.browserHandoffs, next);
				if (browserHandoffs !== snapshot.browserHandoffs) emit({ ...snapshot, browserHandoffs });
				return;
			}
			case "browser-handoff-end": {
				const id = readEndRequestId(event.payload);
				if (!id) return;
				for (const fx of sideEffects) fx.onBrowserHandoffEnd?.(id);
				if (!answered.browserHandoff.has(id)) {
					removeCard("browserHandoff", id);
				}
				return;
			}
			case "credential-use-request": {
				const next = decodeCredentialUseRequest(event.payload);
				if (!next) return;
				const credentialUseRequests = appendUnique(snapshot.credentialUseRequests, next);
				if (credentialUseRequests !== snapshot.credentialUseRequests) emit({ ...snapshot, credentialUseRequests });
				return;
			}
			case "credential-use-request-end": {
				const id = readEndRequestId(event.payload);
				if (!id || answered.credentialUse.has(id)) return;
				removeCard("credentialUse", id);
				return;
			}
			case "secret-proxy-approval": {
				const next = decodeProxy(event.payload);
				if (!next) return;
				const proxyApprovals = appendUnique(snapshot.proxyApprovals, next);
				if (proxyApprovals !== snapshot.proxyApprovals) emit({ ...snapshot, proxyApprovals });
				return;
			}
			case "secret-proxy-approval-end": {
				const id = readEndRequestId(event.payload);
				if (!id) return;
				answered.proxyApproval.delete(id);
				removeCard("proxyApproval", id);
				return;
			}
			case "helper-started":
			case "helper-updated":
			case "helper-completed": {
				const next = decodeHelperCardData(event.payload);
				if (!next) return;
				const helperCards = upsertHelperCard(snapshot.helperCards, next);
				if (helperCards !== snapshot.helperCards) emit({ ...snapshot, helperCards });
				return;
			}
			case "mail-connect-request": {
				const next = decodeMailConnectRequest(event.payload);
				if (!next) return;
				const mailConnectRequests = appendUnique(snapshot.mailConnectRequests, next);
				if (mailConnectRequests !== snapshot.mailConnectRequests) emit({ ...snapshot, mailConnectRequests });
				for (const fx of sideEffects) fx.onMailConnectRequest?.(next);
				return;
			}
			case "mail-connect-request-end": {
				const id = readEndRequestId(event.payload);
				if (!id || answered.mailConnect.has(id)) return;
				removeCard("mailConnect", id);
				for (const fx of sideEffects) fx.onMailConnectRequestEnd?.(id);
				return;
			}
			default:
				return;
		}
	};

	const ensureStream = (): void => {
		if (unlistenStream || typeof rpc.addEventListener !== "function") return;
		unlistenStream = rpc.addEventListener(handleEvent);
	};

	const teardownIfIdle = (): void => {
		if (listeners.size > 0 || sideEffects.size > 0 || decoderSets.length > 0) return;
		if (unlistenStream) {
			const off = unlistenStream;
			unlistenStream = null;
			off();
		}
		onIdle();
	};

	return {
		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			ensureStream();
			return () => {
				listeners.delete(listener);
				teardownIfIdle();
			};
		},
		getSnapshot(): SessionRequestsSnapshot {
			return snapshot;
		},
		attachDecoders(decoders: SessionRequestsDecoders): () => void {
			decoderSets.push(decoders);
			ensureStream();
			return () => {
				const idx = decoderSets.indexOf(decoders);
				if (idx >= 0) decoderSets.splice(idx, 1);
				teardownIfIdle();
			};
		},
		attachSideEffects(effects: SessionRequestsSideEffects): () => void {
			sideEffects.add(effects);
			ensureStream();
			return () => {
				sideEffects.delete(effects);
				teardownIfIdle();
			};
		},
		dismiss(family: SessionRequestFamily, requestId: string): void {
			answered[family].delete(requestId);
			removeCard(family, requestId);
		},
		async settle<T>(
			family: SessionRequestFamily,
			requestId: string,
			run: () => Promise<T>,
			opts?: { removeOnSuccess?: boolean; onSuccess?: (value: T) => void },
		): Promise<T> {
			answered[family].add(requestId);
			try {
				const value = await run();
				if (opts?.removeOnSuccess) {
					removeCard(family, requestId);
				}
				opts?.onSuccess?.(value);
				return value;
			} catch (err) {
				answered[family].delete(requestId);
				throw err;
			}
		},
	};
}

/** Return the shared headless request-cards controller for `(rpc, sessionId)`. */
export function getSessionRequestsController(rpc: SessionRequestsRpc, sessionId: string): SessionRequestsController {
	let bySession = controllersByRpc.get(rpc);
	if (!bySession) {
		bySession = new Map();
		controllersByRpc.set(rpc, bySession);
	}
	let controller = bySession.get(sessionId);
	if (!controller) {
		controller = createSessionRequestsController(rpc, sessionId, () => {
			bySession?.delete(sessionId);
		});
		bySession.set(sessionId, controller);
	}
	return controller;
}
