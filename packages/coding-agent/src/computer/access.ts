/**
 * Per-application computer-use consent.
 *
 * Model scripts cannot approve their own access. A window or launch operation
 * asks the human through the session's existing UI select/ask card; the card
 * shows a countdown when the UI supports one, defaults its cursor to Deny, and
 * treats a missing UI, cancellation, refusal or timeout as denial. Saved
 * decisions are per owner (bot) and can be revoked through the daemon
 * `computer.accessRevoke` route or the store helpers, never shared globally.
 */

import { logger } from "@musepi/pi-utils";
import type { ExtensionUIContext } from "../extensibility/extensions/types";
import { t } from "../i18n";
import { ToolAbortError, ToolError, throwIfAborted } from "../tools/tool-errors";
import {
	computerAccessDisplayName,
	computerAppKey,
	readComputerAccessGrant,
	readFirstUseDismissed,
	writeComputerAccessGrant,
	writeFirstUseDismissed,
} from "./access-store";

export type ComputerAccessAction = "observe" | "input" | "launch";

/** One app/window operation that needs a current consent decision. */
export interface ComputerAccessRequest {
	app: string;
	title?: string;
	windowId?: string;
	action: ComputerAccessAction;
}

/** The live session fields consent needs; `uiContext` is read lazily. */
export interface ComputerAccessSession {
	readonly uiContext?: ExtensionUIContext;
	readonly botId?: string;
	readonly botLane?: boolean;
	readonly hasUI?: boolean;
	readonly taskDepth?: number;
	readonly helperSession?: boolean;
	readonly settings?: { getAgentDir?: () => string };
}

export interface ComputerAccessOptions {
	/** Countdown budget for each app prompt when the UI renders one. Default 30 s; 0 disables it. */
	timeoutMs?: number;
	/** Override the durable store directory (tests). */
	agentDir?: string;
	now?: () => number;
}

/** Default app-consent countdown, matching the safety stack's 30-second prompt. */
export const COMPUTER_ACCESS_TIMEOUT_MS = 30_000;

const DENIED_PREFIX = "ComputerAccessDenied";
const TIMED_OUT_PREFIX = "ComputerAccessTimedOut";
const UNAVAILABLE_PREFIX = "ComputerAccessUnavailable";

export class ComputerAccessController {
	readonly #session: ComputerAccessSession;
	readonly #timeoutMs: number;
	readonly #now: () => number;
	readonly #agentDir: string | undefined;
	readonly #ownerKey: string | undefined;
	readonly #sessionAllow = new Set<string>();
	readonly #sessionDeny = new Map<string, string>();
	readonly #pending = new Map<string, Promise<void>>();

	constructor(session: ComputerAccessSession, options: ComputerAccessOptions = {}) {
		this.#session = session;
		this.#timeoutMs = options.timeoutMs ?? COMPUTER_ACCESS_TIMEOUT_MS;
		this.#now = options.now ?? Date.now;
		this.#agentDir = options.agentDir ?? session.settings?.getAgentDir?.();
		this.#ownerKey = session.botId ? `bot:${session.botId}` : undefined;
	}

	/** Owner name used for durable grants; undefined for session-only workbench runs. */
	get ownerKey(): string | undefined {
		return this.#ownerKey;
	}

	/** Ensure the current user decision allows `request`, or fail closed. */
	async ensureAccess(request: ComputerAccessRequest, signal?: AbortSignal): Promise<void> {
		throwIfAborted(signal);
		const key = computerAppKey(request);
		if (this.#sessionAllow.has(key)) return;
		const denied = this.#sessionDeny.get(key);
		if (denied !== undefined) throw new ToolError(denied);
		const existing = this.#pending.get(key);
		if (existing) return await existing;

		const pending = this.#resolve(request, key, signal).finally(() => {
			if (this.#pending.get(key) === pending) this.#pending.delete(key);
		});
		this.#pending.set(key, pending);
		return await pending;
	}

	async #resolve(request: ComputerAccessRequest, key: string, signal?: AbortSignal): Promise<void> {
		const display = computerAccessDisplayName(request);
		const persistent = this.#ownerKey !== undefined && this.#agentDir !== undefined;
		if (persistent) {
			const saved = readComputerAccessGrant(this.#agentDir!, this.#ownerKey!, key);
			if (saved?.decision === "allow") {
				this.#sessionAllow.add(key);
				return;
			}
			if (saved?.decision === "deny") {
				const message = `${DENIED_PREFIX}: User denied this and all future access to "${display}". Do not use another tool to bypass this decision.`;
				this.#sessionDeny.set(key, message);
				throw new ToolError(message);
			}
		}

		const ui = this.#session.uiContext;
		await this.#firstUseNotice(ui, signal);
		throwIfAborted(signal);

		if (this.#session.hasUI === false || !ui || typeof ui.select !== "function") {
			throw new ToolError(
				`${UNAVAILABLE_PREFIX}: no interactive UI is available to approve computer access to "${display}". Nothing was sent.`,
			);
		}

		const allowSession = t("Allow for this session");
		const alwaysAllow = t("Always allow");
		const alwaysDeny = t("Always deny");
		const deny = t("Deny");
		const options = persistent ? [allowSession, alwaysAllow, alwaysDeny, deny] : [allowSession, deny];
		const denyIndex = options.indexOf(deny);
		const timeout =
			this.#timeoutMs > 0 && (ui.timeoutStartsOnPresentation === true || ui.widgetAnswers === true)
				? this.#timeoutMs
				: undefined;
		let timedOut = false;
		let choice: string | undefined;
		try {
			choice = await ui.select(`${t("Allow computer use to access")} ${display}?`, options, {
				helpText: t(
					"Computer access lets the agent observe this app and send it input while the task runs. This decision is separate from tool approval.",
				),
				initialIndex: denyIndex,
				onTimeout: () => {
					timedOut = true;
				},
				...(timeout === undefined ? {} : { timeout }),
				...(signal === undefined ? {} : { signal }),
			});
		} catch (error) {
			if (signal?.aborted) throw new ToolAbortError();
			throw error;
		}
		throwIfAborted(signal);

		if (choice === allowSession || choice === alwaysAllow) {
			if (choice === alwaysAllow && persistent) {
				try {
					writeComputerAccessGrant(this.#agentDir!, this.#ownerKey!, key, {
						app: display,
						decision: "allow",
						updatedAt: this.#now(),
					});
				} catch (error) {
					logger.warn("computer access grant could not be saved", {
						error: error instanceof Error ? error.message : String(error),
					});
					throw new ToolError(
						`${UNAVAILABLE_PREFIX}: the computer access decision could not be saved for "${display}"; nothing was sent.`,
					);
				}
			}
			this.#sessionAllow.add(key);
			return;
		}

		if (choice === alwaysDeny && persistent) {
			try {
				writeComputerAccessGrant(this.#agentDir!, this.#ownerKey!, key, {
					app: display,
					decision: "deny",
					updatedAt: this.#now(),
				});
			} catch (error) {
				logger.warn("computer access denial could not be saved", {
					error: error instanceof Error ? error.message : String(error),
				});
			}
			const message = `${DENIED_PREFIX}: User denied this and all future access to "${display}". Do not use another tool to bypass this decision.`;
			this.#sessionDeny.set(key, message);
			throw new ToolError(message);
		}

		const message = timedOut
			? `${TIMED_OUT_PREFIX}: Approval request for "${display}" timed out without a user response, so access was not granted. Do not retry computer use for this application on your own; use an alternative approach if appropriate, or inform the user and wait before trying again.`
			: `${DENIED_PREFIX}: User denied access to "${display}". Do not use another tool to bypass this decision.`;
		this.#sessionDeny.set(key, message);
		throw new ToolError(message);
	}

	async #firstUseNotice(ui: ExtensionUIContext | undefined, signal?: AbortSignal): Promise<void> {
		if (!this.#agentDir || readFirstUseDismissed(this.#agentDir)) return;
		// Delegated sessions do not own first-run onboarding; the root session shows it.
		if ((this.#session.taskDepth ?? 0) > 0) return;
		if (this.#session.hasUI === false || !ui || typeof ui.select !== "function") return;
		const timeout =
			this.#timeoutMs > 0 && (ui.timeoutStartsOnPresentation === true || ui.widgetAnswers === true)
				? this.#timeoutMs
				: undefined;
		let dismissed: string | undefined;
		try {
			dismissed = await ui.select(t("New feature: computer use"), [t("Got it"), t("Not now")], {
				helpText: t(
					"Computer use can observe desktop apps and send input. You will be asked to approve each app before the agent accesses it; pressing Stop ends the run. In computer settings you can switch this feature off.",
				),
				// The timeout fallback is "Not now", so an unanswered notice never
				// records the acknowledgment; only choosing "Got it" saves it.
				initialIndex: 1,
				...(timeout === undefined ? {} : { timeout }),
				...(signal === undefined ? {} : { signal }),
			});
		} catch {
			if (signal?.aborted) throw new ToolAbortError();
			return;
		}
		if (dismissed !== t("Got it") || signal?.aborted) return;
		try {
			writeFirstUseDismissed(this.#agentDir);
		} catch (error) {
			logger.warn("computer first-use dismissal was not saved", {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
}
