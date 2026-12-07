/**
 * What the approval gate needs from its host.
 *
 * The gate used to run inside `ExtensionToolWrapper` and reach through the extension
 * runner for these four things. None of them is an extension concern: `hasUI` and
 * `getUIContext` ask the host whether a person can be prompted, `hasHandlers` and
 * `emit` ask whether anyone is listening to the approval events. The runner held them
 * because the runner was where the UI context happened to live.
 *
 * Stating them as a small interface is what lets the gate be tool-pipeline code: the
 * shell provides the four capabilities, and nothing in the gate depends on the
 * extension runner existing.
 */

import type { ExtensionUIContext } from "../../extensibility/extensions/types";

/** The host capabilities an approval decision needs. */
export interface ApprovalHost {
	/** Whether a person can be prompted at all. Provider safety checks fail closed
	 *  without it: no setting and no yolo mode may acknowledge them on the user's
	 *  behalf. */
	hasUI(): boolean;
	/** The prompt surface (select / dialogs). Only called when `hasUI()` is true. */
	getUIContext(): ExtensionUIContext;
	/** Whether anything is listening for approval lifecycle events. */
	hasHandlers(name: string): boolean;
	/** Broadcast one approval lifecycle event. */
	emit(name: string, payload: unknown): void;
}
