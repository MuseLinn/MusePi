/**
 * Settings → Bot (dsbot Team > Bots parity): the team roster home.
 *
 * dsbot's Team group opens a Bots page that is a roster: every bot as a row
 * (face, name, tags, model hint), and a row opens THAT bot's settings — the
 * same surface the bot lane and the chat's right panel already show, never a
 * second form hiding in the settings page. This page is that roster plus the
 * detail column: selecting a member renders the shared `BotManagePane`
 * (the identity form the right panel uses), so the lane's right-click
 * 「设置」, the chat gear and this section all land on one management
 * surface. The lane's modal settings dialog remains only the CREATE form
 * (a draft has no stored identity to manage yet).
 *
 * Global defaults deliberately stay where they already live and are linked,
 * not copied: providers/default model and the approval model in Model
 * settings, presets in Sessions & memory. MusePi has no team-default-model
 * pref for new bots today (dsbot does), so the global-defaults block says so
 * instead of inventing a write that silently does nothing.
 *
 * Entry lines always leave for an existing surface: a roster row only
 * selects, 「打开会话」 starts the bot's conversation through the host's
 * session opener (which closes settings first), and the global rows jump
 * sections in place through the established settings-section event.
 */
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { isPhotoAvatar, useBotPhotos } from "@musepi/client-core/src/lib/bot-photo";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { Icon } from "@musepi/client-ui-primitives";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { botFaceState, faceOf, pinFirst, startBotChat } from "./panel";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
	onOpenSession?: (arg: string) => void;
	/** Settings-page contract: the section id this mount renders and the
	 *  surface's leave action. */
	settingsSection?: { id: string; close(): void };
}

interface BotRow extends BotIdentity {
	activity?: { text: string; working: boolean; updatedAt: number } | null;
	purpose?: string;
}

/** Same cadence as the lane: read once, then keep the roster honest against
 *  writes from the lane, the chat and other windows without a page reload. */
const ROSTER_POLL_MS = 15_000;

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

/** One roster row's trailing hint: what the bot last said wins, then what it
 *  is for, then its model — the same precedence the lane rows use. */
function rowHint(bot: BotRow): string {
	const activity = bot.activity?.text?.trim();
	if (activity) return activity;
	const purpose = bot.purpose?.trim();
	if (purpose) return purpose;
	return modelShort(bot.model);
}

function jumpToSection(section: string): void {
	window.dispatchEvent(new CustomEvent("musepi-gui-open-settings-section", { detail: section }));
}

export default function BotSettingsPage({ rpc, onOpenSession, settingsSection }: SlotProps): ReactNode {
	const [bots, setBots] = useState<BotRow[] | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const landed = useRef(false);

	// One poll loop owns the roster, refreshed immediately on `bots.changed`
	// (the lane's own cadence and event, so both surfaces agree).
	useEffect(() => {
		if (!rpc) {
			setBots([]);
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
					setBots(previous => previous ?? null);
					setLoadError(errorText(error));
				});
		};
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
		};
	}, [rpc]);

	// Land on the main bot's detail once the roster first has rows, the same
	// default the lane picks — the detail column is the page's point, so it
	// opens populated instead of on a placeholder. After that a person
	// picking (or a deep link picking) owns the selection.
	useEffect(() => {
		if (landed.current || bots === null || bots.length === 0) return;
		landed.current = true;
		if (selectedId !== null) return;
		const main = bots.find(bot => bot.main === true) ?? bots[0];
		if (main) setSelectedId(main.id);
	}, [bots, selectedId]);

	// A selection never survives the row it pointed at (deleted elsewhere).
	useEffect(() => {
		if (selectedId === null || bots === null) return;
		if (!bots.some(bot => bot.id === selectedId)) setSelectedId(null);
	}, [bots, selectedId]);

	// Bot deep link: the settings shell exposes the pending row key (a bot
	// id) on the content root. Claim it as the selection once — `landed`
	// marks the default as consumed so the landing effect cannot override
	// it, and the id joins the roster check above like any other pick.
	useEffect(() => {
		const root = document.querySelector<HTMLElement>("[data-pending-setting]");
		const botId = root?.dataset.pendingSetting;
		if (!botId) return;
		landed.current = true;
		setSelectedId(botId);
	}, []);

	const ordered = useMemo(() => pinFirst(bots ?? []), [bots]);
	const visible = useMemo<BotRow[]>(() => {
		const needle = query.trim().toLowerCase();
		if (needle === "") return ordered;
		return ordered.filter(bot => {
			return (
				bot.name.toLowerCase().includes(needle) ||
				(bot.title ?? "").toLowerCase().includes(needle) ||
				rowHint(bot).toLowerCase().includes(needle)
			);
		});
	}, [ordered, query]);

	const selected = useMemo<BotRow | null>(
		() => (bots ?? []).find(bot => bot.id === selectedId) ?? null,
		[bots, selectedId],
	);

	// Photo faces for the roster rows (one cache, same as the lane's).
	const photoBotIds = useMemo(() => (bots ?? []).filter(bot => isPhotoAvatar(bot.avatar)).map(bot => bot.id), [bots]);
	const botPhotos = useBotPhotos(rpc ?? null, photoBotIds);

	const openChat = async (target: BotRow): Promise<void> => {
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
	};

	return (
		<div className="gui-bot-settings-page">
			<div className="gui-settings-page-head">
				<h2 className="gui-settings-page-title">{t("settings.botManagement")}</h2>
				<p className="gui-settings-page-desc">{t("settings.botManagementDesc")}</p>
			</div>
			<div className="gui-bot-settings-layout">
				<div className="gui-bot-settings-roster">
					<div className="gui-settings-row">
						<div className="gui-settings-row-label">{t("settings.botTeamRoster")}</div>
						<span className="gui-settings-row-desc">{bots === null ? "" : `${bots.length}`}</span>
					</div>
					<input
						className="gui-input gui-bot-settings-search"
						value={query}
						placeholder={t("settings.botsSearchPlaceholder")}
						aria-label={t("settings.botsSearchPlaceholder")}
						data-bot-settings-search=""
						onChange={event => setQuery(event.target.value)}
					/>
					{loadError !== null && bots === null ? (
						<div className="gui-settings-row">
							<div className="gui-settings-row-desc" role="alert">
								{t("settings.botsLoadFailed")}
							</div>
						</div>
					) : null}
					{bots !== null && bots.length === 0 ? (
						<div className="gui-settings-row">
							<div className="gui-settings-row-desc">{t("settings.botsEmptyHint")}</div>
						</div>
					) : null}
					{bots !== null && bots.length > 0 && visible.length === 0 ? (
						<div className="gui-settings-row">
							<div className="gui-settings-row-desc">{t("settings.botsNoMatch")}</div>
						</div>
					) : null}
					{visible.map(bot => {
						const face = faceOf(bot);
						const hint = rowHint(bot);
						return (
							<button
								key={bot.id}
								type="button"
								className={`gui-settings-row gui-bot-settings-row${bot.id === selectedId ? " gui-bot-settings-row--active" : ""}`}
								data-bot-settings-row={bot.id}
								aria-current={bot.id === selectedId ? "true" : undefined}
								onClick={() => setSelectedId(bot.id)}
							>
								<span className="gui-bot-settings-row-face" aria-hidden="true">
									<AgentAvatar
										state={botFaceState(bot.activity)}
										size={28}
										preset={face.preset}
										seed={face.seed}
										style={face.style}
										tint={bot.color}
										photoSrc={botPhotos[bot.id]}
									/>
								</span>
								<span className="gui-bot-settings-row-main">
									<span className="gui-bot-settings-row-name">{bot.name}</span>
									<span className="gui-bot-settings-row-tags">
										{bot.main === true ? (
											<span className="gui-bot-settings-tag">{t("agents.botsMain")}</span>
										) : null}
										{bot.private === true ? (
											<span className="gui-bot-settings-tag">{t("agents.botsPrivate")}</span>
										) : null}
										{bot.hidden === true && bot.main !== true ? (
											<span className="gui-bot-settings-tag">{t("agents.botsHide")}</span>
										) : null}
									</span>
								</span>
								{hint ? <span className="gui-settings-row-desc gui-bot-settings-row-hint">{hint}</span> : null}
							</button>
						);
					})}
					<div className="gui-settings-row">
						<div className="gui-settings-row-label">{t("settings.botGlobalDefaults")}</div>
						<div className="gui-settings-row-desc">{t("settings.botGlobalDefaultsDesc")}</div>
					</div>
					<button
						type="button"
						className="gui-settings-row"
						data-bot-settings-global="model"
						onClick={() => jumpToSection("model")}
					>
						<div className="gui-settings-row-label">{t("settings.modelSettings")}</div>
						<Icon name="arrow-right-s" className="gui-bot-settings-row-chevron" aria-hidden />
					</button>
					<button
						type="button"
						className="gui-settings-row"
						data-bot-settings-global="session-memory"
						onClick={() => jumpToSection("session-memory")}
					>
						<div className="gui-settings-row-label">{t("settings.sessionMemory")}</div>
						<Icon name="arrow-right-s" className="gui-bot-settings-row-chevron" aria-hidden />
					</button>
				</div>
				<div className="gui-bot-settings-detail">
					{selected !== null ? (
						<>
							<div className="gui-bot-settings-detail-bar">
								<span className="gui-bot-settings-detail-name">{selected.name}</span>
								{onOpenSession ? (
									<button
										type="button"
										className="gui-btn gui-bot-settings-open-chat"
										data-bot-settings-open-chat=""
										disabled={busy}
										onClick={() => void openChat(selected)}
									>
										{t("settings.botOpenChat")}
									</button>
								) : null}
							</div>
							<BotManagePane
								key={selected.id}
								rpc={rpc as RpcClient}
								bot={selected}
								onSaved={next =>
									setBots(previous =>
										(previous ?? []).map(bot => (bot.id === next.id ? { ...bot, ...next } : bot)),
									)
								}
							/>
						</>
					) : (
						<div className="gui-settings-row">
							<div className="gui-settings-row-desc">{t("settings.botsEmptyHint")}</div>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
