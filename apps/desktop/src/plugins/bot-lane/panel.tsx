import { t } from "@musepi/client-core";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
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
 * Data is the daemon's bot RPCs only. The identity type is the store's own
 * `BotIdentity`, imported as a TYPE — `bots/store` pulls in `node:fs`, so a
 * value import would be bundled into this artifact; `import type` is erased by
 * the compiler. Reusing it (rather than restating the fields) is what keeps a
 * whole-identity write honest when the store grows a field.
 *
 * `bot.list` is polled: `bot-service.ts` broadcasts nothing, so a bot created
 * in another window would otherwise never appear in a pane that stays mounted
 * across destination switches.
 *
 * Both writes are separate exported functions because each carries a rule the
 * panel must not re-derive: `startBotChat` sends `botId` alone (the daemon
 * refuses `cwd` beside it), and `renameBot` reads `bot.get` first because
 * `bot.upsert` REPLACES the whole identity — sending only `{id, name}` would
 * silently clear the bot's preset, model and workspace.
 */

/** No push channel: the same cadence other list panels use for a fallback poll. */
const BOT_LIST_POLL_MS = 15_000;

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
 * would clear `avatar`, `color`, `preset`, `model`, `memoryBank` and
 * `workspace` with no error — hence the spread of the whole `bot.get` result,
 * never a projection.
 */
export async function renameBot(rpc: BotRpc, botId: string, name: string): Promise<void> {
	const current = await rpc.request<BotIdentity | null>("bot.get", { id: botId });
	if (current === null) throw new Error(`bot.get returned no identity for "${botId}"`);
	await rpc.request("bot.upsert", { ...current, name });
}

/**
 * Create a bot and return the id it was given.
 *
 * The id is derived from the name rather than asked for: a user naming their bot
 * "Marvin" should not have to invent a second identifier. The store's grammar is
 * letters, digits, dot, dash and underscore and may not start with a dot, so the
 * slug is folded to that shape; a collision takes a numeric suffix. A name that
 * slugs to nothing (all emoji, say) falls back to the lane's own prefix.
 */
export async function createBot(rpc: BotRpc, name: string, taken: readonly string[]): Promise<string> {
	const trimmed = name.trim();
	if (!trimmed) throw new Error("A bot needs a name.");
	const base =
		trimmed
			.toLowerCase()
			.replace(/[^a-z0-9._-]+/g, "-")
			.replace(/^[.-]+|-+$/g, "")
			.slice(0, 40) || "bot";
	let id = base;
	for (let suffix = 2; taken.includes(id); suffix += 1) id = `${base}-${suffix}`;
	await rpc.request("bot.upsert", { id, name: trimmed });
	return id;
}

/**
 * Pin or unpin, without rewriting the rest of the identity.
 *
 * `bot.upsert` replaces the whole record, so the daemon exposes pinning as its
 * own route; sending `{ id, pinned }` here must never be expanded into an upsert.
 */
export async function pinBot(rpc: BotRpc, botId: string, pinned: boolean): Promise<void> {
	await rpc.request("bot.pin", { id: botId, pinned });
}

/**
 * Pinned bots first, each run keeping the daemon's order.
 *
 * A stable partition, not a sort: the host already orders by recency and
 * re-sorting would move a bot the user just touched. Pinning answers "which do
 * I reach for", which is a different question from "which changed".
 */
export function pinFirst(bots: readonly BotIdentity[]): BotIdentity[] {
	const pinned: BotIdentity[] = [];
	const rest: BotIdentity[] = [];
	for (const bot of bots) {
		if (bot.pinned === true) pinned.push(bot);
		else rest.push(bot);
	}
	return [...pinned, ...rest];
}

export default function BotLanePanel({ rpc, onOpenSession }: SlotComponentProps): ReactNode {
	const [bots, setBots] = useState<BotIdentity[] | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [reloadToken, setReloadToken] = useState(0);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	/** The bot whose conversation was just created, while no host navigation
	 *  exists to open it. A flag keyed by id, not a timestamp. */
	const [startedBotId, setStartedBotId] = useState<string | null>(null);
	const { prompt } = usePrompt();

	// One poll loop owns the list: the first read and every refresh share the
	// same code so a reload cannot answer differently from the interval.
	useEffect(() => {
		if (!rpc) {
			setBots([]);
			setLoadError(null);
			return;
		}
		let alive = true;
		const load = (): void => {
			void rpc
				.request<BotIdentity[]>("bot.list", {})
				.then(list => {
					if (!alive) return;
					setBots(Array.isArray(list) ? list : []);
					setLoadError(null);
				})
				.catch(error => {
					if (!alive) return;
					// A failed refresh keeps the rows already shown; only a read
					// that never succeeded has nothing to fall back to.
					setBots(previous => previous ?? null);
					setLoadError(errorText(error));
				});
		};
		load();
		const timer = setInterval(load, BOT_LIST_POLL_MS);
		return () => {
			alive = false;
			clearInterval(timer);
		};
	}, [rpc, reloadToken]);

	// A selection never survives the row it pointed at: a bot deleted in
	// another window must not keep the primary action armed. This only has
	// meaning because the poll above can change the list underneath it.
	useEffect(() => {
		if (selectedId === null || bots === null) return;
		if (!bots.some(bot => bot.id === selectedId)) setSelectedId(null);
	}, [bots, selectedId]);

	const selected = useMemo(() => (bots ?? []).find(bot => bot.id === selectedId) ?? null, [bots, selectedId]);

	const start = useCallback(async (): Promise<void> => {
		if (!rpc || selected === null || busy) return;
		setBusy(true);
		setStartedBotId(null);
		try {
			const sessionId = await startBotChat(rpc, selected.id);
			if (onOpenSession) onOpenSession(sessionId);
			else setStartedBotId(selected.id);
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsStartFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	}, [rpc, selected, busy, onOpenSession]);

	const rename = useCallback(async (): Promise<void> => {
		if (!rpc || selected === null || busy) return;
		// Arm the guard BEFORE the dialog: a second click while the prompt is
		// open would otherwise stack a second dialog on the same identity.
		setBusy(true);
		try {
			const name = await prompt({ title: t("settings.rename"), defaultValue: selected.name });
			const trimmed = name?.trim();
			if (!trimmed || trimmed === selected.name) return;
			await renameBot(rpc, selected.id, trimmed);
			setBots(previous => previous?.map(bot => (bot.id === selected.id ? { ...bot, name: trimmed } : bot)) ?? null);
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	}, [rpc, selected, busy, prompt]);

	/**
	 * Toggle the pin.
	 *
	 * Its own RPC, not a field on `bot.upsert`: an upsert writes exactly what it
	 * is handed, so routing this through the identity would make every pin a
	 * full replace and every rename a chance to drop the flag.
	 */
	const togglePin = useCallback(async (): Promise<void> => {
		if (!rpc || selected === null || busy) return;
		setBusy(true);
		try {
			const pinned = selected.pinned !== true;
			await pinBot(rpc, selected.id, pinned);
			setBots(previous => previous?.map(bot => (bot.id === selected.id ? { ...bot, pinned } : bot)) ?? null);
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	}, [rpc, selected, busy]);

	const create = useCallback(async (): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		try {
			const name = await prompt({ title: t("agents.botsCreate"), placeholder: t("agents.botsNamePlaceholder") });
			const trimmed = name?.trim();
			if (!trimmed) return;
			const id = await createBot(
				rpc,
				trimmed,
				(bots ?? []).map(bot => bot.id),
			);
			// The poll would pick it up within its interval; a reload makes the
			// new row appear under the cursor immediately, since the identity
			// was just written by this gesture.
			setReloadToken(token => token + 1);
			setSelectedId(id);
			setStartedBotId(null);
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	}, [rpc, bots, busy, prompt]);

	const renderBody = (): ReactNode => {
		// A failed read with no rows at all is the only error state worth
		// replacing the list with; a failed refresh leaves the rows in place.
		if (bots === null && loadError !== null) {
			return (
				<div className="gui-side-panel-empty" role="alert">
					<div className="gui-side-panel-empty-title">{t("agents.botsLoadFailed")}</div>
					<div className="gui-side-panel-empty-desc">{loadError}</div>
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
			<div className="gui-side-panel-section" role="tablist" aria-label={t("agents.botsTitle")}>
				<div className="gui-side-panel-section-title">
					<span>{t("agents.botsTitle")}</span>
					<span className="gui-side-panel-count">{bots.length}</span>
				</div>
				{pinFirst(bots).map(bot => (
					<button
						key={bot.id}
						type="button"
						role="tab"
						data-bot-id={bot.id}
						aria-selected={bot.id === selectedId}
						className={`gui-side-panel-row${bot.id === selectedId ? " gui-side-panel-row--active" : ""}`}
						onClick={() => {
							setSelectedId(bot.id);
							setStartedBotId(null);
						}}
					>
						<span className="gui-side-panel-row-dot" data-pinned={bot.pinned === true ? "true" : undefined} />
						<span className="gui-side-panel-row-label">{bot.name}</span>
					</button>
				))}
			</div>
		);
	};

	return (
		<aside
			className="gui-pane-side gui-pane-side--immersive gui-contributed-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden"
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
					{t("agents.botsStartChat")}
				</button>
				<div className="gui-side-panel-tools">
					{/* Creating is a tools-row action, not the primary button: the
					 *  primary starts the conversation for the bot under the
					 *  cursor, which is what a returning user came for. */}
					<button
						type="button"
						className="gui-btn gui-btn--small"
						data-bot-action="create"
						disabled={rpc === null || rpc === undefined || busy}
						onClick={() => void create()}
					>
						{t("agents.botsCreate")}
					</button>
					<button
						type="button"
						className="gui-btn gui-btn--small"
						data-bot-action="pin"
						aria-pressed={selected?.pinned === true}
						disabled={rpc === null || rpc === undefined || selected === null || busy}
						onClick={() => void togglePin()}
					>
						{selected?.pinned === true ? t("agents.botsUnpin") : t("agents.botsPin")}
					</button>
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
				{startedBotId !== null && (
					<div className="gui-side-panel-empty" role="status" data-bot-created-hint>
						<div className="gui-side-panel-empty-desc">{t("agents.botsCreatedHint")}</div>
					</div>
				)}
			</div>
		</aside>
	);
}
