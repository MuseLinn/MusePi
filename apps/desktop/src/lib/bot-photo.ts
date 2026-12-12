import type { RpcClient } from "@musepi/client-core";
import { useEffect, useReducer } from "react";
import { dataUrlToBlob, readFileAsDataURL } from "@musepi/client-core/src/lib/image-resize";

/**
 * A bot's uploaded photo face, fetched on demand.
 *
 * The identity carries only the `photo` token; the image bytes live beside
 * `bot.json` on the daemon and travel only through `bot.avatarRead` — a list
 * poll must never carry a picture per bot. Surfaces that draw a photo bot ask
 * here instead of each wiring its own request: one cache, one in-flight
 * request per bot, and an upload in one surface shows in every other without
 * a poll. A cached `null` means "asked, none there" and is just as cached —
 * a bot faceswitched to a procedural preset stops asking.
 */
const cache = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();
const listeners = new Set<() => void>();

function notify(): void {
	for (const listener of listeners) listener();
}

/** Seed or clear one bot's cached photo (an upload, a removal). Subscribers re-read. */
export function setCachedBotPhoto(botId: string, dataUrl: string | null): void {
	cache.set(botId, dataUrl);
	notify();
}

function fetchBotPhoto(rpc: RpcClient, botId: string): Promise<string | null> {
	const cached = cache.get(botId);
	if (cached !== undefined) return Promise.resolve(cached);
	const inFlight = pending.get(botId);
	if (inFlight) return inFlight;
	const request = rpc
		.request<{ dataUrl: string | null }>("bot.avatarRead", { id: botId })
		.then(reply => reply?.dataUrl ?? null)
		.catch(() => null)
		.then(dataUrl => {
			pending.delete(botId);
			// A write may have landed while the read was out; its value wins.
			if (!cache.has(botId)) cache.set(botId, dataUrl);
			notify();
			return cache.get(botId) ?? null;
		});
	pending.set(botId, request);
	return request;
}

/** One bot's photo data URL, or undefined while unfetched / when it has none. */
export function useBotPhoto(rpc: RpcClient | null, botId: string | null, enabled: boolean): string | undefined {
	const [, bump] = useReducer((n: number) => n + 1, 0);
	useEffect(() => {
		const listener = (): void => bump();
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	}, []);
	useEffect(() => {
		if (!rpc || !enabled || !botId) return;
		void fetchBotPhoto(rpc, botId);
	}, [rpc, botId, enabled]);
	if (!enabled || !botId) return undefined;
	return cache.get(botId) ?? undefined;
}

/** The photos for a set of bots wearing them, keyed by bot id. */
export function useBotPhotos(rpc: RpcClient | null, botIds: readonly string[]): Record<string, string> {
	const [, bump] = useReducer((n: number) => n + 1, 0);
	useEffect(() => {
		const listener = (): void => bump();
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	}, []);
	const key = botIds.join("\n");
	useEffect(() => {
		if (!rpc || botIds.length === 0) return;
		for (const botId of botIds) void fetchBotPhoto(rpc, botId);
		// `key` is the ids; the array identity changes every render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [rpc, key]);
	const out: Record<string, string> = {};
	for (const botId of botIds) {
		const dataUrl = cache.get(botId);
		if (dataUrl) out[botId] = dataUrl;
	}
	return out;
}

/** Whether an identity's avatar token names the uploaded photo. */
export function isPhotoAvatar(avatar: string | undefined): boolean {
	const raw = avatar?.trim() ?? "";
	return raw === "photo" || raw.startsWith("photo:");
}

/** The daemon's decoded-size ceiling for an uploaded face (256 KiB). */
const PHOTO_MAX_BYTES = 256 * 1024;
/** Longest edge a face is drawn at is 88px; 512 keeps retina crisp without shipping a wallpaper. */
const PHOTO_MAX_EDGE = 512;

function dataUrlBytes(dataUrl: string): number {
	const comma = dataUrl.indexOf(",");
	return comma === -1 ? 0 : Math.floor(((dataUrl.length - comma - 1) * 3) / 4);
}

/**
 * Shrink a picked image to what a face needs: longest edge 512px, then the
 * daemon's 256 KiB budget. A small-enough pick is kept untouched (an animated
 * gif keeps its frames); anything larger is rasterized once.
 */
export async function downscalePhotoDataUrl(dataUrl: string): Promise<string> {
	try {
		const blob = dataUrlToBlob(dataUrl);
		const bitmap = await createImageBitmap(blob);
		try {
			const { width, height } = bitmap;
			if (width <= PHOTO_MAX_EDGE && height <= PHOTO_MAX_EDGE && dataUrlBytes(dataUrl) <= PHOTO_MAX_BYTES) {
				return dataUrl;
			}
			const scale = Math.min(PHOTO_MAX_EDGE / width, PHOTO_MAX_EDGE / height, 1);
			const canvas = document.createElement("canvas");
			canvas.width = Math.max(1, Math.round(width * scale));
			canvas.height = Math.max(1, Math.round(height * scale));
			const ctx = canvas.getContext("2d");
			if (!ctx) return dataUrl;
			ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
			// PNG keeps a crisp logo crisp; a photograph under the cap as JPEG
			// is a fraction of the PNG size. The daemon rejects what is left.
			const png = canvas.toDataURL("image/png");
			if (dataUrlBytes(png) <= PHOTO_MAX_BYTES) return png;
			return canvas.toDataURL("image/jpeg", 0.85);
		} finally {
			bitmap.close();
		}
	} catch {
		return dataUrl;
	}
}

/** Read a picked file into a face-sized data URL, or null when dismissed. */
export async function readPhotoFile(file: File): Promise<string | null> {
	const raw = await readFileAsDataURL(file).catch(() => "");
	if (!raw) return null;
	return downscalePhotoDataUrl(raw);
}
