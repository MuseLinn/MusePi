import { attachmentDraftPayload, type ComposerAttachment, parseAttachmentDraft } from "./use-attachments";

export const WELCOME_DRAFT_TEXT_KEY = "musepi-gui-draft:__welcome__";
export const WELCOME_DRAFT_ATTACHMENTS_KEY = "musepi-gui-draft-attachments:__welcome__";

export interface WelcomeDraftSnapshot {
	text: string;
	attachments: ComposerAttachment[];
}

interface StagedWelcomeLaunch {
	text: string;
	attachments: ComposerAttachment[];
	pendingSessionId: string | null;
}

type RestoreListener = (snapshot: WelcomeDraftSnapshot) => void;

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
}

/** Read the current welcome-screen draft (in-memory cache, falling back to localStorage). */
export function readWelcomeDraft(): WelcomeDraftSnapshot {
	if (draftCache) {
		return {
			text: draftCache.text,
			attachments: cloneAttachments(draftCache.attachments),
		};
	}
	let text = "";
	let attachments: ComposerAttachment[] = [];
	if (storageDraftEnabled()) {
		try {
			text = localStorage.getItem(WELCOME_DRAFT_TEXT_KEY) ?? "";
			attachments = parseAttachmentDraft(localStorage.getItem(WELCOME_DRAFT_ATTACHMENTS_KEY));
		} catch {
			text = "";
			attachments = [];
		}
	}
	draftCache = { text, attachments };
	return {
		text,
		attachments: cloneAttachments(attachments),
	};
}

/** Persist the active welcome-screen draft text and attachment chips. */
export function writeWelcomeDraft(text: string, attachments: readonly ComposerAttachment[]): void {
	const next: WelcomeDraftSnapshot = {
		text,
		attachments: cloneAttachments(attachments),
	};
	draftCache = next;
	persistDraftToStorage(next);
}

/** Clear the active welcome-screen draft after launch or explicit reset. */
export function clearWelcomeDraft(): void {
	draftCache = { text: "", attachments: [] };
	persistDraftToStorage(draftCache);
}

/** Stash the just-submitted welcome prompt and chips for lossless rollback if launch fails or cancels. */
export function stageWelcomeLaunch(snapshot: {
	text: string;
	attachments: readonly ComposerAttachment[];
	pendingSessionId?: string | null;
}): void {
	stagedLaunch = {
		text: snapshot.text,
		attachments: cloneAttachments(snapshot.attachments),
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
	};
	draftCache = restored;
	persistDraftToStorage(restored);
	for (const listener of restoreListeners) {
		listener({
			text: restored.text,
			attachments: cloneAttachments(restored.attachments),
		});
	}
	return {
		text: restored.text,
		attachments: cloneAttachments(restored.attachments),
	};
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
