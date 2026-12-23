/**
 * Main-window navigation policy. Prefix checks such as
 * `url.startsWith("http://localhost")` treat `http://localhost.attacker.example`
 * as local and leave the privileged preload attached to a foreign page.
 */
"use strict";

function parseHttpUrl(url) {
	if (typeof url !== "string" || !url) return null;
	try {
		return new URL(url);
	} catch {
		return null;
	}
}

function isLoopbackHostname(hostname) {
	const host = String(hostname ?? "")
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, "");
	if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
	return /^127(?:\.\d{1,3}){3}$/.test(host);
}

/** In-window navigation the MusePi renderer is allowed to keep. */
function isAppLocalNavigation(url) {
	if (typeof url !== "string" || !url) return false;
	if (url.startsWith("file:")) return true;
	const parsed = parseHttpUrl(url);
	if (!parsed) return false;
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
	return isLoopbackHostname(parsed.hostname);
}

/** http(s) URL with an explicit scheme separator, safe for shell.openExternal. */
function isExternalHttpUrl(url) {
	const parsed = parseHttpUrl(url);
	return Boolean(parsed && (parsed.protocol === "http:" || parsed.protocol === "https:"));
}

module.exports = {
	isAppLocalNavigation,
	isExternalHttpUrl,
	isLoopbackHostname,
};
