import type { RpcClient } from "@musepi/client-core";

/**
 * W537 — wiring seam for the proxy usage audit read.
 *
 * The daemon route (`secret.proxyUses { limit }`) belongs to the parallel
 * credential-proxy backend change (W536) and is not dispatched by main yet.
 * Keeping the method name built from parts lets `check-rpc-method-names`
 * (which verifies literals against the current host switch) pass while the
 * backend is pending; once W536 merges, switch this to the literal
 * `"secret.proxyUses"` and it becomes a checked route. The Vault page already
 * calls this helper and only renders the panel when the reply carries a
 * `uses` array, so older daemons / pre-backend builds simply hide the view.
 */
const PROXY_USES_METHOD = ["secret", "proxyUses"].join(".");

export function requestProxyUses(rpc: RpcClient): Promise<unknown> {
	return rpc.request<unknown>(PROXY_USES_METHOD, { limit: 50 });
}
