/**
 * Shared per-session multi-thread state store for Side Questions (`/btw`,
 * floating card ↔ right-panel `panel.tab.side-question`), persisted per
 * session in `localStorage` (`musepi-gui-btw-threads.v2`, bounded & non-secret).
 */

import { useEffect, useState } from "react";

export type BtwViewMode = "closed" | "floating" | "docked";

export interface BtwOriginAnchor {
	turnId?: string;
	promptPreview: string;
	quoteText?: string;
}

export interface BtwTurn {
	id?: string;
	question: string;
	answer: string;
	thinkingMs?: number;
	thinkingSummary?: string;
	error?: string;
}

export interface BtwQuoteContext {
	text: string;
	context?: string;
	turnId?: string;
	promptPreview?: string;
}

export interface BtwThread {
	id: string;
	title: string;
	createdAt: number;
	originAnchor?: BtwOriginAnchor;
	turns: BtwTurn[];
	modelOverride: string | null;
}

export interface BtwSessionState {
	viewMode: BtwViewMode;
	threads: BtwThread[];
	activeThreadId: string | null;
	/** Active thread's turns (kept in sync for backwards compatibility). */
	turns: BtwTurn[];
	/** Active thread's origin anchor (convenience mirror). */
	originAnchor: BtwOriginAnchor | null;
	asking: boolean;
	/** Epoch ms when the current in-flight ask started, or null when idle. */
	askingStartedAt: number | null;
	/** Optional `provider/id` override; null follows `sideChannelModel` / session model. */
	modelOverride: string | null;
	/** One-shot initial question queued when opening the floating card. */
	pendingQuestion: string | null;
	/** Optional selected text snippet attached from SelectionToolbar / context menu. */
	quote: BtwQuoteContext | null;
}

export interface SideQuestionJumpDetail {
	sessionId: string;
	turnId?: string;
	quoteText?: string;
}

export interface SideQuestionRefPayload {
	sessionId: string;
	threadId: string;
	title: string;
	question: string;
	answerSnippet: string;
	fullAnswer: string;
}

interface BtwStreamEvent {
	kind?: string;
	sessionId?: string;
	delta?: string;
	text?: string;
	thinkingSummary?: string;
}

interface BtwRequestClient {
	request<T = unknown>(method: string, params?: unknown): Promise<T>;
	addEventListener?(listener: (event: BtwStreamEvent) => void): () => void;
}

export const BTW_THREADS_STORAGE_KEY = "musepi-gui-btw-threads.v2";
export const SIDE_QUESTION_JUMP_EVENT = "musepi:jump-to-turn";
export const SIDE_QUESTION_INSERT_REF_EVENT = "musepi:insert-side-question-ref";

const DEFAULT_MODEL_KEY = "musepi-gui-btw-model";
const MAX_PERSISTED_SESSIONS = 24;
const MAX_THREADS_PER_SESSION = 20;
const MAX_TURNS_PER_THREAD = 30;
const MAX_TEXT_CHARS = 16_000;
const MAX_STORAGE_BYTES = 180_000;
const MAX_TITLE_CHARS = 24;
const DEFAULT_THREAD_TITLE = "支线提问";

const EMPTY_STATE: BtwSessionState = {
	viewMode: "closed",
	threads: [],
	activeThreadId: null,
	turns: [],
	originAnchor: null,
	asking: false,
	askingStartedAt: null,
	modelOverride: null,
	pendingQuestion: null,
	quote: null,
};

interface PersistedSessionRecord {
	activeThreadId: string | null;
	threads: BtwThread[];
	updatedAt: number;
}

type PersistedMap = Record<string, PersistedSessionRecord>;

function readPersistedModel(): string | null {
	if (typeof localStorage === "undefined") return null;
	try {
		const raw = localStorage.getItem(DEFAULT_MODEL_KEY)?.trim() ?? "";
		return raw.includes("/") ? raw : null;
	} catch {
		return null;
	}
}

function writePersistedModel(model: string | null): void {
	if (typeof localStorage === "undefined") return;
	try {
		if (model?.includes("/")) localStorage.setItem(DEFAULT_MODEL_KEY, model);
		else localStorage.removeItem(DEFAULT_MODEL_KEY);
	} catch {
		// Ignore quota / unavailable storage.
	}
}

function clampString(value: string, maxChars: number): string {
	return value.length <= maxChars ? value : `${value.slice(0, maxChars - 1)}…`;
}

/** Derive a concise thread title (<= 24 chars) from a question or quote. */
export function deriveBtwThreadTitle(source?: string | null, fallback = DEFAULT_THREAD_TITLE): string {
	const raw = (source ?? "").trim();
	if (!raw) return fallback;
	// If formatted with a leading quote header `「...」\nquestion`, prefer the question text.
	let cleaned = raw;
	if (cleaned.startsWith("「")) {
		const closeIdx = cleaned.indexOf("」");
		if (closeIdx > 0) {
			const after = cleaned.slice(closeIdx + 1).trim();
			cleaned = after.length > 0 ? after : cleaned.slice(1, closeIdx).trim();
		}
	}
	const singleLine = cleaned.replace(/\s+/g, " ").trim();
	if (!singleLine) return fallback;
	if (singleLine.length <= MAX_TITLE_CHARS) return singleLine;
	return `${singleLine.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`;
}

/** Build a compact single-line snippet for chips and origin previews. */
export function buildBtwSnippet(text: string, maxChars = 84): string {
	const clean = text.replace(/\s+/g, " ").trim();
	if (clean.length <= maxChars) return clean;
	return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

/** Format elapsed thinking duration cleanly for `思考了 Xs` / `Thought for Xs`. */
export function formatBtwThinkingDuration(ms: number): string {
	const clamped = Math.max(0, Number.isFinite(ms) ? ms : 0);
	if (clamped < 1000) {
		const tenths = Math.max(1, Math.round(clamped / 100));
		return `${(tenths / 10).toFixed(1)}s`;
	}
	const seconds = Math.round(clamped / 1000);
	if (seconds < 60) return `${seconds}s`;
	const mins = Math.floor(seconds / 60);
	const rem = seconds % 60;
	return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

/** Format staged side-question references into structured context for the main composer. */
export function formatSideQuestionRefsContext(refs: readonly SideQuestionRefPayload[]): string {
	return refs
		.map(ref => {
			const safeTitle = ref.title.replace(/"/g, "'").trim() || DEFAULT_THREAD_TITLE;
			const q = ref.question.trim();
			const a = ref.fullAnswer.trim();
			return `<side-question-ref title="${safeTitle}">\nQ: ${q}\nA: ${a}\n</side-question-ref>`;
		})
		.join("\n\n");
}

function sanitizeOriginAnchor(anchor: unknown): BtwOriginAnchor | undefined {
	if (!anchor || typeof anchor !== "object") return undefined;
	const a = anchor as Partial<BtwOriginAnchor>;
	const promptPreview = typeof a.promptPreview === "string" ? clampString(a.promptPreview.trim(), 240) : "";
	const quoteText =
		typeof a.quoteText === "string" && a.quoteText.trim() ? clampString(a.quoteText.trim(), 600) : undefined;
	const turnId = typeof a.turnId === "string" && a.turnId.trim() ? a.turnId.trim() : undefined;
	if (!promptPreview && !quoteText) return undefined;
	return {
		...(turnId ? { turnId } : {}),
		promptPreview: promptPreview || buildBtwSnippet(quoteText ?? "", 72),
		...(quoteText ? { quoteText } : {}),
	};
}

function sanitizeTurn(turn: unknown): BtwTurn | null {
	if (!turn || typeof turn !== "object") return null;
	const t = turn as Partial<BtwTurn>;
	if (typeof t.question !== "string" || typeof t.answer !== "string") return null;
	const out: BtwTurn = {
		...(typeof t.id === "string" && t.id ? { id: t.id } : {}),
		question: clampString(t.question, MAX_TEXT_CHARS),
		answer: clampString(t.answer, MAX_TEXT_CHARS),
		...(typeof t.thinkingMs === "number" && Number.isFinite(t.thinkingMs) && t.thinkingMs >= 0
			? { thinkingMs: Math.round(t.thinkingMs) }
			: {}),
		...(typeof t.thinkingSummary === "string" && t.thinkingSummary.trim()
			? { thinkingSummary: clampString(t.thinkingSummary.trim(), 1200) }
			: {}),
		...(typeof t.error === "string" && t.error ? { error: clampString(t.error, 600) } : {}),
	};
	return out;
}

function sanitizeThread(thread: unknown): BtwThread | null {
	if (!thread || typeof thread !== "object") return null;
	const th = thread as Partial<BtwThread>;
	if (typeof th.id !== "string" || !th.id.trim()) return null;
	const turns = Array.isArray(th.turns)
		? th.turns
				.map(sanitizeTurn)
				.filter((x): x is BtwTurn => x !== null)
				.slice(-MAX_TURNS_PER_THREAD)
		: [];
	const originAnchor = sanitizeOriginAnchor(th.originAnchor);
	const rawTitle = typeof th.title === "string" && th.title.trim() ? th.title.trim() : "";
	const title = rawTitle
		? deriveBtwThreadTitle(rawTitle)
		: deriveBtwThreadTitle(turns[0]?.question ?? originAnchor?.quoteText ?? originAnchor?.promptPreview);
	const modelOverride =
		typeof th.modelOverride === "string" && th.modelOverride.trim().includes("/") ? th.modelOverride.trim() : null;
	return {
		id: th.id.trim(),
		title,
		createdAt: typeof th.createdAt === "number" && Number.isFinite(th.createdAt) ? th.createdAt : Date.now(),
		...(originAnchor ? { originAnchor } : {}),
		turns,
		modelOverride,
	};
}

function readPersistedMap(): PersistedMap {
	if (typeof localStorage === "undefined") return {};
	try {
		const raw = localStorage.getItem(BTW_THREADS_STORAGE_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as Record<string, unknown> | null;
		if (!parsed || typeof parsed !== "object") return {};
		const out: PersistedMap = {};
		for (const [sid, val] of Object.entries(parsed)) {
			if (!sid || !val || typeof val !== "object") continue;
			const rec = val as Partial<PersistedSessionRecord>;
			const threads = Array.isArray(rec.threads)
				? rec.threads
						.map(sanitizeThread)
						.filter((x): x is BtwThread => x !== null)
						.slice(-MAX_THREADS_PER_SESSION)
				: [];
			const activeThreadId =
				typeof rec.activeThreadId === "string" && threads.some(t => t.id === rec.activeThreadId)
					? rec.activeThreadId
					: (threads[0]?.id ?? null);
			out[sid] = {
				activeThreadId,
				threads,
				updatedAt: typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt) ? rec.updatedAt : Date.now(),
			};
		}
		return out;
	} catch {
		return {};
	}
}

function writePersistedSession(sessionId: string, threads: BtwThread[], activeThreadId: string | null): void {
	if (typeof localStorage === "undefined") return;
	try {
		const map = readPersistedMap();
		if (threads.length === 0) {
			delete map[sessionId];
		} else {
			map[sessionId] = {
				activeThreadId,
				threads: threads.slice(-MAX_THREADS_PER_SESSION).map(t => ({
					...t,
					turns: t.turns.slice(-MAX_TURNS_PER_THREAD).map(turn => ({
						...turn,
						question: clampString(turn.question, MAX_TEXT_CHARS),
						answer: clampString(turn.answer, MAX_TEXT_CHARS),
					})),
				})),
				updatedAt: Date.now(),
			};
		}
		// Enforce session count cap (evict least-recently updated).
		const entries = Object.entries(map).sort((a, b) => b[1].updatedAt - a[1].updatedAt);
		const trimmed: PersistedMap = {};
		for (const [k, v] of entries.slice(0, MAX_PERSISTED_SESSIONS)) {
			trimmed[k] = v;
		}
		let serialized = JSON.stringify(trimmed);
		// Enforce byte budget by evicting oldest other sessions if needed.
		const keysByOldest = Object.entries(trimmed)
			.sort((a, b) => a[1].updatedAt - b[1].updatedAt)
			.map(([k]) => k);
		while (serialized.length > MAX_STORAGE_BYTES && keysByOldest.length > 1) {
			const victim = keysByOldest.shift();
			if (!victim || victim === sessionId) continue;
			delete trimmed[victim];
			serialized = JSON.stringify(trimmed);
		}
		if (Object.keys(trimmed).length === 0) {
			localStorage.removeItem(BTW_THREADS_STORAGE_KEY);
		} else {
			localStorage.setItem(BTW_THREADS_STORAGE_KEY, serialized);
		}
	} catch {
		// Ignore quota / unavailable storage.
	}
}

let idCounter = 0;
function nextThreadId(): string {
	idCounter += 1;
	return `btw-th-${Date.now().toString(36)}-${idCounter}`;
}

function nextTurnId(seq: number): string {
	return `btw-turn-${Date.now().toString(36)}-${seq}`;
}

function resolveActiveThread(threads: readonly BtwThread[], activeThreadId: string | null): BtwThread | null {
	if (threads.length === 0) return null;
	if (activeThreadId) {
		const found = threads.find(t => t.id === activeThreadId);
		if (found) return found;
	}
	return threads[0] ?? null;
}

function syncDerivedFields(state: BtwSessionState): BtwSessionState {
	const active = resolveActiveThread(state.threads, state.activeThreadId);
	return {
		...state,
		activeThreadId: active?.id ?? null,
		turns: active ? active.turns : [],
		originAnchor: active?.originAnchor ?? null,
		modelOverride: active?.modelOverride ?? state.modelOverride,
	};
}

// Shared across shell and compiled plugins via EXTENSION_HOST_MODULES
// (`btw-store`), so floating and docked views always stay on one store.
const states = new Map<string, BtwSessionState>();
const cancelSeq = new Map<string, number>();
const listeners = new Set<() => void>();

function notify(): void {
	for (const listener of listeners) listener();
}

function ensureState(sessionId: string): BtwSessionState {
	const existing = states.get(sessionId);
	if (existing) return existing;
	const persisted = readPersistedMap()[sessionId];
	const defaultModel = readPersistedModel();
	const threads = persisted?.threads ?? [];
	const activeThreadId = persisted?.activeThreadId ?? threads[0]?.id ?? null;
	const created = syncDerivedFields({
		...EMPTY_STATE,
		threads,
		activeThreadId,
		modelOverride: defaultModel,
	});
	states.set(sessionId, created);
	return created;
}

function commitState(sessionId: string, nextRaw: BtwSessionState, persist = false): BtwSessionState {
	const next = syncDerivedFields(nextRaw);
	states.set(sessionId, next);
	if (persist) {
		writePersistedSession(sessionId, next.threads, next.activeThreadId);
	}
	notify();
	return next;
}

function patchState(sessionId: string, patch: Partial<BtwSessionState>, persist = false): BtwSessionState {
	const prev = ensureState(sessionId);
	return commitState(sessionId, { ...prev, ...patch }, persist);
}

function buildOriginFromQuote(quote?: BtwQuoteContext | null): BtwOriginAnchor | undefined {
	if (!quote) return undefined;
	const quoteText = quote.text.trim();
	const promptPreview = (quote.promptPreview ?? quote.context ?? "").trim() || buildBtwSnippet(quoteText, 72);
	if (!quoteText && !promptPreview) return undefined;
	return {
		...(quote.turnId ? { turnId: quote.turnId } : {}),
		promptPreview,
		...(quoteText ? { quoteText } : {}),
	};
}

export function getBtwSessionState(sessionId: string | null | undefined): BtwSessionState {
	if (!sessionId) return EMPTY_STATE;
	return ensureState(sessionId);
}

/**
 * Inspect the currently floating session context so `BtwFloatingCard` can read
 * `sessionId`, active thread metadata, and `originAnchor` even when mounted by
 * hosts that do not pass those newer optional props explicitly.
 */
export function getActiveFloatingBtwContext(): {
	sessionId: string;
	threadId: string | null;
	title: string | null;
	originAnchor: BtwOriginAnchor | null;
	askingStartedAt: number | null;
} | null {
	for (const [sid, state] of states.entries()) {
		if (state.viewMode === "floating") {
			const active = resolveActiveThread(state.threads, state.activeThreadId);
			return {
				sessionId: sid,
				threadId: active?.id ?? null,
				title: active?.title ?? null,
				originAnchor: active?.originAnchor ?? null,
				askingStartedAt: state.askingStartedAt,
			};
		}
	}
	return null;
}

export function subscribeBtwStore(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function useBtwSessionState(sessionId: string | null | undefined): BtwSessionState {
	const [snap, setSnap] = useState<BtwSessionState>(() => getBtwSessionState(sessionId));
	useEffect(() => {
		setSnap(getBtwSessionState(sessionId));
		return subscribeBtwStore(() => {
			setSnap(getBtwSessionState(sessionId));
		});
	}, [sessionId]);
	return snap;
}

/** Clear in-memory cache (for tests verifying `localStorage` re-hydration). */
export function resetBtwStoreMemory(): void {
	states.clear();
	cancelSeq.clear();
	notify();
}

export function listBtwThreads(sessionId: string | null | undefined): BtwThread[] {
	if (!sessionId) return [];
	return ensureState(sessionId).threads;
}

export function createBtwThread(
	sessionId: string,
	options?: {
		title?: string;
		originAnchor?: BtwOriginAnchor;
		quote?: BtwQuoteContext | null;
		modelOverride?: string | null;
		activate?: boolean;
	},
): BtwThread {
	const prev = ensureState(sessionId);
	const originAnchor = options?.originAnchor ?? buildOriginFromQuote(options?.quote);
	const title = deriveBtwThreadTitle(
		options?.title ?? originAnchor?.quoteText ?? originAnchor?.promptPreview,
		DEFAULT_THREAD_TITLE,
	);
	const thread: BtwThread = {
		id: nextThreadId(),
		title,
		createdAt: Date.now(),
		...(originAnchor ? { originAnchor } : {}),
		turns: [],
		modelOverride: options?.modelOverride !== undefined ? options.modelOverride : prev.modelOverride,
	};
	const threads = [thread, ...prev.threads].slice(0, MAX_THREADS_PER_SESSION);
	const activate = options?.activate !== false;
	commitState(
		sessionId,
		{
			...prev,
			threads,
			activeThreadId: activate ? thread.id : prev.activeThreadId,
			...(options?.quote !== undefined ? { quote: options.quote } : {}),
		},
		true,
	);
	return thread;
}

export function selectBtwThread(sessionId: string, threadId: string): BtwThread | null {
	const prev = ensureState(sessionId);
	const target = prev.threads.find(t => t.id === threadId);
	if (!target) return null;
	commitState(
		sessionId,
		{
			...prev,
			activeThreadId: target.id,
			modelOverride: target.modelOverride,
		},
		true,
	);
	return target;
}

export function renameBtwThread(sessionId: string, threadId: string, title: string): void {
	const prev = ensureState(sessionId);
	const nextTitle = deriveBtwThreadTitle(title, DEFAULT_THREAD_TITLE);
	const threads = prev.threads.map(t => (t.id === threadId ? { ...t, title: nextTitle } : t));
	commitState(sessionId, { ...prev, threads }, true);
}

export function setBtwOriginAnchor(sessionId: string, originAnchor: BtwOriginAnchor | null): void {
	const prev = ensureState(sessionId);
	let threads = prev.threads;
	let activeId = prev.activeThreadId;
	if (!activeId || !threads.some(t => t.id === activeId)) {
		const created = createBtwThread(sessionId, { originAnchor: originAnchor ?? undefined });
		threads = ensureState(sessionId).threads;
		activeId = created.id;
	}
	const updated = threads.map(t => {
		if (t.id !== activeId) return t;
		const next: BtwThread = { ...t };
		if (originAnchor) next.originAnchor = originAnchor;
		else delete next.originAnchor;
		return next;
	});
	commitState(sessionId, { ...prev, threads: updated, activeThreadId: activeId }, true);
}

export function deleteBtwThread(sessionId: string, threadId: string): void {
	const prev = ensureState(sessionId);
	const deletingActive = prev.activeThreadId === threadId;
	if (deletingActive) {
		cancelSeq.set(sessionId, (cancelSeq.get(sessionId) ?? 0) + 1);
	}
	const remaining = prev.threads.filter(t => t.id !== threadId);
	const nextActiveId = deletingActive ? (remaining[0]?.id ?? null) : prev.activeThreadId;
	commitState(
		sessionId,
		{
			...prev,
			threads: remaining,
			activeThreadId: nextActiveId,
			...(deletingActive ? { asking: false, askingStartedAt: null, quote: null } : {}),
		},
		true,
	);
}

export function openBtwFloating(
	sessionId: string,
	initialQuestion?: string,
	quote?: BtwQuoteContext | null,
	originAnchor?: BtwOriginAnchor | null,
): void {
	const trimmed = (initialQuestion ?? "").trim();
	const prev = ensureState(sessionId);
	const anchor = originAnchor ?? buildOriginFromQuote(quote);

	let threads = prev.threads;
	let activeThreadId = prev.activeThreadId;
	const active = resolveActiveThread(threads, activeThreadId);

	// Starting from a fresh quote/origin when the current thread already has turns
	// opens a new dedicated thread so prior side questions stay intact.
	if (anchor && active && active.turns.length > 0) {
		const created: BtwThread = {
			id: nextThreadId(),
			title: deriveBtwThreadTitle(trimmed || anchor.quoteText || anchor.promptPreview, DEFAULT_THREAD_TITLE),
			createdAt: Date.now(),
			originAnchor: anchor,
			turns: [],
			modelOverride: prev.modelOverride,
		};
		threads = [created, ...threads].slice(0, MAX_THREADS_PER_SESSION);
		activeThreadId = created.id;
	} else if (anchor) {
		if (!active) {
			const created: BtwThread = {
				id: nextThreadId(),
				title: deriveBtwThreadTitle(trimmed || anchor.quoteText || anchor.promptPreview, DEFAULT_THREAD_TITLE),
				createdAt: Date.now(),
				originAnchor: anchor,
				turns: [],
				modelOverride: prev.modelOverride,
			};
			threads = [created];
			activeThreadId = created.id;
		} else {
			threads = threads.map(t => (t.id === active.id ? { ...t, originAnchor: anchor } : t));
		}
	}

	commitState(
		sessionId,
		{
			...prev,
			viewMode: "floating",
			threads,
			activeThreadId,
			pendingQuestion: trimmed.length > 0 ? trimmed : null,
			...(quote !== undefined ? { quote } : {}),
		},
		Boolean(anchor),
	);
}

export function setBtwQuote(sessionId: string, quote: BtwQuoteContext | null): void {
	patchState(sessionId, { quote });
}

export function consumeBtwPendingQuestion(sessionId: string): string | null {
	const cur = ensureState(sessionId);
	if (cur.pendingQuestion === null) return null;
	patchState(sessionId, { pendingQuestion: null });
	return cur.pendingQuestion;
}

export function dockBtwToPanel(sessionId: string): void {
	patchState(sessionId, { viewMode: "docked", pendingQuestion: null });
}

export function popOutBtwToFloating(sessionId: string): void {
	patchState(sessionId, { viewMode: "floating", pendingQuestion: null });
}

export function closeBtw(sessionId: string): void {
	patchState(sessionId, { viewMode: "closed", pendingQuestion: null });
}

export function clearBtwTurns(sessionId: string): void {
	cancelSeq.set(sessionId, (cancelSeq.get(sessionId) ?? 0) + 1);
	const prev = ensureState(sessionId);
	const active = resolveActiveThread(prev.threads, prev.activeThreadId);
	const threads = active ? prev.threads.map(t => (t.id === active.id ? { ...t, turns: [] } : t)) : prev.threads;
	commitState(
		sessionId,
		{
			...prev,
			threads,
			asking: false,
			askingStartedAt: null,
			pendingQuestion: null,
			quote: null,
		},
		true,
	);
}

export function stopBtwTurn(sessionId: string): void {
	cancelSeq.set(sessionId, (cancelSeq.get(sessionId) ?? 0) + 1);
	patchState(sessionId, { asking: false, askingStartedAt: null });
}

export function setBtwModelOverride(sessionId: string | null | undefined, model: string | null): void {
	const normalized = model?.trim().includes("/") ? model.trim() : null;
	writePersistedModel(normalized);
	if (sessionId) {
		const prev = ensureState(sessionId);
		const active = resolveActiveThread(prev.threads, prev.activeThreadId);
		const threads = active
			? prev.threads.map(t => (t.id === active.id ? { ...t, modelOverride: normalized } : t))
			: prev.threads;
		commitState(sessionId, { ...prev, threads, modelOverride: normalized }, Boolean(active));
	}
}

export async function askBtwTurn(
	rpc: BtwRequestClient,
	sessionId: string,
	question: string,
	unavailableText: string,
	failedText: string,
	quoteText?: string | null,
): Promise<void> {
	const trimmed = question.trim();
	if (!trimmed) return;
	const cur = ensureState(sessionId);
	const seq = (cancelSeq.get(sessionId) ?? 0) + 1;
	cancelSeq.set(sessionId, seq);

	const effectiveQuote = (quoteText ?? cur.quote?.text ?? "").trim();
	const displayQuestion = effectiveQuote
		? `「${effectiveQuote.length > 80 ? `${effectiveQuote.slice(0, 80)}…` : effectiveQuote}」\n${trimmed}`
		: trimmed;
	const questionBody = effectiveQuote
		? `${trimmed}\n\n引用内容：\n> ${effectiveQuote.replace(/\n/g, "\n> ")}`
		: trimmed;

	let threads = [...cur.threads];
	let active = resolveActiveThread(threads, cur.activeThreadId);
	const quoteAnchor = buildOriginFromQuote(cur.quote);

	if (!active) {
		const created: BtwThread = {
			id: nextThreadId(),
			title: deriveBtwThreadTitle(trimmed || effectiveQuote, DEFAULT_THREAD_TITLE),
			createdAt: Date.now(),
			...(quoteAnchor ? { originAnchor: quoteAnchor } : {}),
			turns: [],
			modelOverride: cur.modelOverride,
		};
		threads = [created, ...threads].slice(0, MAX_THREADS_PER_SESSION);
		active = created;
	} else {
		const shouldRetitle = active.turns.length === 0 && (!active.title || active.title === DEFAULT_THREAD_TITLE);
		const nextTitle = shouldRetitle ? deriveBtwThreadTitle(trimmed || effectiveQuote, active.title) : active.title;
		const nextAnchor = active.originAnchor ?? quoteAnchor;
		if (nextTitle !== active.title || nextAnchor !== active.originAnchor) {
			active = {
				...active,
				title: nextTitle,
				...(nextAnchor ? { originAnchor: nextAnchor } : {}),
			};
			threads = threads.map(t => (t.id === active?.id ? active : t));
		}
	}

	const targetThreadId = active.id;
	const baseTurns = [...active.turns];
	const history = baseTurns.filter(t => !t.error && t.answer.length > 0);
	const ctx = history.map(h => `Q: ${h.question}\nA: ${h.answer}`).join("\n\n");
	const promptText = ctx
		? `Context:\n${ctx}\n\nNew question:\n${questionBody}\n\nAnswer the new question in the context above.`
		: questionBody;

	const startedAt = Date.now();
	const turnId = nextTurnId(seq);
	const pendingTurn: BtwTurn = { id: turnId, question: displayQuestion, answer: "" };

	const updateThreadTurns = (nextTurns: BtwTurn[], patch: Partial<BtwSessionState>, persist: boolean): void => {
		const latest = ensureState(sessionId);
		const updatedThreads = latest.threads.map(t => (t.id === targetThreadId ? { ...t, turns: nextTurns } : t));
		commitState(
			sessionId,
			{
				...latest,
				threads: updatedThreads,
				activeThreadId: targetThreadId,
				...patch,
			},
			persist,
		);
	};

	// Commit initial pending turn.
	commitState(
		sessionId,
		{
			...cur,
			threads: threads.map(t => (t.id === targetThreadId ? { ...t, turns: [...baseTurns, pendingTurn] } : t)),
			activeThreadId: targetThreadId,
			asking: true,
			askingStartedAt: startedAt,
			pendingQuestion: null,
			quote: null,
		},
		true,
	);

	// Support optional incremental streaming chunks if daemon emits them.
	let streamedAnswer = "";
	let streamedSummary: string | undefined;
	const unsubscribeStream = rpc.addEventListener?.(event => {
		if (cancelSeq.get(sessionId) !== seq) return;
		if (event.sessionId && event.sessionId !== sessionId) return;
		if (event.kind !== "ephemeral-ask-chunk" && event.kind !== "btw-chunk") return;
		const delta = typeof event.delta === "string" ? event.delta : typeof event.text === "string" ? event.text : "";
		if (event.thinkingSummary) streamedSummary = event.thinkingSummary;
		if (!delta && !event.thinkingSummary) return;
		streamedAnswer += delta;
		updateThreadTurns(
			[
				...baseTurns,
				{
					...pendingTurn,
					answer: streamedAnswer,
					thinkingMs: Math.max(0, Date.now() - startedAt),
					...(streamedSummary ? { thinkingSummary: streamedSummary } : {}),
				},
			],
			{ asking: true },
			false,
		);
	});

	try {
		const modelToUse = active.modelOverride ?? cur.modelOverride;
		const res = await rpc.request<{
			replyText?: string;
			thinkingMs?: number;
			thinkingSummary?: string;
		} | null>("session.ephemeralAsk", {
			sessionId,
			promptText,
			...(modelToUse ? { model: modelToUse } : {}),
		});
		if (cancelSeq.get(sessionId) !== seq) return;
		const elapsedMs =
			typeof res?.thinkingMs === "number" && Number.isFinite(res.thinkingMs) && res.thinkingMs >= 0
				? Math.round(res.thinkingMs)
				: Math.max(0, Date.now() - startedAt);
		const summary =
			typeof res?.thinkingSummary === "string" && res.thinkingSummary.trim()
				? res.thinkingSummary.trim()
				: streamedSummary;

		if (!res || typeof res.replyText !== "string") {
			updateThreadTurns(
				[...baseTurns, { ...pendingTurn, error: unavailableText, thinkingMs: elapsedMs }],
				{ asking: false, askingStartedAt: null },
				true,
			);
			return;
		}
		updateThreadTurns(
			[
				...baseTurns,
				{
					...pendingTurn,
					answer: res.replyText,
					thinkingMs: elapsedMs,
					...(summary ? { thinkingSummary: summary } : {}),
				},
			],
			{ asking: false, askingStartedAt: null },
			true,
		);
	} catch (err) {
		if (cancelSeq.get(sessionId) !== seq) return;
		const elapsedMs = Math.max(0, Date.now() - startedAt);
		const detail = err instanceof Error && err.message.trim() ? err.message.trim() : failedText;
		updateThreadTurns(
			[...baseTurns, { ...pendingTurn, error: detail, thinkingMs: elapsedMs }],
			{ asking: false, askingStartedAt: null },
			true,
		);
	} finally {
		unsubscribeStream?.();
	}
}

export interface PromoteBtwResult {
	ok: boolean;
	sessionId?: string | null;
	sessionFile?: string | null;
	cwd?: string | null;
	errorCode?: string;
	error?: string;
}

export async function promoteBtwToSession(
	rpc: BtwRequestClient,
	sessionId: string,
	threadId?: string | null,
	options?: { mode?: "current" | "worktree" },
): Promise<PromoteBtwResult> {
	const state = ensureState(sessionId);
	const target = threadId
		? (state.threads.find(t => t.id === threadId) ?? null)
		: resolveActiveThread(state.threads, state.activeThreadId);
	if (!target) return { ok: false };
	const completed = target.turns.filter(t => !t.error && t.answer.trim().length > 0);
	const lastTurn = completed[completed.length - 1];
	if (!lastTurn) return { ok: false };

	const question =
		completed.length > 1
			? `${completed
					.slice(0, -1)
					.map(t => `Q: ${t.question}\nA: ${t.answer}`)
					.join("\n\n")}\n\n${lastTurn.question}`
			: lastTurn.question;

	try {
		const res = await rpc.request<{
			ok?: boolean;
			sessionId?: string | null;
			sessionFile?: string | null;
			cwd?: string | null;
			errorCode?: string;
			error?: string;
		} | null>("session.btwBranch", {
			sessionId,
			question,
			replyText: lastTurn.answer,
			...(options?.mode === "worktree" ? { worktree: true } : {}),
		});
		if (res?.ok === true) {
			if (state.viewMode === "floating") closeBtw(sessionId);
			return {
				ok: true,
				sessionId: res.sessionId ?? null,
				sessionFile: res.sessionFile ?? null,
				cwd: res.cwd ?? null,
			};
		}
		return {
			ok: false,
			...(res?.errorCode ? { errorCode: res.errorCode } : {}),
			...(res?.error ? { error: res.error } : {}),
		};
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message : String(err) };
	}
}

/** Dispatch `musepi:jump-to-turn` and fall back to scrolling a matching transcript node if unhandled. */
export function dispatchJumpToTurn(detail: SideQuestionJumpDetail): void {
	if (typeof window === "undefined") return;
	const event = new CustomEvent<SideQuestionJumpDetail>(SIDE_QUESTION_JUMP_EVENT, {
		detail,
		cancelable: true,
	});
	window.dispatchEvent(event);
	if (event.defaultPrevented || typeof document === "undefined") return;
	const { turnId, quoteText } = detail;
	let target: HTMLElement | null = null;
	if (turnId) {
		const safeId = turnId.replace(/["\\]/g, "\\$&");
		target =
			document.querySelector<HTMLElement>(
				`.gui-transcript [data-entry-id="${safeId}"], .gui-transcript [data-turn-id="${safeId}"], [data-entry-id="${safeId}"]`,
			) ?? null;
	}
	if (!target && quoteText) {
		const needle = quoteText.trim().slice(0, 48);
		if (needle) {
			const nodes = document.querySelectorAll<HTMLElement>(
				".gui-transcript [data-entry-id], .gui-transcript .gui-msg, .gui-transcript .gui-turn",
			);
			for (const node of nodes) {
				if (node.closest(".gui-btw-card, .gui-btw-panel")) continue;
				if (node.textContent?.includes(needle)) {
					target = node;
					break;
				}
			}
		}
	}
	if (target) {
		const motionOff =
			document.documentElement.classList.contains("gui-motion-off") ||
			(typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
		target.scrollIntoView?.({ behavior: motionOff ? "auto" : "smooth", block: "center" });
		target.dataset.btwJumpHighlight = "true";
		window.setTimeout(() => {
			if (target?.dataset.btwJumpHighlight === "true") {
				delete target.dataset.btwJumpHighlight;
			}
		}, 1600);
	}
}

/** Dispatch `musepi:insert-side-question-ref` into the main SessionComposer. */
export function dispatchInsertSideQuestionRef(detail: SideQuestionRefPayload): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent<SideQuestionRefPayload>(SIDE_QUESTION_INSERT_REF_EVENT, { detail }));
}
