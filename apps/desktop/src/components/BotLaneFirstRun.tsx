/**
 * The bot lane's first run, in the main column.
 *
 * The reference's first-run screen is a PAGE — a mark, one sentence about what
 * a bot is, the primary action, then quieter routes — not a block squeezed into
 * a 260px panel. The panel keeps a one-line hint that points here; this is the
 * door itself.
 *
 * It lives in the column so it disappears the moment a conversation opens: the
 * same `selectedId === null` test that owns the surface owns the intro.
 */
import { t } from "@musepi/client-core";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import { type ReactNode, useCallback, useState } from "react";
import { pushActionToast } from "../lib/action-toast";
import { pickFile } from "../lib/electron";
import type { RpcClient } from "../lib/rpc";
import { AgentAvatar } from "./AgentAvatar";

/** A free id for a name, matching the create path's own slug rule. */
function freeBotId(name: string, taken: readonly string[]): string {
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9._-]+/g, "-")
			.replace(/^[.-]+|-+$/g, "")
			.slice(0, 40) || "bot";
	let id = base;
	for (let suffix = 2; taken.includes(id); suffix += 1) id = `${base}-${suffix}`;
	return id;
}

/** A free default name, so making the first bot is one press. */
function freeName(taken: readonly string[]): string {
	const base = t("agents.botsDefaultName");
	const lower = new Set(taken.map(name => name.trim().toLowerCase()));
	if (!lower.has(base.toLowerCase())) return base;
	for (let index = 2; index < 100; index += 1) {
		const candidate = `${base} ${index}`;
		if (!lower.has(candidate.toLowerCase())) return candidate;
	}
	return `${base} ${Date.now()}`;
}

/** The fields an imported file may set; everything else is dropped. */
const IMPORTABLE: ReadonlySet<string> = new Set([
	"name",
	"avatar",
	"color",
	"preset",
	"model",
	"workspace",
	"pinned",
	"hidden",
]);

/**
 * Read one exported identity into something `bot.upsert` accepts.
 *
 * The id is never taken from the file: a file from another profile would
 * otherwise overwrite a bot that already exists here. `main` is not importable
 * because there is only ever one.
 */
export function identityFromImport(
	raw: unknown,
	taken: readonly string[],
): { id: string; identity: Record<string, unknown> } {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw))
		throw new Error("The file does not contain a bot.");
	const source = raw as Record<string, unknown>;
	const record =
		source.bot !== null && typeof source.bot === "object" && !Array.isArray(source.bot)
			? (source.bot as Record<string, unknown>)
			: source;
	const name = typeof record.name === "string" ? record.name.trim() : "";
	if (!name) throw new Error("The file has no bot name.");
	const identity: Record<string, unknown> = { name };
	for (const key of IMPORTABLE) {
		const value = record[key];
		if (key === "pinned" || key === "hidden") {
			if (typeof value === "boolean") identity[key] = value;
			continue;
		}
		if (typeof value === "string" && value.trim()) identity[key] = value.trim();
	}
	return { id: freeBotId(name, taken), identity };
}

export function BotLaneFirstRun({
	rpc,
	onCreated,
}: {
	rpc: RpcClient | null;
	/** Open the new bot's conversation — the reference announces it that way. */
	onCreated(sessionId: string): void;
}): ReactNode {
	const [busy, setBusy] = useState(false);

	const create = useCallback(async (): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		try {
			const existing = await rpc.request<BotIdentity[]>("bot.list", {});
			const taken = (existing ?? []).map(bot => bot.name);
			const name = freeName(taken);
			const id = freeBotId(
				name,
				(existing ?? []).map(bot => bot.id),
			);
			await rpc.request("bot.upsert", { id, name });
			const { sessionId } = await rpc.request<{ sessionId: string }>("session.create", { botId: id });
			onCreated(sessionId);
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("agents.botsSaveFailed"),
				details: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setBusy(false);
		}
	}, [rpc, busy, onCreated]);

	const importBot = useCallback(async (): Promise<void> => {
		if (!rpc || busy) return;
		const picked = await pickFile({ accept: ["json"], multiple: false });
		const file = picked[0];
		if (!file) return;
		setBusy(true);
		try {
			const read = await rpc.request<{ content: string | null }>("fs.read", { path: file });
			if (!read?.content) throw new Error(t("agents.botsImportUnreadable"));
			let parsed: unknown;
			try {
				parsed = JSON.parse(read.content);
			} catch {
				throw new Error(t("agents.botsImportNotJson"));
			}
			const existing = await rpc.request<BotIdentity[]>("bot.list", {});
			const { id, identity } = identityFromImport(
				parsed,
				(existing ?? []).map(bot => bot.id),
			);
			await rpc.request("bot.upsert", { id, ...identity });
			const { sessionId } = await rpc.request<{ sessionId: string }>("session.create", { botId: id });
			onCreated(sessionId);
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("agents.botsImportFailed"),
				details: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setBusy(false);
		}
	}, [rpc, busy, onCreated]);

	return (
		<div className="gui-bot-firstrun" role="status">
			<span className="gui-bot-firstrun-mark" aria-hidden="true">
				{/* A bot face, not a generic sparkle: the thing being created is an
				 *  identity with a face, and this is the only screen that has one
				 *  to show before any exists. */}
				<AgentAvatar state="listening" size={64} seed="bot-first-run" />
			</span>
			<h2 className="gui-bot-firstrun-title">{t("agents.botsFirstTitle")}</h2>
			<p className="gui-bot-firstrun-body">{t("agents.botsFirstBody")}</p>
			<button
				type="button"
				className="gui-btn gui-btn-primary gui-bot-firstrun-action"
				data-bot-firstrun-action="create"
				disabled={rpc === null || busy}
				onClick={() => void create()}
			>
				<span aria-hidden="true">＋</span>
				{t("agents.botsCreate")}
			</button>
			<div className="gui-bot-firstrun-links">
				<button
					type="button"
					className="gui-bot-firstrun-link"
					data-bot-firstrun-action="import"
					disabled={rpc === null || busy}
					onClick={() => void importBot()}
				>
					{t("agents.botsImport")}
				</button>
			</div>
			<p className="gui-bot-firstrun-hint">{t("agents.botsFirstMain")}</p>
		</div>
	);
}
