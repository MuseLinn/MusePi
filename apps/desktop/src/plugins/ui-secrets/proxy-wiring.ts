import type { RpcClient } from "@musepi/client-core";

/**
 * W537 — wiring seam for the proxy usage audit read.
 *
 * `secret.proxyUses { limit }` is registered by the W536 proxy backend; the
 * Vault page only renders the panel when the reply carries a `uses` array, so
 * older daemons / pre-backend builds simply hide the view.
 */
export function requestProxyUses(rpc: RpcClient): Promise<unknown> {
	return rpc.request<unknown>("secret.proxyUses", { limit: 50 });
}
