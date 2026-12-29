import { t } from "../i18n/index.js";
import { isHarmonyShell, isNativeShell } from "./capacitor";

export type ClientPairPlatform = "android" | "harmonyos" | "ios" | "web";

export interface LanPairPendingPayload {
	requestId: string;
	verifyCode: string;
	expiresAt: number;
	hostName: string | null;
}

export interface LanPairRequestOptions {
	host: string;
	deviceName: string;
	platform?: ClientPairPlatform;
	/** Default 10s initial handshake timeout for `pair.request` response. */
	connectTimeoutMs?: number;
	/** Optional WebSocket constructor for deterministic tests. */
	WebSocketImpl?: typeof WebSocket;
	onPending(info: LanPairPendingPayload): void;
	onApproved(webLink: string): void;
	onRejected(reason?: string): void;
	onExpired(): void;
	onUnsupported(): void;
	onError(message: string): void;
}

export interface LanPairRequestHandle {
	cancel(): void;
}

const DEFAULT_PAIR_PORT = 8301;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

/** Mirror of ConnectScreen's `normalizePairHost` kept free of UI imports. */
export function normalizeLanPairOrigin(raw: string): string | null {
	let value = raw.trim();
	if (!value) return null;
	value = value.replace(/^[a-zA-Z][a-zA-Z\d+.-]*:\/\//, "");
	const [authority] = value.split(/[/?#]/, 1);
	if (!authority) return null;
	const match = /^(\[[0-9a-fA-F:]+\]|[^:\s]+)(?::(\d{1,5}))?$/.exec(authority);
	if (!match) return null;
	const host = match[1]!;
	const port = match[2] ?? String(DEFAULT_PAIR_PORT);
	return `${host}:${port}`;
}

export function detectClientPairPlatform(): ClientPairPlatform {
	if (isHarmonyShell()) return "harmonyos";
	if (typeof navigator !== "undefined") {
		const ua = navigator.userAgent || "";
		if (/Android/i.test(ua)) return "android";
		if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
	}
	if (isNativeShell()) return "android";
	return "web";
}

/**
 * Start a push-to-approve LAN pairing handshake over `ws://<host>:<port>`.
 *
 * The daemon responds immediately with `{ result: { status: "pending", requestId,
 * verifyCode, expiresAt, hostName } }` and pushes `{ event: "pair.decision", ... }`
 * when the desktop user clicks Allow / Decline or the request expires.
 * Older daemons answer `{ error: { message: "unsupported method" } }`, which
 * invokes `onUnsupported()` so callers seamlessly fall back to 6-digit code entry.
 */
export function startLanPairRequest(options: LanPairRequestOptions): LanPairRequestHandle {
	const origin = normalizeLanPairOrigin(options.host);
	if (!origin) {
		queueMicrotask(() => options.onError(t("settings.cannotReachComputerSame")));
		return { cancel: () => {} };
	}
	const WsCtor = options.WebSocketImpl ?? WebSocket;
	let ws: WebSocket;
	let settled = false;
	let pendingReceived = false;
	let requestId: string | null = null;
	let connectTimer: ReturnType<typeof setTimeout> | null = null;
	let expireTimer: ReturnType<typeof setTimeout> | null = null;

	const clearTimers = (): void => {
		if (connectTimer) {
			clearTimeout(connectTimer);
			connectTimer = null;
		}
		if (expireTimer) {
			clearTimeout(expireTimer);
			expireTimer = null;
		}
	};

	const closeSocket = (): void => {
		try {
			ws.close();
		} catch {
			// Ignore close errors on already-closed sockets.
		}
	};

	const finish = (cb: () => void): void => {
		if (settled) return;
		settled = true;
		clearTimers();
		closeSocket();
		cb();
	};

	try {
		ws = new WsCtor(`ws://${origin}`);
	} catch {
		queueMicrotask(() => options.onError(t("settings.cannotReachComputerSame")));
		return { cancel: () => {} };
	}

	const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
	connectTimer = setTimeout(() => {
		if (!pendingReceived) {
			finish(() => options.onError(t("settings.pairCodeTimedOut")));
		}
	}, connectTimeoutMs);

	ws.onopen = () => {
		if (settled) return;
		try {
			ws.send(
				JSON.stringify({
					method: "pair.request",
					params: {
						deviceName: options.deviceName.trim() || t("settings.myPhone"),
						platform: options.platform ?? detectClientPairPlatform(),
					},
				}),
			);
		} catch {
			finish(() => options.onError(t("shell.lanPairSendFailed")));
		}
	};

	ws.onmessage = event => {
		if (settled) return;
		let msg: {
			result?: {
				status?: unknown;
				requestId?: unknown;
				verifyCode?: unknown;
				expiresAt?: unknown;
				hostName?: unknown;
			};
			event?: unknown;
			requestId?: unknown;
			status?: unknown;
			webLink?: unknown;
			reason?: unknown;
			error?: { message?: unknown };
		};
		try {
			msg = JSON.parse(String(event.data)) as typeof msg;
		} catch {
			finish(() => options.onError(t("settings.invalidPairResponse")));
			return;
		}

		if (msg.error) {
			const message = typeof msg.error.message === "string" ? msg.error.message : t("shell.lanPairFailed");
			if (/unsupported method/i.test(message)) {
				finish(() => options.onUnsupported());
				return;
			}
			finish(() => options.onError(message));
			return;
		}

		if (msg.result && msg.result.status === "pending") {
			if (typeof msg.result.requestId !== "string" || typeof msg.result.verifyCode !== "string") {
				finish(() => options.onError(t("settings.invalidPairResponse")));
				return;
			}
			pendingReceived = true;
			if (connectTimer) {
				clearTimeout(connectTimer);
				connectTimer = null;
			}
			requestId = msg.result.requestId;
			const expiresAt = typeof msg.result.expiresAt === "number" ? msg.result.expiresAt : Date.now() + 60_000;
			const ttlMs = Math.max(1_000, expiresAt - Date.now() + 2_000);
			expireTimer = setTimeout(() => {
				finish(() => options.onExpired());
			}, ttlMs);
			options.onPending({
				requestId: msg.result.requestId,
				verifyCode: msg.result.verifyCode,
				expiresAt,
				hostName:
					typeof msg.result.hostName === "string" && msg.result.hostName.trim() ? msg.result.hostName : null,
			});
			return;
		}

		if (msg.event === "pair.decision") {
			const status = msg.status;
			if (status === "approved" && typeof msg.webLink === "string" && msg.webLink) {
				const approvedLink = msg.webLink;
				finish(() => options.onApproved(approvedLink));
				return;
			}
			if (status === "rejected") {
				const reason = typeof msg.reason === "string" ? msg.reason : undefined;
				finish(() => options.onRejected(reason));
				return;
			}
			if (status === "expired" || status === "cancelled") {
				finish(() => options.onExpired());
			}
		}
	};

	ws.onerror = () => {
		if (!settled) {
			finish(() => options.onError(t("settings.cannotReachComputerSame")));
		}
	};

	ws.onclose = () => {
		if (!settled) {
			finish(() => (pendingReceived ? options.onExpired() : options.onError(t("shell.lanPairClosed"))));
		}
	};

	return {
		cancel: () => {
			if (settled) return;
			settled = true;
			clearTimers();
			try {
				if (ws.readyState === WsCtor.OPEN && requestId) {
					ws.send(JSON.stringify({ method: "pair.cancel", params: { requestId } }));
				}
			} catch {
				// Ignore send error during teardown.
			}
			closeSocket();
		},
	};
}
