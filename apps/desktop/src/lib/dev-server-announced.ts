import { useSyncExternalStore } from "react";

/** URLs a project's own dev command printed, keyed by workspace directory.
 *
 *  This is the terminal's half of dev-server discovery: the command knows the
 *  exact path it serves (`/app`, a preview host) while a port scan can only
 *  report an origin. Kept in module state rather than React state because two
 *  separate surfaces write (the header's dev runner) and read (the browser
 *  start page), and they are not in one tree. */
const announcedByDirectory = new Map<string, readonly string[]>();
const listeners = new Set<() => void>();
const EMPTY: readonly string[] = [];

function emit(): void {
	for (const listener of listeners) listener();
}

const normalize = (directory: string): string => directory.trim().replace(/\\/g, "/").replace(/\/+$/, "");

/** Record every http(s) URL seen in a dev command's output for one directory.
 *  Replaces the previous set: a restarted server usually prints a new port, and
 *  a stale announcement would keep offering a URL nothing serves. */
export function setAnnouncedDevServers(directory: string, urls: readonly string[]): void {
	const key = normalize(directory);
	if (!key) return;
	if (urls.length === 0) {
		if (!announcedByDirectory.delete(key)) return;
	} else {
		announcedByDirectory.set(key, [...urls]);
	}
	emit();
}

export function clearAnnouncedDevServers(directory: string): void {
	if (announcedByDirectory.delete(normalize(directory))) emit();
}

export function getAnnouncedDevServers(directory: string): readonly string[] {
	return announcedByDirectory.get(normalize(directory)) ?? EMPTY;
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Reactive read for the browser start page; `EMPTY` is a stable identity so a
 *  directory with no announcements does not re-render on every store change. */
export function useAnnouncedDevServers(directory: string): readonly string[] {
	return useSyncExternalStore(
		subscribe,
		() => getAnnouncedDevServers(directory),
		() => EMPTY,
	);
}

/** Every http(s) URL in one chunk of terminal output, de-duplicated in order. */
export function urlsInTerminalOutput(data: string): string[] {
	const matches = data.match(/https?:\/\/[^\s<>"'`)\]}]+/g) ?? [];
	return [...new Set(matches)];
}
