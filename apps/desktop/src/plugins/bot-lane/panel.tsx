import { t } from "@musepi/client-core";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { pushActionToast } from "../../lib/action-toast";
import { usePrompt } from "../../lib/prompt-dialog";
import type { SlotComponentProps } from "../../lib/slot-host";

/**
 * `sidebar.panel.bot` slot entry — the bot lane's second-tier panel.
 *
 * Layout follows `gui-side-panel.css` like the task center and capability
 * panels: one full-width primary action, one compact action row, flat rows
 * with a single accent for the current bot, and a one-line empty hint. No
 * destination heading (the content header owns it) and no icons: the panel
 * reads as a list of identities, not as a second toolbar.
 *
 * Data is the daemon's bot RPCs only. The bot identity type is restated here
 * as a structural wire shape instead of importing `bots/store` — that module
 * carries `node:fs`, and a compiled artifact must not bundle it.
 *
 * Both writes are separate exported functions because each carries a rule the
 * panel must not re-derive: `startBotChat` sends `botId` alone (the daemon
 * refuses `cwd` beside it), and `renameBot` reads `bot.get` first because
 * `bot.upsert` REPLACES the whole identity — sending only `{id, name}` would
 * silently clear the bot's preset, model and workspace.
 */

/** The identity fields the panel reads and must send back on a write. */
interface BotWireIdentity {
	id: string;
	name: string;
	preset?: string;
	model?: string;
	memoryBank?: string;
	workspace?: string;
}

/** The RPC surface this panel needs; structural so a test mounts no client. */
type BotRpc = NonNullable<SlotComponentProps["rpc"]>;

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Start (or resume) a bot's one continuous conversation.
 *
 * `botId` alone: the daemon resolves the workspace and preset from the
 * identity and rejects any `cwd`/`additionalDirectories` passed beside it.
 */
export async function startBotChat(rpc: BotRpc, botId: string): Promise<string> {
	const result = await rpc.request<{ sessionId: string }>("session.create", { botId });
	return result.sessionId;
}

/**
 * Rename a bot without dropping the rest of its identity.
 *
 * `bot.upsert` writes exactly the fields it is handed, so the current identity
 * is read first and the new name is applied over it. A partial upsert here
 * would clear `preset`, `model` and `workspace` with no error.
 */
export async function renameBot(rpc: BotRpc, botId: string, name: string): Promise<void> {
	const current = await rpc.request<BotWireIdentity | null>("bot.get", { id: botId });
	if (current === null) throw new Error(`bot.get returned no identity for "${botId}"`);
	await rpc.request("bot.upsert", { ...current, name });
}

export default function BotLanePanel({ rpc, onOpenSession }: SlotComponentProps): ReactNode {
	const [bots, setBots] = useState<BotWireIdentity[] | null>(null);
	const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
	const [loadError, setLoadError] = useState<string | null>(null);
	const [reloadToken, setReloadToken] = useState(0);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [createdAt, setCreatedAt] = useState<string | null>(null);
	const { prompt } = usePrompt();

	useEffect(() => {
		if (!rpc) {
			setBots([]);
			setLoadState("ready");
			return;
		}
		let alive = true;
		setLoadState("loading");
		setLoadError(null);
		void rpc
			.request<BotWireIdentity[]>("bot.list", {})
			.then(list => {
				if (!alive) return;
				setBots(Array.isArray(list) ? list : []);
				setLoadState("ready");
			})
			.catch(error => {
				if (!alive) return;
				setBots(null);
				setLoadError(errorText(error));
				setLoadState("error");
			});
		return () => {
			alive = false;
		};
	}, [rpc, reloadToken]);

	// A selection never survives the row it pointed at: a bot deleted in
	// another window must not keep the primary action armed.
	useEffect(() => {
		if (selectedId === null || bots === null) return;
		if (!bots.some(bot => bot.id === selectedId)) setSelectedId(null);
	}, [bots, selectedId]);

	const selected = useMemo(() => (bots ?? []).find(bot => bot.id === selectedId) ?? null, [bots, selectedId]);

	const start = useCallback(async (): Promise<void> => {
		if (!rpc || selected === null || busy) return;
		setBusy(true);
		setCreatedAt(null);
		try {
			const sessionId = await startBotChat(rpc, selected.id);
			if (onOpenSession) onOpenSession(sessionId);
			else setCreatedAt(selected.id);
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsStartFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	}, [rpc, selected, busy, onOpenSession]);

	const rename = useCallback(async (): Promise<void> => {
		if (!rpc || selected === null || busy) return;
		const name = await prompt({ title: t("settings.rename"), defaultValue: selected.name });
		const trimmed = name?.trim();
		if (!trimmed || trimmed === selected.name) return;
		setBusy(true);
		try {
			await renameBot(rpc, selected.id, trimmed);
			setBots(previous => previous?.map(bot => (bot.id === selected.id ? { ...bot, name: trimmed } : bot)) ?? null);
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	}, [rpc, selected, busy, prompt]);

	const renderBody = (): ReactNode => {
		if (loadState === "error") {
			return (
				<div className="gui-side-panel-empty" role="alert">
					<div className="gui-side-panel-empty-title">{t("agents.botsLoadFailed")}</div>
					{loadError !== null && <div className="gui-side-panel-empty-desc">{loadError}</div>}
					<button
						type="button"
						className="gui-btn gui-btn--small mt-2 self-start"
						onClick={() => setReloadToken(token => token + 1)}
					>
						{t("settings.sessionManager.retry")}
					</button>
				</div>
			);
		}
		if (bots === null) {
			return (
				<div className="gui-side-panel-empty" role="status">
					<div className="gui-side-panel-empty-desc">{t("agents.botsLoading")}</div>
				</div>
			);
		}
		if (bots.length === 0) {
			return (
				<div className="gui-side-panel-empty" role="status">
					<div className="gui-side-panel-empty-title">{t("agents.botsEmpty")}</div>
				</div>
			);
		}
		return (
			<div className="gui-side-panel-section" role="list">
				<div className="gui-side-panel-section-title">
					<span>{t("agents.botsTitle")}</span>
					<span className="gui-side-panel-count">{bots.length}</span>
				</div>
				{bots.map(bot => (
					<button
						key={bot.id}
						type="button"
						role="listitem"
						data-bot-id={bot.id}
						aria-current={bot.id === selectedId}
						className={`gui-side-panel-row${bot.id === selectedId ? " gui-side-panel-row--active" : ""}`}
						onClick={() => {
							setSelectedId(bot.id);
							setCreatedAt(null);
						}}
					>
						<span className="gui-side-panel-row-dot" />
						<span className="gui-side-panel-row-label">{bot.name}</span>
					</button>
				))}
			</div>
		);
	};

	return (
		<aside
			className="gui-pane-side gui-pane-side--immersive gui-bot-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden"
			aria-label={t("agents.botsTitle")}
		>
			<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
			<div className="gui-side-panel-head">
				<button
					type="button"
					className="gui-side-panel-primary"
					data-bot-action="start"
					disabled={rpc === null || rpc === undefined || selected === null || busy}
					onClick={() => void start()}
				>
					{t("agents.botStartChat")}
				</button>
				<div className="gui-side-panel-tools">
					<button
						type="button"
						className="gui-btn gui-btn--small"
						data-bot-action="rename"
						disabled={rpc === null || rpc === undefined || selected === null || busy}
						onClick={() => void rename()}
					>
						{t("settings.rename")}
					</button>
				</div>
			</div>
			<div className="gui-side-panel-scroll">
				{renderBody()}
				{/* No host navigation (a slot mount receives only rpc): the session
				 * exists now, and 首页 owns the session list that opens it. */}
				{createdAt !== null && (
					<div className="gui-side-panel-empty" role="status" data-bot-created-hint>
						<div className="gui-side-panel-empty-desc">{t("agents.botsCreatedHint")}</div>
					</div>
				)}
			</div>
		</aside>
	);
}
