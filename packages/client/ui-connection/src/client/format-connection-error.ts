import { stripToken } from "@musepi/client-core/src/lib/connection/targets";

export interface FormattedConnectionError {
	summary: string;
	detail: string | null;
	/** Actionable recovery hints shown to the user on the connection gate. */
	guidance: string[];
	/** Optional shell command the user can copy to diagnose/unblock the port. */
	command: string | null;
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

function portCheckCommand(port: string, platform?: string): string {
	if (platform && platform !== "win32") {
		return `lsof -i :${port}`;
	}
	return `netstat -ano | findstr :${port}`;
}

/**
 * Turn raw Electron IPC / WebSocket / daemon-start errors into a readable
 * single-line summary, actionable recovery guidance, plus an optional full
 * detail block for disclosure.
 *
 * Always scrubs tokens before returning.
 */
export function formatConnectionError(raw: string, platform?: string): FormattedConnectionError {
	const scrubbed = stripToken(raw).trim();
	if (!scrubbed) return { summary: "", detail: null, guidance: [], command: null };
	const decoded = safeDecodeErrorText(scrubbed);

	const addrInUse = decoded.match(/EADDRINUSE[^0-9]*([0-9.:[\]a-zA-Z-]+:(\d+))/);
	if (addrInUse) {
		const endpoint = addrInUse[1]!;
		const port = addrInUse[2]!;
		return {
			summary: `端口 ${endpoint} 已被其他进程占用 (EADDRINUSE)`,
			detail: decoded,
			guidance: [
				`端口 ${port} 正被非本应用托管的进程占用（直接重试或重启应用无法释放该端口）。`,
				"请先在终端用下方命令查出占用该端口的 PID，确认无误后结束对应进程，再点击「重试」；或先连接上方可用的 WSL / 远程实例。",
			],
			command: portCheckCommand(port, platform),
		};
	}
	if (decoded.includes("EADDRINUSE")) {
		return {
			summary: "本地守护进程端口已被其他进程占用 (EADDRINUSE)",
			detail: decoded,
			guidance: [
				"本地端口正被外部进程或残留守护进程占用（直接重试或重启应用无法释放）。",
				"请先在终端查明并结束占用端口的进程后再点击「重试」，或先连接上方可用的 WSL / 远程实例。",
			],
			command: portCheckCommand("8300", platform),
		};
	}

	const cannotConnect = decoded.match(/cannot connect to\s+wss?:\/\/([0-9.:[\]a-zA-Z-]+):(\d+)/i);
	if (cannotConnect) {
		const host = cannotConnect[1]!;
		const port = cannotConnect[2]!;
		const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]";
		return {
			summary: isLoopback ? `本地守护进程未在 ${host}:${port} 响应` : `无法连接到 ${host}:${port}`,
			detail: decoded.includes("\n") || decoded.length > 120 ? decoded : null,
			guidance: isLoopback
				? [
						"点击下方「重试连接」重新拉起本地守护进程，或点击「重启应用」。",
						`若多次失败，可在终端排查 ${port} 端口是否被旧进程占用，或先连接上方可用的 WSL / 远程实例。`,
					]
				: ["请确认远端守护进程已启动、网络/SSH 隧道畅通，再点击对应行的「连接」重试。"],
			command: isLoopback ? portCheckCommand(port, platform) : null,
		};
	}

	const connRefused = decoded.match(/ECONNREFUSED\s+([0-9.:[\]a-zA-Z-]+:(\d+))/);
	if (connRefused) {
		const endpoint = connRefused[1]!;
		const port = connRefused[2]!;
		const isVerbose = decoded.includes("\n") || decoded.length > 120;
		return {
			summary: `无法连接到 ${endpoint} (ECONNREFUSED)`,
			detail: isVerbose ? decoded : null,
			guidance: ["守护进程尚未在该端口监听。可点击「重试连接」或「重启应用」，或切换至上方可用的 WSL / 远程实例。"],
			command: portCheckCommand(port, platform),
		};
	}

	// Clean up Electron's noisy IPC prefix when showing a concise summary.
	const cleaned = decoded.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "").trim();
	const firstLine = cleaned.split(/\r?\n/, 1)[0]?.trim() ?? cleaned;
	const isVerbose = decoded.includes("\n") || decoded.length > 140;
	const summary = !isVerbose
		? firstLine || decoded
		: firstLine.length > 140
			? `${firstLine.slice(0, 137)}…`
			: firstLine;
	return {
		summary,
		detail: isVerbose ? decoded : null,
		guidance: ["点击下方「重试连接」或「重启应用」恢复本地连接；如需排查原因，可「导出诊断」查看完整日志。"],
		command: null,
	};
}
