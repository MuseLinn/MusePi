import type { RpcClient } from "@musepi/client-core";
import type { LibraryListParams, LibraryListResult } from "@musepi/library";

/**
 * Typed RPC helpers for the shared library components (W476/W477).
 *
 * The imperative calls re-export W473's `@musepi/client-core/src/lib/library`
 * helpers — one implementation for reading and mutating apps across the
 * page, the bot panel and the dialogs. Only `libraryList` lives here: the
 * page's promise-returning loader needs a plain RPC call (W473's
 * `useLibraryList` hook is built for effect-driven fetch/reload) so a save
 * mutation can await the refreshed catalogue before selecting the new app.
 */
export {
	libraryAppRemove,
	libraryAppRename,
	libraryAppSave,
	libraryAppSetPinnedRev,
	libraryAppUpdate,
	libraryRead,
} from "@musepi/client-core/src/lib/library";

export function libraryList(rpc: RpcClient, params: LibraryListParams = {}): Promise<LibraryListResult> {
	return rpc.request<LibraryListResult>("library.list", params as Record<string, unknown>);
}
