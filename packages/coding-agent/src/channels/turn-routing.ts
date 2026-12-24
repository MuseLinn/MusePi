export interface ChannelReplyTarget {
	kind: string;
	from: string;
	messageId?: string;
	threadId?: string;
}

export function peerKeyOfTarget(target: { kind: string; from: string }): string {
	return `${target.kind}:${target.from}`;
}

interface ImChannelDisplayContextLike {
	kind: "im-channel";
	channel: string;
	peerId?: string;
	messageId?: string;
	threadId?: string;
}

function isImChannelEntry(entry: unknown): entry is ImChannelDisplayContextLike {
	return (
		entry !== null &&
		typeof entry === "object" &&
		(entry as { kind?: unknown }).kind === "im-channel" &&
		typeof (entry as { channel?: unknown }).channel === "string"
	);
}

function extractTargetsFromUserMessage(message: unknown): ChannelReplyTarget[] {
	if (!message || typeof message !== "object" || (message as { role?: unknown }).role !== "user") {
		return [];
	}
	const raw = (message as { displayContext?: unknown }).displayContext;
	if (!raw) return [];
	const entries = Array.isArray(raw) ? raw : [raw];
	const targets: ChannelReplyTarget[] = [];
	for (const entry of entries) {
		if (!isImChannelEntry(entry)) continue;
		const peerId = typeof entry.peerId === "string" && entry.peerId.trim() ? entry.peerId.trim() : undefined;
		if (!peerId) continue;
		targets.push({
			kind: entry.channel,
			from: peerId,
			...(typeof entry.messageId === "string" && entry.messageId ? { messageId: entry.messageId } : {}),
			...(typeof entry.threadId === "string" && entry.threadId ? { threadId: entry.threadId } : {}),
		});
	}
	return targets;
}

/** Extract deduplicated IM reply targets from user messages in a turn payload. */
export function extractImChannelTargetsFromMessages(messages: readonly unknown[]): ChannelReplyTarget[] {
	const deduped = new Map<string, ChannelReplyTarget>();
	for (const message of messages) {
		for (const target of extractTargetsFromUserMessage(message)) {
			deduped.set(peerKeyOfTarget(target), target);
		}
	}
	return [...deduped.values()];
}

function hasAnyUserMessage(messages: readonly unknown[]): boolean {
	return messages.some(
		message => message !== null && typeof message === "object" && (message as { role?: unknown }).role === "user",
	);
}

function mergeTarget(existing: ChannelReplyTarget | undefined, incoming: ChannelReplyTarget): ChannelReplyTarget {
	if (!existing) return { ...incoming };
	return {
		kind: incoming.kind,
		from: incoming.from,
		...((incoming.messageId ?? existing.messageId) ? { messageId: incoming.messageId ?? existing.messageId } : {}),
		...((incoming.threadId ?? existing.threadId) ? { threadId: incoming.threadId ?? existing.threadId } : {}),
	};
}

/** Tracks per-turn IM reply targets per session so local Desktop/Web/Mobile/TUI/Voice
 *  turns never leak typing indicators, streaming previews, approval cards, or final
 *  assistant replies into bound IM channels. */
export class ChannelTurnRouter {
	readonly #activeTargets = new Map<string, Map<string, ChannelReplyTarget>>();
	readonly #queuedTargets = new Map<string, Map<string, ChannelReplyTarget>>();

	recordInboundTurn(sessionId: string, target: ChannelReplyTarget, sessionBusy: boolean): void {
		const key = peerKeyOfTarget(target);
		if (!sessionBusy) {
			this.#activeTargets.set(sessionId, new Map([[key, { ...target }]]));
			return;
		}
		const active = this.#activeTargets.get(sessionId);
		if (active && active.size > 0) {
			active.set(key, mergeTarget(active.get(key), target));
			return;
		}
		const queued = this.#queuedTargets.get(sessionId) ?? new Map<string, ChannelReplyTarget>();
		queued.set(key, mergeTarget(queued.get(key), target));
		this.#queuedTargets.set(sessionId, queued);
	}

	beginLocalTurn(sessionId: string, sessionBusy: boolean): void {
		if (sessionBusy) return;
		this.#activeTargets.delete(sessionId);
	}

	onAgentStart(sessionId: string): void {
		const active = this.#activeTargets.get(sessionId);
		if (active && active.size > 0) return;
		const queued = this.#queuedTargets.get(sessionId);
		if (!queued || queued.size === 0) return;
		this.#activeTargets.set(sessionId, new Map(queued));
		this.#queuedTargets.delete(sessionId);
	}

	activeTargets(sessionId: string): ChannelReplyTarget[] {
		const active = this.#activeTargets.get(sessionId);
		return active ? [...active.values()].map(target => ({ ...target })) : [];
	}

	resolveAndClearTurnTargets(sessionId: string, eventMessages: readonly unknown[]): ChannelReplyTarget[] {
		const active = this.#activeTargets.get(sessionId);
		const queued = this.#queuedTargets.get(sessionId);
		const explicitTargets = extractImChannelTargetsFromMessages(eventMessages);

		// Case 1: turn messages explicitly name originating IM peer(s).
		if (explicitTargets.length > 0) {
			const resolved = explicitTargets.map(target => {
				const key = peerKeyOfTarget(target);
				const fresher = active?.get(key) ?? queued?.get(key);
				if (active) active.delete(key);
				if (queued) queued.delete(key);
				return mergeTarget(target, fresher ?? target);
			});
			if (active && active.size === 0) this.#activeTargets.delete(sessionId);
			if (queued && queued.size === 0) this.#queuedTargets.delete(sessionId);
			return resolved;
		}

		// Case 2: turn has user message(s), none from an IM channel → purely local turn.
		if (hasAnyUserMessage(eventMessages)) {
			this.#activeTargets.delete(sessionId);
			return [];
		}

		// Case 3: no user message in eventMessages (continuation/resume/channel trigger).
		const fallback = active ? [...active.values()].map(target => ({ ...target })) : [];
		this.#activeTargets.delete(sessionId);
		return fallback;
	}

	clearSession(sessionId: string): void {
		this.#activeTargets.delete(sessionId);
		this.#queuedTargets.delete(sessionId);
	}
}
