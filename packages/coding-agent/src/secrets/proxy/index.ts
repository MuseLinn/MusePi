/**
 * Process/agentDir singleton wiring for the local credential proxy.
 *
 * A server is started lazily only when a bash call actually includes an
 * allowed `proxy` entry; commands with no proxy entries never start a listener
 * or change an env var. Each agentDir (profile) gets its own CA/port/audit DB;
 * tests close their temp services explicitly.
 */
import { getProxyAuditPath } from "@musepi/pi-utils";
import { type ProxyAuditLedger, readProxyAuditLedger } from "./audit";
import { type CreateProxyGrantOptions, type PreparedProxyGrant, SecretProxyServer } from "./server";
import type { SecretProxyUseView } from "./types";

interface ServiceEntry {
	server: SecretProxyServer;
	started: Promise<void>;
}

const services = new Map<string, ServiceEntry>();
const opening = new Map<string, Promise<ServiceEntry>>();

function keyOf(agentDir: string): string {
	return agentDir;
}

async function ensureService(agentDir: string): Promise<ServiceEntry> {
	const key = keyOf(agentDir);
	const existing = services.get(key);
	if (existing) {
		await existing.started;
		return existing;
	}
	const pending = opening.get(key);
	if (pending) return await pending;
	const create = (async () => {
		const server = new SecretProxyServer({ agentDir });
		const started = server.start().catch(error => {
			if (services.get(key)?.server === server) services.delete(key);
			throw error;
		});
		const entry: ServiceEntry = { server, started };
		services.set(key, entry);
		try {
			await started;
			return entry;
		} catch (error) {
			if (services.get(key)?.server === server) services.delete(key);
			throw error;
		} finally {
			opening.delete(key);
		}
	})();
	opening.set(key, create);
	return await create;
}

/** Lazily start the per-agentDir proxy and mint one short-lived bash grant. */
export async function createSecretProxyGrant(
	agentDir: string,
	options: CreateProxyGrantOptions,
): Promise<PreparedProxyGrant> {
	const entry = await ensureService(agentDir);
	return await entry.server.createGrant(options);
}

/** Read-only audit query used by `secret.proxyUses`; never creates the ledger. */
export function readSecretProxyUses(
	agentDir: string,
	options: { entry?: string; limit?: number } = {},
): SecretProxyUseView[] {
	return readProxyAuditLedger(getProxyAuditPath(agentDir), options);
}

/** Close and forget the service for one agentDir (daemon teardown/tests). */
export async function shutdownSecretProxyService(agentDir: string): Promise<void> {
	const key = keyOf(agentDir);
	const pending = opening.get(key);
	if (pending) {
		try {
			await pending;
		} catch {
			// startup failure already cleaned up
		}
	}
	const entry = services.get(key);
	if (!entry) return;
	services.delete(key);
	try {
		await entry.started;
	} catch {
		// never started
	}
	await entry.server.stop();
}

export async function shutdownAllSecretProxyServices(): Promise<void> {
	for (const key of [...services.keys()]) await shutdownSecretProxyService(key);
}

export type { CreateProxyGrantOptions, PreparedProxyGrant } from "./server";
export { SecretProxyServer } from "./server";
export type { ProxyAuditLedger };
