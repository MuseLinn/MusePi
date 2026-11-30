import { t } from "@musepi/client-core";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { PunkAvatar } from "../../components/avatar-presets";
import { pushActionToast } from "../../lib/action-toast";
import { withViewTransition } from "../../lib/view-transition";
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

/** One row as the daemon sends it: the identity plus what it last did. */
export interface BotRow extends BotIdentity {
	/** The bot's last reply, or null when it has never spoken and is idle. */
	activity?: { text: string; working: boolean; updatedAt: number } | null;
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
 * Working bots first, then pinned ones, each run keeping the daemon's order.
 *
 * A stable partition chain, not a sort: the host already orders by recency and
 * re-sorting would move a bot the user just touched. "Working" outranks
 * "pinned" because it is a fact about NOW — a bot mid-turn is why the person
 * opened this panel — while a pin is a preference about which bot they reach
 * for. The reference clients float active bots for the same reason.
 */
export function pinFirst(bots: readonly BotRow[]): BotRow[] {
	const working: BotRow[] = [];
	const pinned: BotRow[] = [];
	const rest: BotRow[] = [];
	for (const bot of bots) {
		if (bot.activity?.working === true) working.push(bot);
		else if (bot.pinned === true) pinned.push(bot);
		else rest.push(bot);
	}
	return [...working, ...pinned, ...rest];
}

export default function BotLanePanel({ rpc, onOpenSession }: SlotComponentProps): ReactNode {
	const [bots, setBots] = useState<BotRow[] | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [reloadToken, setReloadToken] = useState(0);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	/** The bot whose conversation was just created, while no host navigation
	 *  exists to open it. A flag keyed by id, not a timestamp. */
	const [startedBotId, setStartedBotId] = useState<string | null>(null);
	const [query, setQuery] = useState("");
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
				.request<BotRow[]>("bot.list", {})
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

	/** The rows the search keeps. Matching the activity too, not only the name:
	 *  "which bot was working on the parser" is a question the list should
	 *  answer, and the preview is the only field that carries it. */
	const visible = useMemo<BotRow[]>(() => {
		const rows = bots ?? [];
		const needle = query.trim().toLowerCase();
		if (needle === "") return rows;
		return rows.filter(bot => {
			const activity = bot.activity?.text.toLowerCase() ?? "";
			return bot.name.toLowerCase().includes(needle) || activity.includes(needle);
		});
	}, [bots, query]);

	const selected = useMemo<BotRow | null>(
		() => (bots ?? []).find(bot => bot.id === selectedId) ?? null,
		[bots, selectedId],
	);

	/**
	 * Open a bot: selecting it IS the gesture.
	 *
	 * There is no separate "start chat" verb because there is only one
	 * conversation per bot — the reference clients open the bot and the chat is
	 * what you get. `session.create { botId }` is idempotent, so tapping the bot
	 * you are already in returns the same session instead of minting another.
	 */
	const openBot = useCallback(
		async (target: BotRow): Promise<void> => {
			if (!rpc || busy) return;
			setBusy(true);
			setStartedBotId(null);
			try {
				const sessionId = await startBotChat(rpc, target.id);
				if (onOpenSession) onOpenSession(sessionId);
				else setStartedBotId(target.id);
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsStartFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, onOpenSession],
	);

	const rename = useCallback(async (target: BotRow): Promise<void> => {
		if (!rpc || busy) return;
		// Arm the guard BEFORE the dialog: a second click while the prompt is
		// open would otherwise stack a second dialog on the same identity.
		setBusy(true);
		try {
			const name = await prompt({ title: t("settings.rename"), defaultValue: target.name });
			const trimmed = name?.trim();
			if (!trimmed || trimmed === target.name) return;
			await renameBot(rpc, target.id, trimmed);
			setBots(previous => previous?.map(bot => (bot.id === target.id ? { ...bot, name: trimmed } : bot)) ?? null);
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	}, [rpc, busy, prompt]);

	/**
	 * Toggle the pin.
	 *
	 * Its own RPC, not a field on `bot.upsert`: an upsert writes exactly what it
	 * is handed, so routing this through the identity would make every pin a
	 * full replace and every rename a chance to drop the flag.
	 */
	const pin = useCallback(
		async (target: BotRow): Promise<void> => {
			if (!rpc || busy) return;
			setBusy(true);
			try {
				const pinned = target.pinned !== true;
				await pinBot(rpc, target.id, pinned);
				// The face is the same object before and after, so the browser can
				// carry it from the row's 28px slot to the tile's 60px one instead
				// of swapping two pictures. Named only for the gesture that moves
				// it: a name left on the element would make an unrelated list
				// change animate as if the bot had been pinned.
				const face = document.querySelector<HTMLElement>(`[data-bot-face="${target.id}"]`);
				const name = `bot-face-${target.id}`;
				face?.style.setProperty("view-transition-name", name);
				withViewTransition(
					() => {
						setBots(previous => previous?.map(bot => (bot.id === target.id ? { ...bot, pinned } : bot)) ?? null);
					},
					{ onFinished: () => face?.style.removeProperty("view-transition-name") },
				);
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy],
	);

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
		const ordered = pinFirst(visible);
		const tiles = ordered.filter(bot => bot.pinned === true);
		const rows = ordered.filter(bot => bot.pinned !== true);
		return (
			<>
				{/* Pinned bots as tiles above the list, the reference's shape: a
				 *  large face in a 95×92 tile says "these are the ones I reach
				 *  for" far faster than a star on a row, and it keeps them out of
				 *  the list's own order. The pin mark sits on the tile so the
				 *  gesture that put it there is visible. */}
				{tiles.length > 0 && (
					<div className="gui-bot-tiles" role="group" aria-label={t("agents.botsPinned")}>
						{tiles.map(bot => (
							<button
								key={bot.id}
								type="button"
								className="gui-bot-tile"
								data-bot-id={bot.id}
								data-bot-tile="true"
								title={bot.name}
								aria-label={bot.name}
								onClick={() => {
									setSelectedId(bot.id);
									void openBot(bot);
								}}
							>
								<span className="gui-bot-tile-face" data-bot-face={bot.id}>
									<PunkAvatar size={60} seed={bot.id} />
								</span>
								<span className="gui-bot-tile-name">{bot.name}</span>
								<span className="gui-bot-tile-pin" aria-hidden="true">
									★
								</span>
							</button>
						))}
					</div>
				)}
				<div className="gui-side-panel-section" role="tablist" aria-label={t("agents.botsTitle")}>
				<div className="gui-side-panel-section-title">
					<span>{t("agents.botsTitle")}</span>
					<span className="gui-side-panel-count">{bots.length}</span>
				</div>
				{rows.map(bot => (
					<button
						key={bot.id}
						type="button"
						role="tab"
						data-bot-id={bot.id}
						data-pinned={bot.pinned === true ? "true" : undefined}
						aria-selected={bot.id === selectedId}
						className={`gui-side-panel-row gui-bot-row${bot.id === selectedId ? " gui-side-panel-row--active" : ""}`}
						title={bot.activity?.text}
						onClick={() => {
							setSelectedId(bot.id);
							void openBot(bot);
						}}
					>
						{/* The face is the bot's identity, the way a project row's
						 *  name is: two bots called "Assistant" are told apart by it,
						 *  not by their labels. Seeded on the id so it never moves. */}
						<span className="gui-bot-row-face" data-bot-face={bot.id} aria-hidden="true">
							<PunkAvatar size={28} seed={bot.id} />
						</span>
						<span className="gui-bot-row-text">
							<span className="gui-bot-row-name">{bot.name}</span>
							{/* What it last did, one line, truncated: the reference's
							 *  rows answer "which bot do I want" before opening one. */}
							<span className="gui-bot-row-activity">
								{bot.activity === null || bot.activity === undefined
									? t("agents.botsNoActivity")
									: bot.activity.working
										? t("agents.botsWorking")
										: bot.activity.text}
							</span>
						</span>
						{/* Row verbs, revealed on hover or keyboard focus: the
						 *  reference keeps a bot row to two lines and puts its
						 *  actions here rather than in a toolbar above the list.
						 *  A pinned row's star stays visible always, because it is
						 *  a state of the row, not an action to take. */}
						<span className="gui-bot-row-verbs">
							<button
								type="button"
								className="gui-bot-row-verb"
								data-bot-action="pin"
								aria-pressed={bot.pinned === true}
								aria-label={bot.pinned === true ? t("agents.botsUnpin") : t("agents.botsPin")}
								title={bot.pinned === true ? t("agents.botsUnpin") : t("agents.botsPin")}
								disabled={rpc === null || rpc === undefined || busy}
								onClick={event => {
									event.stopPropagation();
									setSelectedId(bot.id);
									void pin(bot);
								}}
							>
								{bot.pinned === true ? "★" : "☆"}
							</button>
							<button
								type="button"
								className="gui-bot-row-verb"
								data-bot-action="rename"
								aria-label={t("settings.rename")}
								title={t("settings.rename")}
								disabled={rpc === null || rpc === undefined || busy}
								onClick={event => {
									event.stopPropagation();
									setSelectedId(bot.id);
									void rename(bot);
								}}
							>
								✎
							</button>
						</span>
						{/* A pinned row carries its star even when nothing hovers,
						 *  because the order is pinned and the mark explains why. */}
						{bot.pinned === true ? (
							<span className="gui-bot-row-pin" aria-hidden="true">
								★
							</span>
						) : null}
					</button>
				))}
				</div>
			</>
		);
	};

	return (
		<aside
			className="gui-pane-side gui-pane-side--immersive gui-contributed-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden"
			aria-label={t("agents.botsTitle")}
		>
			<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
			{/* No primary button: selecting a bot IS opening its conversation, so
			 *  a "start chat" verb would ask the user to pick twice. The head
			 *  keeps one action — create — and the list carries the rest. */}
			<div className="gui-side-panel-head gui-bot-head">
				<button
					type="button"
					className="gui-bot-add"
					data-bot-action="create"
					aria-label={t("agents.botsCreate")}
					title={t("agents.botsCreate")}
					disabled={rpc === null || rpc === undefined || busy}
					onClick={() => void create()}
				>
					+
				</button>
			</div>
			{/* Search sits below the actions and above the list, like the task
			 *  center's filter row: it narrows what is already there rather than
			 *  being another action. Hidden when there is nothing to search. */}
			{(bots ?? []).length > 1 && (
				<div className="gui-side-panel-search">
					{/* A glyph, not an icon component: a compiled plugin cannot resolve
					 *  `lucide-react`, and the sibling panels forward host components
					 *  rather than drawing their own chrome. */}
					<span className="gui-side-panel-search-mark" aria-hidden="true">
						⌕
					</span>
					<input
						type="search"
						value={query}
						onChange={event => setQuery(event.target.value)}
						placeholder={t("agents.botsSearch")}
						aria-label={t("agents.botsSearch")}
					/>
				</div>
			)}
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
