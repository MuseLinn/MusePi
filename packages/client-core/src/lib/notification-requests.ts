import type { ComputerHandoffRequest } from "@musepi/client-core/src/components/ComputerHandoffCard";
import type { ConnectorRequest } from "@musepi/client-core/src/components/ConnectorRequestCard";
import type { MailConnectRequest } from "@musepi/client-core/src/components/MailConnectCard";
import type { MailSendRequest } from "@musepi/client-core/src/components/MailSendCard";
import type { McpAuthRequest } from "@musepi/client-core/src/components/McpAuthCard";
import type { SecretRequest } from "@musepi/client-core/src/components/SecretCard";

/**
 * Live parked-request payloads (secret fill, connector connect, MCP
 * browser grant), for surfaces that are not the owning chat (the
 * notification centre's detail panel). Each card already lives in its
 * session; these registries are the mirrors the centre reads, fed at the
 * same event that raises the stamped centre note (ChatView's
 * secret/connector listeners, app.tsx's MCP auth listener). A payload
 * lives only while the request is pending — settle/unregister folds the
 * centre section away, exactly like a settled ask's card.
 */

export type {
	ComputerHandoffRequest,
	ConnectorRequest,
	MailConnectRequest,
	MailSendRequest,
	McpAuthRequest,
	SecretRequest,
};

interface Registry<V> {
	register(value: V): void;
	unregister(key: string): void;
	forKey(key: string): V | undefined;
	subscribe(listener: () => void): () => void;
}

function makeRegistry<V>(keyOf: (value: V) => string): Registry<V> {
	const entries = new Map<string, V>();
	const listeners = new Set<() => void>();
	const emit = (): void => {
		for (const listener of listeners) listener();
	};
	return {
		register(value: V): void {
			entries.set(keyOf(value), value);
			emit();
		},
		unregister(key: string): void {
			if (entries.delete(key)) emit();
		},
		forKey(key: string): V | undefined {
			return entries.get(key);
		},
		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}

export const mcpAuthRequests = makeRegistry<McpAuthRequest & { sessionId?: string }>(value => value.requestId);
export const secretRequests = makeRegistry<SecretRequest>(value => value.requestId);
export const connectorRequests = makeRegistry<ConnectorRequest>(value => value.requestId);
export const mailSendRequests = makeRegistry<MailSendRequest & { sessionId?: string }>(value => value.requestId);
export const computerHandoffs = makeRegistry<ComputerHandoffRequest & { sessionId?: string }>(value => value.requestId);
export const mailConnectRequests = makeRegistry<MailConnectRequest & { sessionId?: string }>(value => value.requestId);
