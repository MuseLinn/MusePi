import type { DevServerListener } from "./electron";

/** A candidate the browser start page can offer.
 *
 *  `announced` marks a URL the project's own dev command printed — it is
 *  preferred over a scanned port because the terminal knows the exact path
 *  (`/app`, a preview host) while a port scan can only guess the origin. */
export interface DevServerCandidate {
	url: string;
	port: number;
	announced: boolean;
	command?: string;
	directory?: string;
	/** Work folder the server belongs to, as the folder's own name. */
	folderName?: string | null;
	/** A scanned server outside every known folder — hidden by default, because
	 *  a machine-wide port list is mostly other people's software. */
	outsideWork?: boolean;
	/** Main judged the listening process to be a dev runtime. */
	likelyDev?: boolean;
}

export interface WorkFolder {
	path: string;
	projectPath: string;
}

const portOf = (url: string): number | null => {
	try {
		const parsed = new URL(url);
		const port = Number.parseInt(parsed.port || (parsed.protocol === "https:" ? "443" : "80"), 10);
		return Number.isInteger(port) && port > 0 ? port : null;
	} catch {
		return null;
	}
};

/**
 * Merge what the terminal announced with what the port scan found, keyed by
 * port so one server never appears twice: the announced URL wins its port and
 * is flagged, and anything scanned that the terminal did not mention is kept.
 * A failed scan still lists the announced URLs — the terminal is evidence even
 * when the OS table is unreadable.
 */
export function mergeDevServerCandidates({
	announced,
	discovered,
}: {
	announced: readonly string[];
	discovered: readonly DevServerListener[] | null;
}): DevServerCandidate[] {
	const announcedByPort = new Map<number, string>();
	for (const url of announced) {
		const port = portOf(url);
		if (port !== null && !announcedByPort.has(port)) announcedByPort.set(port, url);
	}

	if (discovered === null) {
		return [...announcedByPort.entries()]
			.map(([port, url]) => ({ url, port, announced: true }))
			.sort((left, right) => left.port - right.port);
	}

	const merged: DevServerCandidate[] = discovered.map(server => {
		const announcedUrl = announcedByPort.get(server.port);
		return {
			url: announcedUrl ?? server.url,
			port: server.port,
			announced: announcedUrl !== undefined,
			...(server.command ? { command: server.command } : {}),
			...(server.directory ? { directory: server.directory } : {}),
			...(server.likelyDev ? { likelyDev: true } : {}),
		};
	});
	// An announced URL on a port the scan did not report (the scan can miss a
	// process it lacks permission for) still belongs in the list.
	for (const [port, url] of announcedByPort) {
		if (!merged.some(candidate => candidate.port === port)) merged.push({ url, port, announced: true });
	}
	return merged.sort((left, right) => {
		if (left.announced !== right.announced) return left.announced ? -1 : 1;
		return left.port - right.port;
	});
}

const normalize = (value: string): string => value.replace(/\\/g, "/").replace(/\/+$/, "");

const contains = (folder: string, target: string): boolean =>
	target === folder || target.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

const innermostFolder = (folders: readonly WorkFolder[], target: string | null): WorkFolder | null => {
	if (!target) return null;
	let best: WorkFolder | null = null;
	for (const folder of folders) {
		if (contains(folder.path, target) && (!best || folder.path.length > best.path.length)) best = folder;
	}
	return best;
};

const lastSegment = (value: string): string => value.slice(value.lastIndexOf("/") + 1) || value;

/**
 * Name each candidate's folder and rank it for display: announced first, then
 * servers under the folder the panel is showing, then servers in the same
 * project (a worktree), then everything else — the last group ordered so a
 * process main recognised as a dev runtime comes before the machine's other
 * software.
 *
 * "Outside the work" means the row cannot be attributed to the current project,
 * which on Windows is every scanned row (no OS command there reports a
 * process's cwd). A machine-wide port list must not be presented as the
 * project's own servers, so those rows are the disclosure below the list rather
 * than the list itself.
 */
export function placeDevServerCandidates({
	candidates,
	folders,
	directory,
}: {
	candidates: readonly DevServerCandidate[];
	folders: readonly WorkFolder[];
	directory: string;
}): DevServerCandidate[] {
	const known = folders.flatMap(folder => {
		const path = normalize(folder.path);
		const projectPath = normalize(folder.projectPath);
		return path && projectPath ? [{ path, projectPath }] : [];
	});
	const panelPath = normalize(directory);
	const current = panelPath
		? { path: panelPath, projectPath: innermostFolder(known, panelPath)?.projectPath ?? panelPath }
		: null;
	const all = current ? [...known, current] : known;

	return candidates
		.map(candidate => {
			const serverDirectory = candidate.directory ? normalize(candidate.directory) : null;
			const folder = innermostFolder(all, serverDirectory);
			const rank = candidate.announced
				? 0
				: folder && current && folder.path === current.path
					? 1
					: folder && current && folder.projectPath === current.projectPath
						? 2
						: 3;
			return {
				rank,
				// Within the unattributed group only: a dev runtime first.
				devFirst: candidate.likelyDev ? 0 : 1,
				server: {
					...candidate,
					folderName: folder ? lastSegment(folder.path) : null,
					outsideWork: !candidate.announced && folder === null,
				},
			};
		})
		.sort(
			(left, right) =>
				left.rank - right.rank || left.devFirst - right.devFirst || left.server.port - right.server.port,
		)
		.map(entry => entry.server);
}

const HIDDEN_KEY = "musepi-browser-hidden-dev-ports";

/** Storage can be absent (unit tests, a locked-down renderer); every reader and
 *  writer below degrades to "nothing hidden" rather than throwing. */
const storage = (): Storage | null => (typeof localStorage === "undefined" ? null : localStorage);

/** Ports the user dismissed from the start page, per workspace directory, so a
 *  long-lived server they do not care about stops reappearing on every poll. */
export function readHiddenDevServerPorts(directory: string): number[] {
	try {
		const raw = storage()?.getItem(HIDDEN_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const ports = parsed[directory];
		return Array.isArray(ports) ? ports.filter((port): port is number => Number.isInteger(port)) : [];
	} catch {
		return [];
	}
}

export function hideDevServerPort(directory: string, port: number): void {
	const store = storage();
	if (!store) return;
	try {
		const raw = store.getItem(HIDDEN_KEY);
		const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
		const existing = Array.isArray(parsed[directory]) ? parsed[directory] : [];
		if (existing.includes(port)) return;
		parsed[directory] = [...existing, port].sort((left, right) => left - right);
		store.setItem(HIDDEN_KEY, JSON.stringify(parsed));
	} catch {
		// Storage unavailable: the row simply stays visible.
	}
}

export function clearHiddenDevServerPorts(directory: string): void {
	const store = storage();
	if (!store) return;
	try {
		const raw = store.getItem(HIDDEN_KEY);
		if (!raw) return;
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		if (!parsed[directory]) return;
		delete parsed[directory];
		store.setItem(HIDDEN_KEY, JSON.stringify(parsed));
	} catch {
		// Nothing to clear.
	}
}
