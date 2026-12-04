/**
 * The bot manage surface as a paged details home, matching the DS-Bot /
 * OpenMausBot IA: the home is a glanceable list of rows; Memory, Knowledge,
 * Routines and Settings are pushed pages. It does not invent a thread-artifact
 * library or a runtime inspector.
 *
 * Desktop and the guest sheet both render this. Look (face/aora) stays a
 * desktop slot — a phone has no orb kit, so it uses a colour disc.
 */

import { BookOpen, Brain, CalendarClock, ChevronRight, Folder, Sparkles, User } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { t } from "../../i18n/index.js";
import { shortenPath } from "../../lib/format";

export type BotManageRpc = {
	call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
};

export type BotManageIdentity = {
	id: string;
	name: string;
	color?: string;
	avatar?: string;
	model?: string;
	preset?: string;
	workspace?: string;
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
	| { id: "memory-file"; name: string }
	| { id: "note"; noteId: string };

type MemoryFile = { name: string; size: number };
type MemoryView = { supported?: boolean; files?: MemoryFile[] };
type KnowledgeNote = { id: string; body?: string };
type Persona = { identity: string; soul: string; user: string };
type PersonaPart = keyof Persona;
type RoutineView = { id: string; name: string; enabled: boolean };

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

function ownerOf(task: Record<string, unknown>): string {
	const target = task.target as { kind?: unknown; sessionId?: unknown } | undefined;
	if (target?.kind === "session" && typeof target.sessionId === "string") {
		return target.sessionId.startsWith("bot:") ? target.sessionId.slice("bot:".length) : "";
	}
	return typeof task.botId === "string" ? task.botId : "";
}

function routinesFor(tasks: readonly Record<string, unknown>[], botId: string): RoutineView[] {
	const routines: RoutineView[] = [];
	for (const task of tasks) {
		if (ownerOf(task) !== botId) continue;
		routines.push({
			id: typeof task.id === "string" ? task.id : "",
			name: typeof task.name === "string" && task.name ? task.name : typeof task.id === "string" ? task.id : "",
			enabled: task.enabled !== false,
		});
	}
	return routines;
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
	hero,
	modelField,
	presetField,
	workspaceField,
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
	hero?: ReactNode;
	modelField?: ReactNode;
	presetField?: ReactNode;
	/** Replaces the static workspace row when the host edits the folder in-pane. */
	workspaceField?: ReactNode;
}): ReactNode {
	const [memory, setMemory] = useState<MemoryView | null>(null);
	const [notes, setNotes] = useState<KnowledgeNote[] | null>(null);
	const [persona, setPersona] = useState<Persona | null>(null);
	const [routines, setRoutines] = useState<RoutineView[] | null>(null);
	const [fileText, setFileText] = useState<string | null>(null);
	const [fileError, setFileError] = useState(false);
	const [personaPart, setPersonaPart] = useState<PersonaPart>("soul");
	const [nameDraft, setNameDraft] = useState(bot.name);
	const [folderDraft, setFolderDraft] = useState(bot.workspace ?? "");
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		setNameDraft(bot.name);
		setFolderDraft(bot.workspace ?? "");
	}, [bot.id, bot.name, bot.workspace]);

	useEffect(() => {
		let alive = true;
		void rpc
			.call<MemoryView>("memory.workspace", { botId: bot.id })
			.then(view => {
				if (alive) setMemory(view ?? { supported: false, files: [] });
			})
			.catch(() => {
				if (alive) setMemory({ supported: false, files: [] });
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
		void rpc
			.call<{ notes?: KnowledgeNote[] }>("notes.list", { cwd })
			.then(res => {
				if (alive) setNotes(res.notes ?? []);
			})
			.catch(() => {
				if (alive) setNotes([]);
			});
		return () => {
			alive = false;
		};
	}, [rpc, bot.workspace]);

	useEffect(() => {
		let alive = true;
		void rpc
			.call<Persona>("bot.persona", { id: bot.id })
			.then(next => {
				if (alive) setPersona(next);
			})
			.catch(() => {
				if (alive) setPersona({ identity: "", soul: "", user: "" });
			});
		return () => {
			alive = false;
		};
	}, [rpc, bot.id]);

	useEffect(() => {
		let alive = true;
		void rpc
			.call<{ tasks?: Record<string, unknown>[] }>("cron.list")
			.then(res => {
				if (alive) setRoutines(routinesFor(res.tasks ?? [], bot.id));
			})
			.catch(() => {
				if (alive) setRoutines([]);
			});
		return () => {
			alive = false;
		};
	}, [rpc, bot.id]);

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
	const model = bot.model?.trim() ? bot.model : t("agents.botsModelInherit");
	const preset = bot.preset?.trim() ? bot.preset : t("agents.botsPresetInherit");
	const folder = bot.workspace?.trim() ? bot.workspace : t("agents.botManageOwnFolder");
	const tint = bot.color?.trim() || undefined;
	const personaTeaser = useMemo(() => {
		const text = (persona?.soul || persona?.identity || "").trim();
		if (!text) return "";
		return text.split(/\r?\n/).find(part => part.trim()) ?? text;
	}, [persona]);

	const memoryValue = (): string => {
		if (memory === null) return t("agents.botsMemoryLoading");
		if (memory.supported === false) return t("agents.botManageMemoryUnavailable");
		if (memoryFiles.length === 1) return t("agents.botManageMemoryCountOne");
		return t("agents.botManageMemoryCount", { count: memoryFiles.length });
	};

	const knowledgeValue = (): string => {
		if (!knowledgeReady) return t("agents.botManageKnowledgeNeedsFolderShort");
		if (notes === null) return t("agents.botsMemoryLoading");
		if (notes.length === 1) return t("agents.botManageKnowledgeCountOne");
		return t("agents.botManageKnowledgeCount", { count: notes.length });
	};

	const routinesValue = (): string => {
		if (routines === null) return t("agents.botsMemoryLoading");
		return String(routines.length);
	};

	const currentIdentity = useCallback(async (): Promise<BotManageIdentity> => {
		try {
			const list = await rpc.call<BotManageIdentity[]>("bot.list");
			return (Array.isArray(list) ? list.find(row => row.id === bot.id) : undefined) ?? bot;
		} catch {
			return bot;
		}
	}, [rpc, bot]);

	const writeIdentity = useCallback(
		async (patch: Partial<BotManageIdentity>): Promise<void> => {
			if (readOnly || busy) return;
			setBusy(true);
			try {
				const current = await currentIdentity();
				const next = { ...current, ...patch };
				await rpc.call("bot.upsert", next);
				onSaved?.(next);
			} finally {
				setBusy(false);
			}
		},
		[busy, currentIdentity, onSaved, readOnly, rpc],
	);

	const writeFlags = useCallback(
		async (flag: "pinned" | "hidden", next: boolean): Promise<void> => {
			if (readOnly || busy) return;
			setBusy(true);
			try {
				await rpc.call("bot.flags", { id: bot.id, [flag]: next });
				onSaved?.({ ...bot, [flag]: next });
			} finally {
				setBusy(false);
			}
		},
		[bot, busy, onSaved, readOnly, rpc],
	);

	const writePersona = useCallback(
		async (part: PersonaPart, text: string): Promise<void> => {
			if (readOnly) return;
			await rpc.call("bot.personaWrite", { id: bot.id, part, text });
			setPersona(previous => ({ identity: "", soul: "", user: "", ...previous, [part]: text }));
		},
		[bot.id, readOnly, rpc],
	);

	const badges = [
		bot.main === true ? t("agents.botsMain") : null,
		bot.pinned === true ? t("agents.botsPinned") : null,
		bot.hidden === true ? t("agents.botsHide") : null,
	].filter((item): item is string => item !== null);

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
				{memory === null ? (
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
				{routines === null ? (
					<p className="bm-empty">{t("agents.botsMemoryLoading")}</p>
				) : routines.length === 0 ? (
					<p className="bm-empty">{t("agents.botRoutinesEmpty")}</p>
				) : (
					<ul className="bm-list">
						{routines.map(routine => (
							<li key={routine.id} className="bm-row bm-row--static">
								<span className="bm-row-label">{routine.name}</span>
								{routine.enabled ? null : (
									<span className="bm-row-value">{t("agents.groupRoutinesPaused")}</span>
								)}
							</li>
						))}
					</ul>
				)}
			</div>
		);
	}

	if (page.id === "settings") {
		return (
			<div className="bm-page" data-bot-manage-page="settings">
				<label className="bm-field">
					<span className="bm-field-label">{t("agents.botsFieldName")}</span>
					<input
						className="bm-input"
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
					<span className="bm-field-label">{t("agents.botsWorkspace")}</span>
					<input
						className="bm-input"
						value={folderDraft}
						disabled={readOnly}
						placeholder={t("agents.botsWorkspacePlaceholder")}
						onChange={event => setFolderDraft(event.target.value)}
						onBlur={() => {
							const next = folderDraft.trim();
							if (next !== (bot.workspace ?? "")) void writeIdentity({ workspace: next || undefined });
						}}
					/>
					<span className="bm-hint">{t("agents.botsWorkspaceHint")}</span>
				</label>
				<div className="bm-field">
					<span className="bm-field-label">{t("agents.botsPersona")}</span>
					<div className="bm-tabs" role="tablist">
						{(["soul", "identity", "user"] as const).map(part => (
							<button
								key={part}
								type="button"
								role="tab"
								aria-selected={personaPart === part}
								className={`bm-tab${personaPart === part ? " bm-tab--on" : ""}`}
								onClick={() => setPersonaPart(part)}
							>
								{part === "soul"
									? t("agents.botsPersonaSoul")
									: part === "identity"
										? t("agents.botsPersonaIdentity")
										: t("agents.botsPersonaUser")}
							</button>
						))}
					</div>
					<textarea
						className="bm-textarea"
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
				<div className="bm-field">
					<span className="bm-field-label">{t("agents.botsPlacement")}</span>
					<label className="bm-switch">
						<input
							type="checkbox"
							checked={bot.pinned === true}
							disabled={readOnly}
							onChange={event => void writeFlags("pinned", event.target.checked)}
						/>
						<span>{t("agents.botsPinned")}</span>
					</label>
					<label className="bm-switch">
						<input
							type="checkbox"
							checked={bot.hidden === true}
							disabled={readOnly}
							onChange={event => void writeFlags("hidden", event.target.checked)}
						/>
						<span>{t("agents.botsHide")}</span>
					</label>
					<p className="bm-hint">{t("agents.botsHideHint")}</p>
				</div>
				{readOnly ? null : (
					<div className="bm-field" data-bot-manage-look="">
						<span className="bm-field-label">{t("agents.botManageLook")}</span>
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
				)}
			</div>
		);
	}

	return (
		<div className="bm-page" data-bot-manage-page="home" data-bot-manage={bot.id}>
			{hero ?? defaultHero}
			<section className="bm-section">
				{modelField ?? (
					<div className="bm-row bm-row--static">
						<Sparkles size={16} className="bm-row-icon" aria-hidden />
						<span className="bm-row-label">{t("agents.botsFieldModel")}</span>
						<span className="bm-row-value" title={model}>
							{model}
						</span>
					</div>
				)}
				{presetField ?? (
					<div className="bm-row bm-row--static">
						<Sparkles size={16} className="bm-row-icon" aria-hidden />
						<span className="bm-row-label">{t("agents.botsFieldPreset")}</span>
						<span className="bm-row-value" title={preset}>
							{preset}
						</span>
					</div>
				)}
				{workspaceField ?? (
					<div className="bm-row bm-row--static" title={folder}>
						<Folder size={16} className="bm-row-icon" aria-hidden />
						<span className="bm-row-label">{t("agents.botsWorkspace")}</span>
						<span className="bm-row-value">{bot.workspace?.trim() ? shortenPath(bot.workspace) : folder}</span>
					</div>
				)}
			</section>
			<button
				type="button"
				className="bm-row"
				data-bot-manage-persona=""
				onClick={() => (onOpenSettings ? onOpenSettings() : onNavigate({ id: "settings" }))}
			>
				<User size={16} className="bm-row-icon" aria-hidden />
				<span className="bm-row-label">{t("agents.botsPersona")}</span>
				<span className="bm-row-value" title={personaTeaser || undefined}>
					{personaTeaser || t("agents.botManagePersonaEmpty")}
				</span>
				<ChevronRight size={16} aria-hidden className="bm-row-go" />
			</button>
			<section className="bm-section" data-bot-manage-library="">
				<div className="bm-section-label">{t("agents.botManageLibrary")}</div>
				<button
					type="button"
					className="bm-row"
					data-bot-manage-memory=""
					onClick={() => onNavigate({ id: "memory" })}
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
			</section>
			<div className="bm-actions">
				<button
					type="button"
					className="bm-action"
					data-bot-manage-edit=""
					onClick={() => (onOpenSettings ? onOpenSettings() : onNavigate({ id: "settings" }))}
				>
					{t("agents.botsSettings")}
				</button>
			</div>
		</div>
	);
}
