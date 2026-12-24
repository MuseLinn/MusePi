/**
 * Settings → Bot management: the team page.
 *
 * One roster source (`bot.list`) feeds every count on the page — the main-bot
 * strip, the 「全部 Bot · N」 readout, each group's count, the list rows and the
 * group map cards. `bot.sections` groups that same roster; bots outside every
 * section sit under an explicit 未分组 group and empty sections stay visible
 * with their own empty note, so a group never silently disappears.
 *
 * The main-bot strip follows dsbot's Team page: every bot is a chip with its
 * real face, the current main carries the crown and a check, and 「更换主 Bot」
 * hands the role to another member through the shared ReplaceMainDialog. The
 * roster below is either a grouped list or a group map (the OpenMausBot team
 * map's "whole team by group" view) — both click through to the same member.
 *
 * Picking a member replaces the team overview with that bot's management
 * page: the shared `BotManagePane` the bot lane and the chat's right panel
 * already render. This page adds only a slim action bar above it (back, set
 * main, open conversation, more menu) and never a second name/avatar hero, so
 * the pane's own hero and 详情/资料库 tabs are the only ones on screen. The
 * more menu carries the actions the pane itself does not: pin/hide, move to a
 * section, and delete (with the same confirmation the lane's menu shows).
 */
import type { RpcClient } from "@musepi/client-core";
import { SearchField, Segmented, t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { freeBotId } from "@musepi/client-core/src/lib/bot-identity";
import { isPhotoAvatar, useBotPhotos } from "@musepi/client-core/src/lib/bot-photo";
import { useConfirm, usePrompt } from "@musepi/client-core/src/lib/prompt-dialog";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { ImChannelsManager } from "@musepi/client-ui-connection/src/client/ImChannelsManager";
import { MenuPopup } from "@musepi/client-ui-primitives/client";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import { Check, ChevronLeft, ChevronRight, List, Map as MapIcon, MoreHorizontal, Plus, Radio } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hideBot, pinBot, setMainBot } from "./flags";
import {
	type BotRow,
	type BotSectionRow,
	botFaceSignals,
	botFaceState,
	botSessionRowBelongs,
	deleteConsequenceLines,
	faceOf,
	pinFirst,
	startBotChat,
	suggestBotName,
} from "./panel";
import { ReplaceMainDialog } from "./replace-main";
import { BotSettingsDialog } from "./settings";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
	onOpenSession?: (arg: string) => void;
	/** Settings-page contract: the section id this mount renders and the
	 *  surface's leave action. */
	settingsSection?: { id: string; close(): void };
}

type TeamView = "list" | "map" | "channels";

interface BotGroup {
	id: string;
	name: string;
	bots: BotRow[];
}

/** Same cadence as the lane: read once, then keep the roster honest against
 *  writes from the lane, the chat and other windows without a page reload. */
const ROSTER_POLL_MS = 15_000;

/** Synthetic group id for bots that no saved section names. It cannot collide
 *  with a daemon section id (sections use their own generated ids). */
const UNGROUPED_ID = "ungrouped";

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function modelShort(model: string | undefined): string {
	const bare = model?.split(":level:")[0]?.trim() ?? "";
	if (!bare) return "";
	// `provider/id` reads long in a roster hint; the lane rows show the same
	// short tail for the same reason.
	return bare.includes("/") ? (bare.split("/").pop() ?? bare) : bare;
}

/** One line of what the bot is for: the identity's own positioning note wins,
 *  then its last reply. */
function summaryOf(bot: BotRow): string {
	return bot.purpose?.trim() || bot.description?.trim() || bot.activity?.text?.trim() || "";
}

function matchesQuery(bot: BotRow, needle: string): boolean {
	if (needle === "") return true;
	return [bot.name, bot.title, bot.description, bot.purpose, bot.model, bot.activity?.text, bot.id].some(value =>
		(value ?? "").toLowerCase().includes(needle),
	);
}

function chipLabel(bot: BotRow): string {
	return bot.main === true ? `${bot.name} · ${t("agents.botsMain")}` : bot.name;
}

export default function BotSettingsPage({ rpc, onOpenSession }: SlotProps): ReactNode {
	const [bots, setBots] = useState<BotRow[] | null>(null);
	const [sections, setSections] = useState<BotSectionRow[]>([]);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [view, setView] = useState<TeamView>("list");
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	/** The create dialog's draft (a stored identity means "edit"; this page only opens it for creation). */
	const [draft, setDraft] = useState<BotIdentity | null>(null);
	const [replacingMain, setReplacingMain] = useState(false);
	/** The detail action menu's anchor; null = closed. */
	const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
	const loadTicket = useRef(0);
	const loadRef = useRef<() => void>(() => {});
	const knownIdsRef = useRef<Set<string> | null>(null);
	const { confirm } = useConfirm();
	const { prompt } = usePrompt();

	// One poll loop owns the roster and its sections together: the first read
	// and every refresh share the same code, a stale reply is dropped by ticket,
	// and a failed refresh keeps the rows already shown.
	useEffect(() => {
		if (!rpc) {
			setBots([]);
			setSections([]);
			setLoadError(null);
			return;
		}
		let alive = true;
		const load = (): void => {
			const ticket = ++loadTicket.current;
			const sectionsRequest = rpc.request<BotSectionRow[]>("bot.sections", {}).catch(() => null);
			void rpc
				.request<BotRow[]>("bot.list", {})
				.then(async list => {
					const sectionList = await sectionsRequest;
					if (!alive || ticket !== loadTicket.current) return;
					setBots(Array.isArray(list) ? list : []);
					if (sectionList !== null) setSections(Array.isArray(sectionList) ? sectionList : []);
					setLoadError(null);
				})
				.catch(error => {
					if (!alive || ticket !== loadTicket.current) return;
					setBots(previous => previous ?? null);
					setLoadError(errorText(error));
				});
		};
		loadRef.current = load;
		load();
		const timer = setInterval(load, ROSTER_POLL_MS);
		const off = rpc.addEventListener?.(event => {
			const payload = event.payload as { type?: string } | undefined;
			if (payload?.type === "bots.changed") load();
		});
		return () => {
			alive = false;
			clearInterval(timer);
			off?.();
			loadRef.current = () => {};
		};
	}, [rpc]);

	// A bot deep link (the lane menu's 「设置」) preselects that member; the
	// team overview stays the default landing otherwise.
	useEffect(() => {
		const root = document.querySelector<HTMLElement>("[data-pending-setting]");
		const botId = root?.dataset.pendingSetting;
		if (botId) setSelectedId(botId);
	}, []);

	// A selection removed by another window returns to the overview; a deep
	// link to an id that never existed stays on the explicit not-found detail.
	useEffect(() => {
		if (bots === null) return;
		const ids = new Set(bots.map(bot => bot.id));
		const previous = knownIdsRef.current;
		knownIdsRef.current = ids;
		if (selectedId !== null && !ids.has(selectedId) && previous?.has(selectedId)) setSelectedId(null);
	}, [bots, selectedId]);

	const ordered = useMemo(() => pinFirst(bots ?? []), [bots]);
	const needle = query.trim().toLowerCase();
	const visible = useMemo(() => ordered.filter(bot => matchesQuery(bot, needle)), [ordered, needle]);
	const sectionByBot = useMemo(() => {
		const map = new Map<string, string>();
		for (const section of sections) {
			for (const botId of section.botIds) if (!map.has(botId)) map.set(botId, section.id);
		}
		return map;
	}, [sections]);

	// Named sections first (empty ones included), then the unsectioned tail.
	// A search keeps only groups with matches so the result reads as its hits.
	const groups = useMemo<BotGroup[]>(() => {
		const list: BotGroup[] = sections.map(section => ({
			id: section.id,
			name: section.name,
			bots: visible.filter(bot => sectionByBot.get(bot.id) === section.id),
		}));
		const ungrouped = visible.filter(bot => !sectionByBot.has(bot.id));
		if (ungrouped.length > 0 || sections.length === 0) {
			list.push({ id: UNGROUPED_ID, name: t("settings.botTeamUngrouped"), bots: ungrouped });
		}
		return needle === "" ? list : list.filter(group => group.bots.length > 0);
	}, [sections, sectionByBot, visible, needle]);

	const selected = useMemo<BotRow | null>(
		() => (bots ?? []).find(bot => bot.id === selectedId) ?? null,
		[bots, selectedId],
	);
	const selectedSectionId = selected ? (sectionByBot.get(selected.id) ?? null) : null;
	const nonMain = useMemo(() => ordered.filter(bot => bot.main !== true), [ordered]);

	// Photo faces for every surface on the page (one cache, same as the lane's).
	const photoBotIds = useMemo(() => (bots ?? []).filter(bot => isPhotoAvatar(bot.avatar)).map(bot => bot.id), [bots]);
	const botPhotos = useBotPhotos(rpc ?? null, photoBotIds);

	const updateBot = useCallback((botId: string, patch: Partial<BotRow>): void => {
		setBots(previous => previous?.map(bot => (bot.id === botId ? { ...bot, ...patch } : bot)) ?? previous);
	}, []);

	const reloadRoster = useCallback((): void => {
		loadRef.current();
	}, []);

	const openChat = useCallback(
		async (target: BotRow): Promise<void> => {
			if (!rpc || busy) return;
			setBusy(true);
			try {
				const sessionId = await startBotChat(rpc, target.id);
				// The host closes settings, then opens the session in the lane.
				onOpenSession?.(sessionId);
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsStartFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, onOpenSession],
	);

	/** Hand the main role to another member; the daemon demotes the previous main. */
	const applyMain = useCallback(
		async (botId: string): Promise<void> => {
			if (!rpc || busy) return;
			setBusy(true);
			try {
				await setMainBot(rpc, botId, true);
				setBots(
					previous =>
						previous?.map(bot =>
							bot.id === botId ? { ...bot, main: true } : bot.main === true ? { ...bot, main: false } : bot,
						) ?? previous,
				);
				reloadRoster();
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, reloadRoster],
	);

	const setPinned = useCallback(
		async (target: BotRow, pinned: boolean): Promise<void> => {
			if (!rpc || busy) return;
			setMenuAnchor(null);
			setBusy(true);
			try {
				await pinBot(rpc, target.id, pinned);
				updateBot(target.id, { pinned });
				reloadRoster();
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, updateBot, reloadRoster],
	);

	const setHidden = useCallback(
		async (target: BotRow, hidden: boolean): Promise<void> => {
			if (!rpc || busy) return;
			if (target.main === true && hidden) return;
			setMenuAnchor(null);
			setBusy(true);
			try {
				await hideBot(rpc, target.id, hidden);
				updateBot(target.id, { hidden });
				reloadRoster();
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, updateBot, reloadRoster],
	);

	/** Replace the whole section arrangement (whole-document save). Optimistic
	 *  locally, authoritative from the save answer, reloaded on failure. */
	const saveSections = useCallback(
		async (next: BotSectionRow[]): Promise<void> => {
			if (!rpc) return;
			setSections(next);
			try {
				const saved = await rpc.request<BotSectionRow[]>("bot.sectionsSave", { sections: next });
				setSections(Array.isArray(saved) ? saved : next);
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
				void rpc
					.request<BotSectionRow[]>("bot.sections", {})
					.then(list => setSections(Array.isArray(list) ? list : []))
					.catch(() => {});
			}
		},
		[rpc],
	);

	/** Move one member into a section, or out of every section with null. */
	const moveToSection = useCallback(
		async (botId: string, sectionId: string | null): Promise<void> => {
			if (!rpc || busy) return;
			setMenuAnchor(null);
			const next = sections.map(section => ({
				...section,
				botIds: section.botIds.filter(id => id !== botId),
			}));
			if (sectionId !== null) {
				const target = next.find(section => section.id === sectionId);
				if (target) target.botIds = [...target.botIds, botId];
			}
			setBusy(true);
			try {
				await saveSections(next);
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, sections, saveSections],
	);

	/** Create a named group that already holds this member. */
	const createSectionForBot = useCallback(
		async (botId: string): Promise<void> => {
			if (!rpc || busy) return;
			setMenuAnchor(null);
			const name = await prompt({ title: t("agents.botsNewSection"), defaultValue: "" });
			const trimmed = name?.trim();
			if (!trimmed) return;
			const next = sections.map(section => ({
				...section,
				botIds: section.botIds.filter(id => id !== botId),
			}));
			next.push({ id: "", name: trimmed, botIds: [botId] });
			setBusy(true);
			try {
				await saveSections(next);
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, prompt, sections, saveSections],
	);

	/** Delete a member after the same consequence confirmation the lane shows. */
	const removeBot = useCallback(
		async (target: BotRow): Promise<void> => {
			if (!rpc || busy) return;
			setMenuAnchor(null);
			if (target.main === true) {
				pushActionToast({ kind: "error", message: t("agents.botsDeleteMain") });
				return;
			}
			let sessionCount: number | null = null;
			try {
				const rows =
					await rpc.request<
						Array<{
							id: string;
							owner?: { kind?: string; id?: string };
							agentRole?: { id?: string; ownerId?: string };
						}>
					>("session.list");
				const list = Array.isArray(rows) ? rows : [];
				sessionCount = list.filter(row => botSessionRowBelongs(row, target.id)).length;
			} catch {
				// A list failure must not block delete; the consequence copy then
				// names the surface without a count.
			}
			const hasPhoto = isPhotoAvatar(target.avatar) || botPhotos[target.id] !== undefined;
			const body = `${t("agents.botsDeleteConsequenceIntro")}\n${deleteConsequenceLines(
				target,
				sessionCount,
				hasPhoto,
			)
				.map(line => `• ${line}`)
				.join("\n")}`;
			const ok = await confirm(t("agents.botsDeleteConfirm", { name: target.name }), t("agents.botsDelete"), {
				destructive: true,
				body,
			});
			if (!ok) return;
			setBusy(true);
			try {
				await rpc.request("bot.delete", { id: target.id });
				// Drop any list reply already in flight (it may still carry the
				// deleted row) and apply the removal before the fresh read lands.
				loadTicket.current += 1;
				setBots(previous => previous?.filter(bot => bot.id !== target.id) ?? null);
				setSections(previous =>
					previous.map(section => ({
						...section,
						botIds: section.botIds.filter(id => id !== target.id),
					})),
				);
				setSelectedId(current => (current === target.id ? null : current));
				reloadRoster();
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsDeleteFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, confirm, botPhotos, reloadRoster],
	);

	/** Open the shared create dialog on a fresh draft with a free name + id. */
	const openCreate = useCallback((): void => {
		if (!rpc) return;
		const name = suggestBotName(bots ?? []);
		setDraft({
			id: freeBotId(
				name,
				(bots ?? []).map(bot => bot.id),
			),
			name,
		} satisfies BotIdentity);
	}, [rpc, bots]);

	const botSaved = useCallback(
		(identity: BotIdentity): void => {
			const known = (bots ?? []).some(bot => bot.id === identity.id);
			setDraft(null);
			if (!known) {
				const wasEmpty = (bots ?? []).length === 0;
				setBots(previous =>
					previous ? [...previous, { ...identity, activity: null }] : [{ ...identity, activity: null } as BotRow],
				);
				// The first bot becomes the main one, as the lane's create flow does.
				if (wasEmpty && rpc) void setMainBot(rpc, identity.id, true).catch(() => {});
				setSelectedId(identity.id);
			} else {
				setBots(
					previous => previous?.map(bot => (bot.id === identity.id ? { ...bot, ...identity } : bot)) ?? previous,
				);
			}
			reloadRoster();
		},
		[rpc, bots, reloadRoster],
	);

	const renderFace = (bot: BotRow, size: number, compact = false): ReactNode => {
		const face = faceOf(bot);
		return (
			<AgentAvatar
				state={botFaceState(bot.activity)}
				signals={botFaceSignals(bot.activity)}
				pinnedMood={bot.defaultMood}
				badge={bot.main === true ? "crown" : undefined}
				modelBadge={compact ? undefined : bot.model}
				size={size}
				preset={face.preset}
				seed={face.seed}
				style={face.style}
				ink={face.faceColor}
				material={face.material}
				tint={bot.color}
				photoSrc={botPhotos[bot.id]}
			/>
		);
	};

	const renderStatusTags = (bot: BotRow, includeBadges = true): ReactNode => (
		<>
			{includeBadges && bot.main === true ? (
				<span className="gui-bot-team-badge gui-bot-team-badge--main">{t("agents.botsMain")}</span>
			) : null}
			{includeBadges && bot.pinned === true ? (
				<span className="gui-bot-team-badge">{t("settings.botTeamPinnedBadge")}</span>
			) : null}
			{includeBadges && bot.private === true ? (
				<span className="gui-bot-team-badge">{t("agents.botsPrivate")}</span>
			) : null}
			{bot.hidden === true ? <span className="gui-bot-team-badge">{t("settings.botTeamHiddenBadge")}</span> : null}
			{bot.activity?.working === true ? (
				<span className="gui-bot-team-working">{t("agents.botsWorking")}</span>
			) : null}
		</>
	);

	const renderRow = (bot: BotRow): ReactNode => {
		const summary = summaryOf(bot);
		const model = modelShort(bot.model);
		return (
			<button
				key={bot.id}
				type="button"
				className={`gui-bot-team-row${bot.hidden === true ? " gui-bot-team-row--dim" : ""}`}
				data-bot-team-row={bot.id}
				aria-label={t("settings.botTeamOpenBot", { name: bot.name })}
				onClick={() => setSelectedId(bot.id)}
			>
				<span className="gui-bot-team-face" data-bot-team-face="">
					{renderFace(bot, 32)}
				</span>
				<span className="gui-bot-team-row-copy">
					<span className="gui-bot-team-row-title">
						<span className="gui-bot-team-row-name">{bot.name}</span>
						{bot.title?.trim() ? (
							<span className="gui-agent-role-tag gui-bot-team-role" data-bot-team-role="">
								{bot.title.trim()}
							</span>
						) : null}
						<span className="gui-bot-team-row-tags" data-bot-team-tags="">
							{renderStatusTags(bot)}
						</span>
					</span>
					<span className="gui-bot-team-row-meta">
						<span className="gui-bot-team-row-model" data-bot-team-model="">
							{model || t("agents.botsModelInherit")}
						</span>
						{summary ? (
							<>
								<span className="gui-bot-team-dot" aria-hidden="true">
									·
								</span>
								<span className="gui-bot-team-row-summary">{summary}</span>
							</>
						) : null}
					</span>
				</span>
				<ChevronRight size={16} className="gui-bot-team-row-go" aria-hidden="true" />
			</button>
		);
	};

	const renderCard = (bot: BotRow): ReactNode => {
		const summary = summaryOf(bot);
		const model = modelShort(bot.model);
		return (
			<button
				key={bot.id}
				type="button"
				className={`gui-bot-team-card${bot.hidden === true ? " gui-bot-team-card--dim" : ""}`}
				data-bot-team-card={bot.id}
				aria-label={t("settings.botTeamOpenBot", { name: bot.name })}
				onClick={() => setSelectedId(bot.id)}
			>
				<span className="gui-bot-team-card-head">
					<span className="gui-bot-team-face" data-bot-team-face="">
						{renderFace(bot, 40)}
					</span>
					<span className="gui-bot-team-card-copy">
						<span className="gui-bot-team-card-name">{bot.name}</span>
						{bot.title?.trim() ? (
							<span className="gui-agent-role-tag gui-bot-team-role" data-bot-team-role="">
								{bot.title.trim()}
							</span>
						) : null}
					</span>
				</span>
				<span className="gui-bot-team-card-model" data-bot-team-model="">
					{model || t("agents.botsModelInherit")}
				</span>
				{summary ? <span className="gui-bot-team-card-summary">{summary}</span> : null}
				<span className="gui-bot-team-card-status" data-bot-team-tags="">
					{renderStatusTags(bot)}
				</span>
			</button>
		);
	};

	const renderDetail = (): ReactNode => {
		if (selected === null) {
			return (
				<div className="gui-bot-team-not-found" data-bot-team-not-found="">
					<p className="gui-settings-row-desc" role="alert">
						{t("settings.botTeamNotFound")}
					</p>
					<button
						type="button"
						className="gui-btn gui-btn--small"
						data-bot-team-back=""
						onClick={() => setSelectedId(null)}
					>
						<ChevronLeft size={15} aria-hidden="true" />
						{t("settings.botTeamBack")}
					</button>
				</div>
			);
		}
		return (
			<div className="gui-bot-team-detail" data-bot-team-detail={selected.id}>
				<div className="gui-bot-team-detail-bar">
					<button
						type="button"
						className="gui-btn gui-btn--small gui-bot-team-back"
						data-bot-team-back=""
						onClick={() => setSelectedId(null)}
					>
						<ChevronLeft size={15} aria-hidden="true" />
						{t("settings.botTeamBack")}
					</button>
					<div className="gui-bot-team-detail-actions">
						{selected.main !== true ? (
							<button
								type="button"
								className="gui-btn gui-btn--small"
								data-bot-team-set-main=""
								disabled={busy}
								onClick={() => void applyMain(selected.id)}
							>
								{t("agents.botsSetMain")}
							</button>
						) : null}
						{onOpenSession ? (
							<button
								type="button"
								className="gui-btn gui-btn--small gui-btn--primary gui-bot-team-open-chat"
								data-bot-settings-open-chat=""
								disabled={busy}
								onClick={() => void openChat(selected)}
							>
								{t("settings.botOpenChat")}
							</button>
						) : null}
						<button
							type="button"
							className="gui-btn gui-btn--small gui-bot-team-more"
							data-bot-team-more=""
							aria-label={t("settings.botMoreActions")}
							title={t("settings.botMoreActions")}
							aria-haspopup="menu"
							aria-expanded={menuAnchor !== null}
							disabled={busy}
							onClick={event => setMenuAnchor(current => (current ? null : event.currentTarget))}
						>
							<MoreHorizontal size={16} aria-hidden="true" />
						</button>
					</div>
				</div>
				<div className="gui-bot-team-detail-body">
					<BotManagePane
						key={selected.id}
						rpc={rpc as RpcClient}
						bot={selected}
						onOpenSession={onOpenSession}
						onSaved={next => updateBot(next.id, { ...next })}
					/>
				</div>
			</div>
		);
	};

	const detailOpen = selectedId !== null;

	return (
		<div className="gui-bot-team" data-bot-team="">
			<p className="gui-settings-page-desc gui-bot-team-desc">{t("settings.botManagementDesc")}</p>

			{detailOpen ? (
				renderDetail()
			) : (
				<>
					{bots === null && loadError === null ? (
						<div className="gui-bot-team-state gui-bot-team-state--loading" role="status" aria-busy="true">
							{t("settings.botTeamLoading")}
						</div>
					) : null}

					{loadError !== null ? (
						<div className="gui-bot-team-alert" role="alert" data-bot-team-error="">
							<span className="gui-bot-team-alert-text">
								{t("settings.botsLoadFailed")}
								{loadError ? ` (${loadError})` : ""}
							</span>
							<button
								type="button"
								className="gui-btn gui-btn--small"
								data-bot-team-retry=""
								onClick={reloadRoster}
							>
								{t("settings.botTeamRetry")}
							</button>
						</div>
					) : null}

					{bots !== null && bots.length === 0 ? (
						<div className="gui-bot-team-state gui-bot-team-state--empty" data-bot-team-empty="">
							<span className="gui-bot-team-state-mark" aria-hidden="true">
								<Plus size={18} />
							</span>
							<p className="gui-settings-row-desc gui-bot-team-state-desc">{t("settings.botsEmptyHint")}</p>
							<button
								type="button"
								className="gui-btn gui-btn--primary gui-btn--small"
								data-bot-team-new=""
								disabled={!rpc}
								onClick={openCreate}
							>
								<Plus size={14} aria-hidden="true" />
								{t("settings.botTeamNewBot")}
							</button>
						</div>
					) : null}

					{bots !== null && bots.length > 0 ? (
						<>
							<section
								className="gui-bot-team-main"
								data-bot-team-main=""
								aria-label={t("settings.botTeamMainTitle")}
							>
								<div className="gui-bot-team-main-head">
									<span className="gui-bot-team-section-title">{t("settings.botTeamMainTitle")}</span>
									<span className="gui-bot-team-main-hint">{t("settings.botTeamMainHint")}</span>
									{nonMain.length > 0 ? (
										<button
											type="button"
											className="gui-btn gui-btn--small gui-bot-team-change-main"
											data-bot-team-change-main=""
											disabled={busy || !rpc}
											onClick={() => setReplacingMain(true)}
										>
											{t("settings.botTeamChangeMain")}
										</button>
									) : null}
								</div>
								<div className="gui-bot-team-chips">
									{ordered.map(bot => (
										<button
											key={bot.id}
											type="button"
											className={`gui-bot-team-chip${bot.main === true ? " gui-bot-team-chip--main" : ""}`}
											data-bot-team-chip={bot.id}
											aria-label={chipLabel(bot)}
											onClick={() => setSelectedId(bot.id)}
										>
											<span className="gui-bot-team-chip-face">{renderFace(bot, 28, true)}</span>
											<span className="gui-bot-team-chip-name">{bot.name}</span>
											{bot.main === true ? (
												<Check size={14} className="gui-bot-team-chip-check" aria-hidden="true" />
											) : null}
										</button>
									))}
									<button
										type="button"
										className="gui-bot-team-chip gui-bot-team-chip--add"
										data-bot-team-add-chip=""
										aria-label={t("agents.botsCreate")}
										disabled={!rpc}
										onClick={openCreate}
									>
										<Plus size={14} aria-hidden="true" />
										<span>{t("settings.botTeamNewBot")}</span>
									</button>
								</div>
							</section>

							<div className="gui-bot-team-toolbar" data-bot-team-toolbar="">
								<span className="gui-bot-team-count" data-bot-team-count="">
									{t("settings.botTeamAllBots")} · {visible.length}
								</span>
								<div className="gui-bot-team-toolbar-controls">
									<div className="gui-bot-team-search">
										<SearchField
											value={query}
											onChange={setQuery}
											placeholder={t("settings.botsSearchPlaceholder")}
											ariaLabel={t("settings.botsSearchPlaceholder")}
											size="compact"
										/>
									</div>
									<div className="gui-bot-team-view-toggle" data-bot-team-view-toggle="">
										<Segmented<TeamView>
											value={view}
											options={[
												{ value: "list", label: t("settings.botTeamViewList"), icon: List },
												{ value: "map", label: t("settings.botTeamViewMap"), icon: MapIcon },
												{ value: "channels", label: t("settings.botTeamViewChannels"), icon: Radio },
											]}
											onChange={setView}
											ariaLabel={t("settings.botTeamViewLabel")}
											className="gui-seg--compact"
										/>
									</div>
									<button
										type="button"
										className="gui-btn gui-btn--primary gui-btn--small gui-bot-team-new"
										data-bot-team-new=""
										disabled={!rpc}
										onClick={openCreate}
									>
										<Plus size={14} aria-hidden="true" />
										{t("settings.botTeamNewBot")}
									</button>
								</div>
							</div>

							{bots.length > 0 && visible.length === 0 && view !== "channels" ? (
								<div className="gui-bot-team-nomatch" data-bot-team-nomatch="">
									{t("settings.botsNoMatch")}
								</div>
							) : null}

							{view === "channels" ? (
								<div className="gui-bot-team-channels" data-bot-team-channels="">
									<ImChannelsManager rpc={rpc as RpcClient} />
								</div>
							) : null}

							{visible.length > 0 && view === "list" ? (
								<div className="gui-bot-team-groups" data-bot-team-list="">
									{groups.map(group => (
										<section key={group.id} className="gui-bot-team-group" data-bot-team-group={group.id}>
											<div className="gui-settings-group-label gui-bot-team-group-head">
												<span className="gui-bot-team-group-name">{group.name}</span>
												<span className="gui-bot-team-group-count" data-bot-team-group-count={group.id}>
													{group.bots.length}
												</span>
											</div>
											{group.bots.length === 0 ? (
												<div
													className="gui-settings-group-card gui-bot-team-empty"
													data-bot-team-empty-group={group.id}
												>
													{t("settings.botTeamEmptyGroup")}
												</div>
											) : (
												<div className="gui-settings-group-card gui-bot-team-list">
													{group.bots.map(renderRow)}
												</div>
											)}
										</section>
									))}
								</div>
							) : null}

							{visible.length > 0 && view === "map" ? (
								<div className="gui-bot-team-map" data-bot-team-map="">
									{groups.map(group => (
										<section
											key={group.id}
											className="gui-settings-group-card gui-bot-team-lane"
											data-bot-team-lane={group.id}
										>
											<header className="gui-bot-team-lane-head">
												<h3 className="gui-bot-team-lane-name">{group.name}</h3>
												<span className="gui-bot-team-group-count" data-bot-team-group-count={group.id}>
													{group.bots.length}
												</span>
											</header>
											{group.bots.length === 0 ? (
												<div className="gui-bot-team-lane-empty" data-bot-team-empty-group={group.id}>
													{t("settings.botTeamEmptyGroup")}
												</div>
											) : (
												<div className="gui-bot-team-cards">{group.bots.map(renderCard)}</div>
											)}
										</section>
									))}
								</div>
							) : null}
						</>
					) : null}
				</>
			)}

			<MenuPopup
				open={menuAnchor !== null && selected !== null}
				anchor={menuAnchor}
				align="right"
				onOpenChange={open => {
					if (!open) setMenuAnchor(null);
				}}
				className="gui-menu-popup gui-bot-menu gui-bot-team-menu"
			>
				{selected !== null ? (
					<>
						<button
							type="button"
							className="gui-menu-item"
							data-bot-team-action="pin"
							disabled={busy}
							onClick={() => void setPinned(selected, selected.pinned !== true)}
						>
							{selected.pinned === true ? t("agents.botsUnpin") : t("agents.botsPin")}
						</button>
						{selected.main !== true ? (
							<button
								type="button"
								className="gui-menu-item"
								data-bot-team-action="hide"
								title={t("agents.botsHideHint")}
								disabled={busy}
								onClick={() => void setHidden(selected, selected.hidden !== true)}
							>
								{selected.hidden === true ? t("agents.botsUnhide") : t("agents.botsHide")}
							</button>
						) : null}
						<div className="gui-bot-menu-sep" />
						<div className="gui-bot-menu-label" role="presentation">
							{t("agents.botsMoveToSectionLabel")}
						</div>
						<button
							type="button"
							className="gui-menu-item gui-bot-team-menu-check"
							data-bot-team-action="section-none"
							role="menuitemradio"
							aria-checked={selectedSectionId === null}
							disabled={busy}
							onClick={() => void moveToSection(selected.id, null)}
						>
							<span className="gui-bot-team-menu-mark" aria-hidden="true">
								{selectedSectionId === null ? <Check size={14} /> : null}
							</span>
							{t("settings.botTeamUngrouped")}
						</button>
						{sections.map(section => (
							<button
								key={section.id}
								type="button"
								className="gui-menu-item gui-bot-team-menu-check"
								data-bot-team-action={`section:${section.id}`}
								role="menuitemradio"
								aria-checked={selectedSectionId === section.id}
								disabled={busy}
								onClick={() => void moveToSection(selected.id, section.id)}
							>
								<span className="gui-bot-team-menu-mark" aria-hidden="true">
									{selectedSectionId === section.id ? <Check size={14} /> : null}
								</span>
								{section.name}
							</button>
						))}
						<button
							type="button"
							className="gui-menu-item"
							data-bot-team-action="new-section"
							disabled={busy}
							onClick={() => void createSectionForBot(selected.id)}
						>
							{t("agents.botsNewSection")}…
						</button>
						{selected.main !== true ? (
							<>
								<div className="gui-bot-menu-sep" />
								<button
									type="button"
									className="gui-menu-item gui-bot-team-menu-danger"
									data-bot-team-action="delete"
									disabled={busy}
									onClick={() => void removeBot(selected)}
								>
									{t("agents.botsDelete")}
								</button>
							</>
						) : null}
					</>
				) : null}
			</MenuPopup>

			<ReplaceMainDialog
				open={replacingMain}
				candidates={nonMain.map(bot => ({
					id: bot.id,
					name: bot.name,
					title: bot.title,
					avatar: bot.avatar,
					color: bot.color,
					photoSrc: botPhotos[bot.id],
				}))}
				busy={busy}
				onClose={() => setReplacingMain(false)}
				onPick={candidate => {
					setReplacingMain(false);
					void applyMain(candidate.id);
				}}
			/>

			<BotSettingsDialog
				rpc={rpc ?? null}
				bot={draft}
				draft={draft !== null}
				mainCount={(bots ?? []).filter(bot => bot.main === true).length}
				open={draft !== null}
				onClose={() => setDraft(null)}
				onOpenSession={onOpenSession}
				onSaved={botSaved}
			/>
		</div>
	);
}
