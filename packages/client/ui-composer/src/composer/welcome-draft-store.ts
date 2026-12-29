import type { DisplayContext } from "@musepi/client-core/src/messages/display-context";
import { attachmentDraftPayload, type ComposerAttachment, parseAttachmentDraft } from "./use-attachments";

export const WELCOME_DRAFT_TEXT_KEY = "musepi-gui-draft:__welcome__";
export const WELCOME_DRAFT_ATTACHMENTS_KEY = "musepi-gui-draft-attachments:__welcome__";
export const WELCOME_DRAFT_META_KEY = "musepi-gui-draft-meta:__welcome__";

export interface WelcomeArmedState {
	planArmed: boolean;
	goalArmed: boolean;
	guidedArmed: boolean;
}

export interface WelcomeDraftSnapshot {
	text: string;
	attachments: ComposerAttachment[];
	quotes: DisplayContext[];
	armed: WelcomeArmedState;
}

interface StagedWelcomeLaunch {
	text: string;
	attachments: ComposerAttachment[];
	quotes: DisplayContext[];
	armed: WelcomeArmedState;
	pendingSessionId: string | null;
}

type RestoreListener = (snapshot: WelcomeDraftSnapshot) => void;

const EMPTY_ARMED: WelcomeArmedState = {
	planArmed: false,
	goalArmed: false,
	guidedArmed: false,
};

let draftCache: WelcomeDraftSnapshot | null = null;
let stagedLaunch: StagedWelcomeLaunch | null = null;
const restoreListeners = new Set<RestoreListener>();

function storageDraftEnabled(): boolean {
	try {
		return typeof localStorage !== "undefined" && localStorage.getItem("musepi-gui-chat-draft") !== "0";
	} catch {
		return false;
	}
}

function cloneAttachments(items: readonly ComposerAttachment[]): ComposerAttachment[] {
	return items.map(item => ({ ...item }));
}

function cloneArmed(armed?: Partial<WelcomeArmedState> | null): WelcomeArmedState {
	return {
		planArmed: armed?.planArmed === true,
		goalArmed: armed?.goalArmed === true,
		guidedArmed: armed?.guidedArmed === true,
	};
}

function cloneQuotes(items: readonly DisplayContext[]): DisplayContext[] {
	return items.map(item => {
		if (item.kind === "file-quote" && item.image) {
			return { ...item, image: { ...item.image } };
		}
		return { ...item };
	});
}

function hasMeta(quotes: readonly DisplayContext[], armed: WelcomeArmedState): boolean {
	return quotes.length > 0 || armed.planArmed || armed.goalArmed || armed.guidedArmed;
}

function parseWelcomeMeta(raw: string | null): { quotes: DisplayContext[]; armed: WelcomeArmedState } {
	if (!raw) return { quotes: [], armed: { ...EMPTY_ARMED } };
	try {
		const parsed = JSON.parse(raw) as { quotes?: unknown; armed?: Record<string, unknown> } | null;
		const quotes = Array.isArray(parsed?.quotes)
			? cloneQuotes(
					parsed.quotes.filter(
						(entry): entry is DisplayContext =>
							Boolean(entry) &&
							typeof entry === "object" &&
							typeof (entry as { kind?: unknown }).kind === "string",
					),
				)
			: [];
		const armed = cloneArmed(parsed?.armed as Partial<WelcomeArmedState> | undefined);
		return { quotes, armed };
	} catch {
		return { quotes: [], armed: { ...EMPTY_ARMED } };
	}
}

function mergeDraftText(original: string, followUp?: string | null): string {
	const base = original;
	const extra = (followUp ?? "").trim();
	if (!extra) return base;
	if (!base.trim()) return extra;
	if (base.trim() === extra) return base;
	return `${base.trimEnd()}\n\n${extra}`;
}

function persistDraftToStorage(snapshot: WelcomeDraftSnapshot): void {
	if (!storageDraftEnabled()) return;
	try {
		if (snapshot.text.length > 0) localStorage.setItem(WELCOME_DRAFT_TEXT_KEY, snapshot.text);
		else localStorage.removeItem(WELCOME_DRAFT_TEXT_KEY);
	} catch {
		// localStorage unavailable or quota exceeded; in-memory state remains authoritative.
	}
	try {
		if (snapshot.attachments.length > 0) {
			const payload = attachmentDraftPayload(snapshot.attachments);
			if (payload) localStorage.setItem(WELCOME_DRAFT_ATTACHMENTS_KEY, payload);
			else localStorage.removeItem(WELCOME_DRAFT_ATTACHMENTS_KEY);
		} else {
			localStorage.removeItem(WELCOME_DRAFT_ATTACHMENTS_KEY);
		}
	} catch {
		// best-effort attachment stash
	}
	try {
		if (hasMeta(snapshot.quotes, snapshot.armed)) {
			localStorage.setItem(
				WELCOME_DRAFT_META_KEY,
				JSON.stringify({ quotes: snapshot.quotes, armed: snapshot.armed }),
			);
		} else {
			localStorage.removeItem(WELCOME_DRAFT_META_KEY);
		}
	} catch {
		// best-effort meta stash
	}
}

function cloneSnapshot(snapshot: WelcomeDraftSnapshot): WelcomeDraftSnapshot {
	return {
		text: snapshot.text,
		attachments: cloneAttachments(snapshot.attachments),
		quotes: cloneQuotes(snapshot.quotes),
		armed: cloneArmed(snapshot.armed),
	};
}

/** Read the current welcome-screen draft (in-memory cache, falling back to localStorage). */
export function readWelcomeDraft(): WelcomeDraftSnapshot {
	if (draftCache) {
		return cloneSnapshot(draftCache);
	}
	let text = "";
	let attachments: ComposerAttachment[] = [];
	let meta: { quotes: DisplayContext[]; armed: WelcomeArmedState } = { quotes: [], armed: { ...EMPTY_ARMED } };
	if (storageDraftEnabled()) {
		try {
			text = localStorage.getItem(WELCOME_DRAFT_TEXT_KEY) ?? "";
			attachments = parseAttachmentDraft(localStorage.getItem(WELCOME_DRAFT_ATTACHMENTS_KEY));
			meta = parseWelcomeMeta(localStorage.getItem(WELCOME_DRAFT_META_KEY));
		} catch {
			text = "";
			attachments = [];
			meta = { quotes: [], armed: { ...EMPTY_ARMED } };
		}
	}
	draftCache = {
		text,
		attachments,
		quotes: meta.quotes,
		armed: meta.armed,
	};
	return cloneSnapshot(draftCache);
}

/** Persist the active welcome-screen draft text and attachment chips without wiping quotes/armed flags. */
export function writeWelcomeDraft(text: string, attachments: readonly ComposerAttachment[]): void {
	const current = readWelcomeDraft();
	const next: WelcomeDraftSnapshot = {
		text,
		attachments: cloneAttachments(attachments),
		quotes: current.quotes,
		armed: current.armed,
	};
	draftCache = next;
	persistDraftToStorage(next);
}

/** Persist welcome-screen quotes and armed mode flags without wiping text/attachments. */
export function writeWelcomeMeta(quotes: readonly DisplayContext[], armed: WelcomeArmedState): void {
	const current = readWelcomeDraft();
	const next: WelcomeDraftSnapshot = {
		text: current.text,
		attachments: current.attachments,
		quotes: cloneQuotes(quotes),
		armed: cloneArmed(armed),
	};
	draftCache = next;
	persistDraftToStorage(next);
}

/** Clear the active welcome-screen draft after launch or explicit reset. */
export function clearWelcomeDraft(): void {
	draftCache = {
		text: "",
		attachments: [],
		quotes: [],
		armed: { ...EMPTY_ARMED },
	};
	persistDraftToStorage(draftCache);
}

/** Check whether a pre-launch rollback snapshot is already staged (e.g. by HeroComposer). */
export function hasStagedWelcomeLaunch(): boolean {
	return stagedLaunch !== null;
}

/** Stash the just-submitted welcome prompt, chips, quotes, and armed flags for lossless rollback. */
export function stageWelcomeLaunch(snapshot: {
	text: string;
	attachments: readonly ComposerAttachment[];
	quotes?: readonly DisplayContext[];
	armed?: Partial<WelcomeArmedState>;
	pendingSessionId?: string | null;
}): void {
	stagedLaunch = {
		text: snapshot.text,
		attachments: cloneAttachments(snapshot.attachments),
		quotes: cloneQuotes(snapshot.quotes ?? []),
		armed: cloneArmed(snapshot.armed),
		pendingSessionId: snapshot.pendingSessionId ?? null,
	};
}

/** Discard the staged rollback snapshot once session creation and initial send succeed. */
export function commitWelcomeLaunch(): void {
	stagedLaunch = null;
}

/**
 * Restore the staged welcome launch back into the welcome draft (merging any
 * follow-up text typed while waiting on provisional creation, OpenCode
 * `merge_saved_drafts` parity) and notify mounted composer subscribers.
 */
export function restoreWelcomeLaunch(followUpText?: string | null): WelcomeDraftSnapshot | null {
	if (!stagedLaunch) return null;
	const staged = stagedLaunch;
	stagedLaunch = null;
	const restored: WelcomeDraftSnapshot = {
		text: mergeDraftText(staged.text, followUpText),
		attachments: cloneAttachments(staged.attachments),
		quotes: cloneQuotes(staged.quotes),
		armed: cloneArmed(staged.armed),
	};
	draftCache = restored;
	persistDraftToStorage(restored);
	for (const listener of restoreListeners) {
		listener(cloneSnapshot(restored));
	}
	return cloneSnapshot(restored);
}

/** Subscribe to welcome-launch rollback restorations (returns unsubscribe). */
export function subscribeWelcomeDraftRestore(listener: RestoreListener): () => void {
	restoreListeners.add(listener);
	return () => {
		restoreListeners.delete(listener);
	};
}

/** Reset module state for isolated unit tests. */
export function resetWelcomeDraftStoreForTests(): void {
	draftCache = null;
	stagedLaunch = null;
	restoreListeners.clear();
}
