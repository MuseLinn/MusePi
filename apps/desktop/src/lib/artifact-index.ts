import type { RpcClient } from "@musepi/client-core";
import { collectTurnReviews } from "@musepi/client-core/src/components/transcript/turn-files";
import type { SessionEntry } from "@musepi/pi-wire";
import { useCallback, useEffect, useState } from "react";
/** One scanned artifact (daemon artifact.list → WorkspaceArtifact).
 *  Defined here, with the scan hooks, so the file pane's manifest awareness
 *  and the artifacts plugin's panel/page read the same shape — a second
 *  local definition in either consumer is how the preview surfaces drift
 *  into disagreeing about what an artifact is. */
export interface ArtifactRow {
	dir: string;
	dirName: string;
	title: string;
	entry: string;
	kind: string;
	renderer: string;
	exports?: string[];
	description?: string;
	errors?: string[];
}

/**
 * The workspace's artifact manifests, indexed for the file pane.
 *
 * The artifacts panel owns the discovery UI; the file pane needs the same scan
 * to answer a different question about the same files: "is the file I am about
 * to preview part of a declared artifact, and what does its manifest say". Both
 * surfaces read the one daemon scan (`artifact.list`), which is also where the
 * manifest validation lives — the GUI never re-guesses the manifest shape.
 *
 * The index is keyed by the manifest's directory with a `/`-separated relative
 * path, matching what the daemon reports, so a file's path resolves against it
 * without a second normalization rule.
 *
 * A failed scan is reported as an empty index rather than an error: the file
 * pane previews files with or without manifests, and a scan that could not run
 * must not take the pane's primary purpose down with it. The artifacts panel,
 * whose whole subject is the scan, surfaces its own failure there.
 */
export function useArtifactIndex(
	rpc: RpcClient | null,
	cwd: string,
): {
	/** Manifest directory → artifact. Empty when the scan failed or found none. */
	byDir: Map<string, ArtifactRow>;
	loading: boolean;
} {
	const [artifacts, setArtifacts] = useState<ArtifactRow[]>([]);
	const [loading, setLoading] = useState(false);

	const reload = useCallback(() => {
		if (!rpc || !cwd) return;
		setLoading(true);
		rpc.request<{ artifacts: ArtifactRow[] }>("artifact.list", { cwd })
			.then(res => {
				setArtifacts(res?.artifacts ?? []);
				setLoading(false);
			})
			.catch(() => {
				setArtifacts([]);
				setLoading(false);
			});
	}, [rpc, cwd]);

	useEffect(() => {
		reload();
	}, [reload]);

	const byDir = new Map<string, ArtifactRow>();
	for (const artifact of artifacts) byDir.set(artifact.dir, artifact);
	return { byDir, loading };
}

/**
 * Find the artifact a file belongs to, if any.
 *
 * A file is part of an artifact when it sits inside the manifest's directory —
 * which includes the entry file itself and any asset the entry references. The
 * walk checks each ancestor from the file upward, so a file three levels under
 * the manifest still resolves.
 *
 * @param filePath - the file's workspace-relative path (`/`-separated).
 * @param byDir - the index from {@link useArtifactIndex}.
 * @returns the owning artifact, or `undefined` when the file is outside every
 * manifest directory.
 */
/** One workspace scan (`artifact.list`): the panel and the page read the
 *  same result through this hook, so discovery, truncation and failure
 *  surface identically in both. A failed scan is an error the caller
 *  shows — unlike the file pane's index, whose subject is files. */
export interface ArtifactScan {
	rootPath: string;
	truncated: boolean;
	artifacts: ArtifactRow[];
}

export function useArtifactScan(
	rpc: RpcClient | null,
	cwd: string | undefined,
): {
	scan: ArtifactScan | null;
	loading: boolean;
	error: string | null;
	reload(): void;
} {
	const [scan, setScan] = useState<ArtifactScan | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const reload = useCallback((): void => {
		if (!rpc || !cwd) return;
		setLoading(true);
		setError(null);
		void rpc
			.request<ArtifactScan>("artifact.list", { cwd })
			.then(res => setScan(res))
			.catch((err: unknown) => {
				setError(err instanceof Error ? err.message : String(err));
				setScan(null);
			})
			.finally(() => setLoading(false));
	}, [rpc, cwd]);
	useEffect(() => {
		setScan(null);
		setError(null);
		reload();
	}, [reload]);
	return { scan, loading, error, reload };
}

/** Entry-file reader for the artifact viewer (`artifact.read`), shared by
 *  the right panel and the library page. Opening a new artifact clears the
 *  previous content first, so a slow read never paints the old entry under
 *  the new title. */
export function useArtifactContent(
	rpc: RpcClient | null,
	cwd: string | undefined,
): {
	content: { text: string; truncated: boolean } | null;
	contentError: string | null;
	open(artifact: ArtifactRow): void;
	clear(): void;
} {
	const [content, setContent] = useState<{ text: string; truncated: boolean } | null>(null);
	const [contentError, setContentError] = useState<string | null>(null);
	const clear = useCallback((): void => {
		setContent(null);
		setContentError(null);
	}, []);
	const open = useCallback(
		(artifact: ArtifactRow): void => {
			if (!rpc || !cwd) return;
			setContent(null);
			setContentError(null);
			void rpc
				.request<{ text?: string; truncated?: boolean; error?: string }>("artifact.read", {
					cwd,
					dir: artifact.dir,
					entry: artifact.entry,
				})
				.then(res => {
					if (res?.error) setContentError(res.error);
					else setContent({ text: res?.text ?? "", truncated: res?.truncated === true });
				})
				.catch((err: unknown) => setContentError(err instanceof Error ? err.message : String(err)));
		},
		[rpc, cwd],
	);
	return { content, contentError, open, clear };
}

/** One file the current chat produced (a session artifact): the turn-files
 *  aggregation the transcript cards render, widened to the whole session. */
export interface SessionArtifactFile {
	path: string;
	added: number;
	removed: number;
	hasDiff: boolean;
}

/**
 * Every file this session produced, newest turn first, one row per path
 * (the last write wins — the same final-state rule as the turn cards).
 * Derived from the entries the transcript already holds; there is no
 * session-artifact RPC, and inventing one to mirror a pure derivation
 * would give the panel a second source of truth.
 */
export function sessionArtifactFiles(entries: readonly SessionEntry[]): SessionArtifactFile[] {
	const seen = new Set<string>();
	const files: SessionArtifactFile[] = [];
	const reviews = collectTurnReviews(entries);
	for (let i = reviews.length - 1; i >= 0; i -= 1) {
		for (const file of reviews[i]!.files) {
			if (seen.has(file.path)) continue;
			seen.add(file.path);
			files.push({ path: file.path, added: file.added, removed: file.removed, hasDiff: file.hasDiff });
		}
	}
	return files;
}

export function owningArtifact(filePath: string, byDir: Map<string, ArtifactRow>): ArtifactRow | undefined {
	const normalized = filePath.replace(/\\/g, "/");
	let current = normalized;
	for (;;) {
		const hit = byDir.get(current);
		if (hit) return hit;
		const cut = current.lastIndexOf("/");
		if (cut === -1) return undefined;
		current = current.slice(0, cut);
	}
}
