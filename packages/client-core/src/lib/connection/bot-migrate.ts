import type { NodeConnectionPool } from "./node-pool";

export interface BotMigrateOptions {
	botId: string;
	sourceNodeId: string;
	targetNodeId: string;
	/** Stop bound IM channels on the source node after migration to avoid double-replies. Defaults to true. */
	pauseSourceChannels?: boolean;
}

export interface BotMigrationResult {
	botId: string;
	sourceNodeId: string;
	targetNodeId: string;
	migratedSkills: number;
	avatarTransferred: boolean;
	pausedSourceChannels: string[];
	channelsNeedingCredentials: string[];
	warnings: string[];
}

interface ExportedBotPackage {
	identity: Record<string, unknown>;
	persona: { identity?: string; soul?: string; user?: string };
	skills: Array<{ name: string; description?: string; instructions: string }>;
	routines?: Array<Record<string, unknown>>;
}

interface ChannelSummary {
	kind: string;
	state: string;
	botId?: string;
}

/**
 * Migrate a Bot identity, persona, approved skills, and avatar from one node
 * (e.g. a laptop) to another node (e.g. an always-on VPS) via NodeConnectionPool.
 *
 * Host-specific absolute workspace paths are stripped before upserting on the
 * target node so cross-OS migrations (Windows -> Linux VPS) succeed cleanly.
 * Any IM channels bound to this bot on the source node are paused by default to
 * prevent dual-node responses, and reported back so the user can finish
 * credential verification on the target node.
 */
export async function migrateBotBetweenNodes(
	pool: NodeConnectionPool,
	options: BotMigrateOptions,
): Promise<BotMigrationResult> {
	const { botId, sourceNodeId, targetNodeId, pauseSourceChannels = true } = options;
	if (sourceNodeId === targetNodeId) {
		throw new Error("Source and target nodes must be different");
	}

	const warnings: string[] = [];

	// 1. Export portable bot package from source node.
	const pkg = await pool.request<ExportedBotPackage>(sourceNodeId, "bot.exportPackage", { id: botId });

	// Best-effort avatar read (not every bot has a custom avatar file).
	let avatarDataUrl: string | null = null;
	try {
		const av = await pool.request<{ dataUrl?: string | null }>(sourceNodeId, "bot.avatarRead", { id: botId });
		if (typeof av?.dataUrl === "string" && av.dataUrl.length > 0) {
			avatarDataUrl = av.dataUrl;
		}
	} catch {
		// No custom avatar or unsupported on older daemon.
	}

	// Inspect bound IM channels on the source node.
	let boundChannels: ChannelSummary[] = [];
	try {
		const list = await pool.request<ChannelSummary[]>(sourceNodeId, "channels.list", {});
		boundChannels = (list ?? []).filter(c => c.botId === botId);
	} catch {
		warnings.push("Could not inspect IM channels on source node.");
	}

	// 2. Strip host-specific filesystem paths before upserting onto the target node.
	const portableIdentity: Record<string, unknown> = { ...pkg.identity };
	if ("workspace" in portableIdentity) {
		delete portableIdentity.workspace;
		warnings.push("Source workspace path was omitted so the target node can assign its own directory.");
	}
	if ("extraWorkspaces" in portableIdentity) {
		delete portableIdentity.extraWorkspaces;
	}
	await pool.request(targetNodeId, "bot.upsert", portableIdentity);

	// 3. Transfer persona documents (identity / soul / user).
	for (const part of ["identity", "soul", "user"] as const) {
		const text = pkg.persona?.[part];
		if (typeof text === "string" && text.trim().length > 0) {
			await pool.request(targetNodeId, "bot.personaWrite", { id: botId, part, content: text });
		}
	}

	// 4. Transfer approved skills into the target bot's review queue.
	let migratedSkills = 0;
	if (Array.isArray(pkg.skills) && pkg.skills.length > 0) {
		const imported = await pool.request<{ parked?: string[] }>(targetNodeId, "bot.importSkills", {
			id: botId,
			skills: pkg.skills,
		});
		migratedSkills = imported?.parked?.length ?? pkg.skills.length;
	}

	// 5. Transfer avatar if present.
	let avatarTransferred = false;
	if (avatarDataUrl) {
		try {
			await pool.request(targetNodeId, "bot.avatarWrite", { id: botId, dataUrl: avatarDataUrl });
			avatarTransferred = true;
		} catch {
			warnings.push("Bot avatar could not be copied to the target node.");
		}
	}

	// 6. Pause active IM channels bound to this bot on the source node to avoid dual replies.
	const pausedSourceChannels: string[] = [];
	const channelsNeedingCredentials = boundChannels.map(c => c.kind);
	if (pauseSourceChannels) {
		for (const ch of boundChannels) {
			if (ch.state === "connected" || ch.state === "connecting" || ch.state === "waiting_scan") {
				try {
					await pool.request(sourceNodeId, "channels.stop", { kind: ch.kind });
					pausedSourceChannels.push(ch.kind);
				} catch {
					warnings.push(`Failed to pause channel "${ch.kind}" on source node.`);
				}
			}
		}
	}

	return {
		botId,
		sourceNodeId,
		targetNodeId,
		migratedSkills,
		avatarTransferred,
		pausedSourceChannels,
		channelsNeedingCredentials,
		warnings,
	};
}
