import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { logger } from "@musepi/pi-utils";
import {
	type ChannelActionPrompt,
	type ChannelAdapter,
	type ChannelCapabilities,
	type ChannelHost,
	type ChannelKind,
	channelPlatformOf,
	type ChannelRegistryOptions,
	type ChannelSentMessage,
	type ChannelStatus,
	type ChannelStreamOptions,
	type ChannelStreamSession,
	defaultChannelCapabilities,
} from "./types";

interface PersistedChannel {
	kind: ChannelKind;
	config: Record<string, unknown>;
	enabled: boolean;
	botId?: string;
	label?: string;
}

/** Channel registry: owns config persistence + adapter lifecycle. Supports both
 *  legacy single-instance ids (`feishu`) and multi-account instance ids
 *  (`feishu#2`, `telegram#2`, …) with scoped host routing per instance. */
export class ChannelRegistry {
	readonly #configPath: string;
	readonly #host: ChannelRegistryOptions["host"];
	readonly #factories: ChannelRegistryOptions["factories"];
	#adapters = new Map<ChannelKind, ChannelAdapter>();

	constructor(options: ChannelRegistryOptions) {
		this.#configPath = options.configPath;
		this.#host = options.host;
		this.#factories = options.factories;
	}

	#load(): PersistedChannel[] {
		try {
			const raw = readFileSync(this.#configPath, "utf8");
			const parsed: unknown = JSON.parse(raw);
			return Array.isArray(parsed) ? (parsed as PersistedChannel[]) : [];
		} catch {
			return [];
		}
	}

	#save(channels: PersistedChannel[]): void {
		mkdirSync(dirname(this.#configPath), { recursive: true });
		writeFileSync(this.#configPath, JSON.stringify(channels, null, "\t"), { mode: 0o600 });
		chmodSync(this.#configPath, 0o600);
	}

	#scopedHost(instanceId: string): ChannelHost {
		const base = this.#host;
		return {
			handleIncoming: (_k, from, text, images, meta) => base.handleIncoming(instanceId, from, text, images, meta),
			...(base.handleActionCallback
				? { handleActionCallback: callback => base.handleActionCallback!({ ...callback, kind: instanceId }) }
				: {}),
			...(base.handlePlatformEvent
				? { handlePlatformEvent: event => base.handlePlatformEvent!({ ...event, kind: instanceId }) }
				: {}),
		};
	}

	#adapter(id: ChannelKind): ChannelAdapter | null {
		const existing = this.#adapters.get(id);
		if (existing) return existing;
		const platform = channelPlatformOf(id) as ChannelKind;
		const factory = this.#factories[platform];
		if (!factory) return null;
		const host = this.#scopedHost(id);
		const adapter = factory({
			host,
			instanceId: id,
			persistRuntimeConfig: (_k, patch) => this.persistRuntimeConfig(id, patch),
		});
		adapter.attach?.(host);
		this.#adapters.set(id, adapter);
		return adapter;
	}

	/** Allocate the next unused instance id for a platform (`feishu` first,
	 *  then `feishu#2`, `feishu#3`, …). */
	nextInstanceId(platform: string): string {
		const base = channelPlatformOf(platform);
		const used = new Set<string>(this.#load().map(c => c.kind));
		for (const [id, adapter] of this.#adapters) {
			if (adapter.status().state !== "off") used.add(id);
		}
		if (!used.has(base)) return base;
		let n = 2;
		while (used.has(`${base}#${n}`)) n += 1;
		return `${base}#${n}`;
	}

	/** Owning bot id for a channel instance, if bound to a specific bot role. */
	botIdOf(kind: ChannelKind): string | undefined {
		const id = this.#load().find(c => c.kind === kind)?.botId;
		return typeof id === "string" && id.trim() ? id.trim() : undefined;
	}

	/** Normalized capability matrix for a channel instance or platform. */
	capabilitiesOf(kind: ChannelKind): ChannelCapabilities {
		const platform = channelPlatformOf(kind);
		const adapter = this.#adapter(kind);
		const st = adapter?.status();
		const mode =
			st?.capability ?? adapter?.capabilities?.mode ?? (platform === "huawei-today" ? "push-only" : "chat");
		return adapter?.capabilities ?? st?.capabilities ?? defaultChannelCapabilities(platform, mode);
	}

	/** All configured/active instances plus default unconfigured rows for
	 *  registered platforms that have zero instances yet. */
	list(): ChannelStatus[] {
		const persistedList = this.#load();
		const persistedMap = new Map(persistedList.map(c => [c.kind, c]));
		const orderedIds: ChannelKind[] = [];
		const seen = new Set<string>();
		const platformsWithInstances = new Set<string>();

		const pushId = (id: ChannelKind): void => {
			if (seen.has(id)) return;
			seen.add(id);
			orderedIds.push(id);
			platformsWithInstances.add(channelPlatformOf(id));
		};

		for (const saved of persistedList) pushId(saved.kind);
		for (const [id, adapter] of this.#adapters) {
			if (adapter.status().state !== "off") pushId(id);
		}
		for (const platform of Object.keys(this.#factories) as ChannelKind[]) {
			if (!platformsWithInstances.has(platform)) pushId(platform);
		}

		const rows: ChannelStatus[] = [];
		for (const id of orderedIds) {
			const platform = channelPlatformOf(id);
			const adapter = this.#adapter(id);
			if (!adapter) continue;
			const st = adapter.status();
			const saved = persistedMap.get(id);
			const mode =
				st.capability ?? adapter.capabilities?.mode ?? (platform === "huawei-today" ? "push-only" : "chat");
			const capabilities = adapter.capabilities ?? st.capabilities ?? defaultChannelCapabilities(platform, mode);
			rows.push({
				...st,
				kind: id,
				platform,
				...(saved?.label ? { label: saved.label } : {}),
				configured: Boolean(saved) || st.state !== "off",
				capability: mode,
				capabilities,
				...(saved?.botId ? { botId: saved.botId } : {}),
				// Merge persisted user config UNDER the live status config:
				// status() carries runtime fields the GUI renders (wechat qrUrl)
				// and masks secrets (token → ••••1234); persisted config keeps
				// raw user input that must never surface over RPC.
				config: {
					...(saved?.config ?? {}),
					...st.config,
					enabled: saved?.enabled ?? false,
				},
			});
		}
		return rows;
	}

	/** Register (or replace) a channel factory at runtime — the hot-plug
	 *  path for directory-loaded plugins. */
	register(kind: string, factory: (registry: ChannelRegistryOptions["factories"]) => ChannelAdapter): void {
		const existing = this.#adapters.get(kind as ChannelKind);
		if (existing) {
			void existing.stop().catch(() => {});
			this.#adapters.delete(kind as ChannelKind);
		}
		(this.#factories as Record<string, (registry: ChannelRegistryOptions["factories"]) => ChannelAdapter>)[kind] =
			factory;
	}

	/** Drop a runtime-registered factory (plugin removed from disk). */
	unregister(kind: string): void {
		const existing = this.#adapters.get(kind as ChannelKind);
		if (existing) {
			void existing.stop().catch(() => {});
			this.#adapters.delete(kind as ChannelKind);
		}
		delete (this.#factories as Record<string, unknown>)[kind];
	}

	/** All registered platform kinds (builtin + hot-plugged). */
	kinds(): string[] {
		return Object.keys(this.#factories);
	}

	/** Persist config (and optional bot ownership / label) for an instance. */
	configure(
		kind: ChannelKind,
		config: Record<string, unknown>,
		options?: { botId?: string | null; label?: string | null },
	): void {
		const channels = this.#load();
		const existing = channels.find(c => c.kind === kind);
		const hasBotPatch = options !== undefined && "botId" in options;
		const nextBotId = typeof options?.botId === "string" && options.botId.trim() ? options.botId.trim() : undefined;
		const hasLabelPatch = options !== undefined && "label" in options;
		const nextLabel = typeof options?.label === "string" && options.label.trim() ? options.label.trim() : undefined;
		if (existing) {
			existing.config = { ...existing.config, ...config };
			if (hasBotPatch) existing.botId = nextBotId;
			if (hasLabelPatch) existing.label = nextLabel;
		} else {
			channels.push({
				kind,
				config,
				enabled: false,
				...(hasBotPatch && nextBotId ? { botId: nextBotId } : {}),
				...(hasLabelPatch && nextLabel ? { label: nextLabel } : {}),
			});
		}
		this.#save(channels);
		// Reconnect if running and credentials/transport config changed.
		const adapter = this.#adapter(kind);
		if (adapter && this.#isRunning(kind) && Object.keys(config).length > 0) {
			void this.#reconnect(kind, adapter, config);
		}
	}

	#isRunning(kind: ChannelKind): boolean {
		return this.#adapters.get(kind)?.status().state !== "off";
	}

	async start(kind: ChannelKind, options?: { botId?: string | null; label?: string | null }): Promise<ChannelStatus> {
		const platform = channelPlatformOf(kind);
		const adapter = this.#adapter(kind);
		if (!adapter) throw new Error(`unknown channel kind: ${kind}`);
		const channels = this.#load();
		const persisted = channels.find(c => c.kind === kind);
		if (persisted) await adapter.configure(persisted.config);
		await adapter.start();
		const hasBotPatch = options !== undefined && "botId" in options;
		const nextBotId = typeof options?.botId === "string" && options.botId.trim() ? options.botId.trim() : undefined;
		const hasLabelPatch = options !== undefined && "label" in options;
		const nextLabel = typeof options?.label === "string" && options.label.trim() ? options.label.trim() : undefined;
		if (persisted) {
			persisted.enabled = true;
			if (hasBotPatch) persisted.botId = nextBotId;
			if (hasLabelPatch) persisted.label = nextLabel;
		} else {
			channels.push({
				kind,
				config: {},
				enabled: true,
				...(hasBotPatch && nextBotId ? { botId: nextBotId } : {}),
				...(hasLabelPatch && nextLabel ? { label: nextLabel } : {}),
			});
		}
		this.#save(channels);
		const effectiveBotId = persisted ? persisted.botId : nextBotId;
		const effectiveLabel = persisted ? persisted.label : nextLabel;
		const st = adapter.status();
		const mode = st.capability ?? adapter.capabilities?.mode ?? (platform === "huawei-today" ? "push-only" : "chat");
		return {
			...st,
			kind,
			platform,
			...(effectiveLabel ? { label: effectiveLabel } : {}),
			capability: mode,
			capabilities: adapter.capabilities ?? st.capabilities ?? defaultChannelCapabilities(platform, mode),
			...(effectiveBotId ? { botId: effectiveBotId } : {}),
		};
	}

	/** Merge runtime-acquired credentials into the persisted config WITHOUT
	 *  restarting the adapter (wechat QR login hands back a bot_token after
	 *  start() has already returned — a configure() here would stop/start the
	 *  half-initialized adapter). "停止" then only disconnects: the next
	 *  start() reconnects with the saved token instead of demanding a re-scan. */
	persistRuntimeConfig(kind: ChannelKind, patch: Record<string, unknown>): void {
		const channels = this.#load();
		const existing = channels.find(c => c.kind === kind);
		if (existing) existing.config = { ...existing.config, ...patch };
		else channels.push({ kind, config: patch, enabled: false });
		this.#save(channels);
	}

	/** Unbind a channel instance: stop the adapter AND drop its persisted config
	 *  (credentials included) — leaving sibling instances on the same platform intact. */
	async unlink(kind: ChannelKind): Promise<ChannelStatus> {
		const adapter = this.#adapters.get(kind);
		if (adapter) {
			await adapter.stop().catch(() => {});
			this.#adapters.delete(kind);
		}
		const channels = this.#load().filter(c => c.kind !== kind);
		this.#save(channels);
		return { kind, platform: channelPlatformOf(kind), state: "off", configured: false, config: {} };
	}

	async stop(kind: ChannelKind): Promise<ChannelStatus> {
		const adapter = this.#adapter(kind);
		if (!adapter) throw new Error(`unknown channel kind: ${kind}`);
		await adapter.stop();
		const channels = this.#load();
		const persisted = channels.find(c => c.kind === kind);
		if (persisted) persisted.enabled = false;
		this.#save(channels);
		return { ...adapter.status(), kind, platform: channelPlatformOf(kind) };
	}

	async startAll(): Promise<void> {
		for (const c of this.#load()) {
			if (!c.enabled) continue;
			const adapter = this.#adapter(c.kind);
			if (!adapter) continue;
			try {
				await adapter.configure(c.config);
				await adapter.start();
			} catch (error) {
				logger.error("channel start failed", {
					kind: c.kind,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}

	async #reconnect(kind: ChannelKind, adapter: ChannelAdapter, config: Record<string, unknown>): Promise<void> {
		try {
			await adapter.stop();
			await adapter.configure(config);
			await adapter.start();
		} catch (error) {
			logger.error("channel reconnect failed", {
				kind,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	async stopAll(): Promise<void> {
		for (const adapter of this.#adapters.values()) {
			await adapter.stop().catch(() => {});
		}
	}

	/** True when an adapter for `kind` is instantiated and connected. */
	isConnected(kind: ChannelKind): boolean {
		return this.#adapters.get(kind)?.status().state === "connected";
	}

	/** Push/send through a running adapter. */
	async send(kind: ChannelKind, payload: Parameters<ChannelAdapter["send"]>[0]): Promise<void> {
		const adapter = this.#adapter(kind);
		if (!adapter) throw new Error(`unknown channel kind: ${kind}`);
		await adapter.send(payload);
	}

	/** Native "typing…" indicator passthrough (adapters without one no-op). */
	async startTyping(kind: ChannelKind, to: string): Promise<void> {
		await this.#adapter(kind)
			?.startTyping?.(to)
			.catch(() => {});
	}

	async stopTyping(kind: ChannelKind, to: string): Promise<void> {
		await this.#adapter(kind)
			?.stopTyping?.(to)
			.catch(() => {});
	}

	/** Open a live streaming reply session if supported and connected. */
	async openStream(kind: ChannelKind, opts: ChannelStreamOptions): Promise<ChannelStreamSession | null> {
		const adapter = this.#adapters.get(kind);
		if (adapter?.status().state !== "connected" || !adapter.openStream) return null;
		return adapter.openStream(opts).catch(() => null);
	}

	/** Send an interactive action card (approval / choice) if supported. */
	async sendActionPrompt(kind: ChannelKind, prompt: ChannelActionPrompt): Promise<ChannelSentMessage | null> {
		const adapter = this.#adapters.get(kind);
		if (adapter?.status().state !== "connected" || !adapter.sendActionPrompt) return null;
		return adapter.sendActionPrompt(prompt).catch(() => null);
	}

	/** Update a previously sent interactive action card to its settled state. */
	async updateActionPrompt(kind: ChannelKind, to: string, messageId: string, statusText: string): Promise<void> {
		const adapter = this.#adapters.get(kind);
		if (adapter?.status().state !== "connected" || !adapter.updateActionPrompt) return;
		await adapter.updateActionPrompt(to, messageId, statusText).catch(() => {});
	}

	/** Edit a previously sent bot message in place. */
	async editMessage(kind: ChannelKind, to: string, messageId: string, text: string): Promise<void> {
		const adapter = this.#adapters.get(kind);
		if (adapter?.status().state !== "connected" || !adapter.editMessage) return;
		await adapter.editMessage(to, messageId, text);
	}

	/** Recall/delete a previously sent bot message. */
	async recallMessage(kind: ChannelKind, to: string, messageId: string): Promise<void> {
		const adapter = this.#adapters.get(kind);
		if (adapter?.status().state !== "connected" || !adapter.recallMessage) return;
		await adapter.recallMessage(to, messageId);
	}

	get host(): ChannelRegistryOptions["host"] {
		return this.#host;
	}
}
