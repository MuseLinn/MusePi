/**
 * Shared per-session state store for `/btw` (floating card ↔ right-panel
 * `panel.tab.side-question`), so docking/popping-out preserves every turn and
 * shares one `session.ephemeralAsk` channel plus optional `provider/id` model
 * override.
 */

import { useEffect, useState } from "react";

export type BtwViewMode = "closed" | "floating" | "docked";

export interface BtwTurn {
	question: string;
	answer: string;
	error?: string;
}

export interface BtwSessionState {
	viewMode: BtwViewMode;
	turns: BtwTurn[];
	asking: boolean;
	/** Optional `provider/id` override; null follows `sideChannelModel` / session model. */
	modelOverride: string | null;
	/** One-shot initial question queued when opening the floating card. */
	pendingQuestion: string | null;
}

interface BtwRequestClient {
	request<T = unknown>(method: string, params?: unknown): Promise<T>;
}

const DEFAULT_MODEL_KEY = "musepi-gui-btw-model";

const EMPTY_STATE: BtwSessionState = {
	viewMode: "closed",
	turns: [],
	asking: false,
	modelOverride: null,
	pendingQuestion: null,
};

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
		if (model && model.includes("/")) localStorage.setItem(DEFAULT_MODEL_KEY, model);
		else localStorage.removeItem(DEFAULT_MODEL_KEY);
	} catch {
		// Ignore quota / unavailable storage.
	}
}

const states = new Map<string, BtwSessionState>();
const cancelSeq = new Map<string, number>();
const listeners = new Set<() => void>();

function notify(): void {
	for (const listener of listeners) listener();
}

function ensureState(sessionId: string): BtwSessionState {
	const existing = states.get(sessionId);
	if (existing) return existing;
	const created: BtwSessionState = {
		...EMPTY_STATE,
		turns: [],
		modelOverride: readPersistedModel(),
	};
	states.set(sessionId, created);
	return created;
}

function patchState(sessionId: string, patch: Partial<BtwSessionState>): BtwSessionState {
	const prev = ensureState(sessionId);
	const next: BtwSessionState = { ...prev, ...patch };
	states.set(sessionId, next);
	notify();
	return next;
}

export function getBtwSessionState(sessionId: string | null | undefined): BtwSessionState {
	if (!sessionId) return EMPTY_STATE;
	return ensureState(sessionId);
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

export function openBtwFloating(sessionId: string, initialQuestion?: string): void {
	const trimmed = (initialQuestion ?? "").trim();
	patchState(sessionId, {
		viewMode: "floating",
		pendingQuestion: trimmed.length > 0 ? trimmed : null,
	});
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
	patchState(sessionId, { turns: [], asking: false, pendingQuestion: null });
}

export function stopBtwTurn(sessionId: string): void {
	cancelSeq.set(sessionId, (cancelSeq.get(sessionId) ?? 0) + 1);
	patchState(sessionId, { asking: false });
}

export function setBtwModelOverride(sessionId: string | null | undefined, model: string | null): void {
	const normalized = model && model.trim().includes("/") ? model.trim() : null;
	writePersistedModel(normalized);
	if (sessionId) {
		patchState(sessionId, { modelOverride: normalized });
	}
}

export async function askBtwTurn(
	rpc: BtwRequestClient,
	sessionId: string,
	question: string,
	unavailableText: string,
	failedText: string,
): Promise<void> {
	const trimmed = question.trim();
	if (!trimmed) return;
	const cur = ensureState(sessionId);
	const seq = (cancelSeq.get(sessionId) ?? 0) + 1;
	cancelSeq.set(sessionId, seq);

	const history = cur.turns.filter(t => !t.error && t.answer.length > 0);
	const ctx = history.map(h => `Q: ${h.question}\nA: ${h.answer}`).join("\n\n");
	const promptText = ctx
		? `Context:\n${ctx}\n\nNew question:\n${trimmed}\n\nAnswer the new question in the context above.`
		: trimmed;

	const pendingTurn: BtwTurn = { question: trimmed, answer: "" };
	const baseTurns = [...cur.turns];
	patchState(sessionId, { turns: [...baseTurns, pendingTurn], asking: true, pendingQuestion: null });

	try {
		const res = await rpc.request<{ replyText?: string } | null>("session.ephemeralAsk", {
			sessionId,
			promptText,
			...(cur.modelOverride ? { model: cur.modelOverride } : {}),
		});
		if (cancelSeq.get(sessionId) !== seq) return;
		if (!res || typeof res.replyText !== "string") {
			patchState(sessionId, {
				turns: [...baseTurns, { ...pendingTurn, error: unavailableText }],
				asking: false,
			});
			return;
		}
		patchState(sessionId, {
			turns: [...baseTurns, { ...pendingTurn, answer: res.replyText }],
			asking: false,
		});
	} catch {
		if (cancelSeq.get(sessionId) !== seq) return;
		patchState(sessionId, {
			turns: [...baseTurns, { ...pendingTurn, error: failedText }],
			asking: false,
		});
	}
}
