import {
	closestCenter,
	DndContext,
	type DragEndEvent,
	KeyboardSensor,
	PointerSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	arrayMove,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { RpcClient } from "@musepi/client-core";
import { SearchField, t } from "@musepi/client-core";
import { Icon, type IconName } from "@musepi/client-ui-primitives";
import { Check as CheckIconData, Download as DownloadIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { copyToClipboard } from "../lib/electron";
import { useConfirm, usePrompt } from "../lib/prompt-dialog";
import { useScrollShadow } from "../lib/use-scroll-shadow";
import { ContextMenu } from "./ContextMenu";

/**
 * Project knowledge panel (right-panel 项目知识): notes / todos / plans in
 * one column under a section-tab row, with a toggle search (openchamber's
 * current ProjectNotesTodoPanel shape: tabs + counts in the toolbar, search
 * an overlay/toggle rather than a permanent squeezed input).
 *
 * All three kinds live in the daemon knowledge store
 * (`<agentDir>/{notes,plans,todos}/<cwdHash>/…`, `knowledge/store.ts`) —
 * the SAME store the model's `knowledge` tool reads and writes, so panel
 * and agent never drift apart. Notes are multi-entry cards
 * (notes.list/create/update/delete) with a local debounced draft; todos
 * persist wholesale (`todos.replace`, order-sensitive); plans are daemon
 * markdown files edited in place via plans.save. The panel reloads when
 * the store changes under it: GUI-local writes dispatch
 * `musepi-notes-changed`, completed `knowledge` tool calls dispatch it
 * from the session store, and window focus reloads as a backstop.
 */

interface TodoItem {
	id: string;
	text: string;
	done: boolean;
	createdAt: number;
}

interface PlanFile {
	id: string;
	title: string;
	createdAt: string;
	/** `## Steps` checklist progress from the daemon store; absent when the
	 *  plan has no Steps section (never a made-up 0/0). */
	steps?: { done: number; total: number };
}

interface NoteFile {
	id: string;
	body: string;
	createdAt: string;
	updatedAt: string;
}

const TODO_STORAGE_PREFIX = "musepi-gui-todos:";
const TODO_TEXT_MAX = 120;
const NOTE_BODY_MAX = 3000;
const NOTE_SAVE_DEBOUNCE_MS = 400;
const SECTION_KEY = "musepi-gui-notes-section";
const COMPOSER_H_KEY = "musepi-gui-notes-h";

type Section = "notes" | "todos" | "plans" | "memory";
const SECTIONS: Section[] = ["notes", "todos", "plans", "memory"];
const SECTION_ICONS: Record<Section, IconName> = {
	notes: "sticky-note",
	todos: "checkbox-circle",
	plans: "file-text",
	memory: "brain",
};
const SECTION_LABEL: Record<Section, string> = {
	notes: t("general.knowledgeNotes"),
	todos: t("general.todos"),
	plans: t("general.knowledgePlans"),
	memory: t("general.memory"),
};

/** One tidy/contradiction journal batch (`memory.journal` RPC). */
interface MemoryBatchView {
	batch: string;
	at: number;
	removed: number;
	added: number;
}

/** Agent-memory entries (`memory.entries` RPC; same shape the memory dialog
 *  renders). `added`/`source` are display metadata only. */
interface MemoryEntryView {
	id: string;
	text: string;
	scope: "project" | "global" | "thread" | "bot" | "group";
	source?: string;
	added?: string;
}

/* Pins (openchamber `useSessionKnowledgePins` parity): per-session sticky
 * ordering for notes/plans, persisted locally — pins order the list, they
 * are not knowledge content, so the daemon store stays out of it. */
interface KnowledgePins {
	notes: string[];
	plans: string[];
}

const pinsStorageKey = (sessionId: string | null | undefined, cwd: string): string =>
	`musepi-gui-knowledge-pins:${sessionId ?? cwd}`;

function loadKnowledgePins(key: string): KnowledgePins {
	try {
		const raw = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<KnowledgePins> | null;
		return {
			notes: Array.isArray(raw?.notes) ? raw.notes.filter((id): id is string => typeof id === "string") : [],
			plans: Array.isArray(raw?.plans) ? raw.plans.filter((id): id is string => typeof id === "string") : [],
		};
	} catch {
		return { notes: [], plans: [] };
	}
}

function saveKnowledgePins(key: string, pins: KnowledgePins): void {
	try {
		localStorage.setItem(key, JSON.stringify(pins));
	} catch {
		// storage unavailable — pins are cosmetic ordering
	}
}

/** Pinned ids first, original (newest-first) order preserved within groups. */
function pinnedFirst<T extends { id: string }>(items: readonly T[], pinned: ReadonlySet<string>): T[] {
	if (pinned.size === 0) return [...items];
	return [...items].sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)));
}

function readNum(key: string, fallback: number, min: number, max: number): number {
	try {
		const v = Number.parseInt(localStorage.getItem(key) ?? "", 10);
		return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
	} catch {
		return fallback;
	}
}

/* ── Note card (openchamber v1.19 KnowledgeCard parity) ──────────────── */

/**
 * One note as a card: collapsed = 3-line preview, opens on a click anywhere;
 * expanded = an in-place editor that closes only through its collapse action
 * (a stray click in the text must not throw the editor away). The draft is
 * local + debounced; a blanked body restores the last saved text instead of
 * persisting (the daemon rejects it); deleting is the explicit action.
 */
function NoteCard({
	note,
	expanded,
	pinned,
	onToggle,
	onSave,
	onDelete,
	onTogglePin,
}: {
	note: NoteFile;
	expanded: boolean;
	pinned?: boolean;
	onToggle(): void;
	onSave(body: string): void;
	onDelete(): void;
	onTogglePin?(): void;
}): ReactNode {
	const [draft, setDraft] = useState(note.body);
	const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
	const lastSavedRef = useRef(note.body);
	const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	// Adopt an external change only while this row is untouched since its
	// last save ("add to notes" must reach an open panel, never eat typing).
	useEffect(() => {
		if (note.body === lastSavedRef.current) return;
		if (draft !== lastSavedRef.current) return;
		lastSavedRef.current = note.body;
		setDraft(note.body);
	}, [draft, note.body]);

	useEffect(() => {
		if (draft === lastSavedRef.current) return;
		debounceRef.current = setTimeout(() => {
			debounceRef.current = null;
			if (!draft.trim()) return;
			lastSavedRef.current = draft;
			onSave(draft);
		}, NOTE_SAVE_DEBOUNCE_MS);
		return () => {
			if (debounceRef.current) clearTimeout(debounceRef.current);
		};
	}, [draft, onSave]);

	const handleBlur = (): void => {
		if (debounceRef.current) {
			clearTimeout(debounceRef.current);
			debounceRef.current = null;
		}
		if (draft === lastSavedRef.current) return;
		if (!draft.trim()) {
			setDraft(lastSavedRef.current);
			return;
		}
		lastSavedRef.current = draft;
		onSave(draft);
	};

	return (
		<li
			className={`gui-knowledge-card${expanded ? "" : " gui-knowledge-card--collapsed"}`}
			onClick={expanded ? undefined : onToggle}
			onContextMenu={e => {
				// Text fields keep the native menu (cut/copy/paste while editing).
				if ((e.target as HTMLElement).closest("textarea, input, [contenteditable]")) return;
				e.preventDefault();
				setMenu({ x: e.clientX, y: e.clientY });
			}}
			onKeyDown={
				expanded
					? undefined
					: e => {
							if (e.key === "Enter" || e.key === " ") {
								e.preventDefault();
								onToggle();
							}
						}
			}
			role={expanded ? undefined : "button"}
			tabIndex={expanded ? undefined : 0}
			aria-label={expanded ? undefined : t("general.knowledgeExpandNote")}
		>
			<div className="flex min-w-0 items-start gap-1">
				<div className="min-w-0 flex-1">
					{expanded ? (
						<textarea
							autoFocus
							className="gui-notes-editor w-full resize-none rounded-md border border-[var(--border)] bg-[var(--color-surface-sunken)] p-1.5 text-[12.5px] leading-relaxed text-[var(--color-text)] outline-none"
							rows={Math.min(16, Math.max(4, draft.split("\n").length + 1))}
							value={draft}
							maxLength={NOTE_BODY_MAX}
							spellCheck={false}
							onChange={e => setDraft(e.target.value.slice(0, NOTE_BODY_MAX))}
							onBlur={handleBlur}
						/>
					) : (
						<p
							className="line-clamp-3 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[var(--color-text)]"
							title={draft}
						>
							{draft}
						</p>
					)}
				</div>
				{/* Stopped here rather than on each control: every action is a
				 * click on the card too, and without this each would toggle it. */}
				<div
					className="flex flex-shrink-0 flex-col items-center gap-0.5"
					onClick={e => e.stopPropagation()}
					onKeyDown={e => e.stopPropagation()}
				>
					{expanded && (
						<button
							type="button"
							className="gui-btn gui-btn--icon"
							onClick={onToggle}
							title={t("tools.collapse")}
							aria-label={t("tools.collapse")}
						>
							<Icon name="arrow-up-s" className="h-3 w-3" />
						</button>
					)}
					{onTogglePin && (
						<button
							type="button"
							className="gui-btn gui-btn--icon"
							onClick={onTogglePin}
							aria-pressed={pinned === true}
							title={pinned ? t("general.unpinItem") : t("general.pinItem")}
							aria-label={pinned ? t("general.unpinItem") : t("general.pinItem")}
						>
							<Icon name={pinned ? "pushpin-2-fill" : "pushpin"} className="h-3 w-3" />
						</button>
					)}
					<button
						type="button"
						className="gui-btn gui-btn--icon"
						onClick={onDelete}
						title={t("general.deleteNote")}
						aria-label={t("general.deleteNote")}
					>
						<Icon name="delete-bin" className="h-3 w-3" />
					</button>
				</div>
			</div>
			<ContextMenu
				open={menu !== null}
				x={menu?.x ?? 0}
				y={menu?.y ?? 0}
				items={[
					...(onTogglePin
						? [
								{
									label: pinned ? t("general.unpinItem") : t("general.pinItem"),
									icon: pinned ? "unpin" : "pushpin",
									onSelect: () => {
										setMenu(null);
										onTogglePin();
									},
								},
							]
						: []),
					{
						label: t("settings.copy"),
						icon: "clipboard",
						onSelect: () => {
							setMenu(null);
							void copyToClipboard(draft);
						},
					},
					{
						label: t("general.deleteNote"),
						icon: "delete-bin",
						danger: true,
						onSelect: () => {
							setMenu(null);
							onDelete();
						},
					},
				]}
				onClose={() => setMenu(null)}
			/>
		</li>
	);
}

/* ── Sections ────────────────────────────────────────────────────────── */

function NotesSection({
	rpc,
	cwd,
	notes,
	query,
	onChanged,
	openNoteRequest,
	pinnedNotes,
	onTogglePin,
	split,
}: {
	rpc: RpcClient;
	cwd: string;
	notes: NoteFile[];
	query: string;
	onChanged(): void;
	/** `knowledge` show: expand this note (nonce-keyed). */
	openNoteRequest?: { id: string; nonce: number } | null;
	pinnedNotes?: ReadonlySet<string>;
	onTogglePin?(id: string): void;
	/** Wide-panel split: list left, expanded editor right (openchamber ≥1040px). */
	split?: boolean;
}): ReactNode {
	const [composer, setComposer] = useState("");
	const [composerH, setComposerH] = useState(() => readNum(COMPOSER_H_KEY, 160, 80, 400));
	const composerRef = useRef<HTMLTextAreaElement | null>(null);
	useScrollShadow(composerRef);
	const resizeRef = useRef<{ startY: number; startH: number } | null>(null);
	const onResizeStart = (e: React.PointerEvent<HTMLDivElement>): void => {
		resizeRef.current = { startY: e.clientY, startH: composerH };
		const move = (ev: PointerEvent): void => {
			const s = resizeRef.current;
			if (!s) return;
			const next = Math.min(400, Math.max(80, s.startH + (ev.clientY - s.startY)));
			setComposerH(next);
			try {
				localStorage.setItem(COMPOSER_H_KEY, String(next));
			} catch {
				// storage unavailable
			}
		};
		const up = (): void => {
			resizeRef.current = null;
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
	};

	const [expandedId, setExpandedId] = useState<string | null>(null);
	// `knowledge` show: expand the requested note once it is in the list. The
	// expanded card's textarea autoFocuses, which also scrolls it into view.
	const openNoteNonce = openNoteRequest?.nonce ?? 0;
	useEffect(() => {
		if (!openNoteRequest) return;
		if (notes.some(n => n.id === openNoteRequest.id)) setExpandedId(openNoteRequest.id);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [openNoteNonce]);
	const needle = query.trim().toLowerCase();
	const filtered = needle ? notes.filter(n => n.body.toLowerCase().includes(needle)) : notes;

	const addNote = async (): Promise<void> => {
		const body = composer.trim();
		if (!body) return;
		await rpc.request("notes.create", { cwd, body }).catch(() => {});
		setComposer("");
		onChanged();
	};
	const saveBody = async (id: string, body: string): Promise<void> => {
		await rpc.request("notes.update", { cwd, id, body }).catch(() => {});
		onChanged();
	};
	const removeNote = async (id: string): Promise<void> => {
		await rpc.request("notes.delete", { cwd, id }).catch(() => {});
		if (expandedId === id) setExpandedId(null);
		onChanged();
	};

	const selectedNote = expandedId ? notes.find(n => n.id === expandedId) : undefined;
	const listColumn = (
		<>
			{/* Composer: fixed-height resizable field + counter + add (the add
			 * lives in the field's own footer, not beside it). */}
			<div className="flex flex-col">
				<textarea
					ref={composerRef}
					className="gui-notes-editor resize-none overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--color-surface-sunken)] p-2.5 text-[12.5px] leading-relaxed text-[var(--color-text)] outline-none placeholder:text-[var(--color-text-faint)]"
					style={{ height: composerH }}
					value={composer}
					maxLength={NOTE_BODY_MAX}
					placeholder={t("general.notesPlaceholder")}
					spellCheck={false}
					onChange={e => setComposer(e.target.value.slice(0, NOTE_BODY_MAX))}
				/>
				<div className="gui-notes-resize-y" onPointerDown={onResizeStart} aria-hidden />
				<div className="flex items-center justify-between px-0.5 pt-0.5">
					<span className="text-[11px] text-[var(--color-text-faint)]">
						{composer.length}/{NOTE_BODY_MAX}
					</span>
					<button
						type="button"
						className="gui-btn gui-btn-icon"
						onClick={() => void addNote()}
						disabled={!composer.trim()}
						title={t("general.addKnowledgeNote")}
						aria-label={t("general.addKnowledgeNote")}
					>
						<Icon name="add" className="h-3.5 w-3.5" />
					</button>
				</div>
			</div>
			{filtered.length === 0 ? (
				<p className="rounded-lg border border-[var(--border)] bg-[var(--color-surface-sunken)]/40 px-3 py-3 text-[12px] text-[var(--color-text-faint)]">
					{needle ? t("general.knowledgeNoResults") : t("general.noNotesYet")}
				</p>
			) : (
				<ul className="flex flex-col gap-1.5">
					{filtered.map(note => (
						<NoteCard
							key={note.id}
							note={note}
							expanded={split !== true && expandedId === note.id}
							pinned={pinnedNotes?.has(note.id) === true}
							onToggle={() => setExpandedId(cur => (cur === note.id ? null : note.id))}
							onSave={body => void saveBody(note.id, body)}
							onDelete={() => void removeNote(note.id)}
							onTogglePin={onTogglePin ? () => onTogglePin(note.id) : undefined}
						/>
					))}
				</ul>
			)}
		</>
	);

	if (!split) return <div className="flex flex-col gap-2">{listColumn}</div>;
	return (
		<div className="flex min-h-0 flex-1">
			<div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto px-2.5 pb-3">{listColumn}</div>
			<div className="min-w-0 flex-1 overflow-y-auto border-l px-2.5 pb-3 pt-2">
				{selectedNote ? (
					<ul className="flex flex-col gap-1.5">
						<NoteCard
							key={selectedNote.id}
							note={selectedNote}
							expanded
							pinned={pinnedNotes?.has(selectedNote.id) === true}
							onToggle={() => setExpandedId(null)}
							onSave={body => void saveBody(selectedNote.id, body)}
							onDelete={() => void removeNote(selectedNote.id)}
							onTogglePin={onTogglePin ? () => onTogglePin(selectedNote.id) : undefined}
						/>
					</ul>
				) : (
					<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">
						{t("general.knowledgeSelectNote")}
					</p>
				)}
			</div>
		</div>
	);
}

function SortableTodoRow({
	todo,
	sortable,
	onContextMenu,
	children,
}: {
	todo: TodoItem;
	sortable: boolean;
	onContextMenu?(event: React.MouseEvent): void;
	children: ReactNode;
}): ReactNode {
	const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
		id: todo.id,
		disabled: !sortable,
	});
	return (
		<li
			ref={setNodeRef}
			className={`gui-notes-todo-row${sortable ? " gui-notes-todo-row--sortable" : ""}${isDragging ? " gui-notes-todo-row--dragging" : ""}`}
			style={transform ? { transform: CSS.Transform.toString(transform), transition } : undefined}
			onContextMenu={onContextMenu}
		>
			{sortable && (
				<button
					type="button"
					ref={setActivatorNodeRef}
					className="gui-notes-todo-grip"
					{...attributes}
					{...listeners}
					title={t("general.dragReorderTodo")}
					aria-label={t("general.dragReorderTodo")}
				>
					<Icon name="draggable" className="h-3 w-3" />
				</button>
			)}
			{children}
		</li>
	);
}

function TodosSection({
	todos,
	query,
	onPersist,
	onSendToNewSession,
}: {
	todos: TodoItem[];
	query: string;
	onPersist(next: TodoItem[]): void;
	/** Absent when the host cannot create sessions from here. */
	onSendToNewSession?(text: string): void;
}): ReactNode {
	const [todoInput, setTodoInput] = useState("");
	const [todoMenu, setTodoMenu] = useState<{ todo: TodoItem; x: number; y: number } | null>(null);
	const needle = query.trim().toLowerCase();
	const filtered = needle ? todos.filter(t => t.text.toLowerCase().includes(needle)) : todos;
	const doneCount = todos.filter(t => t.done).length;

	const addTodo = (): void => {
		const value = todoInput.trim().slice(0, TODO_TEXT_MAX);
		if (!value) return;
		// openchamber: insert before the first completed item.
		const firstDone = todos.findIndex(t => t.done);
		const next = [...todos];
		next.splice(firstDone === -1 ? next.length : firstDone, 0, {
			id: crypto.randomUUID(),
			text: value,
			done: false,
			createdAt: Date.now(),
		});
		onPersist(next);
		setTodoInput("");
	};
	const toggleTodo = (id: string): void => {
		// openchamber: completing moves the item to the end (completed-last).
		const target = todos.find(t => t.id === id);
		if (!target) return;
		const rest = todos.filter(t => t.id !== id);
		const next = target.done ? [...rest, { ...target, done: false }] : [...rest, { ...target, done: true }];
		onPersist(next);
	};
	const removeTodo = (id: string): void => {
		onPersist(todos.filter(t => t.id !== id));
	};
	/** Send the todo into the current chat: it lands as a composer quote (the
	 *  selection-quote channel), so the user reviews and presses send — the
	 *  panel never dispatches a prompt on its own. */
	const sendTodo = (text: string): void => {
		window.dispatchEvent(new CustomEvent("musepi-gui-quote-append", { detail: { text } }));
	};
	const clearDone = (): void => {
		onPersist(todos.filter(t => !t.done));
	};
	// ── Drag reorder (openchamber TodosSection parity, @dnd-kit — same
	// library as every openchamber drag site). arrayMove + completed-last
	// re-sort runs on the FULL list, so reordering while a search filter is
	// active cannot drop hidden items.
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
	);
	const onDragEnd = (e: DragEndEvent): void => {
		const from = String(e.active.id);
		const over = e.over;
		if (!over || from === String(over.id)) return;
		const fromIndex = todos.findIndex(t => t.id === from);
		const toIndex = todos.findIndex(t => t.id === String(over.id));
		if (fromIndex === -1 || toIndex === -1) return;
		const next = arrayMove(todos, fromIndex, toIndex);
		next.sort((a, b) => Number(a.done) - Number(b.done));
		onPersist(next);
	};

	return (
		<div className="gui-notes-todos flex flex-col">
			<div className="flex items-center justify-between px-1 pt-1">
				<span className="flex min-w-0 items-baseline gap-2">
					<span className="gui-group-label px-2">{t("general.todoCountItems", { count: todos.length })}</span>
					<span className="text-[11px] text-[var(--color-text-faint)]">
						{todoInput.length}/{TODO_TEXT_MAX}
					</span>
				</span>
				<button
					type="button"
					className="gui-link text-[11.5px]"
					disabled={doneCount === 0}
					onClick={clearDone}
					title={doneCount === 0 ? t("general.clearDoneDisabled") : t("general.clearDone")}
				>
					{t("general.clearDone")}
				</button>
			</div>
			<div className="flex items-center gap-1 px-1 pt-1">
				<input
					className="gui-input min-w-0 flex-1 !px-2 !py-1 text-[12px]"
					value={todoInput}
					maxLength={TODO_TEXT_MAX}
					placeholder={t("general.addTodoPlaceholder")}
					onChange={e => setTodoInput(e.target.value)}
					onKeyDown={e => {
						if (e.key === "Enter") addTodo();
					}}
				/>
				<button type="button" className="gui-btn gui-btn-icon" onClick={addTodo} title={t("general.addTodo")}>
					<Icon name="add" className="h-3.5 w-3.5" />
				</button>
			</div>
			{filtered.length === 0 ? (
				<p className="rounded-lg border border-[var(--border)] bg-[var(--color-surface-sunken)]/40 px-3 py-3 text-[12px] text-[var(--color-text-faint)]">
					{needle ? t("general.knowledgeNoResults") : t("general.noTodosYet")}
				</p>
			) : (
				<div className="mt-1 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--color-surface-sunken)]/40">
					<DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
						<SortableContext items={filtered.map(t => t.id)} strategy={verticalListSortingStrategy}>
							<ul className="gui-notes-todo-list">
								{filtered.map(todo => (
									<SortableTodoRow
										key={todo.id}
										todo={todo}
										sortable={todos.length > 1}
										onContextMenu={e => {
											e.preventDefault();
											setTodoMenu({ todo, x: e.clientX, y: e.clientY });
										}}
									>
										<button
											type="button"
											className={`gui-notes-todo-check${todo.done ? " gui-notes-todo-check--done" : ""}`}
											onClick={() => toggleTodo(todo.id)}
											title={todo.done ? t("general.markUndone") : t("general.markDone")}
										>
											{todo.done && <Icon name="check" className="h-2.5 w-2.5" />}
										</button>
										<span className={`gui-notes-todo-text${todo.done ? " gui-notes-todo-text--done" : ""}`}>
											{todo.text}
										</span>
										<button
											type="button"
											className="gui-notes-todo-remove"
											onClick={() => sendTodo(todo.text)}
											title={t("general.sendTodoToChat")}
											aria-label={t("general.sendTodoToChat")}
										>
											<Icon name="send-plane" className="h-3 w-3" />
										</button>
										<button
											type="button"
											className="gui-notes-todo-remove"
											onClick={() => removeTodo(todo.id)}
											title={t("general.removeTodo")}
										>
											✕
										</button>
									</SortableTodoRow>
								))}
							</ul>
						</SortableContext>
					</DndContext>
				</div>
			)}
			<ContextMenu
				open={todoMenu !== null}
				x={todoMenu?.x ?? 0}
				y={todoMenu?.y ?? 0}
				items={
					todoMenu
						? [
								{
									label: todoMenu.todo.done ? t("general.markUndone") : t("general.markDone"),
									icon: "check",
									onSelect: () => {
										setTodoMenu(null);
										toggleTodo(todoMenu.todo.id);
									},
								},
								{
									label: t("settings.copy"),
									icon: "clipboard",
									onSelect: () => {
										setTodoMenu(null);
										void copyToClipboard(todoMenu.todo.text);
									},
								},
								{
									label: t("general.sendTodoToChat"),
									icon: "send-plane",
									onSelect: () => {
										setTodoMenu(null);
										sendTodo(todoMenu.todo.text);
									},
								},
								...(onSendToNewSession
									? [
											{
												label: t("general.sendTodoToNewSession"),
												icon: "send-plane",
												onSelect: () => {
													setTodoMenu(null);
													onSendToNewSession(todoMenu.todo.text);
												},
											},
										]
									: []),
								{
									label: t("general.removeTodo"),
									icon: "delete-bin",
									danger: true,
									onSelect: () => {
										setTodoMenu(null);
										removeTodo(todoMenu.todo.id);
									},
								},
							]
						: []
				}
				onClose={() => setTodoMenu(null)}
			/>
		</div>
	);
}

/** Plan list; clicking a plan opens its editor IN the panel (v1.19 parity). */
function PlansSection({
	plans,
	query,
	onOpen,
	onCreate,
	onDelete,
	pinnedPlans,
	onTogglePin,
}: {
	plans: PlanFile[];
	query: string;
	onOpen(id: string): void;
	onCreate(): void;
	onDelete(id: string): void;
	pinnedPlans?: ReadonlySet<string>;
	onTogglePin?(id: string): void;
}): ReactNode {
	const [planMenu, setPlanMenu] = useState<{ plan: PlanFile; x: number; y: number } | null>(null);
	const needle = query.trim().toLowerCase();
	const filtered = needle ? plans.filter(p => `${p.title} ${p.id}`.toLowerCase().includes(needle)) : plans;
	return (
		<div className="flex flex-col">
			<div className="flex items-center justify-between px-1 pt-1">
				<span className="gui-group-label px-2">{t("general.planCountFiles", { count: plans.length })}</span>
				<button type="button" className="gui-btn gui-btn-icon" onClick={onCreate} title={t("general.newPlan")}>
					<Icon name="add" className="h-3.5 w-3.5" />
				</button>
			</div>
			{filtered.length === 0 ? (
				<p className="rounded-lg border border-[var(--border)] bg-[var(--color-surface-sunken)]/40 px-3 py-3 text-[12px] text-[var(--color-text-faint)]">
					{needle ? t("general.knowledgeNoResults") : t("general.noPlansYet")}
				</p>
			) : (
				<div className="mt-1 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--color-surface-sunken)]/40">
					<ul className="gui-notes-plan-list">
						{filtered.map(plan => (
							<li
								key={plan.id}
								className="gui-notes-plan-row"
								onContextMenu={e => {
									e.preventDefault();
									setPlanMenu({ plan, x: e.clientX, y: e.clientY });
								}}
							>
								<button
									type="button"
									className="gui-notes-plan-open-btn"
									onClick={() => onOpen(plan.id)}
									title={plan.title}
								>
									<span className="gui-notes-plan-title">{plan.title}</span>
									<span className="gui-notes-plan-date">
										{plan.createdAt}
										{plan.steps ? ` · ${plan.steps.done}/${plan.steps.total}` : ""}
									</span>
								</button>
								{onTogglePin && (
									<button
										type="button"
										className="gui-btn gui-btn-icon"
										onClick={() => onTogglePin(plan.id)}
										aria-pressed={pinnedPlans?.has(plan.id) === true}
										title={pinnedPlans?.has(plan.id) ? t("general.unpinItem") : t("general.pinItem")}
										aria-label={pinnedPlans?.has(plan.id) ? t("general.unpinItem") : t("general.pinItem")}
									>
										<Icon
											name={pinnedPlans?.has(plan.id) ? "pushpin-2-fill" : "pushpin"}
											className="h-3 w-3"
										/>
									</button>
								)}
								<button
									type="button"
									className="gui-notes-todo-remove"
									onClick={() => onDelete(plan.id)}
									title={t("general.deletePlan")}
								>
									✕
								</button>
							</li>
						))}
					</ul>
				</div>
			)}
			<ContextMenu
				open={planMenu !== null}
				x={planMenu?.x ?? 0}
				y={planMenu?.y ?? 0}
				items={
					planMenu
						? [
								...(onTogglePin
									? [
											{
												label: pinnedPlans?.has(planMenu.plan.id)
													? t("general.unpinItem")
													: t("general.pinItem"),
												icon: pinnedPlans?.has(planMenu.plan.id) ? "unpin" : "pushpin",
												onSelect: () => {
													setPlanMenu(null);
													onTogglePin(planMenu.plan.id);
												},
											},
										]
									: []),
								{
									label: t("general.openPlan"),
									icon: "file-text",
									onSelect: () => {
										setPlanMenu(null);
										onOpen(planMenu.plan.id);
									},
								},
								{
									label: t("general.deletePlan"),
									icon: "delete-bin",
									danger: true,
									onSelect: () => {
										setPlanMenu(null);
										onDelete(planMenu.plan.id);
									},
								},
							]
						: []
				}
				onClose={() => setPlanMenu(null)}
			/>
		</div>
	);
}

/** Plan editor, opened in place of the list (v1.19: plans open in the panel
 *  itself, back control in the panel header; the editor scrolls itself so the
 *  content column stops scrolling while a plan is open). */
function PlanEditor({
	rpc,
	cwd,
	plan,
	onBack,
	onChanged,
}: {
	rpc: RpcClient;
	cwd: string;
	plan: { id: string; title: string; body: string };
	onBack(): void;
	onChanged(): void;
}): ReactNode {
	const [title, setTitle] = useState(plan.title);
	const [body, setBody] = useState(plan.body);
	const [saved, setSaved] = useState(false);
	const bodyRef = useRef<HTMLTextAreaElement | null>(null);
	useScrollShadow(bodyRef);

	const save = async (): Promise<void> => {
		const nextTitle = title.trim() || "untitled plan";
		await rpc.request("plans.save", { cwd, id: plan.id, title: nextTitle, body }).catch(() => {});
		setSaved(true);
		setTimeout(() => setSaved(false), 1200);
		onChanged();
	};

	return (
		<div className="flex h-full min-h-0 flex-col gap-2 px-1 pt-1">
			<div className="flex items-center gap-1.5">
				<button
					type="button"
					className="gui-btn gui-btn--icon"
					onClick={onBack}
					title={t("settings.back")}
					aria-label={t("settings.back")}
				>
					<Icon name="arrow-left-s" className="h-3.5 w-3.5" />
				</button>
				<input
					className="gui-input min-w-0 flex-1 !px-2 !py-1 text-[12.5px] font-medium"
					value={title}
					onChange={e => setTitle(e.target.value)}
					placeholder={t("general.newPlanTitle")}
					aria-label={t("general.newPlanTitle")}
				/>
				<button
					type="button"
					className="gui-btn gui-btn-icon"
					onClick={() => void save()}
					title={t("general.save")}
				>
					<MorphIcon
						icon={saved ? CheckIconData : DownloadIconData}
						size={14}
						spring="snappy"
						reducedMotion="user"
						className="h-3.5 w-3.5"
					/>
					<span className="text-[12px]">{saved ? t("general.saved") : t("general.save")}</span>
				</button>
			</div>
			<textarea
				ref={bodyRef}
				className="gui-notes-editor min-h-0 flex-1 resize-none overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--color-surface-sunken)] p-2.5 text-[12.5px] leading-relaxed text-[var(--color-text)] outline-none"
				value={body}
				spellCheck={false}
				placeholder={t("general.newPlanBody")}
				onChange={e => setBody(e.target.value)}
				onBlur={() => void save()}
			/>
		</div>
	);
}

/** Agent-memory section (`memory.entries`): the same entries the memory
 *  dialog renders, grouped project → global → thread, search-filtered like
 *  the other sections. Removal goes through `memory.entryEdit` (forget) and
 *  reloads from the daemon rather than splicing locally — the store is the
 *  authority on what remains. */
function MemorySection({
	entries,
	query,
	batches,
	undoingBatch,
	onRemove,
	onUndoBatch,
}: {
	entries: MemoryEntryView[] | null;
	query: string;
	batches: MemoryBatchView[] | null;
	undoingBatch: string | null;
	onRemove(entry: MemoryEntryView): void;
	onUndoBatch(batch: string): void;
}): ReactNode {
	const needle = query.trim().toLowerCase();
	if (entries === null) {
		return <p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">{t("settings.loading")}…</p>;
	}
	const filtered = needle ? entries.filter(e => e.text.toLowerCase().includes(needle)) : entries;
	const order: Array<MemoryEntryView["scope"]> = ["bot", "group", "project", "global", "thread"];
	const scopeLabel = (scope: MemoryEntryView["scope"]): string =>
		scope === "bot"
			? t("agents.memoryScopeBot")
			: scope === "group"
				? t("agents.memoryScopeGroup")
				: scope === "thread"
					? t("agents.memoryScopeThread")
					: scope === "global"
						? t("agents.memoryScopeGlobal")
						: t("agents.memoryScopeProject");
	return (
		<div className="flex flex-col gap-3">
			{filtered.length === 0 ? (
				<p className="rounded-lg border border-[var(--border)] bg-[var(--color-surface-sunken)]/40 px-3 py-3 text-[12px] text-[var(--color-text-faint)]">
					{needle ? t("general.knowledgeNoResults") : t("agents.memoryDialogEmptyText")}
				</p>
			) : (
				order.map(scope => {
					const rows = filtered.filter(entry => entry.scope === scope);
					if (rows.length === 0) return null;
					return (
						<div key={scope} className="flex flex-col gap-1.5">
							<div className="gui-group-label px-2">{scopeLabel(scope)}</div>
							<ul className="flex flex-col gap-1.5">
								{rows.map(entry => (
									<li key={entry.id} className="gui-knowledge-card flex items-start gap-1">
										<span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[var(--color-text)]">
											{entry.text}
										</span>
										<button
											type="button"
											className="gui-btn gui-btn--icon flex-shrink-0"
											onClick={() => onRemove(entry)}
											title={t("agents.memoryForgetEntry")}
											aria-label={t("agents.memoryForgetEntry")}
										>
											<Icon name="delete-bin" className="h-3 w-3" />
										</button>
									</li>
								))}
							</ul>
						</div>
					);
				})
			)}
			{batches && batches.length > 0 && (
				<div className="flex flex-col gap-1.5">
					<div className="gui-group-label px-2">{t("agents.memoryJournalTitle")}</div>
					{batches.slice(0, 5).map(b => (
						<div key={b.batch} className="gui-knowledge-card flex items-center gap-2 px-2 py-1.5">
							<span className="min-w-0 flex-1 truncate text-[12px] text-[var(--color-text)]">
								{new Date(b.at).toLocaleString()} ·{" "}
								{t("agents.memoryBatchSummary", { removed: b.removed, added: b.added })}
							</span>
							<button
								type="button"
								className="gui-btn gui-btn--sm flex-shrink-0"
								disabled={undoingBatch === b.batch}
								onClick={() => onUndoBatch(b.batch)}
							>
								{t("agents.memoryUndoBatch")}
							</button>
						</div>
					))}
				</div>
			)}
		</div>
	);
}

/* ── Container ───────────────────────────────────────────────────────── */

/**
 * Project knowledge (right-panel 项目知识): section tabs (notes/todos/
 * plans, active section persisted, labels collapse to icons on a narrow
 * panel via container query) + a toggle search field, over one content
 * column that owns the only scroller.
 */
export function NotesPane({
	rpc,
	cwd,
	sessionId,
	showPlanRequest,
	showNoteRequest,
	onSendTodoToNewSession,
}: {
	rpc: RpcClient;
	cwd: string;
	/** Active session, for session-scoped pins/unseen and the memory RPC.
	 *  Null on the welcome scene (pins fall back to the cwd key). */
	sessionId?: string | null;
	/** `knowledge` show: open this plan for the user. Consumed on a nonce
	 *  change so a repeat request re-opens; see {@link openPlanFromChat}. */
	showPlanRequest?: { directory: string; id: string; title: string; nonce: number } | null;
	/** `knowledge` show on a note: expand it in the list. Same nonce contract;
	 *  see {@link openNoteFromChat}. */
	showNoteRequest?: { directory: string; id: string; title: string; nonce: number } | null;
	/** Todo "send to new session" target; absent when the host cannot create
	 *  sessions from here, and the menu item is hidden with it. */
	onSendTodoToNewSession?(text: string): void;
}): ReactNode {
	const { prompt } = usePrompt();
	const { confirm } = useConfirm();
	const [section, setSectionRaw] = useState<Section>(() => {
		try {
			const s = localStorage.getItem(SECTION_KEY);
			return SECTIONS.includes(s as Section) ? (s as Section) : "notes";
		} catch {
			return "notes";
		}
	});
	const setSection = (s: Section): void => {
		setSectionRaw(s);
		try {
			localStorage.setItem(SECTION_KEY, s);
		} catch {
			// storage unavailable
		}
	};
	const [query, setQuery] = useState("");
	// Search is a toggle, not a permanent input: in a ~300px panel a fixed
	// 144px field clipped its own placeholder ("搜索笔记、待办、计…") and
	// squeezed everything else. The toggle opens a full-width field row
	// under the tabs; closing clears the query (openchamber parity).
	const [searchOpen, setSearchOpen] = useState(false);
	const closeSearch = (): void => {
		setSearchOpen(false);
		setQuery("");
	};
	const [notes, setNotes] = useState<NoteFile[] | null>(null);
	const [plans, setPlans] = useState<PlanFile[] | null>(null);
	const [planOpen, setPlanOpen] = useState<{ id: string; title: string; body: string } | null>(null);
	// `knowledge` show asked for a plan that is not in the list: the panel says
	// so instead of opening an empty editor (the model believes it showed one).
	const [planMissing, setPlanMissing] = useState<string | null>(null);
	/** Consumed `knowledge` show-note: NotesSection expands this id (nonce-keyed
	 *  so a repeat request re-expands even after the user collapsed it). */
	const [noteOpenRequest, setNoteOpenRequest] = useState<{ id: string; nonce: number } | null>(null);
	const [todos, setTodos] = useState<TodoItem[]>([]);
	// Pins are per-session ordering (openchamber parity), persisted locally.
	const pinKey = pinsStorageKey(sessionId, cwd);
	const [pins, setPins] = useState<KnowledgePins>(() => loadKnowledgePins(pinKey));
	useEffect(() => {
		setPins(loadKnowledgePins(pinKey));
	}, [pinKey]);
	const togglePin = (kind: "notes" | "plans", id: string): void => {
		setPins(current => {
			const has = current[kind].includes(id);
			const next = {
				...current,
				[kind]: has ? current[kind].filter(p => p !== id) : [...current[kind], id],
			};
			saveKnowledgePins(pinKey, next);
			return next;
		});
	};
	const pinnedNotes = useMemo(() => new Set(pins.notes), [pins.notes]);
	const pinnedPlans = useMemo(() => new Set(pins.plans), [pins.plans]);
	// Memory entries load once (for the tab count/unseen badge) and reload
	// with the other lists; `null` = never loaded (section shows loading).
	const [memoryEntries, setMemoryEntries] = useState<MemoryEntryView[] | null>(null);
	const viewedKey = `musepi-gui-memory-viewed:${sessionId ?? cwd}`;
	const [memoryViewedIds, setMemoryViewedIds] = useState<ReadonlySet<string>>(() => {
		try {
			const raw = JSON.parse(localStorage.getItem(viewedKey) ?? "[]") as unknown;
			return new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : []);
		} catch {
			return new Set();
		}
	});
	useEffect(() => {
		try {
			const raw = JSON.parse(localStorage.getItem(viewedKey) ?? "[]") as unknown;
			setMemoryViewedIds(
				new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : []),
			);
		} catch {
			setMemoryViewedIds(new Set());
		}
	}, [viewedKey]);
	const [memoryBatches, setMemoryBatches] = useState<MemoryBatchView[] | null>(null);
	const [undoingBatch, setUndoingBatch] = useState<string | null>(null);
	const loadMemory = useCallback((): void => {
		void rpc
			.request<{ supported?: boolean; entries?: MemoryEntryView[] }>("memory.entries", {
				...(sessionId ? { sessionId } : {}),
			})
			.then(res => setMemoryEntries(res.supported === false ? [] : (res.entries ?? [])))
			.catch(() => setMemoryEntries([]));
		void rpc
			.request<{ supported?: boolean; batches?: MemoryBatchView[] }>("memory.journal", {
				...(sessionId ? { sessionId } : {}),
			})
			.then(res =>
				setMemoryBatches(
					res.supported === false
						? []
						: (res.batches ?? []).filter(
								b =>
									b.batch.startsWith("tidy-") ||
									b.batch.startsWith("contradict-") ||
									b.batch.startsWith("merge-") ||
									b.batch.startsWith("promote-"),
							),
				),
			)
			.catch(() => setMemoryBatches([]));
	}, [rpc, sessionId]);
	const undoMemoryBatch = useCallback(
		(batch: string): void => {
			setUndoingBatch(batch);
			void rpc
				.request("memory.undoBatch", { batch, ...(sessionId ? { sessionId } : {}) })
				.then(() => loadMemory())
				.catch(() => loadMemory())
				.finally(() => setUndoingBatch(null));
		},
		[rpc, sessionId, loadMemory],
	);
	useEffect(() => {
		loadMemory();
	}, [loadMemory]);
	const removeMemoryEntry = (entry: MemoryEntryView): void => {
		void rpc
			.request("memory.entryEdit", { op: "forget", id: entry.id, ...(sessionId ? { sessionId } : {}) })
			.then(() => loadMemory())
			.catch(() => loadMemory());
	};
	// Panel width for the ≥1040px list+detail split (openchamber parity).
	const rootRef = useRef<HTMLDivElement | null>(null);
	const [paneWidth, setPaneWidth] = useState(0);
	useEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		setPaneWidth(root.getBoundingClientRect().width);
		const observer = new ResizeObserver(entries => {
			const entry = entries[entries.length - 1];
			if (entry) setPaneWidth(entry.contentRect.width);
		});
		observer.observe(root);
		return () => observer.disconnect();
	}, []);
	const split = paneWidth >= 1040 && (section === "notes" || section === "plans");

	const loadPlans = useCallback((): void => {
		void rpc
			.request<{ plans?: PlanFile[] }>("plans.list", { cwd })
			.then(res => setPlans(res.plans ?? []))
			.catch(() => setPlans([]));
	}, [rpc, cwd]);
	const loadNotes = useCallback((): void => {
		void rpc
			.request<{ notes?: NoteFile[] }>("notes.list", { cwd })
			.then(res => setNotes(res.notes ?? []))
			.catch(() => setNotes([]));
	}, [rpc, cwd]);
	// Todos live in the daemon, beside notes and plans: the knowledge tool reads
	// the same store, and a session with no window (a scheduled task, a
	// dispatched subagent) can reach them. They used to be localStorage, which
	// made them invisible to the agent entirely.
	const loadTodos = useCallback((): void => {
		void rpc
			.request<{ todos?: TodoItem[] }>("todos.list", { cwd })
			.then(res => setTodos(res.todos ?? []))
			.catch(() => setTodos([]));
	}, [rpc, cwd]);

	/**
	 * Adopt this project's pre-daemon localStorage todos, once.
	 *
	 * The legacy key is removed only after the daemon confirms, so a failed
	 * migration leaves the old list recoverable instead of losing it. Runs
	 * before the first list, so adopted rows show up immediately.
	 */
	useEffect(() => {
		const key = `${TODO_STORAGE_PREFIX}${cwd}`;
		let legacy: unknown = null;
		try {
			legacy = JSON.parse(localStorage.getItem(key) ?? "null");
		} catch {
			legacy = null;
		}
		if (!Array.isArray(legacy) || legacy.length === 0) {
			loadTodos();
			return;
		}
		void rpc
			.request("todos.importLegacy", { cwd, todos: legacy })
			.then(() => {
				try {
					localStorage.removeItem(key);
				} catch {
					// storage unavailable — the daemon copy is authoritative anyway
				}
			})
			.catch(() => {
				// keep the old key: the next open retries the migration
			})
			.finally(() => loadTodos());
	}, [rpc, cwd, loadTodos]);

	useEffect(() => {
		loadNotes();
		loadPlans();
	}, [loadNotes, loadPlans]);
	// The store changes under this panel from three directions, none of them
	// a remount: the selection toolbar's "add to notes" (GUI-local event),
	// the model's `knowledge` tool (session store dispatches the same event
	// on tool_execution_end), and any other window/session writing the same
	// project (window focus is the backstop). Reload all three lists — the
	// tool writes any kind, and guessing which kind from the event would
	// reintroduce the stale-list bug this replaces (user: 添加笔记后要切走再
	// 回来才刷新；模型存的笔记面板里看不到).
	useEffect(() => {
		const reload = (): void => {
			loadNotes();
			loadPlans();
			loadTodos();
			// Memory only after its first load (the badge fetch): re-reading on
			// every note save debounce would chase our own writes.
			setMemoryEntries(current => {
				if (current !== null) loadMemory();
				return current;
			});
		};
		window.addEventListener("musepi-notes-changed", reload);
		window.addEventListener("focus", reload);
		return () => {
			window.removeEventListener("musepi-notes-changed", reload);
			window.removeEventListener("focus", reload);
		};
	}, [loadNotes, loadPlans, loadTodos, loadMemory]);
	// Session switch within the same project: cwd is unchanged so the loaders
	// above do not re-run, but another session may have written the store
	// (scheduled task, subagent) — its tool events never reached this
	// session's store. Reload on identity change.
	useEffect(() => {
		loadNotes();
		loadPlans();
		loadTodos();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [sessionId]);
	// A plan belongs to its section and to this project; leaving either must
	// not leave its editor open over a list it no longer matches. The query
	// resets on project change (a query for the old project would hide
	// everything in the new one).
	useEffect(() => {
		setPlanOpen(null);
		setQuery("");
		setSearchOpen(false);
	}, [cwd]);
	useEffect(() => {
		setPlanOpen(null);
	}, [section]);

	/**
	 * Write the whole todo list (the panel's order is part of what it renders:
	 * new items land before the first completed one, completing moves an item
	 * to the end). Local state updates first so the checkbox responds at once;
	 * a rejected write reloads the daemon's truth instead of drifting.
	 */
	const persistTodos = (next: TodoItem[]): void => {
		setTodos(next);
		void rpc
			.request<{ ok?: boolean; error?: string; todos?: TodoItem[] }>("todos.replace", { cwd, todos: next })
			.then(res => {
				if (res?.error) loadTodos();
			})
			.catch(() => loadTodos());
	};

	const createPlan = async (): Promise<void> => {
		const title = await prompt({ title: t("general.newPlanTitle") });
		if (!title) return;
		const body = await prompt({ title: t("general.newPlanBody") });
		if (body === null) return;
		try {
			await rpc.request("plans.save", { cwd, title, body });
		} catch {
			// daemon rejected — keep list as-is
		}
		loadPlans();
	};
	const openPlan = async (id: string): Promise<void> => {
		try {
			const res = await rpc.request<{ title?: string; body?: string; error?: string }>("plans.get", { cwd, id });
			if (res.error || !res.body) return;
			// Body arrives with the `# title` heading the daemon writes on
			// save; the editor owns title separately.
			const bodyNoHeading = res.body.replace(/^#\s+.+\n+/, "");
			setPlanOpen({ id, title: res.title ?? id, body: bodyNoHeading });
		} catch {
			// not found — ignore
		}
	};
	const deletePlan = async (id: string): Promise<void> => {
		const ok = await confirm(t("general.confirmDeletePlan"), undefined, { destructive: true });
		if (!ok) return;
		try {
			await rpc.request("plans.delete", { cwd, id });
		} catch {
			// daemon rejected
		}
		if (planOpen?.id === id) setPlanOpen(null);
		loadPlans();
	};

	/**
	 * `knowledge` show: the agent asked to put this plan in front of the user.
	 *
	 * Two things have to line up, and each was a real failure mode:
	 *  - the plans LIST must be loaded first (the request can arrive before the
	 *    RPC answers, and opening an id that has not arrived yet would silently
	 *    do nothing);
	 *  - the plan must exist, or the user gets an empty editor over the list.
	 * A plan that cannot be shown says so instead of pretending it worked —
	 * the model believes it opened something.
	 */
	const planShowNonce = showPlanRequest?.nonce ?? 0;
	useEffect(() => {
		const request = showPlanRequest;
		if (!request) return;
		// A plan belongs to its own project; a request naming a different one is
		// ignored rather than opening the wrong project's row.
		if (request.directory !== cwd) return;
		let cancelled = false;
		void (async () => {
			const loaded = plans ?? (await rpc.request<{ plans?: PlanFile[] }>("plans.list", { cwd })).plans ?? [];
			if (cancelled) return;
			setSection("plans");
			if (!loaded.some(p => p.id === request.id)) {
				setPlanOpen(null);
				setPlanMissing(request.id);
				return;
			}
			await openPlan(request.id);
		})();
		return () => {
			cancelled = true;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [planShowNonce, cwd]);

	// `knowledge` show on a note: switch to the notes section and hand the
	// expansion to NotesSection once a fresh list confirms the note exists
	// (the request can arrive before the list RPC answers, same race as the
	// plan flow above). A missing note simply leaves the full list; there is
	// no separate editor to strand empty.
	const noteShowNonce = showNoteRequest?.nonce ?? 0;
	useEffect(() => {
		const request = showNoteRequest;
		if (!request) return;
		if (request.directory !== cwd) return;
		let cancelled = false;
		void (async () => {
			const loaded = notes ?? (await rpc.request<{ notes?: NoteFile[] }>("notes.list", { cwd })).notes ?? [];
			if (cancelled) return;
			setNotes(loaded);
			setSection("notes");
			setNoteOpenRequest({ id: request.id, nonce: request.nonce });
		})();
		return () => {
			cancelled = true;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [noteShowNonce, cwd]);

	// Cross-section search counts (filtered), per-section on the nav entries.
	const needle = query.trim().toLowerCase();
	const notesCount = notes ? notes.filter(n => !needle || n.body.toLowerCase().includes(needle)).length : 0;
	const todosCount = todos.filter(t => !needle || t.text.toLowerCase().includes(needle)).length;
	const plansCount = plans
		? plans.filter(p => !needle || `${p.title} ${p.id}`.toLowerCase().includes(needle)).length
		: 0;
	const memoryCount = memoryEntries
		? memoryEntries.filter(e => !needle || e.text.toLowerCase().includes(needle)).length
		: 0;
	// Unseen memory entries (ids not yet marked viewed): the tab badge. Opening
	// the section marks everything current as viewed — entries arriving later
	// re-badge until the section is visited again.
	const memoryUnseen = memoryEntries ? memoryEntries.filter(e => !memoryViewedIds.has(e.id)).length : 0;
	useEffect(() => {
		if (section !== "memory" || !memoryEntries) return;
		const ids = memoryEntries.map(e => e.id);
		setMemoryViewedIds(new Set(ids));
		try {
			localStorage.setItem(viewedKey, JSON.stringify(ids));
		} catch {
			// storage unavailable — badge just re-derives next mount
		}
	}, [section, memoryEntries, viewedKey]);
	// Follow the search to where the matches are: a query whose hits live in
	// another section must not leave an empty list on screen.
	useEffect(() => {
		if (!needle) return;
		const counts: Record<Section, number> = {
			notes: notesCount,
			todos: todosCount,
			plans: plansCount,
			memory: memoryCount,
		};
		if (counts[section] > 0) return;
		const next = SECTIONS.find(s => counts[s] > 0);
		if (next) setSection(next);
	}, [needle, section, notesCount, todosCount, plansCount, memoryCount]);

	const counts: Record<Section, number> = {
		notes: notesCount,
		todos: todosCount,
		plans: plansCount,
		memory: memoryCount,
	};
	const sortedNotes = useMemo(() => (notes ? pinnedFirst(notes, pinnedNotes) : notes), [notes, pinnedNotes]);
	const sortedPlans = useMemo(() => (plans ? pinnedFirst(plans, pinnedPlans) : plans), [plans, pinnedPlans]);

	return (
		<div ref={rootRef} className="flex h-full min-h-0 w-full min-w-0 flex-col">
			{/* Section tabs + search toggle in one row (openchamber's current
			 * ProjectNotesTodoPanel toolbar). No title span: the tab strip
			 * above already names this surface 项目知识, and a second title
			 * here only squeezed the search field. Labels collapse to icons
			 * on a narrow panel (container query in gui-chat.css) instead of
			 * truncating text. */}
			<div className="gui-knowledge-tabs">
				<nav className="gui-knowledge-tabs-row" aria-label={t("general.projectKnowledge")}>
					{SECTIONS.map(s => (
						<button
							key={s}
							type="button"
							className={`gui-knowledge-tab${section === s ? " gui-knowledge-tab--active" : ""}`}
							onClick={() => setSection(s)}
							aria-current={section === s ? "page" : undefined}
							title={SECTION_LABEL[s]}
						>
							<Icon name={SECTION_ICONS[s]} className="h-3.5 w-3.5 flex-shrink-0" />
							<span className="gui-knowledge-tab-label">{SECTION_LABEL[s]}</span>
							<span className="gui-knowledge-tab-count">{counts[s]}</span>
							{s === "memory" && memoryUnseen > 0 && (
								<span className="gui-knowledge-tab-count">+{memoryUnseen}</span>
							)}
						</button>
					))}
				</nav>
				<button
					type="button"
					className={`gui-btn gui-btn-icon${searchOpen ? " gui-btn-icon--active" : ""}`}
					onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
					aria-pressed={searchOpen}
					aria-label={t("general.knowledgeSearch")}
					title={t("general.knowledgeSearch")}
				>
					<Icon name="search" className="h-3.5 w-3.5" />
				</button>
			</div>
			{searchOpen && (
				<div className="gui-knowledge-search-row">
					<SearchField
						size="compact"
						autoFocus
						value={query}
						onChange={setQuery}
						placeholder={t("general.knowledgeSearch")}
						onKeyDown={e => {
							if (e.key === "Escape") closeSearch();
						}}
					/>
				</div>
			)}
			{/* Content column: the panel owns the only scroller. While a plan
			 * is open the editor scrolls itself and the column stops. At
			 * ≥1040px the notes/plans sections split list+detail instead
			 * (openchamber parity) and each column scrolls itself. */}
			<div
				className={
					split
						? "flex min-h-0 min-w-0 flex-1 flex-col"
						: `min-h-0 min-w-0 flex-1 px-2.5 pb-3${planOpen ? " overflow-hidden" : " overflow-y-auto"}`
				}
			>
				{section === "notes" && sortedNotes !== null && (
					<NotesSection
						rpc={rpc}
						cwd={cwd}
						notes={sortedNotes}
						query={query}
						onChanged={loadNotes}
						openNoteRequest={noteOpenRequest}
						pinnedNotes={pinnedNotes}
						onTogglePin={id => togglePin("notes", id)}
						split={split}
					/>
				)}
				{section === "notes" && notes === null && (
					<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">{t("settings.loading")}…</p>
				)}
				{section === "todos" && (
					<TodosSection
						todos={todos}
						query={query}
						onPersist={persistTodos}
						onSendToNewSession={onSendTodoToNewSession}
					/>
				)}
				{section === "memory" && (
					<MemorySection
						entries={memoryEntries}
						query={query}
						batches={memoryBatches}
						undoingBatch={undoingBatch}
						onRemove={removeMemoryEntry}
						onUndoBatch={undoMemoryBatch}
					/>
				)}
				{section === "plans" && split && sortedPlans !== null && (
					<div className="flex min-h-0 flex-1">
						<div className="min-w-0 flex-1 overflow-y-auto px-2.5 pb-3">
							{planMissing && (
								<div className="gui-panel-empty-label" role="status">
									{t("general.planNotFound")}
								</div>
							)}
							<PlansSection
								plans={sortedPlans}
								query={query}
								onOpen={id => {
									setPlanMissing(null);
									void openPlan(id);
								}}
								onCreate={() => void createPlan()}
								onDelete={id => void deletePlan(id)}
								pinnedPlans={pinnedPlans}
								onTogglePin={id => togglePin("plans", id)}
							/>
						</div>
						<div className="flex min-w-0 flex-1 flex-col overflow-hidden border-l px-2.5 pb-3">
							{planOpen ? (
								<PlanEditor
									rpc={rpc}
									cwd={cwd}
									plan={planOpen}
									onBack={() => setPlanOpen(null)}
									onChanged={loadPlans}
								/>
							) : (
								<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">
									{t("general.knowledgeSelectPlan")}
								</p>
							)}
						</div>
					</div>
				)}
				{section === "plans" && !split && planOpen && (
					<PlanEditor rpc={rpc} cwd={cwd} plan={planOpen} onBack={() => setPlanOpen(null)} onChanged={loadPlans} />
				)}
				{section === "plans" && !split && !planOpen && sortedPlans !== null && (
					<>
						{planMissing && (
							<div className="gui-panel-empty-label" role="status">
								{t("general.planNotFound")}
							</div>
						)}
						<PlansSection
							plans={sortedPlans}
							query={query}
							onOpen={id => {
								setPlanMissing(null);
								void openPlan(id);
							}}
							onCreate={() => void createPlan()}
							onDelete={id => void deletePlan(id)}
							pinnedPlans={pinnedPlans}
							onTogglePin={id => togglePin("plans", id)}
						/>
					</>
				)}
			</div>
		</div>
	);
}
