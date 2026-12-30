/**
 * On-demand image super-resolution for the HarmonyOS WebView shell.
 *
 * The page asks `harmonyNative.getImageSrCapability()` and only then offers
 * the enhance control. Non-HarmonyOS hosts and API < 26 shells report
 * unavailable, so the lightbox stays on the original pixels.
 */

export interface ImageSrCapability {
	available: boolean;
	api: number;
	reason: string;
	code?: number;
}

export interface ImageSrResult {
	ok: boolean;
	dataUrl?: string;
	width?: number;
	height?: number;
	inputWidth?: number;
	inputHeight?: number;
	scaled?: boolean;
	error?: string;
	code?: number;
}

interface HarmonyImageSrBridge {
	getImageSrCapability?: () => string | Promise<string>;
	superResolveImage?: (dataUrl: string) => string | Promise<string>;
	cancelImageSr?: () => void;
}

function harmonyBridge(): HarmonyImageSrBridge | null {
	if (typeof window === "undefined") return null;
	return (window as Window & { harmonyNative?: HarmonyImageSrBridge }).harmonyNative ?? null;
}

function parseJson<T>(raw: string | undefined, fallback: T): T {
	if (!raw) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

const UNAVAILABLE: ImageSrCapability = { available: false, api: 0, reason: "host" };

let capabilityCache: ImageSrCapability | null = null;
let inflight: Promise<ImageSrResult> | null = null;

export function resetImageSrCacheForTest(): void {
	capabilityCache = null;
	inflight = null;
}

export async function imageSrCapability(): Promise<ImageSrCapability> {
	if (capabilityCache) return capabilityCache;
	const native = harmonyBridge();
	if (!native?.getImageSrCapability) {
		capabilityCache = UNAVAILABLE;
		return capabilityCache;
	}
	try {
		const raw = await native.getImageSrCapability();
		const parsed = parseJson<ImageSrCapability>(typeof raw === "string" ? raw : "", UNAVAILABLE);
		capabilityCache = {
			available: parsed.available === true,
			api: typeof parsed.api === "number" ? parsed.api : 0,
			reason: typeof parsed.reason === "string" ? parsed.reason : "error",
			...(typeof parsed.code === "number" ? { code: parsed.code } : {}),
		};
		return capabilityCache;
	} catch {
		capabilityCache = UNAVAILABLE;
		return capabilityCache;
	}
}

export function cancelImageSr(): void {
	harmonyBridge()?.cancelImageSr?.();
	inflight = null;
}

async function blobToDataUrl(blob: Blob): Promise<string> {
	const buffer = await blob.arrayBuffer();
	const bytes = new Uint8Array(buffer);
	let binary = "";
	for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
	return `data:${blob.type || "image/jpeg"};base64,${btoa(binary)}`;
}

/** Encode any preview src (data:, blob:, http:) as a data URL for the native hop. */
export async function encodeImageForSr(src: string): Promise<string> {
	if (src.startsWith("data:")) return src;
	const response = await fetch(src);
	const blob = await response.blob();
	return blobToDataUrl(blob);
}

export async function superResolveImage(src: string): Promise<ImageSrResult> {
	const capability = await imageSrCapability();
	if (!capability.available) return { ok: false, error: capability.reason };
	const native = harmonyBridge();
	if (!native?.superResolveImage) return { ok: false, error: "host" };
	if (inflight) return { ok: false, error: "busy" };
	const run = (async (): Promise<ImageSrResult> => {
		try {
			const payload = await encodeImageForSr(src);
			const raw = await native.superResolveImage!(payload);
			return parseJson<ImageSrResult>(typeof raw === "string" ? raw : "", { ok: false, error: "error" });
		} catch {
			return { ok: false, error: "error" };
		} finally {
			inflight = null;
		}
	})();
	inflight = run;
	return run;
}
