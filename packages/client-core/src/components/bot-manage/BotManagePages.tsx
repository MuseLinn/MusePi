/**
 * The bot manage surface as a paged details home, matching the DS-Bot /
 * OpenMausBot IA: avatar + name pinned on top, tabs below, and the home is a
 * glanceable list of rows (identity, permission, memory, routines, computer);
 * Knowledge, Routines and Settings are pushed pages. The conversation-content
 * library is a desktop tab of its own (BotLibraryPane), not this surface.
 *
 * Desktop and the peer sheet both render this. Look (face/aora) stays a
 * desktop slot — a phone has no orb kit, so it uses a colour disc.
 */

import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { GuiSelect } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-primitives/src/client/Switch";
import { BookOpen, Brain, CalendarClock, ChevronRight, Upload } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { pushActionToast } from "../../lib/action-toast";
import { botFace } from "../../lib/bot-face";
import { downscalePhotoDataUrl, isPhotoAvatar, setCachedBotPhoto, useBotPhoto } from "../../lib/bot-photo";
import { tintFromText } from "../../lib/bot-tints";
import { shortenPath } from "../../lib/format";
import { readFileAsDataURL } from "../../lib/image-resize";
import type { RpcClient } from "../../lib/rpc";
import { Segmented } from "../shell/Segmented";
import { RoutineList, type RoutineView, routinesFor } from "./Routines";
import { WorkspacePicker } from "./WorkspacePicker";

export type BotManageRpc = {
	call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
};

export type BotManageIdentity = {
	id: string;
	name: string;
	title?: string;
	description?: string;
	color?: string;
	avatar?: string;
	model?: string;
	/** Local-agent binding (`local:<engineId>`): wins over `model`; absent = built-in engine. */
	engine?: string;
	/** Thinking effort for a local-agent binding. */
	effort?: string;
	preset?: string;
	workspace?: string;
	extraWorkspaces?: string[];
	// Code-mode tiers. A legacy boolean can still arrive on an unmigrated
	// record (true → hybrid, false → off, the store's migration rule); the
	// editor below normalizes it for display and always writes enum values.
	codeMode?: boolean | "off" | "hybrid" | "script" | "code-only";
	/** Per-bot tool approval override; absent = inherit global setting. */
	permission?: "always-ask" | "write" | "review" | "yolo";
	/** Per-bot desktop control tier; absent = default (background). */
	computer?: { level?: "off" | "view" | "background" | "foreground" | "full" };
	pinned?: boolean;
	main?: boolean;
	hidden?: boolean;
};

export type BotManagePage =
	| { id: "home" }
	| { id: "memory" }
	| { id: "knowledge" }
	| { id: "routines" }
	| { id: "settings" }
	| { id: "model" }
	| { id: "preset" }
	| { id: "memory-file"; name: string }
	| { id: "note"; noteId: string };

type MemoryFile = { name: string; size: number };
type MemoryView = { supported?: boolean; files?: MemoryFile[] };
type KnowledgeNote = { id: string; body?: string };
type Persona = { identity: string; soul: string; user: string };
type PersonaPart = keyof Persona;

/** One row of a catalog-backed picker (a model or a preset). */
type BotChoice = { value: string; label: string; detail?: string };

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

const LOOK_COLORS = [
	"#4f7cff",
	"#e24a4a",
	"#e08a2b",
	"#c9a227",
	"#3f8f5a",
	"#2f9e9e",
	"#7a5cff",
	"#c44e9a",
	"#6b7280",
	"#1f2937",
	"#f4efe6",
	"#8b6914",
] as const;

export function botManageTitle(page: BotManagePage, botName: string): string {
	switch (page.id) {
		case "home":
			return botName;
		case "memory":
		case "memory-file":
			return t("agents.botsMemory");
		case "knowledge":
		case "note":
			return t("agents.botManageKnowledge");
		case "routines":
			return t("agents.botRoutines");
		case "settings":
			return t("agents.botsSettings");
		case "model":
			return t("agents.botsFieldModel");
		case "preset":
			return t("agents.botsFieldPreset");
	}
}

export function parentManagePage(page: BotManagePage): BotManagePage {
	if (page.id === "memory-file") return { id: "memory" };
	if (page.id === "note") return { id: "knowledge" };
	return { id: "home" };
}

function noteTitle(note: KnowledgeNote): string {
	const line = (note.body ?? "")
		.trim()
		.split(/\r?\n/)
		.find(part => part.trim());
	return line?.replace(/^#+\s*/, "").trim() || note.id;
}

export function BotManagePages({
	bot,
	rpc,
	page,
	onNavigate,
	readOnly,
	onSaved,
	onOpenKnowledge,
	onOpenSettings,
	onNewRoutine,
	routinesRefreshNonce,
	hero,
	hideHero,
	showIdentityEditor = false,
	modelField,
	presetField,
	workspaceField,
	onOpenMemorySummary,
	permissionSection,
	computerSection,
	integrationsSection,
	dmSection,
}: {
	bot: BotManageIdentity;
	rpc: BotManageRpc;
	page: BotManagePage;
	onNavigate(page: BotManagePage): void;
	readOnly?: boolean;
	onSaved?(next: BotManageIdentity): void;
	onOpenKnowledge?(): void;
	/** When set, the settings control uses this instead of a pushed page. */
	onOpenSettings?(): void;
	/** Jump to the task center editor pre-bound to this bot. */
	onNewRoutine?(): void;
	/** Bumped by host daemon-event listeners (`crons.changed`) to reload routines live. */
	routinesRefreshNonce?: number;
	hero?: ReactNode;
	modelField?: ReactNode;
	presetField?: ReactNode;
	/** Replaces the static workspace row when the host edits the folder in-pane. */
	workspaceField?: ReactNode;
	/** The host renders the pinned hero itself (desktop); the home then shows none. */
	hideHero?: boolean;
	/** Show Name, Title, Color/Look, and Avatar Preset/Photo controls in Settings even when `hideHero` is true (mobile Bot Hub). */
	showIdentityEditor?: boolean;
	/** Memory opens the summary dialog (DS parity) instead of the file page. */
	onOpenMemorySummary?(origin?: HTMLElement | null): void;
	/** Host sections inserted into the details home: permission (DS shows it
	 *  on the first page) after the identity card, computer entry last. */
	permissionSection?: ReactNode;
	computerSection?: ReactNode;
	/** Collapsed progressive-disclosure card for connectors, MCP, and webhooks. */
	integrationsSection?: ReactNode;
	/** This bot's DM rooms (peer sheet only); absent = no entry rendered. */
	dmSection?: ReactNode;
}): ReactNode {
	const [memory, setMemory] = useState<MemoryView | null>(null);
	const [notes, setNotes] = useState<KnowledgeNote[] | null>(null);
	// A failed read is flagged, not posed as empty/unsupported: the home rows
	// and pages say "couldn't load" instead of a count of zero.
	const [memoryFailed, setMemoryFailed] = useState(false);
	const [notesFailed, setNotesFailed] = useState(false);
	const [routinesFailed, setRoutinesFailed] = useState(false);
	const [persona, setPersona] = useState<Persona | null>(null);
	/** What the persona held when loaded; a blur that changed nothing writes
	 *  nothing (an unchanged blur used to resend the shown text, and after a
	 *  failed load that text was empty over a real persona). */
	const personaBaseRef = useRef<Persona | null>(null);
	const [routines, setRoutines] = useState<RoutineView[] | null>(null);
	const [fileText, setFileText] = useState<string | null>(null);
	const [fileError, setFileError] = useState(false);
	const [personaPart, setPersonaPart] = useState<PersonaPart>("soul");
	const [nameDraft, setNameDraft] = useState(bot.name);
	const [titleDraft, setTitleDraft] = useState(bot.title ?? "");
	const [descriptionDraft, setDescriptionDraft] = useState(bot.description ?? "");
	/** Escape-cancel latch for the About textarea (#W210): Escape resets the
	 *  draft state and then blurs synchronously, so the blur commit still
	 *  reads the pre-reset draft closure and would write the discarded
	 *  text. The latch makes that one blur a no-op (same pattern as the
	 *  pane's inlineCancelledRef); focus clears it again. */
	const aboutCancelledRef = useRef(false);
	/** About-field inline editing: display text + pencil until clicked, then
	 *  a textarea with explicit Save/Cancel and a row-local error. */
	const [aboutError, setAboutError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [photoBusy, setPhotoBusy] = useState(false);
	const photoInputRef = useRef<HTMLInputElement | null>(null);
	const photoRpc = {
		request: (method: string, params?: unknown) => rpc.call(method, params as Record<string, unknown> | undefined),
	} as unknown as RpcClient;
	const botPhoto = useBotPhoto(photoRpc, bot.id, showIdentityEditor && isPhotoAvatar(bot.avatar));
	const knownPresetIds = AVATAR_PRESETS.map(preset => preset.id);
	const currentFace = botFace(bot, knownPresetIds);
	const showProfileFields = !hideHero || showIdentityEditor;
	/** Catalog rows for the pushed model/preset pages; null until loaded. */
	const [models, setModels] = useState<BotChoice[] | null>(null);
	const [presets, setPresets] = useState<BotChoice[] | null>(null);
	const [choiceQuery, setChoiceQuery] = useState("");
	const [choiceFailed, setChoiceFailed] = useState(false);
	/** A model pick on a local-engine bot: confirm the engine switch first
	 *  (same copy the desktop confirmation uses), because saving the model
	 *  without clearing `engine` left the binding in charge and the pick
	 *  silently had no effect. */
	const [engineSwitch, setEngineSwitch] = useState<{ value: string; label: string } | null>(null);
	const [routineBusy, setRoutineBusy] = useState(false);

	useEffect(() => {
		setEngineSwitch(null);
	}, [page.id, bot.id]);

	useEffect(() => {
		setNameDraft(bot.name);
		setTitleDraft(bot.title ?? "");
		setDescriptionDraft(bot.description ?? "");
	}, [bot.id, bot.name, bot.title, bot.description]);

	useEffect(() => {
		let alive = true;
		setMemoryFailed(false);
		void rpc
			.call<MemoryView>("memory.workspace", { botId: bot.id })
			.then(view => {
				if (alive) setMemory(view ?? { supported: false, files: [] });
			})
			.catch(() => {
				if (alive) {
					setMemoryFailed(true);
					setMemory({ supported: false, files: [] });
				}
			});
		return () => {
			alive = false;
		};
	}, [rpc, bot.id]);

	useEffect(() => {
		const cwd = bot.workspace?.trim();
		if (!cwd) {
			setNotes([]);
			return;
		}
		let alive = true;
		setNotesFailed(false);
		void rpc
			.call<{ notes?: KnowledgeNote[] }>("notes.list", { cwd })
			.then(res => {
				if (alive) setNotes(res.notes ?? []);
			})
			.catch(() => {
				if (alive) {
					setNotesFailed(true);
					setNotes([]);
				}
			});
		return () => {
			alive = false;
		};
	}, [rpc, bot.workspace]);

	useEffect(() => {
		let alive = true;
		// Reset before the read lands, and stay null on failure (the editor
		// disables while null): an empty persona over a real one invites a
		// blur-save that wipes the part it claims to show empty.
		setPersona(null);
		personaBaseRef.current = null;
		void rpc
			.call<Persona>("bot.persona", { id: bot.id })
			.then(next => {
				if (!alive) return;
				setPersona(next);
				personaBaseRef.current = next;
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc, bot.id]);

	useEffect(() => {
		let alive = true;
		setRoutinesFailed(false);
		void rpc
			.call<{ tasks?: Record<string, unknown>[] }>("cron.list")
			.then(res => {
				if (alive) setRoutines(routinesFor(res.tasks ?? [], [bot.id]));
			})
			.catch(() => {
				if (alive) {
					setRoutinesFailed(true);
					setRoutines([]);
				}
			});
		return () => {
			alive = false;
		};
	}, [rpc, bot.id, routinesRefreshNonce]);

	// The model/preset pages are pushed on demand and read the same catalogs the
	// desktop pickers read. Loading only when the page opens keeps the sheet's
	// first paint to the identity it already has.
	useEffect(() => {
		if (page.id !== "model" && page.id !== "preset") return;
		setChoiceQuery("");
		setChoiceFailed(false);
		if (page.id === "model" && models !== null) return;
		if (page.id === "preset" && presets !== null) return;
		let alive = true;
		if (page.id === "model") {
			void rpc
				.call<Array<{ id?: unknown; name?: unknown; provider?: unknown; providerLabel?: unknown }>>(
					"models.listAvailable",
					{},
				)
				.then(list => {
					if (!alive) return;
					setModels(
						(Array.isArray(list) ? list : [])
							.filter(row => typeof row?.id === "string" && row.id !== "")
							.map(row => ({
								value: `${String(row.provider ?? "")}/${String(row.id)}`,
								label: typeof row.name === "string" && row.name ? row.name : String(row.id),
								...(typeof row.providerLabel === "string" && row.providerLabel
									? { detail: row.providerLabel }
									: {}),
							})),
					);
				})
				.catch(() => {
					if (alive) setChoiceFailed(true);
				});
		} else {
			void rpc
				.call<{ modes?: Array<{ id?: unknown; label?: unknown }> } | Array<{ id?: unknown; label?: unknown }>>(
					"presets.list",
					{},
				)
				.then(reply => {
					if (!alive) return;
					const rows = Array.isArray(reply) ? reply : (reply?.modes ?? []);
					setPresets(
						(Array.isArray(rows) ? rows : [])
							.filter(row => typeof row?.id === "string" && row.id !== "")
							.map(row => ({
								value: String(row.id),
								label: typeof row.label === "string" && row.label ? row.label : String(row.id),
							})),
					);
				})
				.catch(() => {
					if (alive) setChoiceFailed(true);
				});
		}
		return () => {
			alive = false;
		};
	}, [page.id, rpc, models, presets]);

	useEffect(() => {
		if (page.id !== "memory-file") {
			setFileText(null);
			setFileError(false);
			return;
		}
		let alive = true;
		setFileText(null);
		setFileError(false);
		void rpc
			.call<{ content?: string | null }>("memory.workspaceRead", { botId: bot.id, name: page.name })
			.then(res => {
				if (alive) setFileText(res.content ?? "");
			})
			.catch(() => {
				if (alive) setFileError(true);
			});
		return () => {
			alive = false;
		};
	}, [rpc, bot.id, page]);

	const memoryFiles = memory?.files ?? [];
	const knowledgeReady = Boolean(bot.workspace?.trim());
	const openNote = page.id === "note" ? (notes ?? []).find(note => note.id === page.noteId) : undefined;
	const engineBound = bot.engine?.trim() ?? "";
	const model = engineBound
		? `${t("agents.botEngineTabLocal")} · ${engineBound.replace(/^local:/, "")}`
		: bot.model?.trim()
			? bot.model
			: t("agents.botsModelInherit");
	const preset = bot.preset?.trim() ? bot.preset : t("agents.botsPresetInherit");
	const folder = bot.workspace?.trim() ? bot.workspace : t("agents.botManageOwnFolder");
	const tint = bot.color?.trim() || undefined;

	const memoryValue = (): string => {
		if (memoryFailed) return t("agents.botsLoadFailed");
		if (memory === null) return t("agents.botsMemoryLoading");
		if (memory.supported === false) return t("agents.botManageMemoryUnavailable");
		if (memoryFiles.length === 1) return t("agents.botManageMemoryCountOne");
		return t("agents.botManageMemoryCount", { count: memoryFiles.length });
	};

	const knowledgeValue = (): string => {
		if (!knowledgeReady) return t("agents.botManageKnowledgeNeedsFolderShort");
		if (notesFailed) return t("agents.botsLoadFailed");
		if (notes === null) return t("agents.botsMemoryLoading");
		if (notes.length === 1) return t("agents.botManageKnowledgeCountOne");
		return t("agents.botManageKnowledgeCount", { count: notes.length });
	};

	const routinesValue = (): string => {
		if (routinesFailed) return t("agents.botsLoadFailed");
		if (routines === null) return t("agents.botsMemoryLoading");
		return String(routines.length);
	};

	// A failed or missing read throws instead of falling back to the `bot`
	// prop: merging a patch over a stale snapshot resurrects fields cleared
	// elsewhere (and a deleted bot back into existence), silently. The caller
	// toasts and writes nothing.
	const currentIdentity = useCallback(async (): Promise<BotManageIdentity> => {
		const list = await rpc.call<BotManageIdentity[]>("bot.list");
		const found = Array.isArray(list) ? list.find(row => row.id === bot.id) : undefined;
		if (!found) throw new Error(`bot "${bot.id}" no longer exists`);
		return found;
	}, [rpc, bot.id]);

	const writeIdentity = useCallback(
		async (patch: Partial<BotManageIdentity>): Promise<boolean> => {
			if (readOnly) return false;
			if (busy) {
				pushActionToast({ kind: "error", message: t("agents.botsBusySave") });
				return false;
			}
			setBusy(true);
			try {
				const current = await currentIdentity();
				const next = { ...current, ...patch };
				await rpc.call("bot.upsert", next);
				onSaved?.(next);
				return true;
			} catch (error) {
				// The daemon refuses a workspace it would not accept at create time
				// and a name the store cannot hold. The field keeps the draft, so an
				// unspoken failure reads as a saved edit that silently reverts.
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
				return false;
			} finally {
				setBusy(false);
			}
		},
		[busy, currentIdentity, onSaved, readOnly, rpc],
	);

	const uploadPhoto = useCallback(
		async (file: File | undefined): Promise<void> => {
			if (!file || readOnly || photoBusy) return;
			setPhotoBusy(true);
			try {
				const rawDataUrl = await readFileAsDataURL(file);
				const dataUrl = await downscalePhotoDataUrl(rawDataUrl);
				const written = await rpc.call<{ dataUrl?: string }>("bot.avatarWrite", { id: bot.id, dataUrl });
				const nextUrl = written?.dataUrl ?? dataUrl;
				setCachedBotPhoto(bot.id, nextUrl);
				await writeIdentity({ avatar: "photo" });
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setPhotoBusy(false);
			}
		},
		[bot.id, photoBusy, readOnly, rpc, writeIdentity],
	);

	const removePhoto = useCallback(async (): Promise<void> => {
		if (readOnly || photoBusy) return;
		setPhotoBusy(true);
		try {
			await rpc.call("bot.avatarDelete", { id: bot.id });
			setCachedBotPhoto(bot.id, null);
			await writeIdentity({ avatar: undefined });
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
		} finally {
			setPhotoBusy(false);
		}
	}, [bot.id, photoBusy, readOnly, rpc, writeIdentity]);

	/** Save the About draft over a FRESH read (bot.list), replacing only the
	 *  description — a field changed elsewhere meanwhile is never rewound.
	 *  Failure stays inline and keeps the draft in the editor. */
	const saveAboutEdit = async (): Promise<void> => {
		if (aboutCancelledRef.current) {
			aboutCancelledRef.current = false;
			return;
		}
		if (readOnly || busy) return;
		const nextDescription = descriptionDraft.trim();
		if (nextDescription === (bot.description ?? "")) return;
		setAboutError(null);
		setBusy(true);
		try {
			const current = await currentIdentity();
			const next = { ...current, description: nextDescription || undefined };
			await rpc.call("bot.upsert", next);
			onSaved?.(next);
		} catch (error) {
			setAboutError(error instanceof Error && error.message ? error.message : t("agents.botsSaveFailed"));
		} finally {
			setBusy(false);
		}
	};

	const writeFlags = useCallback(
		async (flag: "pinned" | "hidden", next: boolean): Promise<boolean> => {
			if (readOnly) return false;
			if (busy) {
				pushActionToast({ kind: "error", message: t("agents.botsBusySave") });
				return false;
			}
			setBusy(true);
			try {
				await rpc.call("bot.flags", { id: bot.id, [flag]: next });
				onSaved?.({ ...bot, [flag]: next });
				return true;
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
				return false;
			} finally {
				setBusy(false);
			}
		},
		[bot, busy, onSaved, readOnly, rpc],
	);

	const writePersona = useCallback(
		async (part: PersonaPart, text: string): Promise<void> => {
			if (readOnly) return;
			if (personaBaseRef.current !== null && personaBaseRef.current[part] === text) return;
			try {
				await rpc.call("bot.personaWrite", { id: bot.id, part, text });
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
				return;
			}
			if (personaBaseRef.current) personaBaseRef.current = { ...personaBaseRef.current, [part]: text };
			setPersona(previous => ({ identity: "", soul: "", user: "", ...previous, [part]: text }));
		},
		[bot.id, readOnly, rpc],
	);

	// Unmount flush: blur commits cover ordinary navigation (a click blurs
	// first), but leaving the surface without a blur (shortcut, session
	// switch) must not silently drop typed persona/name/folder text. The
	// latest closures are kept in a ref refreshed every render; the cleanup
	// runs the same commit paths once, against the freshest drafts.
	const flushRef = useRef<() => void>(() => {});
	useEffect(() => {
		flushRef.current = () => {
			const base = personaBaseRef.current;
			if (persona && base) {
				for (const part of ["soul", "identity", "user"] as const) {
					if (persona[part] !== base[part]) void writePersona(part, persona[part]);
				}
			}
			const nextName = nameDraft.trim();
			if (nextName && nextName !== bot.name) void writeIdentity({ name: nextName });
			const nextTitle = titleDraft.trim();
			if (nextTitle !== (bot.title ?? "")) void writeIdentity({ title: nextTitle || undefined });
			const nextDescription = descriptionDraft.trim();
			if (nextDescription !== (bot.description ?? "")) {
				void writeIdentity({ description: nextDescription || undefined });
			}
		};
	});
	useEffect(() => () => flushRef.current(), []);

	/** Run one routine now. The daemon answers after it has queued the run. */
	const runRoutine = useCallback(
		(id: string): void => {
			if (readOnly || routineBusy) return;
			setRoutineBusy(true);
			void rpc
				.call("cron.runNow", { id })
				.catch(error => {
					pushActionToast({
						kind: "error",
						message: t("agents.groupRoutinesRunFailed"),
						details: errorText(error),
					});
				})
				.finally(() => setRoutineBusy(false));
		},
		[readOnly, routineBusy, rpc],
	);

	/** Pause or resume one routine; the reply carries the fresh list. */
	const toggleRoutine = useCallback(
		(routine: RoutineView, enabled: boolean): void => {
			if (readOnly || routineBusy) return;
			setRoutineBusy(true);
			void rpc
				.call<{ tasks?: Record<string, unknown>[] }>("cron.toggle", {
					id: routine.id,
					enabled,
				})
				.then(res => setRoutines(routinesFor(res?.tasks ?? [], [bot.id])))
				.catch(error => {
					pushActionToast({
						kind: "error",
						message: t("agents.groupRoutinesToggleFailed"),
						details: errorText(error),
					});
				})
				.finally(() => setRoutineBusy(false));
		},
		[bot.id, readOnly, routineBusy, rpc],
	);

	const badges = [
		bot.main === true ? t("agents.botsMain") : null,
		bot.pinned === true ? t("agents.botsPinned") : null,
		bot.hidden === true ? t("agents.botsHide") : null,
	].filter((item): item is string => item !== null);

	/**
	 * A catalog-backed identity field as a home row.
	 *
	 * Desktop passes its own `modelField`/`presetField` (a floating picker that
	 * would be wrong on a phone); the phone pushes a full-width list page
	 * instead, which is the same interaction the rest of this sheet uses.
	 */
	// Value-only select row: the section label above already names the field
	// (DS hierarchy — label once, control below), so the row carries no
	// second label and no icon.
	const catalogRow = (kind: "model" | "preset", value: string): ReactNode => {
		if (readOnly) {
			return (
				<div className="bm-row bm-row--static" data-bot-manage-catalog={kind}>
					<span className="bm-row-value bm-select-value" title={value}>
						{value}
					</span>
				</div>
			);
		}
		return (
			<button
				type="button"
				className="bm-row"
				data-bot-manage-catalog={kind}
				onClick={() => onNavigate({ id: kind })}
			>
				<span className="bm-row-value bm-select-value" title={value}>
					{value}
				</span>
				<ChevronRight size={16} aria-hidden className="bm-row-go" />
			</button>
		);
	};

	const defaultHero = (
		<header className="bm-hero">
			<span className="bm-disc" style={tint ? { background: tint } : undefined} aria-hidden>
				{[...bot.name][0] ?? "?"}
			</span>
			<div className="bm-hero-copy">
				<div className="bm-hero-name">{bot.name}</div>
				{badges.length > 0 ? <div className="bm-hero-badges">{badges.join(" · ")}</div> : null}
			</div>
		</header>
	);

	if (page.id === "memory") {
		return (
			<div className="bm-page" data-bot-manage-page="memory">
				{memoryFailed ? (
					<p className="bm-empty">{t("agents.botsLoadFailed")}</p>
				) : memory === null ? (
					<p className="bm-empty">{t("agents.botsMemoryLoading")}</p>
				) : memory.supported === false ? (
					<p className="bm-empty">{t("agents.botsMemoryUnsupported")}</p>
				) : memoryFiles.length === 0 ? (
					<p className="bm-empty">{t("agents.botsMemoryEmpty")}</p>
				) : (
					<ul className="bm-list">
						{memoryFiles.map(file => (
							<li key={file.name}>
								<button
									type="button"
									className="bm-row"
									data-bot-memory-file={file.name}
									onClick={() => onNavigate({ id: "memory-file", name: file.name })}
								>
									<span className="bm-row-label">{file.name}</span>
									<ChevronRight size={16} aria-hidden className="bm-row-go" />
								</button>
							</li>
						))}
					</ul>
				)}
			</div>
		);
	}

	if (page.id === "memory-file") {
		return (
			<div className="bm-page" data-bot-manage-page="memory-file">
				<h3 className="bm-page-kicker">{page.name}</h3>
				{fileError ? (
					<p className="bm-empty">{t("agents.botsMemoryFileFailed")}</p>
				) : fileText === null ? (
					<p className="bm-empty">{t("agents.botsMemoryLoading")}</p>
				) : fileText.trim() ? (
					<pre className="bm-prose">{fileText}</pre>
				) : (
					<p className="bm-empty">{t("agents.botsMemoryFileEmpty")}</p>
				)}
			</div>
		);
	}

	if (page.id === "knowledge") {
		return (
			<div className="bm-page" data-bot-manage-page="knowledge">
				{!knowledgeReady ? (
					<p className="bm-empty">{t("agents.botManageKnowledgeNeedsFolder")}</p>
				) : notesFailed ? (
					<p className="bm-empty">{t("agents.botsLoadFailed")}</p>
				) : notes === null ? (
					<p className="bm-empty">{t("agents.botsMemoryLoading")}</p>
				) : notes.length === 0 ? (
					<p className="bm-empty">{t("agents.botManageKnowledgeEmpty")}</p>
				) : (
					<ul className="bm-list">
						{notes.map(note => (
							<li key={note.id}>
								<button
									type="button"
									className="bm-row"
									data-bot-knowledge-note={note.id}
									onClick={() => onNavigate({ id: "note", noteId: note.id })}
								>
									<span className="bm-row-label">{noteTitle(note)}</span>
									<ChevronRight size={16} aria-hidden className="bm-row-go" />
								</button>
							</li>
						))}
					</ul>
				)}
				{onOpenKnowledge ? (
					<button type="button" className="bm-action" data-bot-manage-knowledge-open="" onClick={onOpenKnowledge}>
						{t("agents.botManageKnowledgeOpen")}
					</button>
				) : null}
			</div>
		);
	}

	if (page.id === "note") {
		return (
			<div className="bm-page" data-bot-manage-page="note">
				<h3 className="bm-page-kicker">{openNote ? noteTitle(openNote) : page.noteId}</h3>
				{openNote?.body?.trim() ? (
					<pre className="bm-prose">{openNote.body}</pre>
				) : (
					<p className="bm-empty">{t("agents.botManageKnowledgeEmpty")}</p>
				)}
			</div>
		);
	}

	if (page.id === "routines") {
		return (
			<div className="bm-page" data-bot-manage-page="routines">
				{routines === null && !routinesFailed ? (
					<p className="bm-empty">{t("agents.botsMemoryLoading")}</p>
				) : (
					<div className="bm-card bm-card--padded">
						<RoutineList
							routines={routines ?? []}
							emptyHint={routinesFailed ? t("agents.botsLoadFailed") : t("agents.botRoutinesEmpty")}
							busy={routineBusy}
							onNew={!readOnly ? onNewRoutine : undefined}
							onToggle={!readOnly ? toggleRoutine : undefined}
							onRunNow={!readOnly ? routine => runRoutine(routine.id) : undefined}
						/>
					</div>
				)}
			</div>
		);
	}

	if (page.id === "model" || page.id === "preset") {
		const kind = page.id;
		const rows = kind === "model" ? models : presets;
		const currentValue = (kind === "model" ? bot.model : bot.preset)?.trim() ?? "";
		const fieldLabel = t(kind === "model" ? "agents.botsFieldModel" : "agents.botsFieldPreset");
		const inheritLabel = t(kind === "model" ? "agents.botsModelInherit" : "agents.botsPresetInherit");
		const query = choiceQuery.trim().toLowerCase();
		const filtered = (rows ?? []).filter(
			row => !query || row.label.toLowerCase().includes(query) || row.value.toLowerCase().includes(query),
		);
		const choose = (value: string): void => {
			if (kind === "model" && engineBound) {
				const picked = value ? (rows ?? []).find(row => row.value === value) : undefined;
				setEngineSwitch({ value, label: value ? (picked?.label ?? value) : inheritLabel });
				return;
			}
			const patch = kind === "model" ? { model: value || undefined } : { preset: value || undefined };
			void writeIdentity(patch).then(ok => {
				if (ok) onNavigate({ id: "home" });
			});
		};
		const confirmEngineSwitch = (): void => {
			if (!engineSwitch) return;
			const chosen = engineSwitch.value;
			// The desktop flow writes the same triple: the new model, and the
			// local-engine binding (plus its effort ladder) cleared so the
			// built-in model is what actually runs from the next part.
			void writeIdentity({ model: chosen || undefined, engine: undefined, effort: undefined }).then(ok => {
				if (ok) {
					setEngineSwitch(null);
					onNavigate({ id: "home" });
				}
			});
		};
		const option = (value: string, label: string, detail?: string): ReactNode => (
			<button
				key={value || "inherit"}
				type="button"
				role="radio"
				aria-checked={value === currentValue}
				className="bm-permission-row"
				data-bot-picker={kind}
				data-bot-picker-value={value || "inherit"}
				data-selected={value === currentValue ? "" : undefined}
				disabled={busy}
				onClick={() => choose(value)}
			>
				<span className="bm-permission-mark" aria-hidden />
				<span className="bm-permission-copy">
					<span className="bm-permission-label">{label}</span>
					{detail ? <span className="bm-permission-detail">{detail}</span> : null}
				</span>
			</button>
		);
		if (engineSwitch) {
			return (
				<div className="bm-page" data-bot-manage-page={kind} data-engine-switch-confirm="">
					<div className="bm-section-label">{t("agents.botEngineConfirmTitle", { name: bot.name })}</div>
					<div className="bm-card bm-card--padded">
						<p className="bm-hint">{t("agents.botEngineConfirmLede")}</p>
						<div className="bm-field">
							<span className="bm-field-label">{t("agents.botEngineConfirmTarget")}</span>
							<span className="bm-select-value" data-engine-switch-target="">
								{t("agents.botEngineTabModel")} · {engineSwitch.label}
							</span>
						</div>
						<div className="bm-field">
							<span className="bm-field-label">{t("agents.botEngineConfirmKept")}</span>
							<span className="bm-hint">{t("agents.botEngineConfirmHistory")}</span>
							<span className="bm-hint">{t("agents.botEngineConfirmMemory")}</span>
						</div>
					</div>
					<div className="bm-actions" style={{ gap: 8 }}>
						<button
							type="button"
							className="bm-action"
							data-engine-switch-cancel=""
							disabled={busy}
							onClick={() => setEngineSwitch(null)}
						>
							{t("settings.cancel")}
						</button>
						<button
							type="button"
							className="bm-action bm-action--primary"
							data-engine-switch-ok=""
							disabled={busy}
							onClick={confirmEngineSwitch}
						>
							{t("agents.botEngineConfirmOk")}
						</button>
					</div>
				</div>
			);
		}
		return (
			<div className="bm-page" data-bot-manage-page={kind}>
				<label className="bm-field">
					<span className="bm-field-label">{fieldLabel}</span>
					<input
						className="bm-input"
						value={choiceQuery}
						placeholder={t(kind === "model" ? "agents.botsModelSearch" : "agents.botsPresetSearch")}
						onChange={event => setChoiceQuery(event.target.value)}
					/>
				</label>
				<div className="bm-permission-list" role="radiogroup" aria-label={fieldLabel}>
					{option("", inheritLabel)}
					{rows === null ? (
						<p className="bm-empty">{t("agents.botsMemoryLoading")}</p>
					) : filtered.length === 0 ? (
						<p className="bm-empty">{t(kind === "model" ? "agents.botsModelEmpty" : "agents.botsPresetEmpty")}</p>
					) : (
						filtered.map(row => option(row.value, row.label, row.detail))
					)}
				</div>
				{choiceFailed ? <p className="bm-empty">{t("agents.botsLoadFailed")}</p> : null}
			</div>
		);
	}

	if (page.id === "settings") {
		const codeModeValue =
			bot.codeMode === undefined
				? "default"
				: bot.codeMode === true
					? "hybrid"
					: bot.codeMode === false
						? "off"
						: bot.codeMode;
		const effectiveTint = tint ?? tintFromText(bot.name);
		return (
			<div className="bm-page" data-bot-manage-page="settings">
				{!showProfileFields ? (
					<section className="bm-section">
						<div className="bm-section-label">{t("agents.botsWorkspace")}</div>
						<div className="bm-card bm-card--padded">
							<WorkspacePicker
								primary={bot.workspace ?? ""}
								extra={bot.extraWorkspaces ?? []}
								readOnly={readOnly}
								disabled={busy}
								onChange={next =>
									void writeIdentity({
										workspace: next.workspace,
										extraWorkspaces: next.extraWorkspaces,
									})
								}
							/>
						</div>
					</section>
				) : (
					<section className="bm-section">
						<div className="bm-section-label">{t("agents.botSettingsProfile")}</div>
						<div className="bm-card bm-card--padded">
							<label className="bm-field">
								<span className="bm-field-label">{t("agents.botsFieldName")}</span>
								<input
									className="gui-input"
									data-bot-settings-name=""
									value={nameDraft}
									disabled={readOnly}
									maxLength={40}
									onChange={event => setNameDraft(event.target.value)}
									onBlur={() => {
										const next = nameDraft.trim();
										if (next && next !== bot.name) void writeIdentity({ name: next });
									}}
								/>
							</label>
							<label className="bm-field">
								<span className="bm-field-label">{t("agents.botsFieldTitle")}</span>
								<input
									className="gui-input"
									data-bot-settings-title=""
									value={titleDraft}
									disabled={readOnly}
									maxLength={40}
									placeholder={t("agents.botsTitlePlaceholder")}
									onChange={event => setTitleDraft(event.target.value)}
									onBlur={() => {
										const next = titleDraft.trim();
										if (next !== (bot.title ?? "")) void writeIdentity({ title: next || undefined });
									}}
								/>
							</label>
							<div className="bm-field">
								<span className="bm-field-label">{t("agents.botsWorkspace")}</span>
								<WorkspacePicker
									primary={bot.workspace ?? ""}
									extra={bot.extraWorkspaces ?? []}
									readOnly={readOnly}
									disabled={busy}
									onChange={next =>
										void writeIdentity({
											workspace: next.workspace,
											extraWorkspaces: next.extraWorkspaces,
										})
									}
								/>
							</div>
						</div>
					</section>
				)}
				<section className="bm-section" data-bot-code-mode-section="">
					<div className="bm-section-label">{t("agents.botCodeModeSection")}</div>
					<div className="bm-card bm-card--padded">
						<p className="bm-hint">{t("agents.botCodeModeDesc")}</p>
						<div data-bot-code-mode="">
							<GuiSelect
								value={codeModeValue}
								options={[
									{ value: "default", label: t("agents.botCodeModeDefault") },
									{ value: "off", label: t("agents.botCodeModeOff") },
									{ value: "hybrid", label: t("agents.botCodeModeHybrid") },
									{ value: "script", label: t("agents.botCodeModeScript") },
									{ value: "code-only", label: t("agents.botCodeModeCodeOnly") },
								]}
								onChange={next =>
									void writeIdentity({
										codeMode: next === "default" ? undefined : next,
									})
								}
								disabled={readOnly}
								ariaLabel={t("agents.botCodeModeSection")}
								className="bm-settings-select"
							/>
						</div>
					</div>
				</section>
				<section className="bm-section">
					<div className="bm-section-label">{t("agents.botsPersona")}</div>
					<div className="bm-card bm-card--padded">
						<div className="bm-field">
							<Segmented
								value={personaPart}
								options={[
									{ value: "soul", label: t("agents.botsPersonaSoul") },
									{ value: "identity", label: t("agents.botsPersonaIdentity") },
									{ value: "user", label: t("agents.botsPersonaUser") },
								]}
								onChange={part => setPersonaPart(part)}
								ariaLabel={t("agents.botsPersona")}
								className="gui-seg--wide bm-persona-tabs"
							/>
							<textarea
								className="gui-input gui-textarea"
								data-bot-persona-part={personaPart}
								disabled={readOnly || persona === null}
								value={persona?.[personaPart] ?? ""}
								placeholder={
									personaPart === "soul"
										? t("agents.botsPersonaSoulHint")
										: personaPart === "identity"
											? t("agents.botsPersonaIdentityHint")
											: t("agents.botsPersonaUserHint")
								}
								onChange={event =>
									setPersona(previous => ({
										identity: "",
										soul: "",
										user: "",
										...previous,
										[personaPart]: event.target.value,
									}))
								}
								onBlur={event => void writePersona(personaPart, event.target.value)}
							/>
						</div>
					</div>
				</section>
				<section className="bm-section">
					<div className="bm-section-label">{t("agents.botsPlacement")}</div>
					<div className="bm-card bm-card--padded">
						<div className="bm-field">
							<div className="bm-switch">
								<Switch
									checked={bot.pinned === true}
									disabled={readOnly}
									onChange={next => void writeFlags("pinned", next)}
									ariaLabel={t("agents.botsPinned")}
									dataAttrs={{ "data-bot-placement": "pinned" }}
								/>
								<span>{t("agents.botsPinned")}</span>
							</div>
							<div className="bm-switch">
								<Switch
									checked={bot.hidden === true}
									disabled={readOnly}
									onChange={next => void writeFlags("hidden", next)}
									ariaLabel={t("agents.botsHide")}
									dataAttrs={{ "data-bot-placement": "hidden" }}
								/>
								<span>{t("agents.botsHide")}</span>
							</div>
							<p className="bm-hint">{t("agents.botsHideHint")}</p>
						</div>
					</div>
				</section>
				{readOnly || !showProfileFields ? null : (
					<section className="bm-section">
						<div className="bm-section-label">{t("agents.botManageLook")}</div>
						<div className="bm-card bm-card--padded">
							<div className="bm-field" data-bot-manage-look="">
								<span className="bm-field-label">{t("agents.botsColor")}</span>
								<div className="bm-swatches">
									{LOOK_COLORS.map(color => (
										<button
											key={color}
											type="button"
											className={`bm-swatch${tint === color ? " bm-swatch--on" : ""}`}
											style={{ background: color }}
											aria-label={color}
											data-bot-manage-tint={color}
											onClick={() => void writeIdentity({ color })}
										/>
									))}
								</div>
							</div>
							<div className="bm-field" data-bot-manage-avatar-presets="">
								<span className="bm-field-label">{t("tools.botAvatarPreset")}</span>
								<div className="bm-avatar-presets">
									{AVATAR_PRESETS.map(preset => {
										const active = currentFace.preset === preset.id;
										return (
											<button
												key={preset.id}
												type="button"
												className="bm-avatar-preset-btn"
												data-selected={active ? "true" : "false"}
												data-bot-avatar-preset={preset.id}
												aria-pressed={active}
												disabled={busy || photoBusy}
												onClick={() => void writeIdentity({ avatar: preset.id })}
											>
												<AgentAvatar preset={preset.id} seed={bot.id} size={24} tint={effectiveTint} />
												<span>{preset.id}</span>
											</button>
										);
									})}
								</div>
							</div>
							<div className="bm-field" data-bot-manage-photo="">
								<span className="bm-field-label">{t("agents.botsPhoto")}</span>
								<div className="bm-hub-ws-actions">
									{botPhoto ? <img src={botPhoto} alt="" className="bm-island-avatar-img" /> : null}
									<input
										ref={photoInputRef}
										type="file"
										accept="image/png,image/jpeg,image/webp,image/gif"
										hidden
										onChange={event => {
											const file = event.target.files?.[0];
											event.target.value = "";
											void uploadPhoto(file);
										}}
									/>
									<button
										type="button"
										className="bm-hub-action-btn"
										disabled={busy || photoBusy}
										data-bot-photo-upload=""
										onClick={() => photoInputRef.current?.click()}
									>
										<Upload size={14} aria-hidden />
										<span>{t("agents.botsPhotoUpload")}</span>
									</button>
									{isPhotoAvatar(bot.avatar) ? (
										<button
											type="button"
											className="bm-hub-action-btn"
											disabled={busy || photoBusy}
											data-bot-photo-remove=""
											onClick={() => void removePhoto()}
										>
											{t("agents.botsPhotoRemove")}
										</button>
									) : null}
								</div>
							</div>
						</div>
					</section>
				)}
			</div>
		);
	}

	return (
		<div className="bm-page" data-bot-manage-page="home" data-bot-manage={bot.id}>
			{hideHero ? null : (hero ?? defaultHero)}
			{/* DS hierarchy: one section label, one full-width control under it.
			 * No icons, no repeated labels, no explanatory prose — the section
			 * name plus the control's own value carry the meaning. */}
			<section className="bm-section">
				<div className="bm-section-label">{t("agents.botsFieldModel")}</div>
				<div className="bm-card">{modelField ?? catalogRow("model", model)}</div>
			</section>
			<section className="bm-section">
				<div className="bm-section-label">{t("agents.botsFieldPreset")}</div>
				<div className="bm-card">{presetField ?? catalogRow("preset", preset)}</div>
			</section>
			{/* Permission lives on the first page (DS parity): what the bot may
			 * do without asking is an identity fact, not a destination. */}
			{permissionSection}
			<section className="bm-section">
				<div className="bm-section-label">{t("agents.botsWorkspace")}</div>
				<div className="bm-card">
					{workspaceField ??
						(readOnly ? (
							<div className="bm-row bm-row--static" title={folder}>
								<span className="bm-row-value bm-select-value">
									{bot.workspace?.trim() ? shortenPath(bot.workspace) : folder}
									{(bot.extraWorkspaces?.length ?? 0) > 0 ? `  +${bot.extraWorkspaces?.length}` : ""}
								</span>
							</div>
						) : (
							// No host field (peer sheet): the row itself is the door
							// to settings, where the folder is edited. Without it the
							// sheet had no path to persona/placement/title at all.
							<button
								type="button"
								className="bm-row"
								data-bot-manage-workspace=""
								title={folder}
								onClick={() => (onOpenSettings ? onOpenSettings() : onNavigate({ id: "settings" }))}
							>
								<span className="bm-row-value bm-select-value">
									{bot.workspace?.trim() ? shortenPath(bot.workspace) : folder}
									{(bot.extraWorkspaces?.length ?? 0) > 0 ? `  +${bot.extraWorkspaces?.length}` : ""}
								</span>
								<ChevronRight size={16} aria-hidden className="bm-row-go" />
							</button>
						))}
				</div>
			</section>
			<section className="bm-section">
				<div className="bm-section-label">{t("agents.botAbout")}</div>
				{/* The field IS the editor (reference form): always rendered as a
				    textarea; focus edits, blur or Ctrl+Enter commits over a fresh
				    read, Escape restores. No pencil, no button group. */}
				<textarea
					className="gui-input gui-textarea"
					data-bot-manage-about=""
					value={descriptionDraft}
					disabled={readOnly || busy}
					placeholder={t("agents.botAboutPlaceholder")}
					aria-label={t("agents.botAbout")}
					onChange={event => setDescriptionDraft(event.target.value)}
					onFocus={() => {
						aboutCancelledRef.current = false;
						setAboutError(null);
					}}
					onBlur={() => void saveAboutEdit()}
					onKeyDown={event => {
						if (event.key === "Escape") {
							event.stopPropagation();
							aboutCancelledRef.current = true;
							setDescriptionDraft(bot.description ?? "");
							setAboutError(null);
							event.currentTarget.blur();
						} else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
							event.preventDefault();
							event.stopPropagation();
							void saveAboutEdit();
						}
					}}
				/>
				{aboutError ? (
					<span role="alert" className="bm-inline-error">
						{aboutError}
					</span>
				) : null}
			</section>
			{/* Memory + knowledge: one unlabeled card. The memory row opens the
			 * summary dialog where the host has one (DS: the row is a count and
			 * a 管理 affordance, the summary is a dialog, not a page). */}
			<section className="bm-section" data-bot-manage-content="">
				<div className="bm-card">
					<button
						type="button"
						className="bm-row"
						data-bot-manage-memory=""
						onClick={event =>
							onOpenMemorySummary ? onOpenMemorySummary(event.currentTarget) : onNavigate({ id: "memory" })
						}
					>
						<Brain size={16} className="bm-row-icon" aria-hidden />
						<span className="bm-row-label">{t("agents.botsMemory")}</span>
						<span className="bm-row-value">{memoryValue()}</span>
						<ChevronRight size={16} aria-hidden className="bm-row-go" />
					</button>
					<button
						type="button"
						className="bm-row"
						data-bot-manage-knowledge=""
						onClick={() => onNavigate({ id: "knowledge" })}
					>
						<BookOpen size={16} className="bm-row-icon" aria-hidden />
						<span className="bm-row-label">{t("agents.botManageKnowledge")}</span>
						<span className="bm-row-value">{knowledgeValue()}</span>
						<ChevronRight size={16} aria-hidden className="bm-row-go" />
					</button>
				</div>
			</section>
			<section className="bm-section" data-bot-manage-routines-section="">
				<div className="bm-section-label">{t("agents.botRoutinesSection")}</div>
				<div className="bm-card">
					<button
						type="button"
						className="bm-row"
						data-bot-manage-routines=""
						onClick={() => onNavigate({ id: "routines" })}
					>
						<CalendarClock size={16} className="bm-row-icon" aria-hidden />
						<span className="bm-row-label">{t("agents.botRoutines")}</span>
						<span className="bm-row-value">{routinesValue()}</span>
						<ChevronRight size={16} aria-hidden className="bm-row-go" />
					</button>
				</div>
			</section>
			{computerSection}
			{integrationsSection}
			{dmSection}
			{/* No floating settings button: the persona and workspace rows above
			 * already push the settings page — a second door to the same page
			 * is the redundant chrome the references don't carry. */}
		</div>
	);
}
