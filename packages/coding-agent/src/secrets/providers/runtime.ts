import * as path from "node:path";
import { ProviderManager } from "./store";

/**
 * Process-wide provider managers keyed by resolved agent dir, mirroring
 * `getAgentSecretStore`. Daemon settings, tools, browser fill and bash all
 * share one manager so a connect/refresh made in the Vault is immediately
 * visible to the model's tools without a restart.
 */
const managers = new Map<string, ProviderManager>();

export function getProviderManager(agentDir: string): ProviderManager {
	const key = path.resolve(agentDir);
	let manager = managers.get(key);
	if (!manager) {
		manager = new ProviderManager({ agentDir: key });
		managers.set(key, manager);
	}
	return manager;
}

export function disposeProviderManager(agentDir: string): void {
	const key = path.resolve(agentDir);
	const manager = managers.get(key);
	if (!manager) return;
	manager.dispose();
	managers.delete(key);
}
