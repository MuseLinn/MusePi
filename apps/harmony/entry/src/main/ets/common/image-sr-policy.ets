/**
 * Portable image super-resolution policy for the HarmonyOS shell.
 *
 * Kept strictly free of `@kit.*` and `@ohos.*` imports so both the ArkTS
 * toolchain and Bun contract tests can execute the exact same gating,
 * dimension, and error-classification logic.
 *
 * Official ImageSRAnalyzer constraints (API 26):
 *   16px < width/height < 2048px, one image per process(), output edge ×4.
 */

export const IMAGE_SR_MIN_API: number = 26;
/** Exclusive lower bound: a legal edge is strictly greater than 16. */
export const IMAGE_SR_MIN_EDGE: number = 16;
/** Exclusive upper bound: a legal edge is strictly less than 2048. */
export const IMAGE_SR_MAX_EDGE: number = 2048;
/** Largest legal edge after downsampling (2048 is exclusive). */
export const IMAGE_SR_MAX_LEGAL_EDGE: number = 2047;
/** Official recommended long-edge ceiling to avoid process timeouts. */
export const IMAGE_SR_RECOMMENDED_EDGE: number = 1024;
/** Encoded payload ceiling for the javaScriptProxy hop (bytes of the data URL). */
export const IMAGE_SR_MAX_PAYLOAD_CHARS: number = 12 * 1024 * 1024;

export const IMAGE_SR_ERROR_UNSUPPORTED: number = 801;
export const IMAGE_SR_ERROR_SERVICE: number = 1018700001;

export interface ImageSrSize {
	width: number;
	height: number;
	scaled: boolean;
}

export interface ImageSrCapability {
	available: boolean;
	api: number;
	reason: string;
	code?: number;
}

export function imageSrApiSupported(sdkApiVersion: number): boolean {
	return sdkApiVersion >= IMAGE_SR_MIN_API;
}

export function imageSrEdgeLegal(edge: number): boolean {
	return edge > IMAGE_SR_MIN_EDGE && edge < IMAGE_SR_MAX_EDGE;
}

export function imageSrInputLegal(width: number, height: number): boolean {
	return imageSrEdgeLegal(width) && imageSrEdgeLegal(height);
}

/**
 * Fit an input into the legal exclusive range. Edges at or below 16 cannot
 * be repaired by downsampling. Edges at or above 2048 scale so the long
 * side becomes 2047, preserving aspect ratio and keeping both edges legal
 * when the source itself was legal on the short side.
 */
export function downsampleForImageSr(width: number, height: number): ImageSrSize {
	const w = Math.round(width);
	const h = Math.round(height);
	if (!(w > 0) || !(h > 0)) {
		return { width: w, height: h, scaled: false };
	}
	if (w <= IMAGE_SR_MIN_EDGE || h <= IMAGE_SR_MIN_EDGE) {
		return { width: w, height: h, scaled: false };
	}
	if (imageSrInputLegal(w, h) && Math.max(w, h) <= IMAGE_SR_RECOMMENDED_EDGE) {
		return { width: w, height: h, scaled: false };
	}
	const maxSide = Math.max(w, h);
	const target = maxSide >= IMAGE_SR_MAX_EDGE || maxSide > IMAGE_SR_RECOMMENDED_EDGE
		? Math.min(IMAGE_SR_MAX_LEGAL_EDGE, IMAGE_SR_RECOMMENDED_EDGE)
		: maxSide;
	if (maxSide <= target && imageSrInputLegal(w, h)) {
		return { width: w, height: h, scaled: false };
	}
	const scale = target / maxSide;
	let nextW = Math.max(IMAGE_SR_MIN_EDGE + 1, Math.floor(w * scale));
	let nextH = Math.max(IMAGE_SR_MIN_EDGE + 1, Math.floor(h * scale));
	if (nextW >= IMAGE_SR_MAX_EDGE) nextW = IMAGE_SR_MAX_LEGAL_EDGE;
	if (nextH >= IMAGE_SR_MAX_EDGE) nextH = IMAGE_SR_MAX_LEGAL_EDGE;
	return { width: nextW, height: nextH, scaled: nextW !== w || nextH !== h };
}

export function imageSrOutputSize(width: number, height: number): ImageSrSize {
	return { width: width * 4, height: height * 4, scaled: false };
}

export function classifyImageSrError(code: number): string {
	if (code === IMAGE_SR_ERROR_UNSUPPORTED) return 'unsupported';
	if (code === IMAGE_SR_ERROR_SERVICE) return 'service';
	return 'error';
}

export function unavailableCapability(api: number, reason: string, code?: number): ImageSrCapability {
	const result: ImageSrCapability = { available: false, api: api, reason: reason };
	if (code !== undefined) {
		result.code = code;
	}
	return result;
}

export function availableCapability(api: number): ImageSrCapability {
	return { available: true, api: api, reason: 'ok' };
}

export function parseDataUrlPayload(raw: string): string | null {
	if (typeof raw !== 'string' || raw.length === 0 || raw.length > IMAGE_SR_MAX_PAYLOAD_CHARS) {
		return null;
	}
	const comma = raw.indexOf(',');
	if (raw.indexOf('data:') === 0 && comma > 0) {
		const meta = raw.slice(5, comma);
		if (meta.indexOf('base64') < 0) {
			return null;
		}
		const payload = raw.slice(comma + 1);
		return payload.length > 0 ? payload : null;
	}
	return raw;
}
