import type { RpcClient } from "@musepi/client-core";
import type { ComposerEditorHandle } from "@musepi/client-core/src/components/composer/composer-editor-types";
import type { SlashEntry } from "@musepi/client-core/src/components/SlashRow";
import { t } from "@musepi/client-core/src/i18n/index.js";
import {
	type AtCandidate,
	type AtCompletionEntry,
	loadAtCompletionEntries,
	rankAtCandidates,
} from "@musepi/client-core/src/lib/at-completion";
import { currentLine, tokenQuery } from "@musepi/client-core/src/lib/completion-trigger";
import { onDaemonEvent } from "@musepi/client-core/src/lib/daemon-events-hub";
import type { SessionListNode } from "@musepi/client-core/src/lib/session-list-types";
import { rankSlashEntries } from "@musepi/client-core/src/lib/slash-rank";
import { useExtensionRegistry } from "@musepi/client-core/src/lib/slot-registry";
import { useLocale } from "@musepi/client-locale/use-locale";
import type { AtBotEntry, SessionCompletionEntry } from "@musepi/client-ui-composer/src/composer/completion-menus";
import { autosize } from "@musepi/client-ui-composer/src/composer/composer-autosize";
import {
	collectPluginRefs,
	collectRuleRefs,
	type ContextRuleRow,
	seedResourceRef,
} from "@musepi/client-ui-composer/src/composer/use-composer-marks";
import { type Dispatch, type SetStateAction, useEffect, useMemo, useRef, useState } from "react";

/** Composer-intercepted slash commands (open GUI panels or fire GUI-owned
 *  RPCs instead of hitting the agent) — they win ties in the / completion
 *  ranking. */
const SLASH_GUI_NATIVE: ReadonlySet<string> = new Set(["usage", "context", "guided-goal", "new-part"]);

/** How many sessions the "@" menu offers before the query narrows them. */
const AT_SESSION_LIMIT = 50;
/** How many plugins the "@" menu offers before the query narrows them. */
const AT_PLUGIN_LIMIT = 40;
/** How many rules the "@" menu offers before the query narrows them. */
const AT_RULE_LIMIT = 40;
/** How many MCP resources the "@" menu offers before the query narrows them. */
const AT_RESOURCE_LIMIT = 40;

export interface AtResourceEntry {
	serverName: string;
	uri: string;
	name: string;
	description?: string;
	mimeType?: string;
	isTemplate?: boolean;
}

/**
 * Text and caret for an "@" menu pick.
 *
 * The caret is returned instead of left to the editor's value mapping: that
 * mapping only keeps the caret "near the same offset", and with an empty `@`
 * query the offset is the `@` itself — so the caret lands INSIDE the freshly
 * drawn chip. A keystroke there edits the hidden `history://<id>` token (the
 * id turns into a slice of itself) instead of typing after the reference, and
 * a space just sits against the chip. The caret must go after the token and
 * its trailing space, before any tail text.
 */
export function applyAtInsertion(
	value: string,
	atAnchor: number | null,
	atQuery: string,
	inserted: string,
): { next: string; caret: number } {
	const anchor = atAnchor ?? value.lastIndexOf("\n");
	const prefix = value.slice(0, anchor + 1); // up to and including "@"
	const rest = value.slice(anchor + 1 + atQuery.length);
	const next = `${prefix}${inserted} ${rest}`;
	return { next, caret: Math.min(prefix.length + inserted.length + 1, next.length) };
}

/** Same contract for picking a "/" command. */
export function applySlashInsertion(
	value: string,
	slashAnchor: number | null,
	slashQuery: string,
	name: string,
): { next: string; caret: number } {
	const anchor = slashAnchor ?? value.lastIndexOf("\n") + 1;
	const prefix = value.slice(0, anchor);
	const rest = value.slice(anchor + slashQuery.length + 1);
	const next = `${prefix}/${name} ${rest}`;
	return { next, caret: Math.min(prefix.length + name.length + 2, next.length) };
}

/** Display title for a session row: the session tree's label, else the cwd
 *  basename, else a short id slice. The inserted token always keeps the full
 *  id, so a short label can never change what gets referenced. */
function sessionRowLabel(entry: { id: string; cwd?: string }, labels: ReadonlyMap<string, string>): string {
	const tree = labels.get(entry.id);
	if (tree) return tree;
	const base = entry.cwd?.split("/").filter(Boolean).at(-1);
	if (base) return base;
	return entry.id.slice(0, 8);
}

/**
 * "@"/"/" completion machinery (TUI parity): both state machines share the
 * textarea anchor and the draft setter. "/" lists the daemon's builtin
 * registry (commands.list); "@" owns every reference — the workspace tree
 * scan (workspace.tree) plus the session list (session.list with
 * session.tree titles), so a conversation is pulled in the same way a file
 * is. Enter/click inserts the token via the shared textarea ref. Pure state + handlers (no effects); the menus
 * themselves render through CompletionMenus, which owns the portaled anchor
 * and the scroll-into-view effect.
 */
export function useCompletion({
	rpc,
	cwd,
	sessionId,
	canMentionBots = false,
	botId,
	extraRoots,
	setText,
	atMaxDepth,
	editorRef,
}: {
	rpc: RpcClient | null;
	cwd?: string;
	/** Live session id — "@" spans every working directory of the session. */
	sessionId?: string | null;
	/** Whether the conversation this composer belongs to can address other bots:
	 *  a bot session or a room. A workbench (coder) session cannot, so it gets no
	 *  bot group — the mention would have nobody to reach. */
	canMentionBots?: boolean;
	/** Owning bot when this composer speaks in the bot's own current part —
	 *  adds the GUI-native /new-part row (DS Bot parity). */
	botId?: string | null;
	/** Remembered roots for hosts without a live session (welcome composer). */
	extraRoots?: readonly string[];
	setText(value: string): void;
	/** Depth cap for "@" rows; omitted = every scanned depth (session parity). */
	atMaxDepth?: number;
	/** A ref owned by the host, so another controller (dictation) can drive the
	 *  same editor. Omitted = this hook owns one. */
	editorRef?: { current: ComposerEditorHandle | null };
}): {
	taRef: { current: ComposerEditorHandle | null };
	// Slash-command completion (TUI parity): typing "/" lists the daemon's
	// builtin registry; Enter/click inserts the command token.
	slashOpen: boolean;
	setSlashOpen(open: boolean): void;
	slashIdx: number;
	setSlashIdx: Dispatch<SetStateAction<number>>;
	slashFilter: SlashEntry[];
	/** Full command registry (commands.list) once fetched — the slash
	 *  badge tip keys off it. */
	slashCmds: SlashEntry[] | null;
	onSlashInput(value: string): void;
	insertSlash(name: string): void;
	// "@" completion (TUI/ZCode parity): @ = files & folders from the
	// workspace tree scan (workspace.tree) plus the session list
	// (session.list) — one menu, two kinds of reference.
	atOpen: boolean;
	setAtOpen(open: boolean): void;
	atIdx: number;
	setAtIdx: Dispatch<SetStateAction<number>>;
	atFilter: AtCandidate[];
	/** Loaded bots that this conversation can mention (empty when disabled). */
	atBots: AtBotEntry[];
	/** Current "@" query, for marking the matched substring in each row. */
	atQuery: string;
	onAtInput(value: string): void;
	insertAt(candidate: AtCandidate | string): void;
} {
	const ownedRef = useRef<ComposerEditorHandle | null>(null);
	const taRef = editorRef ?? ownedRef;
	const locale = useLocale();
	// Slash-command completion (TUI parity): typing "/" lists the daemon's
	// builtin registry; Enter/click inserts the command token.
	const [slashOpen, setSlashOpen] = useState(false);
	const [slashQuery, setSlashQuery] = useState("");
	/** Index (in the full textarea value) of the "/" that opened the command
	 *  token — with a mid-line trigger the completion must replace from HERE,
	 *  not from line start (mirrors atAnchor). */
	const [slashAnchor, setSlashAnchor] = useState<number | null>(null);
	const [slashCmds, setSlashCmds] = useState<SlashEntry[] | null>(null);
	// Selection index must be STATE: arrow keys set it inside onKeyDown and
	// the active-row highlight depends on it — a ref never re-renders, so
	// the highlight only moved on unrelated renders (typing/streaming).
	const [slashIdx, setSlashIdx] = useState(0);
	// "@" completion (TUI/ZCode parity): @ = files & folders from the
	// workspace tree scan (workspace.tree), NOT agents.
	const [atOpen, setAtOpen] = useState(false);
	const [atQuery, setAtQuery] = useState("");
	/** Index (in the full textarea value) of the "@" that opened the mention
	 *  token — the completion must replace from HERE, not from line start. */
	const [atAnchor, setAtAnchor] = useState<number | null>(null);
	const [atEntries, setAtEntries] = useState<AtCompletionEntry[] | null>(null);
	const [atIdx, setAtIdx] = useState(0);
	// A session switch invalidates the merged root scan; the generation guard
	// drops a scan that resolves after the switch.
	const atEntriesRequestRef = useRef(0);
	const atSessionsRequestRef = useRef(0);
	const atResourcesRequestRef = useRef(0);
	const atRulesRequestRef = useRef(0);
	const atOpenRef = useRef(false);
	atOpenRef.current = atOpen;
	const extensionRegistry = useExtensionRegistry(atOpen ? rpc : null);
	const [atRules, setAtRules] = useState<readonly ContextRuleRow[] | null>(null);
	const [atResources, setAtResources] = useState<AtResourceEntry[] | null>(null);
	const loadAtRules = (): void => {
		if (!rpc) return;
		const request = ++atRulesRequestRef.current;
		void rpc
			.request<{ contexts?: ContextRuleRow[] }>("context.list", {})
			.then(res => {
				if (atRulesRequestRef.current !== request) return;
				setAtRules(Array.isArray(res?.contexts) ? res.contexts : []);
			})
			.catch(() => {
				if (atRulesRequestRef.current === request) setAtRules([]);
			});
	};
	const loadAtResources = (): void => {
		if (!rpc) return;
		const request = ++atResourcesRequestRef.current;
		void rpc
			.request<{ resources?: AtResourceEntry[] }>("connectors.resources", {
				...(sessionId ? { sessionId } : {}),
				...(cwd ? { cwd } : {}),
			})
			.then(res => {
				if (atResourcesRequestRef.current !== request) return;
				const rows = Array.isArray(res?.resources) ? res.resources : [];
				for (const r of rows) {
					seedResourceRef({
						uri: r.uri.startsWith("mcp://") ? r.uri.slice("mcp://".length) : r.uri,
						name: r.name,
						serverName: r.serverName,
						...(r.description ? { description: r.description } : {}),
					});
				}
				setAtResources(rows);
			})
			.catch(() => {
				if (atResourcesRequestRef.current === request) setAtResources([]);
			});
	};
	useEffect(() => {
		atEntriesRequestRef.current += 1;
		atResourcesRequestRef.current += 1;
		atRulesRequestRef.current += 1;
		setAtEntries(null);
		setAtResources(null);
		setAtRules(null);
	}, [sessionId, cwd, extraRoots]);
	// Connector toggles or OAuth completions in Workbench or Bot panels emit
	// `extensions.changed`; invalidate cached MCP resources immediately, and
	// refetch right away if the `@` menu is currently open.
	useEffect(() => {
		if (!rpc) return;
		return onDaemonEvent(rpc, "extensions.changed", () => {
			atResourcesRequestRef.current += 1;
			atRulesRequestRef.current += 1;
			setAtResources(null);
			setAtRules(null);
			if (atOpenRef.current) {
				loadAtResources();
				loadAtRules();
			}
		});
	}, [rpc, sessionId, cwd]);
	/** Session candidates for the "@" menu — loaded on first open, so a
	 *  session is referenced the same way a file is. */
	const [atSessions, setAtSessions] = useState<SessionCompletionEntry[] | null>(null);
	/** Bot candidates for the "@" menu — loaded with the sessions, so the menu
	 *  never shows one reference kind and then the other. A bot row inserts
	 *  `@Name `, which is exactly what the room router parses. */
	const [atBots, setAtBots] = useState<AtBotEntry[] | null>(null);
	// Pre-load the bot list whenever this conversation can mention bots so both
	// the "@" menu and inline composer Bot mention capsules resolve immediately
	// (including restored drafts or hand-typed `@Name` mentions).
	useEffect(() => {
		if (!canMentionBots || !rpc) {
			setAtBots(null);
			return;
		}
		let alive = true;
		void rpc
			.request<AtBotEntry[]>("bot.list", {})
			.then(list => {
				if (alive) setAtBots(Array.isArray(list) ? list : []);
			})
			.catch(() => {
				if (alive) setAtBots([]);
			});
		return () => {
			alive = false;
		};
	}, [canMentionBots, rpc]);
	/** Session titles from session.tree (renames / first-message labels). */
	const [sessionLabels, setSessionLabels] = useState<Map<string, string>>(new Map());

	const slashFilter = (() => {
		const q = slashQuery.toLowerCase();
		// /skill, /skills, /skill: — the user's intent is the skill list:
		// surface every skill command (kind: skill) instead of matching
		// against literal "skills" text (skill:foo doesn't contain it).
		const isSkillQuery = q === "skill" || q === "skills" || q.startsWith("skill:");
		// GUI-native /usage + /context: the daemon's catalog already carries
		// the TUI's commands (with show/reset subcommands) — sending either
		// to the agent returns ANSI panel text, and the composer intercepts
		// the bare commands anyway, so keep ONE GUI entry per command (with
		// the friendly description + GUI category) and drop the daemon's.
		const guiUsageCmd: SlashEntry = {
			name: "usage",
			description: t("general.showSubscriptionUsage"),
			kind: "command",
			category: "GUI",
		};
		const guiContextCmd: SlashEntry = {
			name: "context",
			description: t("general.showContextUsage"),
			kind: "command",
			category: "GUI",
		};
		const guiNewPartCmd: SlashEntry = {
			name: "new-part",
			description: t("agents.botNewPartHint"),
			kind: "command",
			category: "GUI",
		};
		const list = [
			// The daemon filters `commands.list` by surface: everything it returns
			// is offered on GUI. TUI dashboards and GUI-panel commands are declared
			// on the command itself, so no client-side whitelist decides visibility.
			...(slashCmds ?? []).filter(c => c.name !== "usage" && c.name !== "context"),
			guiUsageCmd,
			guiContextCmd,
			// /new-part exists only in a bot's own current part (DS Bot parity);
			// the composer intercepts it before slash dispatch.
			...(botId ? [guiNewPartCmd] : []),
		];
		// Ranked (slash-rank.ts): exact/prefix matches first, GUI-native
		// commands win ties — /usage and /context open panels instead of
		// hitting the agent, so they belong above look-alike daemon entries.
		return rankSlashEntries(
			list.filter(c =>
				isSkillQuery && c.kind === "skill"
					? true
					: c.name.includes(q) || (c.description ?? "").toLowerCase().includes(q),
			),
			q,
			SLASH_GUI_NATIVE,
		);
	})();

	/**
	 * A "/" opens command completion when it is not glued to ASCII word
	 * characters — the same rule "@" already follows (see lib/completion-trigger).
	 * The old check demanded a line-leading "/", so a "/" typed after body text
	 * ("请继续/" or even "/请继续", where the query then became the whole sentence
	 * and ranked to zero entries) never opened the menu.
	 */
	const onSlashInput = (value: string): void => {
		const { line, lineStart } = currentLine(value);
		const hit = tokenQuery(line, "/");
		if (hit) {
			setSlashQuery(hit.query);
			setSlashAnchor(lineStart + hit.anchor);
			setSlashOpen(true);
			setSlashIdx(0);
			if (!slashCmds && rpc) {
				void rpc
					.request<SlashEntry[]>("commands.list", { surface: "gui" })
					.then(list => setSlashCmds(list ?? []))
					.catch(() => {});
			}
		} else {
			setSlashOpen(false);
		}
	};

	const insertSlash = (name: string): void => {
		const ta = taRef.current;
		if (!ta) return;
		// Replace the anchored "/query" token with "/name " — the anchor is
		// recorded when the menu opens, so a "/" typed mid-line splices there
		// instead of clobbering the start of the line.
		const { next, caret } = applySlashInsertion(ta.value, slashAnchor, slashQuery, name);
		setText(next);
		setSlashOpen(false);
		requestAnimationFrame(() => {
			taRef.current?.setSelectionRange(caret, caret);
			autosize(taRef.current);
		});
	};

	const onAtInput = (value: string): void => {
		// Trigger on the LAST triggering "@" of the current line — the mention
		// token is the text after it. The old rule required a line-leading "@", so
		// typing "请看@文件" (Chinese body text before the @) never opened the
		// panel; the shared rule (lib/completion-trigger) also makes that
		// consistent with the welcome composer and with "/".
		const { line, lineStart } = currentLine(value);
		const hit = tokenQuery(line, "@");
		if (hit) {
			const query = hit.query;
			setAtQuery(query);
			setAtAnchor(lineStart + hit.anchor);
			setAtOpen(true);
			setAtIdx(0);
			if (!atEntries && rpc) {
				const request = ++atEntriesRequestRef.current;
				void loadAtCompletionEntries({ rpc, cwd, sessionId, extraRoots })
					.then(entries => {
						if (atEntriesRequestRef.current !== request) return;
						setAtEntries(atMaxDepth === undefined ? entries : entries.filter(e => e.depth <= atMaxDepth));
					})
					.catch(() => {
						if (atEntriesRequestRef.current === request) setAtEntries([]);
					});
			}
			// Sessions join the same menu: "@" is one gesture ("pull that thing
			// in"), and two sigils for files and conversations would make the
			// reader remember which reaches which. Loaded alongside the tree so
			// the list never shows one kind and then the other.
			if (canMentionBots && !atBots && rpc) {
				const request = atSessionsRequestRef.current;
				void rpc
					.request<AtBotEntry[]>("bot.list", {})
					.then(list => {
						if (atSessionsRequestRef.current !== request) return;
						setAtBots(Array.isArray(list) ? list : []);
					})
					.catch(() => {
						if (atSessionsRequestRef.current === request) setAtBots([]);
					});
			}
			if (!atSessions && rpc) {
				const request = ++atSessionsRequestRef.current;
				void rpc
					.request<SessionCompletionEntry[]>("session.list", {})
					.then(list => {
						if (atSessionsRequestRef.current !== request) return;
						setAtSessions(Array.isArray(list) ? list : []);
					})
					.catch(() => {
						if (atSessionsRequestRef.current === request) setAtSessions([]);
					});
				// Titles live in the session tree rather than the list, and a
				// row that only says an id slice is not something a reader can
				// choose between.
				void rpc
					.request<SessionListNode[]>("session.tree", {})
					.then(nodes => {
						if (atSessionsRequestRef.current !== request) return;
						const labels = new Map<string, string>();
						const walk = (ns: SessionListNode[]): void => {
							for (const n of ns) {
								const label = n.entry.label ?? n.label;
								if (label) labels.set(n.entry.id, label);
								walk(n.children ?? []);
							}
						};
						walk(Array.isArray(nodes) ? nodes : []);
						setSessionLabels(labels);
					})
					.catch(() => {});
			}
			if (!atResources && rpc) {
				loadAtResources();
			}
			if (!atRules && rpc) {
				loadAtRules();
			}
		} else {
			setAtOpen(false);
		}
	};

	const pluginCandidates = useMemo(
		() =>
			collectPluginRefs(extensionRegistry, locale).map((p): AtCandidate => ({
				kind: "plugin",
				id: p.id,
				name: p.name,
				...(p.description ? { description: p.description } : {}),
				...(p.version ? { version: p.version } : {}),
			})),
		[extensionRegistry, locale],
	);
	const ruleCandidates = useMemo(
		() =>
			collectRuleRefs(atRules ?? [], extensionRegistry, locale).map((r): AtCandidate => ({
				kind: "rule",
				id: r.id,
				name: r.name,
				...(r.description ? { description: r.description } : {}),
				...(r.filePath ? { filePath: r.filePath } : {}),
				...(r.level ? { level: r.level } : {}),
				...(r.pluginName ? { pluginName: r.pluginName } : {}),
				...(r.subtitle ? { subtitle: r.subtitle } : {}),
			})),
		[atRules, extensionRegistry, locale],
	);

	// Rank first, then cap: taking the first 50 rows of an unsorted list would
	// hide the session that actually matches the query behind the newest ones.
	const atRanked = rankAtCandidates(
		[
			// Bots first in the source order, because "who answers this" is the
			// question a bot/room message is usually asking; ranking also places
			// the bot group at the top.
			...(canMentionBots ? (atBots ?? []) : []).map((b): AtCandidate => ({
				kind: "bot",
				id: b.id,
				name: b.name,
				...(b.title ? { title: b.title } : {}),
				...(b.avatar ? { avatar: b.avatar } : {}),
				...(b.color ? { color: b.color } : {}),
				...(b.mascotFaceColor !== undefined ? { mascotFaceColor: b.mascotFaceColor } : {}),
				...(b.material !== undefined ? { material: b.material } : {}),
			})),
			...(atSessions ?? [])
				.filter(s => s.id !== sessionId && s.subagent !== true && s.advisor !== true)
				.map((s): AtCandidate => ({
					kind: "session",
					id: s.id,
					name: sessionRowLabel(s, sessionLabels),
					cwd: s.cwd,
					updatedAt: s.updatedAt,
				})),
			...pluginCandidates,
			...ruleCandidates,
			...(atResources ?? []).map((r): AtCandidate => ({
				kind: "resource",
				serverName: r.serverName,
				uri: r.uri,
				name: r.name,
				...(r.description ? { description: r.description } : {}),
				...(r.mimeType ? { mimeType: r.mimeType } : {}),
				...(r.isTemplate ? { isTemplate: true } : {}),
			})),
			...(atEntries ?? []).map((e): AtCandidate => ({ kind: "file", ...e })),
		],
		atQuery,
	);
	// A picker is not a directory listing: cap each group so a long history or
	// plugin catalog cannot push other reference kinds out of the menu.
	let sessionSlots = AT_SESSION_LIMIT;
	let pluginSlots = AT_PLUGIN_LIMIT;
	let ruleSlots = AT_RULE_LIMIT;
	let resourceSlots = AT_RESOURCE_LIMIT;
	const atFilter = atRanked.filter(candidate => {
		if (candidate.kind === "plugin") {
			if (pluginSlots <= 0) return false;
			pluginSlots -= 1;
			return true;
		}
		if (candidate.kind === "rule") {
			if (ruleSlots <= 0) return false;
			ruleSlots -= 1;
			return true;
		}
		if (candidate.kind === "resource") {
			if (resourceSlots <= 0) return false;
			resourceSlots -= 1;
			return true;
		}
		if (candidate.kind !== "session") return true;
		if (sessionSlots <= 0) return false;
		sessionSlots -= 1;
		return true;
	});

	const insertAt = (candidate: AtCandidate | string): void => {
		const ta = taRef.current;
		if (!ta) return;
		// A session inserts `history://<id>`; plugins and rules insert encoded
		// `plugin://<id>` / `rule://<id>` tokens; resources insert `mcp://<uri>`;
		// files insert their path.
		const inserted =
			typeof candidate === "string"
				? candidate
				: candidate.kind === "bot"
					? // `applyAtInsertion` already preserves the triggering `@` in
						// `prefix` and appends a trailing space, so insert the bare name
						// to produce `@Name ` (never `@@Name  `).
						candidate.name
					: candidate.kind === "session"
						? `history://${candidate.id}`
						: candidate.kind === "plugin"
							? `plugin://${encodeURIComponent(candidate.id)}`
							: candidate.kind === "rule"
								? `rule://${encodeURIComponent(candidate.id)}`
								: candidate.kind === "resource"
									? candidate.uri.startsWith("mcp://")
										? candidate.uri
										: `mcp://${candidate.uri}`
									: (candidate.insertPath ?? candidate.path);
		// Replace the "@query" token in place: the @ may sit mid-line after
		// Chinese text or punctuation, so the split runs through its anchor.
		const { next, caret } = applyAtInsertion(ta.value, atAnchor, atQuery, inserted);
		setText(next);
		setAtOpen(false);
		// Place the caret after the token, not "where the @ was": see
		// applyAtInsertion for why the editor's own mapping is not enough.
		requestAnimationFrame(() => {
			taRef.current?.setSelectionRange(caret, caret);
			autosize(taRef.current);
		});
	};

	return {
		taRef,
		slashOpen,
		setSlashOpen,
		slashIdx,
		setSlashIdx,
		slashFilter,
		slashCmds,
		onSlashInput,
		insertSlash,
		atOpen,
		setAtOpen,
		atIdx,
		setAtIdx,
		atFilter,
		atBots: canMentionBots ? (atBots ?? []) : [],
		atQuery,
		onAtInput,
		insertAt,
	};
}
