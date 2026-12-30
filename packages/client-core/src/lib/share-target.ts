/**
 * General Android ACTION_SEND share queue and WebView bridge.
 *
 * `ShareTargetPlugin.java` reads incoming text/subject/image payloads while
 * temporary URI permissions are live and buffers them until the WebView drains
 * them via `consumePendingShare`. The JS queue preserves items across cold
 * starts or disconnected screens until a writable Composer consumes them.
 */

import { isNativeShell } from "./capacitor";
import { getShareTargetPlugin } from "./capacitor-plugins";

export const SHARE_RECEIVED_EVENT = "musepi:share-received";
const NATIVE_SHARE_SIGNAL_EVENT = "musepi:share-available";

export interface SharedImage {
	name: string;
	mimeType: string;
	/** Raw base64 bytes (no data: prefix). */
	data: string;
}

export interface SharedPayload {
	subject?: string;
	text?: string;
	images?: SharedImage[];
}

const pendingQueue: SharedPayload[] = [];

function cleanText(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeImages(value: unknown): SharedImage[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const out: SharedImage[] = [];
	for (const item of value) {
		if (!item || typeof item !== "object") continue;
		const candidate = item as { name?: unknown; mimeType?: unknown; data?: unknown };
		const data = cleanText(candidate.data);
		const mimeType = cleanText(candidate.mimeType);
		if (!data || !mimeType?.startsWith("image/")) continue;
		const name = cleanText(candidate.name) ?? "shared-image";
		out.push({ name, mimeType, data });
	}
	return out.length > 0 ? out : undefined;
}

/** Validate and normalize one share payload, returning null when empty. */
export function normalizeSharedPayload(raw: unknown): SharedPayload | null {
	if (!raw || typeof raw !== "object") return null;
	const candidate = raw as { subject?: unknown; text?: unknown; images?: unknown };
	const subject = cleanText(candidate.subject);
	const text = cleanText(candidate.text);
	const images = normalizeImages(candidate.images);
	if (!subject && !text && !images) return null;
	const out: SharedPayload = {};
	if (subject) out.subject = subject;
	if (text) out.text = text;
	if (images) out.images = images;
	return out;
}

/** Enqueue a normalized share payload and emit `SHARE_RECEIVED_EVENT`. */
export function enqueuePendingShare(raw: unknown): SharedPayload | null {
	const payload = normalizeSharedPayload(raw);
	if (!payload) return null;
	pendingQueue.push(payload);
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(SHARE_RECEIVED_EVENT, { detail: payload }));
	}
	return payload;
}

/** Whether at least one unconsumed share payload is waiting. */
export function hasPendingShare(): boolean {
	return pendingQueue.length > 0;
}

/** Drain and return every pending share payload (each item returned once). */
export function consumePendingShare(): SharedPayload[] {
	if (pendingQueue.length === 0) return [];
	return pendingQueue.splice(0, pendingQueue.length);
}

/**
 * Merge a shared payload's subject/text into an existing composer draft without
 * duplicating identical subject/text or overwriting what the user already typed.
 */
export function mergeSharedTextIntoDraft(existingDraft: string, payload: SharedPayload): string {
	const parts: string[] = [];
	if (payload.subject) parts.push(payload.subject);
	if (payload.text && payload.text !== payload.subject) parts.push(payload.text);
	const incoming = parts.join("\n").trim();
	if (!incoming) return existingDraft;
	if (existingDraft.trim().length === 0) return incoming;
	return `${existingDraft}\n\n${incoming}`;
}

/** Decode a base64 shared image into a browser `File` for `processImageFile`. */
export function sharedImageToFile(image: SharedImage): File {
	const binary = atob(image.data);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return new File([bytes], image.name || "shared-image", { type: image.mimeType || "image/png" });
}

let shareHandlerInstalled = false;

async function drainNativeShares(): Promise<void> {
	const nativePromise = window.Capacitor?.nativePromise;
	if (typeof nativePromise !== "function") return;
	try {
		const res = await nativePromise<{ items?: unknown }>("ShareTarget", "consumePendingShare", {});
		const items = Array.isArray(res?.items) ? res.items : [];
		for (const item of items) {
			enqueuePendingShare(item);
		}
	} catch {
		// Plugin absent on older shells or non-Android builds — stay inert.
	}
}

/**
 * Wire cold-start drain and warm-start push wakeups from `ShareTargetPlugin`.
 * Desktop and browser entries never call this.
 */
export async function setupShareTargetHandler(): Promise<void> {
	if (!isNativeShell() || shareHandlerInstalled) return;
	shareHandlerInstalled = true;
	window.addEventListener(NATIVE_SHARE_SIGNAL_EVENT, () => {
		void drainNativeShares();
	});
	// Capacitor 8 delivers `shareReceived` through addListener. The native
	// queue is drained by consumePendingShare, so the listener only wakes
	// the drain — enqueueing the event payload would duplicate items.
	const plugin = getShareTargetPlugin();
	if (typeof plugin?.addListener === "function") {
		void plugin
			.addListener("shareReceived", () => {
				void drainNativeShares();
			})
			.catch(() => {});
	}
	await drainNativeShares();
}
