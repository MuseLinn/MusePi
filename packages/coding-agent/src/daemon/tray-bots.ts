/**
 * The tray's "recent Bots" projection — DS Bot tray parity
 * (`selectTrayBots` in the reference's `tray-status.js`), adapted to
 * MusePi's own facts.
 *
 * One pure function over facts the daemon already holds: the bot roster
 * (`bot.list`, activity included), the known sessions with their owners,
 * and the live/read sets derived in the same `tray.state` pass. The tray
 * surfaces (self-drawn menu window, native menu) only render the rows —
 * ordering and state words live here so the two surfaces cannot drift.
 *
 * State vocabulary is the tray's own (`waiting` / `working` / `unread` /
 * `idle`), mapped from the session-presence phases one level down:
 * awaiting-approval / awaiting-input park a bot at `waiting`, a working
 * presence (streaming, tool, compacting) at `working`, a finished-but-
 * unread turn at `unread`. Waiting outranks working outranks unread —
 * a bot blocked on the person is the row the tray exists for.
 */

export type TrayBotState = "waiting" | "working" | "unread" | "idle";

/** One row of the tray snapshot's `bots` list. */
export interface TrayBotRow {
	id: string;
	name: string;
	/** Role label (`bot.title`), when the identity carries one. */
	title?: string;
	state: TrayBotState;
	/** The conversation a click opens: the bot's current part, else its
	 *  most-recent owned session. Absent when the bot has never spoken —
	 *  the click then creates its session (see tray `focus-bot`). */
	sessionId?: string;
	/** Face token (`bot.avatar`) and tint (`bot.color`), drawn by the tray
	 *  renderer with the same face grammar the bot lane uses. */
	avatar?: string;
	color?: string;
	/** Look overrides carried through so the tray draws the exact same face
	 *  as the bot lane (ink colour, companion material, pinned mood, photo). */
	mascotFaceColor?: "white" | "black";
	material?: "fluffy" | "matte" | "metallic" | "bead";
	defaultMood?: string;
	photoSrc?: string;
	/** Most recent activity across the bot's sessions, ISO. */
	updatedAt?: string;
}

/** The identity facts the projection reads (a structural slice of the roster). */
export interface TrayBotIdentityFact {
	id: string;
	name: string;
	title?: string;
	avatar?: string;
	color?: string;
	mascotFaceColor?: "white" | "black";
	material?: "fluffy" | "matte" | "metallic" | "bead";
	defaultMood?: string;
	photoSrc?: string;
	main?: boolean;
	hidden?: boolean;
	currentSessionId?: string;
	activity?: { working: boolean; phase?: string; updatedAt: number } | null;
}

/** One known session, reduced to ownership + recency. */
export interface TrayBotSessionFact {
	sessionId: string;
	/** Owning bot id, or null for coder/group sessions. */
	ownerId: string | null;
	updatedAt: number;
}

export interface TrayBotFacts {
	identities: readonly TrayBotIdentityFact[];
	sessions: readonly TrayBotSessionFact[];
	/** Sessions parked on the person (pending approval or question). */
	waitingSessionIds: ReadonlySet<string>;
	/** Sessions with a working presence (streaming / tool / compacting). */
	workingSessionIds: ReadonlySet<string>;
	/** Sessions whose last completed turn is unread. */
	unreadSessionIds: ReadonlySet<string>;
}

const STATE_PRIORITY: Record<TrayBotState, number> = { waiting: 3, working: 2, unread: 1, idle: 0 };
const WORKING_PHASES = new Set(["streaming", "tool", "compacting"]);
const WAITING_PHASES = new Set(["awaiting-approval", "awaiting-input"]);

/** DS tray caps: at least six rows, every active bot up to eight. */
const MIN_ROWS = 6;
const MAX_ROWS = 8;

export function projectTrayBots(facts: TrayBotFacts): TrayBotRow[] {
	const ownedByBot = new Map<string, TrayBotSessionFact[]>();
	for (const session of facts.sessions) {
		if (!session.ownerId) continue;
		const list = ownedByBot.get(session.ownerId) ?? [];
		list.push(session);
		ownedByBot.set(session.ownerId, list);
	}

	const ranked: Array<TrayBotRow & { lastAt: number; main: boolean; index: number }> = [];
	for (let index = 0; index < facts.identities.length; index++) {
		const bot = facts.identities[index]!;
		if (!bot.id) continue;
		// Hidden bots are out of sight by choice — the main bot stays
		// reachable either way (the reference keeps its main bot in the
		// tray regardless of hidden).
		if (bot.hidden === true && bot.main !== true) continue;

		const owned = ownedByBot.get(bot.id) ?? [];
		const current =
			(bot.currentSessionId ? owned.find(s => s.sessionId === bot.currentSessionId) : undefined) ??
			owned.reduce<TrayBotSessionFact | undefined>(
				(best, s) => (!best || s.updatedAt > best.updatedAt ? s : best),
				undefined,
			);

		let lastAt = bot.activity?.updatedAt ?? 0;
		let waiting = WAITING_PHASES.has(bot.activity?.phase ?? "");
		let working = bot.activity?.working === true || WORKING_PHASES.has(bot.activity?.phase ?? "");
		for (const session of owned) {
			if (session.updatedAt > lastAt) lastAt = session.updatedAt;
			if (facts.waitingSessionIds.has(session.sessionId)) waiting = true;
			if (facts.workingSessionIds.has(session.sessionId)) working = true;
		}
		const unread = current !== undefined && facts.unreadSessionIds.has(current.sessionId);
		const state: TrayBotState = waiting ? "waiting" : working ? "working" : unread ? "unread" : "idle";

		ranked.push({
			id: bot.id,
			name: bot.name?.trim() || bot.id,
			...(bot.title?.trim() ? { title: bot.title.trim() } : {}),
			state,
			...(current ? { sessionId: current.sessionId } : {}),
			...(bot.avatar ? { avatar: bot.avatar } : {}),
			...(bot.color ? { color: bot.color } : {}),
			...(bot.mascotFaceColor ? { mascotFaceColor: bot.mascotFaceColor } : {}),
			...(bot.material ? { material: bot.material } : {}),
			...(bot.defaultMood ? { defaultMood: bot.defaultMood } : {}),
			...(bot.photoSrc ? { photoSrc: bot.photoSrc } : {}),
			...(lastAt > 0 ? { updatedAt: new Date(lastAt).toISOString() } : {}),
			lastAt,
			main: bot.main === true,
			index,
		});
	}

	ranked.sort(
		(a, b) =>
			STATE_PRIORITY[b.state] - STATE_PRIORITY[a.state] ||
			b.lastAt - a.lastAt ||
			Number(b.main) - Number(a.main) ||
			a.index - b.index,
	);
	const activeCount = ranked.filter(row => row.state !== "idle").length;
	const limit = Math.min(MAX_ROWS, Math.max(MIN_ROWS, activeCount));
	return ranked.slice(0, limit).map(({ lastAt: _lastAt, main: _main, index: _index, ...row }) => row);
}
