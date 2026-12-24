import { randomInt } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { type ChannelIncomingMeta, channelPlatformOf } from "./types";

export type ChannelDmMode = "pair" | "allowlist" | "open" | "disabled";

export interface ChannelAccessPolicy {
	dmMode: ChannelDmMode;
	allowFrom: string[];
	pairedFrom: string[];
	requireMention: boolean;
}

export interface ChannelPairingRequest {
	kind: string;
	senderId: string;
	senderName?: string;
	code: string;
	expiresAt: number;
}

export type ChannelAccessDecision =
	| { action: "allow" }
	| { action: "ignore" }
	| { action: "pair"; code: string; reply: string };

interface PairingFile {
	pending: ChannelPairingRequest[];
	paired: Record<string, string[]>;
	senderNames?: Record<string, Record<string, string>>;
}

const PAIRING_TTL_MS = 10 * 60 * 1000;

export function parseAllowFrom(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value
			.filter((item): item is string => typeof item === "string")
			.map(item => item.trim())
			.filter(Boolean);
	}
	if (typeof value === "string") {
		return value
			.split(/[,\s]+/)
			.map(item => item.trim())
			.filter(Boolean);
	}
	return [];
}

export function parseDmMode(value: unknown): ChannelDmMode {
	return value === "allowlist" || value === "open" || value === "disabled" || value === "pair" ? value : "pair";
}

export function policyFromConfig(config: Record<string, unknown> | undefined): ChannelAccessPolicy {
	return {
		dmMode: parseDmMode(config?.dmMode),
		allowFrom: parseAllowFrom(config?.allowFrom),
		pairedFrom: parseAllowFrom(config?.pairedFrom),
		requireMention: config?.requireMention !== false,
	};
}

/** Per-channel owner allowlist and DM pairing. Default is pair: an unknown
 *  DM sender gets a one-time code and cannot start a session until the
 *  owner approves it. Groups also require an @mention unless disabled. */
export class ChannelAccess {
	readonly #pairingPath: string;
	readonly #configOf: (kind: string) => Record<string, unknown> | undefined;
	readonly #persistPaired: (kind: string, pairedFrom: string[]) => void;
	readonly #onPairingRequested?: (req: ChannelPairingRequest) => void;

	constructor(options: {
		pairingPath: string;
		configOf: (kind: string) => Record<string, unknown> | undefined;
		persistPaired: (kind: string, pairedFrom: string[]) => void;
		onPairingRequested?: (req: ChannelPairingRequest) => void;
	}) {
		this.#pairingPath = options.pairingPath;
		this.#configOf = options.configOf;
		this.#persistPaired = options.persistPaired;
		this.#onPairingRequested = options.onPairingRequested;
	}

	policyFor(kind: string): ChannelAccessPolicy {
		const policy = policyFromConfig(this.#configOf(kind));
		const stored = this.#load().paired[kind] ?? [];
		return { ...policy, pairedFrom: [...new Set([...policy.pairedFrom, ...stored])] };
	}

	decide(kind: string, from: string, meta?: ChannelIncomingMeta): ChannelAccessDecision {
		if (kind === "huawei-today") return { action: "ignore" };
		const policy = this.policyFor(kind);
		if (policy.dmMode === "disabled") return { action: "ignore" };
		const senderId = meta?.senderId?.trim() || from;
		const senderName = meta?.senderName?.trim() || undefined;
		const chatType = meta?.chatType ?? "dm";
		if (chatType === "group" && policy.requireMention && meta?.mentioned !== true) {
			return { action: "ignore" };
		}
		if (policy.dmMode === "open") {
			if (senderName) this.#rememberSenderName(kind, senderId, senderName);
			return { action: "allow" };
		}
		if (policy.allowFrom.includes(senderId) || policy.pairedFrom.includes(senderId)) {
			if (senderName) this.#rememberSenderName(kind, senderId, senderName);
			return { action: "allow" };
		}
		if (policy.dmMode === "allowlist") return { action: "ignore" };
		if (chatType === "group") return { action: "ignore" };
		const pending = this.#issue(kind, senderId, senderName);
		return {
			action: "pair",
			code: pending.code,
			reply: pairingReply(kind, pending.code),
		};
	}

	listPending(): ChannelPairingRequest[] {
		const now = Date.now();
		return this.#load().pending.filter(item => item.expiresAt > now);
	}

	approve(
		kind: string,
		code: string,
	): { ok: true; senderId: string; senderName?: string } | { ok: false; error: string } {
		const file = this.#load();
		const now = Date.now();
		const match = file.pending.find(item => item.kind === kind && item.code === code && item.expiresAt > now);
		if (!match) return { ok: false, error: "pairing code is invalid or expired" };
		file.pending = file.pending.filter(item => item !== match && item.expiresAt > now);
		const next = [...new Set([...(file.paired[kind] ?? []), match.senderId])];
		file.paired[kind] = next;
		if (match.senderName?.trim()) {
			file.senderNames ??= {};
			file.senderNames[kind] ??= {};
			file.senderNames[kind][match.senderId] = match.senderName.trim();
		}
		this.#save(file);
		this.#persistPaired(kind, next);
		return { ok: true, senderId: match.senderId, ...(match.senderName ? { senderName: match.senderName } : {}) };
	}

	reject(kind: string, code: string): { ok: true; senderId: string } | { ok: false; error: string } {
		const file = this.#load();
		const now = Date.now();
		const match = file.pending.find(item => item.kind === kind && item.code === code && item.expiresAt > now);
		if (!match) return { ok: false, error: "pairing code is invalid or expired" };
		file.pending = file.pending.filter(item => item !== match && item.expiresAt > now);
		this.#save(file);
		return { ok: true, senderId: match.senderId };
	}

	/** Pair a verified owner sender directly (e.g. Feishu one-click QR creator open_id). */
	pairDirect(kind: string, senderId: string, senderName?: string): void {
		const normalized = senderId.trim();
		if (!normalized) return;
		const file = this.#load();
		const next = [...new Set([...(file.paired[kind] ?? []), normalized])];
		file.paired[kind] = next;
		const trimmedName = senderName?.trim();
		if (trimmedName) {
			file.senderNames ??= {};
			file.senderNames[kind] ??= {};
			file.senderNames[kind][normalized] = trimmedName;
		}
		this.#save(file);
		this.#persistPaired(kind, next);
	}

	/** Return merged paired sender IDs per channel (or for a single channel kind). */
	listPaired(kind?: string): Record<string, string[]> {
		const file = this.#load();
		if (kind) {
			const merged = [
				...new Set([...parseAllowFrom(this.#configOf(kind)?.pairedFrom), ...(file.paired[kind] ?? [])]),
			];
			return { [kind]: merged };
		}
		const out: Record<string, string[]> = {};
		for (const [k, ids] of Object.entries(file.paired)) {
			const merged = [...new Set([...parseAllowFrom(this.#configOf(k)?.pairedFrom), ...(ids ?? [])])];
			if (merged.length > 0) out[k] = merged;
		}
		return out;
	}

	/** Return known display names for paired senders per channel. */
	listPairedNames(kind?: string): Record<string, Record<string, string>> {
		const names = this.#load().senderNames ?? {};
		if (kind) {
			return { [kind]: { ...(names[kind] ?? {}) } };
		}
		const out: Record<string, Record<string, string>> = {};
		for (const [k, map] of Object.entries(names)) {
			if (map && typeof map === "object") out[k] = { ...map };
		}
		return out;
	}

	/** Revoke a previously paired sender ID from a channel. */
	revokePaired(kind: string, senderId: string): boolean {
		const normalized = senderId.trim();
		if (!normalized) return false;
		const file = this.#load();
		const current = [...new Set([...parseAllowFrom(this.#configOf(kind)?.pairedFrom), ...(file.paired[kind] ?? [])])];
		const next = current.filter(id => id !== normalized);
		if (next.length === current.length) return false;
		file.paired[kind] = next;
		if (file.senderNames?.[kind]) {
			delete file.senderNames[kind][normalized];
			if (Object.keys(file.senderNames[kind]).length === 0) delete file.senderNames[kind];
		}
		this.#save(file);
		this.#persistPaired(kind, next);
		return true;
	}

	#rememberSenderName(kind: string, senderId: string, senderName: string): void {
		const file = this.#load();
		if (file.senderNames?.[kind]?.[senderId] === senderName) return;
		file.senderNames ??= {};
		file.senderNames[kind] ??= {};
		file.senderNames[kind][senderId] = senderName;
		this.#save(file);
	}

	#issue(kind: string, senderId: string, senderName?: string): ChannelPairingRequest {
		const file = this.#load();
		const now = Date.now();
		file.pending = file.pending.filter(item => item.expiresAt > now);
		const existing = file.pending.find(item => item.kind === kind && item.senderId === senderId);
		if (existing) {
			if (senderName && !existing.senderName) {
				existing.senderName = senderName;
				this.#save(file);
			}
			return existing;
		}
		const request: ChannelPairingRequest = {
			kind,
			senderId,
			...(senderName ? { senderName } : {}),
			code: String(randomInt(100000, 1000000)),
			expiresAt: now + PAIRING_TTL_MS,
		};
		file.pending.push(request);
		this.#save(file);
		try {
			this.#onPairingRequested?.(request);
		} catch {
			// Best-effort notification; pairing record is already persisted.
		}
		return request;
	}

	#load(): PairingFile {
		try {
			const parsed: unknown = JSON.parse(readFileSync(this.#pairingPath, "utf8"));
			if (parsed && typeof parsed === "object") {
				const rec = parsed as Partial<PairingFile>;
				return {
					pending: Array.isArray(rec.pending) ? rec.pending : [],
					paired: rec.paired && typeof rec.paired === "object" ? rec.paired : {},
					...(rec.senderNames && typeof rec.senderNames === "object" ? { senderNames: rec.senderNames } : {}),
				};
			}
		} catch {
			// missing/corrupt → empty
		}
		return { pending: [], paired: {} };
	}

	#save(file: PairingFile): void {
		mkdirSync(dirname(this.#pairingPath), { recursive: true });
		writeFileSync(this.#pairingPath, JSON.stringify(file, null, "\t"), { mode: 0o600 });
		chmodSync(this.#pairingPath, 0o600);
	}
}

function pairingReply(kind: string, code: string): string {
	const platform = channelPlatformOf(kind);
	if (platform === "wechat" || platform === "feishu" || platform === "lark") {
		return `需要机主批准后才能使用。配对码：${code}（10 分钟内有效）。请在 MusePi 的 Bot 渠道页批准该配对。`;
	}
	return `This bot needs owner approval. Pairing code: ${code} (valid 10 minutes). Approve it on the MusePi bot Channels pane.`;
}
