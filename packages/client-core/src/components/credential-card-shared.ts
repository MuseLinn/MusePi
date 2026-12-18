import type { CSSProperties } from "react";

/**
 * Shared bits of the one-time-code and browser-handoff cards (W505). Both sit
 * in the same composer dock as the secret request card, so they keep its
 * column geometry and its short settled-line linger.
 */

/** How long a settled status bar stays before the host is asked to clear it. */
export const CREDENTIAL_CARD_SETTLED_LINGER_MS = 1600;

/** Flush-left with the composer column: overrides the ask card's inset. */
export const CREDENTIAL_CARD_STYLE: CSSProperties = { width: "100%", maxWidth: 460, marginLeft: 0 };

/** The host (with a non-default port) of an origin, for the mono identity line. */
export function credentialOriginHost(origin?: string): string {
	const raw = (origin ?? "").trim();
	if (!raw) return "";
	const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
	try {
		return new URL(candidate).host.toLowerCase();
	} catch {
		return raw
			.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
			.split(/[/?#]/)[0]!
			.toLowerCase();
	}
}

/** One-time codes ignore spaces and hyphens when counting and when sent. */
export function normalizeOneTimeCode(raw: string): string {
	return raw.replace(/[\s-]+/g, "");
}

export const ONE_TIME_CODE_MIN_LENGTH = 4;
export const ONE_TIME_CODE_MAX_LENGTH = 12;

/** 4–12 ASCII letters or digits after spaces and hyphens are removed. */
export function isValidOneTimeCode(raw: string): boolean {
	const code = normalizeOneTimeCode(raw);
	return (
		code.length >= ONE_TIME_CODE_MIN_LENGTH && code.length <= ONE_TIME_CODE_MAX_LENGTH && /^[A-Za-z0-9]+$/.test(code)
	);
}
