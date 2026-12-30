/**
 * Read a host-side file as a data URL for the renderer.
 *
 * Electron can read through the preload bridge. A plain browser served by the
 * desktop web gateway cannot, so the same bytes come from daemon `fs.readBytes`.
 */

import type { RpcClient } from "@musepi/client-core";

const MIME_BY_EXT: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	avif: "image/avif",
	svg: "image/svg+xml",
	bmp: "image/bmp",
	ico: "image/x-icon",
};

function mimeForPath(filePath: string): string {
	const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
	return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export async function readHostFileDataUrl(
	filePath: string,
	rpc?: Pick<RpcClient, "request"> | null,
): Promise<string | null> {
	if (!filePath) return null;
	const bridge = typeof window !== "undefined" ? window.electronAPI : undefined;
	if (typeof bridge?.readFileDataUrl === "function") {
		try {
			const result = await bridge.readFileDataUrl(filePath);
			if (result?.dataUrl) return result.dataUrl;
		} catch {
			// Fall through to the daemon read when the local bridge cannot see the path.
		}
	}
	if (!rpc) return null;
	try {
		const result = await rpc.request<{ base64?: string; mime?: string; error?: string }>("fs.readBytes", {
			path: filePath,
		});
		if (result.error || result.base64 === undefined) return null;
		const mime = result.mime && result.mime !== "application/octet-stream" ? result.mime : mimeForPath(filePath);
		return `data:${mime};base64,${result.base64}`;
	} catch {
		return null;
	}
}

/** Open a host file with the OS default app, or download it in a plain browser. */
export async function openHostFile(filePath: string, rpc?: Pick<RpcClient, "request"> | null): Promise<boolean> {
	if (!filePath) return false;
	const bridge = typeof window !== "undefined" ? window.electronAPI : undefined;
	if (typeof bridge?.openWith === "function") {
		try {
			return await bridge.openWith("", filePath);
		} catch {
			// Fall through to a browser download when the local bridge cannot open the path.
		}
	}
	if (!rpc) return false;
	return downloadHostFile(filePath, rpc);
}

/** Download a host file in the browser when the OS "open with" bridge is absent. */
export async function downloadHostFile(
	filePath: string,
	rpc: Pick<RpcClient, "request">,
	downloadName?: string,
): Promise<boolean> {
	try {
		const result = await rpc.request<{ base64?: string; mime?: string; error?: string }>("fs.readBytes", {
			path: filePath,
		});
		if (result.error || result.base64 === undefined) return false;
		const bytes = Uint8Array.from(atob(result.base64), char => char.charCodeAt(0));
		const mime = result.mime || mimeForPath(filePath);
		const blob = new Blob([bytes], { type: mime });
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = downloadName || filePath.split(/[/\\]/).pop() || "download";
		anchor.rel = "noopener";
		document.body.appendChild(anchor);
		anchor.click();
		anchor.remove();
		URL.revokeObjectURL(url);
		return true;
	} catch {
		return false;
	}
}
