/**
 * Shared file-read helper for edit-mode utilities.
 *
 * Reads a file via Bun and rethrows ENOENT as a user-facing "File not found"
 * error referencing the display path.
 */
import { isEnoent } from "@musepi/pi-utils";
import type { ToolSession } from "../tools";
import { routeReadThroughBridge } from "../tools/acp-bridge";
import { isNotebookPath, readEditableNotebookText, serializeEditedNotebookText } from "./notebook";

export async function readEditFileText(
	absolutePath: string,
	path: string,
	session?: ToolSession,
	signal?: AbortSignal,
): Promise<string> {
	try {
		if (isNotebookPath(absolutePath)) return await readEditableNotebookText(absolutePath, path);
		if (session) {
			const bridgeContent = await routeReadThroughBridge(session, path, absolutePath, signal);
			if (bridgeContent !== undefined) return bridgeContent;
		}
		return await Bun.file(absolutePath).text();
	} catch (error) {
		if (isEnoent(error)) {
			throw new Error(`File not found: ${path}`);
		}
		throw error;
	}
}

export async function serializeEditFileText(absolutePath: string, path: string, content: string): Promise<string> {
	if (isNotebookPath(absolutePath)) return serializeEditedNotebookText(absolutePath, path, content);
	return content;
}
