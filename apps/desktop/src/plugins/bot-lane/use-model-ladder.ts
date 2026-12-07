import { useEffect, useState } from "react";
import type { RpcClient } from "@musepi/client-core";

/** What `models.detail` answers about one model's thinking ladder. */
export interface ModelLadder {
	/** The model's supported efforts, lowest first. */
	efforts: string[];
	/** Rungs above this one are unreachable (the model's own cap). */
	ceiling: string | null;
}

/**
 * The thinking ladder of one model selector, read from the daemon.
 *
 * A bot stores its level as a `:level` suffix on its model selector, so the
 * picker needs the ladder of the model it is naming — the catalog rows
 * (`models.listAvailable`) carry only a `reasoning` flag, and `models.detail`
 * is the one read that answers `efforts`.
 *
 * An empty selector (「跟随默认」) has no ladder of its own: the model is
 * decided by the default chain, so the picker must not offer rungs for it. A
 * failed read answers `null` rather than an empty ladder — "we could not ask"
 * and "this model has none" are different, and only the second one means the
 * ladder should disappear.
 */
export function useModelLadder(rpc: RpcClient | null, model: string): ModelLadder | null {
	const [ladder, setLadder] = useState<ModelLadder | null>(null);
	useEffect(() => {
		const selector = model.trim();
		if (!rpc || !selector) {
			setLadder(null);
			return;
		}
		let alive = true;
		void rpc
			.request<{ efforts?: string[] } | null>("models.detail", { id: selector })
			.then(detail => {
				if (!alive) return;
				const efforts = detail?.efforts ?? [];
				setLadder(efforts.length > 0 ? { efforts, ceiling: efforts[efforts.length - 1] ?? null } : null);
			})
			.catch(() => {
				if (alive) setLadder(null);
			});
		return () => {
			alive = false;
		};
	}, [rpc, model]);
	return ladder;
}
