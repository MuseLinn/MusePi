/**
 * Client hooks and RPC helpers for the unified resource library.
 *
 * One list hook plus the imperative read/mutation calls the library page,
 * the bot panel and the all-bots dialog share. Types and category helpers are
 * re-exported from `@musepi/library` so the GUI never keeps a second copy of
 * the item shape or the category vocabulary.
 */
import type { RpcClient } from "@musepi/client-core";
import type {
	LibraryAppMutationResult,
	LibraryAppPinParams,
	LibraryAppRenameParams,
	LibraryAppSaveParams,
	LibraryAppSaveResult,
	LibraryAppUpdateParams,
	LibraryListParams,
	LibraryListResult,
	LibraryReadParams,
	LibraryReadResult,
} from "@musepi/library";
import { useCallback, useEffect, useRef, useState } from "react";

export * from "@musepi/library";

export interface LibraryListState {
	data: LibraryListResult | null;
	loading: boolean;
	error: string | null;
	reload(): void;
}

/**
 * The library catalogue for one scope (`cwd` and/or `botId`) with the active
 * query/category filters. Re-fetches when the rpc client or any filter changes,
 * and exposes `reload()` so a mutation (save / update / pin / rename / remove)
 * or a live `extensions.changed`-style event can refresh the cards.
 *
 * A response from a superseded request (filters changed, reload pressed, or
 * unmounted) never overwrites the current state.
 */
export function useLibraryList(rpc: RpcClient | null | undefined, params: LibraryListParams = {}): LibraryListState {
	const [data, setData] = useState<LibraryListResult | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [revision, setRevision] = useState(0);
	const requestSeq = useRef(0);
	const { cwd, botId, category, query } = params;
	const reload = useCallback(() => setRevision(value => value + 1), []);

	useEffect(() => {
		if (!rpc) {
			requestSeq.current += 1;
			setData(null);
			setLoading(false);
			setError(null);
			return;
		}
		const requestId = ++requestSeq.current;
		const requestParams: Record<string, unknown> = {};
		if (cwd !== undefined) requestParams.cwd = cwd;
		if (botId !== undefined) requestParams.botId = botId;
		if (category !== undefined) requestParams.category = category;
		if (query !== undefined) requestParams.query = query;
		setLoading(true);
		setError(null);
		void rpc.request<LibraryListResult>("library.list", requestParams).then(
			result => {
				if (requestId !== requestSeq.current) return;
				setData(result ?? null);
				setLoading(false);
			},
			(err: unknown) => {
				if (requestId !== requestSeq.current) return;
				setError(err instanceof Error ? err.message : String(err));
				setData(null);
				setLoading(false);
			},
		);
		return () => {
			if (requestSeq.current === requestId) requestSeq.current += 1;
		};
	}, [rpc, cwd, botId, category, query, revision]);

	return { data, loading, error, reload };
}

/** Read one library item (app revision, artifact entry or file preview). */
export function libraryRead(rpc: RpcClient, params: LibraryReadParams): Promise<LibraryReadResult> {
	return rpc.request<LibraryReadResult>("library.read", params);
}

/** Promote or re-snapshot an artifact directory as an app. */
export function libraryAppSave(rpc: RpcClient, params: LibraryAppSaveParams): Promise<LibraryAppSaveResult> {
	return rpc.request<LibraryAppSaveResult>("library.app.save", params);
}

/** Append a new revision of an app from its artifact source, optionally renaming it. */
export function libraryAppUpdate(rpc: RpcClient, params: LibraryAppUpdateParams): Promise<LibraryAppMutationResult> {
	return rpc.request<LibraryAppMutationResult>("library.app.update", params);
}

/** Pin an app to a revision, or pass `null` to follow the newest revision. */
export function libraryAppSetPinnedRev(rpc: RpcClient, params: LibraryAppPinParams): Promise<LibraryAppMutationResult> {
	return rpc.request<LibraryAppMutationResult>("library.app.setPinnedRev", params);
}

/** Rename an app and/or change its description. */
export function libraryAppRename(rpc: RpcClient, params: LibraryAppRenameParams): Promise<LibraryAppMutationResult> {
	return rpc.request<LibraryAppMutationResult>("library.app.rename", params);
}

/** Delete an app and every stored revision. */
export function libraryAppRemove(rpc: RpcClient, params: { id: string }): Promise<{ ok: true }> {
	return rpc.request<{ ok: true }>("library.app.remove", params);
}
