/**
 * Connection lifecycle for the shell: which transport is live, how it is
 * replaced, and how it comes back.
 *
 * This lived inline in `App`, where it grew into nine refs and five callbacks
 * interleaved with session selection and panel routing — every new entry point
 * (deep link, QR scan, saved host, rejoin, health recovery) edited the same
 * function. The rules below are the whole contract; nothing here renders.
 *
 *  - **One connection per link.** `connect` is reached both from the socket's
 *    own retry and from the shell's `online` handler. When both fire, the
 *    arriving `online` used to replace the client that was already
 *    reconnecting, and `setClient` closes the previous one — a closed client
 *    ends in `reconnecting` with `reason=closed`, which has no way back.
 *  - **Generation.** A slow probe (daemon config, saved hosts) must never win
 *    over a connection the user started while it was in flight, so each
 *    connect bumps a counter and the probes compare against it.
 *  - **Restore is opt-out.** `leave()` is the only thing that disables it.
 */
import { useCallback, useRef, useState } from "react";
import { PeerClient } from "./client";
import { HostClient } from "./host-client";
import { rememberHost } from "./hosts";
import { cacheMorphRects, stageLeavingScene } from "./scene-morph";

export type PeerLink = string | null;

/** What a peer remembers to rejoin on its own: the share link and the name. */
export interface PeerCreds {
	link: string;
	name: string;
}

/** Saved display name for a peer; the platform's own default when unset. */
export function storedName(nameKey: string): string {
	try {
		return localStorage.getItem(nameKey) ?? "peer";
	} catch {
		return "peer";
	}
}

/** Deep link = everything after the FIRST `#`. Legacy links carry a second `#`
 *  inside the fragment, so splitting on the last one loses the room key. */
export function hashLink(): PeerLink {
	const href = window.location.href;
	const index = href.indexOf("#");
	if (index < 0 || index + 1 >= href.length) return null;
	return href.slice(index + 1);
}

/**
 * Parse a direct daemon WebSocket link (`ws://...`, `wss://...`, or
 * `musepi-host://host[:port][/path][?token=...]`). Returns `null` for collab
 * room links so existing peer links continue routing through `PeerClient`.
 */
export function parseDirectHostLink(raw: string): { wsUrl: string; token?: string } | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (/^wss?:\/\//i.test(trimmed)) {
		try {
			const parsed = new URL(trimmed);
			const token = parsed.searchParams.get("token")?.trim() || undefined;
			parsed.searchParams.delete("token");
			// Collab relay links carry `/r/<roomId>` — leave those to PeerClient.
			if (/^\/r\/[A-Za-z0-9_-]{10,64}/.test(parsed.pathname)) return null;
			return { wsUrl: parsed.toString(), ...(token ? { token } : {}) };
		} catch {
			return null;
		}
	}
	if (/^musepi-host:\/\//i.test(trimmed)) {
		try {
			const parsed = new URL(trimmed.replace(/^musepi-host:\/\//i, "https://"));
			const token = parsed.searchParams.get("token")?.trim() || undefined;
			parsed.searchParams.delete("token");
			const isLocal =
				parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
			const proto = isLocal ? "ws:" : "wss:";
			const pathname = parsed.pathname === "/" ? "/ws" : parsed.pathname;
			const search = parsed.search;
			return { wsUrl: `${proto}//${parsed.host}${pathname}${search}`, ...(token ? { token } : {}) };
		} catch {
			return null;
		}
	}
	return null;
}

/**
 * Subscribe once to a direct `HostClient` and persist it via `rememberHost`
 * when its first `"live"` or `"workspace"` snapshot arrives for the matching
 * generation. Unsubscribes immediately on persist, stale generation, or end.
 */
export function bindHostClientOnReady(
	client: HostClient,
	generation: number,
	currentGeneration: () => number,
	link: string,
	name: string,
	remember: (link: string, name: string) => Promise<unknown> = rememberHost,
): () => void {
	let done = false;
	const check = (): void => {
		if (done) return;
		if (generation !== currentGeneration()) {
			done = true;
			unsub();
			return;
		}
		const phase = client.getSnapshot().phase;
		if (phase === "live" || phase === "workspace") {
			done = true;
			unsub();
			void remember(link, name);
			return;
		}
		if (phase === "ended") {
			done = true;
			unsub();
		}
	};
	const unsub = client.subscribe(check);
	check();
	return () => {
		done = true;
		unsub();
	};
}

export interface UseConnectionOptions {
	/** Storage key for the peer's display name. */
	nameKey: string;
}

export interface ConnectOptions {
	/** Tear down and rebuild the socket even when dialing the same link. */
	forceReconnect?: boolean;
}

export interface Connection {
	client: PeerClient | HostClient | null;
	connectError: string | null;
	/** Previously working host saved when attempting a different link, for one-tap return. */
	previousHost: PeerCreds | null;
	/** Alias for `previousHost`. */
	returnHost: PeerCreds | null;
	connect(link: string, name: string, options?: ConnectOptions): void;
	connectHost(wsUrl: string, token?: string): void;
	returnToPreviousHost(): void;
	leave(): void;
	rejoin(): void;
	/**
	 * Live handles the shell's bootstrap probes read. Exposed rather than
	 * threaded through callbacks because the probes compare a generation taken
	 * BEFORE an await against the current one.
	 */
	refs: ConnectionRefs;
}

export interface ConnectionRefs {
	client: { current: PeerClient | HostClient | null };
	creds: { current: PeerCreds | null };
	host: { current: { wsUrl: string; token?: string } | null };
	autoRestore: { current: boolean };
	generation: { current: number };
}

export function useConnection({ nameKey }: UseConnectionOptions): Connection {
	const [client, setClient] = useState<PeerClient | HostClient | null>(null);
	const [connectError, setConnectError] = useState<string | null>(null);
	const [previousHost, setPreviousHost] = useState<PeerCreds | null>(null);
	// Latest-ref mirrors: the callbacks are memoized so the bootstrap effects do
	// not re-run on every client change, which means they cannot close over
	// `client` or the credentials.
	const clientRef = useRef<PeerClient | HostClient | null>(null);
	clientRef.current = client;
	const credsRef = useRef<PeerCreds | null>(null);
	const hostRef = useRef<{ wsUrl: string; token?: string } | null>(null);
	const lastWorkingCredsRef = useRef<PeerCreds | null>(null);
	const previousHostRef = useRef<PeerCreds | null>(null);
	const generationRef = useRef(0);
	const autoRestoreRef = useRef(true);

	const updatePreviousHost = useCallback((next: PeerCreds | null): void => {
		previousHostRef.current = next;
		setPreviousHost(next);
	}, []);

	// ConnectScreen → session morph. Only when the connect screen is the visible
	// scene (a server switch or rejoin happens inside the session view and must
	// not flash a collapsing card). Staged synchronously, before the commit, so
	// the next paint already shows it.
	const stageConnectMorph = useCallback((): void => {
		if (clientRef.current !== null) return;
		const root = document.querySelector<HTMLElement>(".sh-connect");
		if (!root) return;
		cacheMorphRects(document);
		stageLeavingScene(root);
	}, []);

	const connect = useCallback(
		(link: string, name: string, options?: ConnectOptions): void => {
			const forceReconnect = options?.forceReconnect === true;
			const current = clientRef.current;
			// Record the last working host before switching to a different link so a
			// failed connection attempt can offer one-tap return.
			const lastWorking = lastWorkingCredsRef.current;
			if (lastWorking && lastWorking.link !== link) {
				updatePreviousHost(lastWorking);
			}
			// Direct daemon host links route straight to the unified JSON-RPC HostClient.
			const direct = parseDirectHostLink(link);
			if (direct) {
				if (
					!forceReconnect &&
					current instanceof HostClient &&
					credsRef.current?.link === link &&
					current.getSnapshot().phase !== "ended"
				) {
					return;
				}
				const generation = ++generationRef.current;
				autoRestoreRef.current = true;
				const next = new HostClient(direct.wsUrl, direct.token);
				bindHostClientOnReady(
					next,
					generation,
					() => generationRef.current,
					link,
					name,
					async (savedLink, savedName) => {
						lastWorkingCredsRef.current = { link: savedLink, name: savedName };
						updatePreviousHost(null);
						return rememberHost(savedLink, savedName);
					},
				);
				next.connect();
				try {
					localStorage.setItem(nameKey, name);
				} catch {
					// storage unavailable (private mode) — non-fatal
				}
				hostRef.current = { wsUrl: direct.wsUrl, token: direct.token };
				credsRef.current = { link, name };
				setConnectError(null);
				stageConnectMorph();
				clientRef.current = next;
				setClient(prev => {
					prev?.close();
					return next;
				});
				return;
			}
			// One connection per link unless explicitly force-reconnecting (health recovery / rejoin).
			if (
				!forceReconnect &&
				current instanceof PeerClient &&
				credsRef.current?.link === link &&
				current.getSnapshot().phase !== "ended"
			) {
				return;
			}
			const generation = ++generationRef.current;
			autoRestoreRef.current = true;
			// WebCrypto only exists in secure contexts (https or localhost). On
			// plain http (a LAN IP) the peer degrades to plaintext mode — no E2E
			// sealing, but also no self-signed-cert warning to dismiss.
			const plaintext = typeof crypto === "undefined" || !crypto.subtle;
			let next: PeerClient;
			try {
				next = new PeerClient(link, name, { plaintext });
			} catch (err) {
				setConnectError(err instanceof Error ? err.message : String(err));
				return;
			}
			// A failed connect leaves the connect screen up — no morph.
			stageConnectMorph();
			// Save only a welcomed host. A late welcome from a replaced client
			// must not overwrite the user's newer connection or URL.
			next.onWelcome = (): void => {
				if (generation !== generationRef.current) return;
				lastWorkingCredsRef.current = { link, name };
				updatePreviousHost(null);
				void rememberHost(link, name, undefined, { preferredAddress: next.routeAddress ?? undefined });
				try {
					window.location.hash = link;
				} catch {
					// non-fatal
				}
			};
			next.connect();
			try {
				localStorage.setItem(nameKey, name);
			} catch {
				// storage unavailable (private mode) — non-fatal
			}
			credsRef.current = { link, name };
			hostRef.current = null;
			clientRef.current = next;
			setConnectError(null);
			setClient(prev => {
				prev?.close();
				return next;
			});
		},
		[stageConnectMorph, nameKey, updatePreviousHost],
	);

	/** Host mode: the serving daemon's own session (compat shell). No collab
	 *  link and no E2E — the daemon's WS is loopback and token-gated. */
	const connectHost = useCallback(
		(wsUrl: string, token?: string): void => {
			++generationRef.current;
			autoRestoreRef.current = true;
			const next = new HostClient(wsUrl, token);
			next.connect();
			hostRef.current = { wsUrl, token };
			credsRef.current = null;
			setConnectError(null);
			stageConnectMorph();
			clientRef.current = next;
			setClient(prev => {
				prev?.close();
				return next;
			});
		},
		[stageConnectMorph],
	);

	const returnToPreviousHost = useCallback((): void => {
		const target = previousHostRef.current;
		if (!target) return;
		updatePreviousHost(null);
		connect(target.link, target.name, { forceReconnect: true });
	}, [connect, updatePreviousHost]);

	const leave = useCallback((): void => {
		++generationRef.current;
		autoRestoreRef.current = false;
		clientRef.current = null;
		setClient(prev => {
			prev?.close();
			return null;
		});
		hostRef.current = null;
		credsRef.current = null;
		lastWorkingCredsRef.current = null;
		updatePreviousHost(null);
		setConnectError(null);
		history.replaceState(null, "", window.location.pathname + window.location.search);
	}, [updatePreviousHost]);

	const rejoin = useCallback((): void => {
		const creds = credsRef.current;
		if (creds) {
			connect(creds.link, creds.name, { forceReconnect: true });
			return;
		}
		const host = hostRef.current;
		if (host) {
			connectHost(host.wsUrl, host.token);
		}
	}, [connect, connectHost]);

	return {
		client,
		connectError,
		previousHost,
		returnHost: previousHost,
		connect,
		connectHost,
		returnToPreviousHost,
		leave,
		rejoin,
		refs: {
			client: clientRef,
			creds: credsRef,
			host: hostRef,
			autoRestore: autoRestoreRef,
			generation: generationRef,
		},
	};
}
