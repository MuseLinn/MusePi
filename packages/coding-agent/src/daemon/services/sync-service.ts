/**
 * SyncService — cross-device encrypted credential & config sync (L2 daemon service).
 *
 * Seam declaration:
 *   name + ns   : `daemon/services/sync-service` · service key `sync`
 *   input       : RPC routes `sync.status`, `sync.configure`, `sync.testRemote`,
 *                 `sync.preview`, `sync.apply`, `sync.undo`, `sync.disconnect`,
 *                 `sync.clearSecrets`
 *   output      : non-secret sync status, remote probe result, dry-run `SyncPlan`
 *                 (with deterministic `token`), apply/undo summaries. Remote access
 *                 tokens, sync passphrases, API keys, and OAuth tokens are NEVER
 *                 returned or logged.
 *   lifecycle   : stateless wrapper over `SyncEngine` backed by `<agentDir>/.sync/`
 *                 + `SyncSecretStore` (OS vault primary, AES-256-GCM file fallback).
 *   inspection  : `packages/coding-agent/test/daemon/sync-engine.test.ts` ·
 *                 `packages/coding-agent/src/daemon/services/route-coverage.test.ts`
 */

import * as path from "node:path";
import { getAgentDir, VERSION } from "@musepi/pi-utils";
import { ModelsConfigFile } from "../../config/models-config";
import type { DaemonSessionHost } from "../session-host";
import type { SyncConfig } from "../sync/bundle";
import { createFilesystemSyncDataPort, SyncEngine } from "../sync/engine";
import type { RemoteBackendKind } from "../sync/remote-backend";
import type { DaemonService } from "./types";

export interface SyncServiceDeps {
	agentDir?: () => string;
	modelsConfigPath?: () => string;
	settingsConfigPath?: () => string;
	appVersion?: () => string;
	engine?: SyncEngine;
	host?: Pick<DaemonSessionHost, "ensureRegistry" | "settings"> & {
		broadcastModelsChanged?(): void;
	};
}

function asStringArray(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	return value.filter((item): item is string => typeof item === "string");
}

function asBackend(value: unknown): RemoteBackendKind | undefined {
	if (value === "github" || value === "webdav" || value === "gdrive") return value;
	return undefined;
}

export class SyncService implements DaemonService {
	readonly key = "sync";
	readonly routes = {
		"sync.status": "status",
		"sync.configure": "configure",
		"sync.testRemote": "testRemote",
		"sync.preview": "preview",
		"sync.apply": "apply",
		"sync.undo": "undo",
		"sync.disconnect": "disconnect",
		"sync.clearSecrets": "clearSecrets",
	} as const;

	readonly #deps: SyncServiceDeps;

	constructor(deps: SyncServiceDeps = {}) {
		this.#deps = deps;
	}

	async #engine(): Promise<SyncEngine> {
		if (this.#deps.engine) return this.#deps.engine;
		const agentDir = this.#deps.agentDir?.() ?? getAgentDir();
		const registry = await this.#deps.host?.ensureRegistry().catch(() => null);
		const dataPort = createFilesystemSyncDataPort({
			modelsConfigPath: this.#deps.modelsConfigPath?.() ?? ModelsConfigFile.path(),
			settingsConfigPath: this.#deps.settingsConfigPath?.() ?? path.join(agentDir, "config.yml"),
			getLiveSettings: () => this.#deps.host?.settings() ?? null,
			getAuthStorage: () => registry?.authStorage ?? null,
			onApplied: async changedParts => {
				if (
					registry &&
					(changedParts.includes("providers") ||
						changedParts.includes("apiKeys") ||
						changedParts.includes("oauth"))
				) {
					await registry.refresh();
					this.#deps.host?.broadcastModelsChanged?.();
				}
			},
		});
		return new SyncEngine({
			agentDir,
			appVersion: this.#deps.appVersion?.() ?? process.env.MUSEPI_VERSION ?? VERSION,
			dataPort,
		});
	}

	async status(): Promise<unknown> {
		return (await this.#engine()).status();
	}

	async configure(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as Record<string, unknown>;
		const patch: Partial<SyncConfig> & { token?: string; passphrase?: string; rememberPassphrase?: boolean } = {};
		const backend = asBackend(p.backend);
		if (backend) patch.backend = backend;
		if (typeof p.target === "string") patch.target = p.target;
		if (typeof p.branch === "string") patch.branch = p.branch;
		if (typeof p.prefix === "string") patch.prefix = p.prefix;
		if (typeof p.username === "string") patch.username = p.username;
		if (typeof p.includeProviders === "boolean") patch.includeProviders = p.includeProviders;
		if (typeof p.includeApiKeys === "boolean") patch.includeApiKeys = p.includeApiKeys;
		if (typeof p.includeOAuth === "boolean") patch.includeOAuth = p.includeOAuth;
		if (typeof p.includeSettings === "boolean") patch.includeSettings = p.includeSettings;
		if (typeof p.providerSettingsHere === "boolean") patch.providerSettingsHere = p.providerSettingsHere;
		if (typeof p.followServer === "boolean") patch.followServer = p.followServer;
		const localOnly = asStringArray(p.localOnlyProviders);
		if (localOnly) patch.localOnlyProviders = localOnly;
		if (typeof p.token === "string") patch.token = p.token;
		if (typeof p.passphrase === "string") patch.passphrase = p.passphrase;
		if (typeof p.rememberPassphrase === "boolean") patch.rememberPassphrase = p.rememberPassphrase;

		const engine = await this.#engine();
		engine.saveConfig(patch);
		return engine.status();
	}

	async testRemote(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as Record<string, unknown>;
		const engine = await this.#engine();
		return engine.testRemote({
			backend: asBackend(p.backend),
			target: typeof p.target === "string" ? p.target : undefined,
			branch: typeof p.branch === "string" ? p.branch : undefined,
			prefix: typeof p.prefix === "string" ? p.prefix : undefined,
			username: typeof p.username === "string" ? p.username : undefined,
			token: typeof p.token === "string" ? p.token : undefined,
		});
	}

	async preview(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as Record<string, unknown>;
		const engine = await this.#engine();
		return engine.preview({
			token: typeof p.token === "string" ? p.token : undefined,
			passphrase: typeof p.passphrase === "string" ? p.passphrase : undefined,
		});
	}

	async apply(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as Record<string, unknown>;
		const engine = await this.#engine();
		return engine.apply({
			expectedToken: typeof p.expectedToken === "string" ? p.expectedToken : undefined,
			token: typeof p.token === "string" ? p.token : undefined,
			passphrase: typeof p.passphrase === "string" ? p.passphrase : undefined,
		});
	}

	async undo(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as Record<string, unknown>;
		const engine = await this.#engine();
		return engine.undo({
			force: p.force === true,
			passphrase: typeof p.passphrase === "string" ? p.passphrase : undefined,
		});
	}

	async disconnect(): Promise<unknown> {
		return (await this.#engine()).disconnect();
	}

	async clearSecrets(): Promise<unknown> {
		return (await this.#engine()).clearSecrets();
	}
}
