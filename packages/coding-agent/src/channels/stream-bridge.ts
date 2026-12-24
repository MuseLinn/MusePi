import type { ChannelKind, ChannelStreamOptions, ChannelStreamSession } from "./types";

export interface StreamPeer {
	kind: string;
	from: string;
	messageId?: string;
	threadId?: string;
}

export interface StreamPeerProvider {
	peersFor(sessionId: string): StreamPeer[];
}

export interface StreamTransport {
	openStream(kind: ChannelKind, opts: ChannelStreamOptions): Promise<ChannelStreamSession | null>;
}

interface PeerStreamState {
	peerKey: string;
	session: ChannelStreamSession | null;
	opened: boolean;
	failed: boolean;
	queue: Promise<void>;
	sentLen: number;
}

interface SessionStreamState {
	fullText: string;
	peers: Map<string, PeerStreamState>;
	barrier: Promise<void>;
}

function peerKeyOf(peer: { kind: string; from: string }): string {
	return `${peer.kind}:${peer.from}`;
}

/** Coordinates live `message_update` `text_delta` events from `SessionHost`
 *  to bound IM peers whose adapters support `openStream()`. Each peer owns a
 *  serialized promise queue so rapid token deltas never race or reorder, and
 *  `finishTurn()` reports which peers already received the final answer so
 *  the daemon skips duplicate `send()` calls while falling back cleanly for
 *  non-streaming peers or failed streams. */
export class ChannelStreamBridge {
	readonly #peerProvider: StreamPeerProvider;
	readonly #transport: StreamTransport;
	readonly #sessions = new Map<string, SessionStreamState>();

	constructor(peerProvider: StreamPeerProvider, transport: StreamTransport) {
		this.#peerProvider = peerProvider;
		this.#transport = transport;
	}

	onTurnStart(sessionId: string): void {
		this.#sessions.delete(sessionId);
		if (this.#peerProvider.peersFor(sessionId).length === 0) return;
		this.#sessions.set(sessionId, { fullText: "", peers: new Map(), barrier: Promise.resolve() });
	}

	onMessageStart(sessionId: string): void {
		const state = this.#sessions.get(sessionId);
		if (!state) return;
		// When an assistant turn contains tool calls followed by another assistant
		// message, finalize the previous partial message stream before starting a
		// fresh one so the second message never overwrites or races the first.
		if (state.peers.size > 0 && state.fullText.trim()) {
			const prevText = state.fullText;
			const prevPeers = [...state.peers.values()];
			state.peers.clear();
			state.fullText = "";
			state.barrier = Promise.all(
				prevPeers.map(peerState =>
					peerState.queue
						.then(async () => {
							if (peerState.session && !peerState.failed) {
								await peerState.session.finish(prevText).catch(() => {});
							}
						})
						.catch(() => {}),
				),
			).then(() => {});
			return;
		}
		state.fullText = "";
	}

	onTextDelta(sessionId: string, delta: string, fullText?: string): void {
		if (!delta && !fullText) return;
		const peers = this.#peerProvider.peersFor(sessionId);
		if (peers.length === 0) return;
		let state = this.#sessions.get(sessionId);
		if (!state) {
			state = { fullText: "", peers: new Map(), barrier: Promise.resolve() };
			this.#sessions.set(sessionId, state);
		}
		const nextFull = fullText !== undefined ? fullText : state.fullText + delta;
		if (!nextFull.trim()) {
			state.fullText = nextFull;
			return;
		}
		const effectiveDelta = delta || nextFull.slice(state.fullText.length);
		state.fullText = nextFull;

		for (const peer of peers) {
			const key = peerKeyOf(peer);
			let peerState = state.peers.get(key);
			if (!peerState) {
				peerState = {
					peerKey: key,
					session: null,
					opened: false,
					failed: false,
					queue: state.barrier,
					sentLen: 0,
				};
				state.peers.set(key, peerState);
			}
			if (peerState.failed) continue;
			const capturedFull = nextFull;
			const capturedDelta = effectiveDelta;
			peerState.queue = peerState.queue
				.then(async () => {
					if (peerState.failed) return;
					if (!peerState.opened) {
						peerState.opened = true;
						const opened = await this.#transport
							.openStream(peer.kind as ChannelKind, {
								to: peer.from,
								...(peer.messageId ? { replyTo: peer.messageId } : {}),
								...(peer.threadId ? { threadId: peer.threadId } : {}),
							})
							.catch(() => null);
						if (!opened) {
							peerState.failed = true;
							return;
						}
						peerState.session = opened;
					}
					if (!peerState.session) return;
					await peerState.session.update(capturedFull, capturedDelta);
					peerState.sentLen = capturedFull.length;
				})
				.catch(() => {
					peerState.failed = true;
				});
		}
	}

	/** Finalize every active stream for `sessionId`. Returns the set of
	 *  `${kind}:${from}` keys whose final answer was already committed via
	 *  their stream session (caller should skip `send()` for those peers). */
	async finishTurn(sessionId: string, finalText: string, failureText?: string): Promise<Set<string>> {
		const delivered = new Set<string>();
		const state = this.#sessions.get(sessionId);
		this.#sessions.delete(sessionId);
		if (!state || state.peers.size === 0) return delivered;

		await Promise.all(
			[...state.peers.values()].map(async peerState => {
				await peerState.queue.catch(() => {});
				const session = peerState.session;
				if (!session) return;
				if (failureText !== undefined) {
					await session.abort(failureText).catch(() => {});
					return;
				}
				if (peerState.failed) {
					await session.abort().catch(() => {});
					return;
				}
				const text = finalText || state.fullText;
				if (!text.trim()) {
					await session.abort().catch(() => {});
					return;
				}
				try {
					const committed = await session.finish(text);
					if (committed) delivered.add(peerState.peerKey);
				} catch {
					// Fall back to regular send() on stream commit failure.
				}
			}),
		);
		return delivered;
	}
}
