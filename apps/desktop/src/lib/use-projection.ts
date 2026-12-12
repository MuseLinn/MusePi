/**
 * Key-addressed projection reader over a GUI session store.
 *
 * The store receives host-computed whole values (`kind:"projection"` frames
 * plus the resume baseline). Components subscribe by key; `undefined` is the
 * uniform "no value yet" state, never a fabricated zero.
 */

import type { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { useCallback, useSyncExternalStore } from "react";

export function useSessionProjection<T>(store: GuiSessionStore | null | undefined, key: string): T | undefined {
	const subscribe = useCallback((listener: () => void) => (store ? store.subscribe(listener) : () => {}), [store]);
	const getSnapshot = useCallback(() => store?.getSnapshot().projections.get(key) as T | undefined, [store, key]);
	return useSyncExternalStore(subscribe, getSnapshot, () => undefined);
}
