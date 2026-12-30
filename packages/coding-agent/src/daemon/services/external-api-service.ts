/**
 * ExternalApiService — daemon RPC face for MusePi's unified external API gateway.
 *
 * Seam: `externalApi.status / updateConfig / createToken / updateToken /
 * revokeToken / audit / auditClear / runs`. Never returns token plaintext
 * outside `createToken`.
 */
import type {
	ExternalApiAuditResult,
	ExternalApiCreateTokenInput,
	ExternalApiCreateTokenResult,
	ExternalApiRunRecord,
	ExternalApiStatus,
	ExternalApiTokenMeta,
	ExternalApiUpdateConfigInput,
} from "@musepi/pi-wire";
import { listBots } from "../../bots/store";
import type { ExternalApiGatewayController } from "../external-api/gateway";
import {
	clearExternalApiAudit,
	createExternalApiToken,
	readExternalApiAudit,
	revokeExternalApiToken,
	updateExternalApiConfig,
	updateExternalApiToken,
} from "../external-api/store";

import type { DaemonService } from "./types";

export class ExternalApiService implements DaemonService {
	readonly key = "externalApi";
	readonly routes = {
		"externalApi.status": "status",
		"externalApi.updateConfig": "updateConfig",
		"externalApi.createToken": "createToken",
		"externalApi.updateToken": "updateToken",
		"externalApi.revokeToken": "revokeToken",
		"externalApi.audit": "audit",
		"externalApi.auditClear": "auditClear",
		"externalApi.runs": "runs",
	} as const;
	readonly #agentDir: () => string;
	readonly #gateway: () => ExternalApiGatewayController | null;

	constructor(agentDir: () => string, gateway: () => ExternalApiGatewayController | null) {
		this.#agentDir = agentDir;
		this.#gateway = gateway;
	}

	status(): ExternalApiStatus {
		const live = this.#gateway();
		if (live) return live.status();
		return {
			enabled: false,
			running: false,
			host: "127.0.0.1",
			port: 17830,
			boundPort: null,
			openaiCompat: true,
			baseUrl: null,
			mcpUrl: null,
			openaiUrl: null,
			openapiUrl: null,
			lanExposed: false,
			tokens: [],
		};
	}

	async updateConfig(input: ExternalApiUpdateConfigInput = {}): Promise<ExternalApiStatus> {
		const next = updateExternalApiConfig(this.#agentDir(), input);
		const live = this.#gateway();
		if (live) return live.reconfigure(next);
		return { ...this.status(), ...next, lanExposed: next.host !== "127.0.0.1" && next.host !== "localhost" };
	}

	createToken(input: ExternalApiCreateTokenInput): ExternalApiCreateTokenResult {
		const dir = this.#agentDir();
		return createExternalApiToken(dir, input, listBots(dir));
	}

	updateToken(input: { id?: unknown; paused?: unknown; name?: unknown } = {}): {
		ok: true;
		meta: ExternalApiTokenMeta;
	} {
		const id = typeof input.id === "string" ? input.id.trim() : "";
		if (!id) throw new Error("token id is required");
		const meta = updateExternalApiToken(this.#agentDir(), id, {
			...(input.paused !== undefined ? { paused: input.paused === true } : {}),
			...(typeof input.name === "string" ? { name: input.name } : {}),
		});
		return { ok: true, meta };
	}

	revokeToken(input: { id?: unknown } = {}): { ok: true } {
		const id = typeof input.id === "string" ? input.id.trim() : "";
		if (!id) throw new Error("token id is required");
		revokeExternalApiToken(this.#agentDir(), id);
		return { ok: true };
	}

	audit(input: { limit?: unknown } = {}): ExternalApiAuditResult {
		const limit = typeof input.limit === "number" ? input.limit : 100;
		return readExternalApiAudit(this.#agentDir(), limit);
	}

	auditClear(): { ok: true } {
		clearExternalApiAudit(this.#agentDir());
		return { ok: true };
	}

	runs(input: { limit?: unknown } = {}): { runs: ExternalApiRunRecord[] } {
		const live = this.#gateway();
		const limit = typeof input.limit === "number" ? input.limit : 50;
		return { runs: live ? live.runs().list({ limit }) : [] };
	}
}
