/**
 * `llm` as a Cordis service — portable model discovery and adapter bridge.
 *
 * Exposes active provider/model discovery from the current session registry
 * and supports fiber-scoped custom LLM adapter registration for plugins that
 * inject `llm`.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { currentSessionScope } from "../../extensions/session-dispatch";

export type LlmBridgeErrorCode = "NO_ADAPTER" | "DUPLICATE_PROVIDER" | "INVALID_ARGUMENT";

export class LlmBridgeError extends Error {
	readonly code: LlmBridgeErrorCode;

	constructor(message: string, code: LlmBridgeErrorCode, options?: ErrorOptions) {
		super(message, options);
		this.name = "LlmBridgeError";
		this.code = code;
	}
}

export interface LlmBridgeProviderInfo {
	readonly id: string;
	readonly name: string;
	readonly source: "adapter" | "host";
}

export interface LlmBridgeModelInfo {
	readonly id: string;
	readonly provider: string;
	readonly name: string;
	readonly contextWindow?: number;
	readonly maxTokens?: number;
}

export interface LlmBridgeGenerateOptions {
	readonly provider: string;
	readonly model: string;
	readonly messages: readonly unknown[];
	readonly systemPrompt?: string;
	readonly signal?: AbortSignal;
	readonly maxTokens?: number;
	readonly temperature?: number;
}

export type LlmBridgeStreamChunk =
	| { readonly type: "text-delta"; readonly text: string }
	| { readonly type: "thinking-delta"; readonly text: string }
	| { readonly type: "done"; readonly finishReason?: string }
	| { readonly type: "error"; readonly message: string; readonly code?: string };

export interface LlmBridgeAdapter {
	providerInfo?(provider: string): { readonly id: string; readonly name: string };
	listModels?(provider: string): readonly LlmBridgeModelInfo[];
	stream(options: LlmBridgeGenerateOptions): AsyncIterable<LlmBridgeStreamChunk>;
}

/** The `llm` Cordis service. */
export class LlmBridgeService extends Service {
	private readonly adapters = new Map<string, LlmBridgeAdapter>();

	constructor(ctx: Context) {
		super(ctx, "llm");
	}

	/**
	 * Register a provider adapter for one or more provider IDs.
	 * The registration is bound to the calling fiber and removed automatically on dispose.
	 */
	registerAdapter(providers: readonly string[], adapter: LlmBridgeAdapter): () => void {
		if (!Array.isArray(providers) || providers.length === 0) {
			throw new LlmBridgeError("registerAdapter requires at least one provider id", "INVALID_ARGUMENT");
		}
		for (const provider of providers) {
			if (typeof provider !== "string" || provider.length === 0) {
				throw new LlmBridgeError("Provider id must be a non-empty string", "INVALID_ARGUMENT");
			}
			if (this.adapters.has(provider)) {
				throw new LlmBridgeError(
					`LLM adapter for provider "${provider}" is already registered`,
					"DUPLICATE_PROVIDER",
				);
			}
		}
		const owned = [...providers];
		for (const provider of owned) {
			this.adapters.set(provider, adapter);
		}
		let disposed = false;
		const cleanup = (): void => {
			if (disposed) return;
			disposed = true;
			for (const provider of owned) {
				if (this.adapters.get(provider) === adapter) {
					this.adapters.delete(provider);
				}
			}
		};
		const release = this.ctx.effect(() => cleanup, `llm.registerAdapter(${owned.join(",")})`);
		return () => {
			cleanup();
			release();
		};
	}

	hasAdapter(provider: string): boolean {
		return this.adapters.has(provider);
	}

	listProviders(): LlmBridgeProviderInfo[] {
		const byId = new Map<string, LlmBridgeProviderInfo>();
		for (const [provider, adapter] of this.adapters.entries()) {
			const meta = adapter.providerInfo?.(provider);
			byId.set(provider, {
				id: meta?.id ?? provider,
				name: meta?.name ?? provider,
				source: "adapter",
			});
		}
		const pending = currentSessionScope()?.runtime?.pendingProviderRegistrations ?? [];
		for (const entry of pending) {
			const provider = entry.name;
			if (!byId.has(provider)) {
				byId.set(provider, { id: provider, name: provider, source: "host" });
			}
		}
		return [...byId.values()];
	}

	listModels(provider?: string): LlmBridgeModelInfo[] {
		const results: LlmBridgeModelInfo[] = [];
		const seen = new Set<string>();
		for (const [adapterProvider, adapter] of this.adapters.entries()) {
			if (provider !== undefined && adapterProvider !== provider) continue;
			for (const model of adapter.listModels?.(adapterProvider) ?? []) {
				const key = `${model.provider}:${model.id}`;
				if (seen.has(key)) continue;
				seen.add(key);
				results.push(model);
			}
		}
		const pending = currentSessionScope()?.runtime?.pendingProviderRegistrations ?? [];
		for (const entry of pending) {
			const modelProvider = entry.name;
			if (provider !== undefined && modelProvider !== provider) continue;
			for (const model of entry.config.models ?? []) {
				const key = `${modelProvider}:${model.id}`;
				if (seen.has(key)) continue;
				seen.add(key);
				results.push({
					id: model.id,
					provider: modelProvider,
					name: model.name ?? model.id,
					...(typeof model.contextWindow === "number" ? { contextWindow: model.contextWindow } : {}),
					...(typeof model.maxTokens === "number" ? { maxTokens: model.maxTokens } : {}),
				});
			}
		}
		return results;
	}

	resolveModel(modelId?: string, provider?: string): LlmBridgeModelInfo | undefined {
		const models = this.listModels(provider);
		if (modelId === undefined) return models[0];
		return models.find(model => model.id === modelId);
	}

	stream(options: LlmBridgeGenerateOptions): AsyncIterable<LlmBridgeStreamChunk> {
		const adapter = this.adapters.get(options.provider);
		if (!adapter) {
			throw new LlmBridgeError(`No LLM bridge adapter registered for provider "${options.provider}"`, "NO_ADAPTER");
		}
		return adapter.stream(options);
	}
}

export default LlmBridgeService;
