import { randomUUID } from "node:crypto";
import { registerApp } from "@larksuiteoapi/node-sdk";

export type FeishuEdition = "feishu" | "lark";

export type FeishuRegistrationState =
	| "starting"
	| "waiting_scan"
	| "domain_switched"
	| "connected"
	| "expired"
	| "denied"
	| "cancelled"
	| "error";

export interface FeishuRegistrationSnapshot {
	id: string;
	edition: FeishuEdition;
	kind: FeishuEdition;
	channelId?: string;
	status: FeishuRegistrationState;
	qrUrl?: string;
	expireAt?: number;
	appId?: string;
	error?: string;
	botId?: string;
}

export type FeishuRegisterAppFn = typeof registerApp;

interface RegistrationEntry {
	snapshot: FeishuRegistrationSnapshot;
	controller: AbortController;
}

export interface FeishuRegistrationManagerOptions {
	registerAppFn?: FeishuRegisterAppFn;
	onComplete: (result: {
		kind: FeishuEdition;
		appId: string;
		appSecret: string;
		openId?: string;
		botId?: string;
		channelId?: string;
		label?: string;
		createNew?: boolean;
	}) => Promise<{ channelId?: string } | void>;
	/** Timeout for waiting for the initial QR URL from Feishu (default 15s). */
	qrReadyTimeoutMs?: number;
}

const DOMAIN_BY_EDITION: Record<FeishuEdition, string> = {
	feishu: "accounts.feishu.cn",
	lark: "accounts.larksuite.com",
};

function extractRegistrationError(err: unknown): { code?: string; message: string } {
	if (err instanceof Error) {
		const code =
			"code" in err && typeof (err as { code?: unknown }).code === "string"
				? (err as { code: string }).code
				: undefined;
		return { code, message: err.message || String(err) };
	}
	if (err && typeof err === "object") {
		const rec = err as { code?: unknown; description?: unknown; message?: unknown };
		const code = typeof rec.code === "string" ? rec.code : undefined;
		const message =
			typeof rec.description === "string" && rec.description.trim()
				? rec.description
				: typeof rec.message === "string" && rec.message.trim()
					? rec.message
					: (code ?? "Feishu registration failed");
		return { code, message };
	}
	return { message: String(err) };
}

function mapErrorState(code: string | undefined): FeishuRegistrationState {
	switch (code) {
		case "expired_token":
			return "expired";
		case "access_denied":
			return "denied";
		case "abort":
			return "cancelled";
		default:
			return "error";
	}
}

/**
 * Manages official Feishu / Lark one-click QR app registration via RFC 8628
 * device flow (`registerApp` in `@larksuiteoapi/node-sdk`).
 *
 * `start()` resolves as soon as the QR URL is ready; polling continues in the
 * background and invokes `onComplete` with the minted `appId` + `appSecret`
 * (and owner `openId` when returned) so the channel starts immediately.
 */
export class FeishuRegistrationManager {
	readonly #registerAppFn: FeishuRegisterAppFn;
	readonly #onComplete: FeishuRegistrationManagerOptions["onComplete"];
	readonly #qrReadyTimeoutMs: number;
	#entries = new Map<string, RegistrationEntry>();
	#activeId: string | null = null;

	constructor(options: FeishuRegistrationManagerOptions) {
		this.#registerAppFn = options.registerAppFn ?? registerApp;
		this.#onComplete = options.onComplete;
		this.#qrReadyTimeoutMs = options.qrReadyTimeoutMs ?? 15_000;
	}

	async start(
		opts: {
			edition?: FeishuEdition;
			botId?: string;
			botName?: string;
			channelId?: string;
			label?: string;
			createNew?: boolean;
		} = {},
	): Promise<FeishuRegistrationSnapshot> {
		this.cancel();
		const edition: FeishuEdition = opts.edition === "lark" ? "lark" : "feishu";
		const id = randomUUID();
		const controller = new AbortController();
		const snapshot: FeishuRegistrationSnapshot = {
			id,
			edition,
			kind: edition,
			status: "starting",
			...(opts.botId ? { botId: opts.botId } : {}),
		};
		const entry: RegistrationEntry = { snapshot, controller };
		this.#entries.set(id, entry);
		this.#activeId = id;

		// Retain only the last few completed/cancelled records so repeated scans do not leak.
		if (this.#entries.size > 12) {
			for (const [key] of this.#entries) {
				if (key !== id) {
					this.#entries.delete(key);
					if (this.#entries.size <= 12) break;
				}
			}
		}

		let resolveReady!: (snap: FeishuRegistrationSnapshot) => void;
		let rejectReady!: (err: unknown) => void;
		let settledReady = false;
		const readyPromise = new Promise<FeishuRegistrationSnapshot>((resolve, reject) => {
			resolveReady = resolve;
			rejectReady = reject;
		});
		const readyTimer = setTimeout(() => {
			if (settledReady) return;
			settledReady = true;
			controller.abort();
			snapshot.status = "error";
			snapshot.error = "Timed out waiting for Feishu QR code";
			rejectReady(new Error(snapshot.error));
		}, this.#qrReadyTimeoutMs);

		const appName = (opts.botName?.trim() || "MusePi Bot").slice(0, 32);

		const flowPromise = this.#registerAppFn({
			domain: DOMAIN_BY_EDITION[edition],
			larkDomain: DOMAIN_BY_EDITION.lark,
			source: "musepi",
			signal: controller.signal,
			appPreset: {
				name: appName,
				desc: "MusePi AI assistant",
			},
			onQRCodeReady: info => {
				snapshot.qrUrl = info.url;
				snapshot.expireAt = Date.now() + (info.expireIn ?? 600) * 1000;
				snapshot.status = "waiting_scan";
				if (!settledReady) {
					settledReady = true;
					clearTimeout(readyTimer);
					resolveReady({ ...snapshot });
				}
			},
			onStatusChange: info => {
				if (info.status === "domain_switched") {
					snapshot.status = "domain_switched";
					snapshot.kind = "lark";
				}
			},
		});

		void flowPromise.then(
			async result => {
				if (controller.signal.aborted) {
					snapshot.status = "cancelled";
					return;
				}
				const kind: FeishuEdition = result.user_info?.tenant_brand === "lark" ? "lark" : edition;
				snapshot.kind = kind;
				snapshot.appId = result.client_id;
				try {
					const done = await this.#onComplete({
						kind,
						appId: result.client_id,
						appSecret: result.client_secret,
						...(result.user_info?.open_id ? { openId: result.user_info.open_id } : {}),
						...(opts.botId ? { botId: opts.botId } : {}),
						...(opts.channelId ? { channelId: opts.channelId } : {}),
						...(opts.label ? { label: opts.label } : {}),
						...(opts.createNew ? { createNew: opts.createNew } : {}),
					});
					if (done?.channelId) snapshot.channelId = done.channelId;
					snapshot.status = "connected";
				} catch (err) {
					snapshot.status = "error";
					snapshot.error = extractRegistrationError(err).message;
				} finally {
					if (this.#activeId === id) this.#activeId = null;
				}
			},
			err => {
				const { code, message } = extractRegistrationError(err);
				snapshot.status = mapErrorState(code);
				if (snapshot.status !== "cancelled") {
					snapshot.error = message;
				}
				if (this.#activeId === id) this.#activeId = null;
				if (!settledReady) {
					settledReady = true;
					clearTimeout(readyTimer);
					rejectReady(new Error(message));
				}
			},
		);

		return readyPromise;
	}

	status(id: string): FeishuRegistrationSnapshot | null {
		const entry = this.#entries.get(id);
		return entry ? { ...entry.snapshot } : null;
	}

	cancel(id?: string): void {
		const targetId = id ?? this.#activeId;
		if (!targetId) return;
		const entry = this.#entries.get(targetId);
		if (!entry) return;
		if (
			entry.snapshot.status === "starting" ||
			entry.snapshot.status === "waiting_scan" ||
			entry.snapshot.status === "domain_switched"
		) {
			entry.snapshot.status = "cancelled";
			entry.controller.abort();
		}
		if (this.#activeId === targetId) this.#activeId = null;
	}

	dispose(): void {
		for (const entry of this.#entries.values()) {
			if (
				entry.snapshot.status === "starting" ||
				entry.snapshot.status === "waiting_scan" ||
				entry.snapshot.status === "domain_switched"
			) {
				entry.snapshot.status = "cancelled";
				entry.controller.abort();
			}
		}
		this.#activeId = null;
	}
}
