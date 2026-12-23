/**
 * Host / Origin checks for loopback HTTP and WebSocket listeners.
 *
 * Browsers can open `ws://127.0.0.1` and `http://127.0.0.1` from any page.
 * Loopback bind is not authentication: a foreign Origin is a drive-by client,
 * and a non-loopback Host is DNS rebinding. Non-browser clients omit Origin
 * and are admitted; they already run as the local user.
 */

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** Hostname from an HTTP Host header (`127.0.0.1:8300`, `[::1]:8300`). */
export function hostnameFromHostHeader(hostHeader: string | undefined): string | null {
	const raw = hostHeader?.trim() ?? "";
	if (!raw) return null;
	if (raw.startsWith("[")) {
		const end = raw.indexOf("]");
		if (end === -1) return null;
		return raw.slice(0, end + 1).toLowerCase();
	}
	const colon = raw.lastIndexOf(":");
	if (colon !== -1 && raw.indexOf(":") === colon) return raw.slice(0, colon).toLowerCase();
	return raw.toLowerCase();
}

export function isLoopbackHostname(hostname: string): boolean {
	const host = hostname
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, "");
	if (LOOPBACK_HOSTS.has(host) || LOOPBACK_HOSTS.has(`[${host}]`)) return true;
	return /^127(?:\.\d{1,3}){3}$/.test(host);
}

/** True when the Host header names this machine's loopback interface. */
export function isAllowedLoopbackHostHeader(hostHeader: string | undefined): boolean {
	const hostname = hostnameFromHostHeader(hostHeader);
	return hostname !== null && isLoopbackHostname(hostname);
}

/**
 * Browser Origin policy for a loopback listener.
 * Missing Origin: non-browser client. `null` / `file:`: Electron file renderer.
 */
export function isAllowedLoopbackOrigin(originHeader: string | undefined): boolean {
	if (originHeader === undefined || originHeader === "") return true;
	const raw = originHeader.trim();
	if (raw === "null" || raw === "file://") return true;
	try {
		const parsed = new URL(raw);
		if (parsed.protocol === "file:") return true;
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
		return isLoopbackHostname(parsed.hostname);
	} catch {
		return false;
	}
}
