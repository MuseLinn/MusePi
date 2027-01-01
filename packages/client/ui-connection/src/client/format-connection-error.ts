import { stripToken } from "@musepi/client-core/src/lib/connection/targets";

export interface FormattedConnectionError {
	summary: string;
	detail: string | null;
}

/**
 * Decode percent-encoded IPC / daemon error strings without throwing on
 * malformed `%` sequences (such as literal `%` in Windows paths or logs).
 */
function safeDecodeErrorText(input: string): string {
	if (!/%[0-9a-fA-F]{2}/.test(input)) return input;
	// Electron/Bun daemon startup errors sometimes serialize stdout/stderr via
	// URLSearchParams-style encoding (`+` for spaces alongside `%3A`, `%0A`).
	const withSpaces = input.includes("%0A") || input.includes("%3A") ? input.replace(/\+/g, " ") : input;
	try {
		return decodeURIComponent(withSpaces);
	} catch {
		return withSpaces.replace(/%([0-9a-fA-F]{2})/g, (match, hex: string) => {
			const code = Number.parseInt(hex, 16);
			return code >= 9 && code <= 126 ? String.fromCharCode(code) : match;
		});
	}
}

/**
 * Turn raw Electron IPC / WebSocket / daemon-start errors into a readable
 * single-line summary plus an optional full detail block for disclosure.
 *
 * Always scrubs tokens before returning.
 */
export function formatConnectionError(raw: string): FormattedConnectionError {
	const scrubbed = stripToken(raw).trim();
	if (!scrubbed) return { summary: "", detail: null };
	const decoded = safeDecodeErrorText(scrubbed);

	const addrInUse = decoded.match(/EADDRINUSE[^0-9]*([0-9.:[\]a-zA-Z-]+:\d+)/);
	if (addrInUse) {
		return {
			summary: `端口 ${addrInUse[1]} 已被其他进程占用 (EADDRINUSE)`,
			detail: decoded,
		};
	}
	if (decoded.includes("EADDRINUSE")) {
		return {
			summary: "本地守护进程端口已被其他进程占用 (EADDRINUSE)",
			detail: decoded,
		};
	}

	const connRefused = decoded.match(/ECONNREFUSED\s+([0-9.:[\]a-zA-Z-]+:\d+)/);
	if (connRefused) {
		const isVerbose = decoded.includes("\n") || decoded.length > 120;
		return {
			summary: isVerbose ? `无法连接到 ${connRefused[1]} (ECONNREFUSED)` : decoded,
			detail: isVerbose ? decoded : null,
		};
	}

	// Clean up Electron's noisy IPC prefix when showing a concise summary.
	const cleaned = decoded.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "").trim();
	const firstLine = cleaned.split(/\r?\n/, 1)[0]?.trim() ?? cleaned;
	const isVerbose = decoded.includes("\n") || decoded.length > 140;
	if (!isVerbose) {
		return { summary: firstLine || decoded, detail: null };
	}
	const summary = firstLine.length > 140 ? `${firstLine.slice(0, 137)}…` : firstLine;
	return { summary, detail: decoded };
}
