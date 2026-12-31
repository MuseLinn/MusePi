/**
 * Connector enablement state.
 *
 * One versioned JSON file per active state home. It records only what the user
 * decided (`enabled`) and when the catalog last connected it; live connection
 * health stays in the MCP manager, which is the only authority that can observe
 * it. Keeping the two apart prevents a stale `connected` flag from outliving a
 * dead socket.
 *
 * The file is written atomically with owner-only permissions because later
 * connector modes persist credentials beside this state.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir, isEnoent, logger } from "@musepi/pi-utils";
import { writeFileAtomically } from "../utils/atomic-file";
import {
	CONNECTOR_DIR_NAME,
	CONNECTOR_STATE_FILE,
	type ConnectorCliAccountState,
	type ConnectorStateEntry,
	type ConnectorStateFile,
} from "./types";

/** Serialize read-modify-write cycles per state file. */
const stateLocks = new Map<string, Promise<unknown>>();

/** Absolute path of the connector state file. */
export function connectorStatePath(agentDir: string = getAgentDir()): string {
	return path.join(agentDir, CONNECTOR_DIR_NAME, CONNECTOR_STATE_FILE);
}

function emptyState(): ConnectorStateFile {
	return { version: 1, connectors: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseState(raw: unknown, filePath: string): ConnectorStateFile {
	if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.connectors)) {
		logger.warn("Connector state has an unsupported shape; starting empty", { path: filePath });
		return emptyState();
	}
	const connectors: Record<string, ConnectorStateEntry> = {};
	for (const [id, value] of Object.entries(raw.connectors)) {
		if (!isRecord(value) || typeof value.enabled !== "boolean") {
			logger.warn("Connector state entry is invalid; skipping", { path: filePath, id });
			continue;
		}
		const entry: ConnectorStateEntry = { enabled: value.enabled };
		if (typeof value.connectedAt === "number" && Number.isFinite(value.connectedAt)) {
			entry.connectedAt = value.connectedAt;
		}
		if (typeof value.approvedCommand === "string" && value.approvedCommand.length > 0) {
			entry.approvedCommand = value.approvedCommand;
		}
		if (typeof value.approvedCli === "string" && value.approvedCli.length > 0) {
			entry.approvedCli = value.approvedCli;
		}
		if (isRecord(value.cliAccount) && typeof value.cliAccount.state === "string") {
			const account = value.cliAccount;
			const states = ["unprepared", "prepared", "unconfigured", "signed-out", "unverified", "connected"] as const;
			if ((states as readonly string[]).includes(account.state as string)) {
				entry.cliAccount = {
					state: account.state as (typeof states)[number],
					...(typeof account.binaryPath === "string" && account.binaryPath.length > 0
						? { binaryPath: account.binaryPath }
						: {}),
					...(typeof account.appId === "string" && account.appId.length > 0 ? { appId: account.appId } : {}),
					...(typeof account.userName === "string" && account.userName.length > 0
						? { userName: account.userName }
						: {}),
					...(typeof account.checkedAt === "number" && Number.isFinite(account.checkedAt)
						? { checkedAt: account.checkedAt }
						: {}),
				};
			}
		}
		if (value.readOnly === true) {
			entry.readOnly = true;
		}
		if (Array.isArray(value.offFor)) {
			const offFor = value.offFor.filter((b): b is string => typeof b === "string" && b.length > 0);
			if (offFor.length > 0) entry.offFor = [...new Set(offFor)];
		}
		connectors[id] = entry;
	}
	return { version: 1, connectors };
}

/** Read state. A missing file means "nothing enabled", not an error. */
export async function readConnectorState(agentDir: string = getAgentDir()): Promise<ConnectorStateFile> {
	const filePath = connectorStatePath(agentDir);
	let text: string;
	try {
		text = await fs.promises.readFile(filePath, "utf8");
	} catch (error) {
		if (isEnoent(error)) return emptyState();
		logger.warn("Connector state could not be read", {
			path: filePath,
			error: error instanceof Error ? error.message : String(error),
		});
		throw error;
	}
	try {
		return parseState(JSON.parse(text), filePath);
	} catch (error) {
		logger.warn("Connector state is not valid JSON", {
			path: filePath,
			error: error instanceof Error ? error.message : String(error),
		});
		throw new Error(`Connector state is not valid JSON: ${filePath}`);
	}
}

/** Replace the whole state file atomically. */
export async function writeConnectorState(state: ConnectorStateFile, agentDir: string = getAgentDir()): Promise<void> {
	const filePath = connectorStatePath(agentDir);
	await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
	await writeFileAtomically(filePath, `${JSON.stringify(state, null, 2)}\n`);
}

async function withStateLock<T>(filePath: string, action: () => Promise<T>): Promise<T> {
	const previous = stateLocks.get(filePath) ?? Promise.resolve();
	const run = previous.then(action, action);
	stateLocks.set(
		filePath,
		run.then(
			() => undefined,
			() => undefined,
		),
	);
	try {
		return await run;
	} finally {
		if (stateLocks.get(filePath) === run) stateLocks.delete(filePath);
	}
}

/**
 * Enable or disable one connector.
 *
 * Read-modify-write is serialized per file so two daemon calls cannot drop each
 * other's entry. Returns the state after the write.
 */
export async function setConnectorEnabled(
	id: string,
	enabled: boolean,
	agentDir: string = getAgentDir(),
	options: { approvedCommand?: string; approvedCli?: string; readOnly?: boolean } = {},
): Promise<ConnectorStateFile> {
	const filePath = connectorStatePath(agentDir);
	return withStateLock(filePath, async () => {
		const state = await readConnectorState(agentDir);
		const previous = state.connectors[id];
		// Read-only outlives a disable: it is a standing decision about how much
		// of this service a session may touch, and re-enabling should not quietly
		// hand the writes back.
		const readOnly = options.readOnly ?? previous?.readOnly;
		state.connectors[id] = {
			enabled,
			...(enabled
				? { connectedAt: Date.now() }
				: previous?.connectedAt !== undefined
					? { connectedAt: previous.connectedAt }
					: {}),
			// Disabling forgets the process approval; re-enabling a stdio
			// connector must ask again, and a changed command invalidates it.
			...(enabled && options.approvedCommand ? { approvedCommand: options.approvedCommand } : {}),
			...(enabled && options.approvedCli ? { approvedCli: options.approvedCli } : {}),
			...(readOnly === true ? { readOnly: true } : {}),
			// Per-bot exclusions outlive enable/disable cycles, like readOnly:
			// re-enabling a connector must not quietly hand it back to a bot
			// the person switched it off for.
			...(previous?.offFor && previous.offFor.length > 0 ? { offFor: [...previous.offFor] } : {}),
			// The managed CLI's account (binary, app, sign-in) is a fact about the
			// install, not the enablement switch: toggling the row must not
			// forget where its binary lives.
			...(previous?.cliAccount ? { cliAccount: previous.cliAccount } : {}),
		};
		await writeConnectorState(state, agentDir);
		return state;
	});
}

/**
 * Flip the read-only switch for one connector.
 *
 * Kept apart from {@link setConnectorEnabled} because it changes how the
 * connector is mounted, not whether it is: the daemon has to remount the
 * server either way, but a row that is off stays off.
 */
export async function setConnectorReadOnly(
	id: string,
	readOnly: boolean,
	agentDir: string = getAgentDir(),
): Promise<ConnectorStateFile> {
	const filePath = connectorStatePath(agentDir);
	return withStateLock(filePath, async () => {
		const state = await readConnectorState(agentDir);
		const previous = state.connectors[id];
		if (!previous) return state;
		const next: ConnectorStateEntry = { ...previous };
		if (readOnly) next.readOnly = true;
		else delete next.readOnly;
		state.connectors[id] = next;
		await writeConnectorState(state, agentDir);
		return state;
	});
}

/**
 * Switch one connector off (or back on) for one bot (DS Bot `offFor`
 * parity). Creates the entry when absent so the exclusion survives a later
 * enable. Returns the state after the write.
 */
export async function setConnectorBotOff(
	id: string,
	botId: string,
	off: boolean,
	agentDir: string = getAgentDir(),
): Promise<ConnectorStateFile> {
	const filePath = connectorStatePath(agentDir);
	return withStateLock(filePath, async () => {
		const state = await readConnectorState(agentDir);
		const previous = state.connectors[id] ?? { enabled: false };
		const offFor = new Set(previous.offFor ?? []);
		if (off) offFor.add(botId);
		else offFor.delete(botId);
		const next: ConnectorStateEntry = { ...previous };
		if (offFor.size > 0) next.offFor = [...offFor];
		else delete next.offFor;
		state.connectors[id] = next;
		await writeConnectorState(state, agentDir);
		return state;
	});
}

/**
 * Record one managed CLI account observation.
 *
 * Creates the entry when absent (disabled) so prepare/link results survive a
 * later enable; enablement itself stays the caller's decision.
 */
export async function setConnectorCliAccount(
	id: string,
	cliAccount: ConnectorCliAccountState,
	agentDir: string = getAgentDir(),
): Promise<ConnectorStateFile> {
	const filePath = connectorStatePath(agentDir);
	return withStateLock(filePath, async () => {
		const state = await readConnectorState(agentDir);
		const previous = state.connectors[id] ?? { enabled: false };
		state.connectors[id] = { ...previous, cliAccount };
		await writeConnectorState(state, agentDir);
		return state;
	});
}

/** Forget one connector entirely (disconnect + remove its remembered state). */
export async function removeConnectorState(id: string, agentDir: string = getAgentDir()): Promise<ConnectorStateFile> {
	const filePath = connectorStatePath(agentDir);
	return withStateLock(filePath, async () => {
		const state = await readConnectorState(agentDir);
		delete state.connectors[id];
		await writeConnectorState(state, agentDir);
		return state;
	});
}
