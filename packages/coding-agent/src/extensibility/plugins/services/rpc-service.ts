/**
 * `rpc` as a Cordis service — the plugin-facing seam for host/extensions calls and web routes.
 *
 * Two contributions share this namespace because both are "the plugin answers a request that
 * arrives from outside the agent": an RPC method the client may call, and an HTTP route the
 * daemon exposes under the plugin's own namespace.
 *
 * Both are pure data on the plugin's record — the transport reads the maps and lists later —
 * so the service needs only the calling plugin's record.
 *
 * The web-route namespace is derived from the extension's identity, never from the route the
 * plugin asks for: that is what makes it impossible for a plugin to name a path outside its
 * own subtree, and `scopeRoute` rejects the traversal shapes that would otherwise escape it.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { Extension, ExtensionRpcHandler } from "../../extensions/types";
import { namespaceOf, type PluginWebRouteRequest, scopeRoute } from "../../extensions/web-route-scope";
import { pluginOf } from "./plugin-carrier";

/** Register one RPC method on an extension's record. */
export function registerRpcFor(extension: Extension, method: string, handler: ExtensionRpcHandler): void {
	if (typeof method !== "string" || method.length === 0) {
		throw new TypeError("registerRpc: method must be a non-empty string");
	}
	if (typeof handler !== "function") {
		throw new TypeError(`registerRpc: handler for "${method}" must be a function`);
	}
	extension.rpcs.set(method, handler);
}

/** Register one web route under the extension's namespace; returns the disposer. */
export function registerWebRouteFor(extension: Extension, route: PluginWebRouteRequest): () => void {
	if (typeof route?.handler !== "function") {
		throw new TypeError("registerWebRoute: handler must be a function");
	}
	if (route.kind !== "exact" && route.kind !== "prefix") {
		throw new TypeError(`registerWebRoute: kind must be "exact" or "prefix", got ${String(route.kind)}`);
	}
	const namespace = namespaceOf(extension.path);
	const scoped = scopeRoute(route, namespace);
	extension.webRoutes.push(scoped);
	return () => {
		const index = extension.webRoutes.indexOf(scoped);
		if (index >= 0) extension.webRoutes.splice(index, 1);
	};
}

/** The `rpc` service a plugin resolves. */
export class RpcService extends Service {
	constructor(ctx: Context) {
		super(ctx, "rpc");
	}

	register(method: string, handler: ExtensionRpcHandler): void {
		registerRpcFor(pluginOf(this.ctx, "rpc"), method, handler);
	}

	webRoute(route: PluginWebRouteRequest): () => void {
		return registerWebRouteFor(pluginOf(this.ctx, "rpc"), route);
	}
}
