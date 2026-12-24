import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
	type ChannelActionPrompt,
	type ChannelAdapter,
	type ChannelCapabilities,
	type ChannelKind,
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
}

/** Channel registry: owns config persistence + adapter lifecycle. One adapter
 *  per kind; configure()/start()/stop() are the only mutation surface, so the
 *  GUI and CLI share one consistent state machine. */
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

	#adapter(kind: ChannelKind): ChannelAdapter | null {
		const existing = this.#adapters.get(kind);
		if (existing) return existing;
		const factory = this.#factories[kind];
		if (!factory) return null;
		const adapter = factory({
			host: this.host,
			persistRuntimeConfig: (k, patch) => this.persistRuntimeConfig(k, patch),
		});
		adapter.attach?.(this.host);
		this.#adapters.set(kind, adapter);
		return adapter;
	}

	/** Owning bot id for a channel kind, if bound to a specific bot role. */
	botIdOf(kind: ChannelKind): string | undefined {
		const id = this.#load().find(c => c.kind === kind)?.botId;
		return typeof id === "string" && id.trim() ? id.trim() : undefined;
	}

	/** Normalized capability matrix for a channel kind. */
	capabilitiesOf(kind: ChannelKind): ChannelCapabilities {
		const adapter = this.#adapter(kind);
		const st = adapter?.status();
		const mode = st?.capability ?? adapter?.capabilities?.mode ?? (kind === "huawei-today" ? "push-only" : "chat");
		return adapter?.capabilities ?? st?.capabilities ?? defaultChannelCapabilities(kind, mode);
	}

	/** All kinds with their live status (adapters included even when off). */
	list(): ChannelStatus[] {
		const kinds = Object.keys(this.#factories) as ChannelKind[];
		const persisted = new Map(this.#load().map(c => [c.kind, c]));
		return kinds.map(kind => {
			const adapter = this.#adapter(kind);
			if (!adapter) throw new Error(`no adapter factory for ${kind}`);
			const st = adapter.status();
			const saved = persisted.get(kind);
			const mode = st.capability ?? adapter.capabilities?.mode ?? (kind === "huawei-today" ? "push-only" : "chat");
			const capabilities = adapter.capabilities ?? st.capabilities ?? defaultChannelCapabilities(kind, mode);
			return {
				...st,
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
			};
		});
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

	/** All registered kinds (builtin + hot-plugged). */
	kinds(): string[] {
		return Object.keys(this.#factories);
	}

	/** Persist config (and optional bot ownership) for a kind. */
	configure(kind: ChannelKind, config: Record<string, unknown>, options?: { botId?: string | null }): void {
		const channels = this.#load();
		const existing = channels.find(c => c.kind === kind);
		const hasBotPatch = options !== undefined && "botId" in options;
		const nextBotId = typeof options?.botId === "string" && options.botId.trim() ? options.botId.trim() : undefined;
		if (existing) {
			existing.config = { ...existing.config, ...config };
			if (hasBotPatch) existing.botId = nextBotId;
		} else {
			channels.push({
				kind,
				config,
				enabled: false,
				...(hasBotPatch && nextBotId ? { botId: nextBotId } : {}),
			});
		}
		this.#save(channels);
		// Reconnect if running and credentials/transport config changed.
		const adapter = this.#adapter(kind);
		if (adapter && this.#isRunning(kind) && Object.keys(config).length > 0) {
			void adapter.stop().catch(() => {});
			void adapter
				.configure(config)
				.then(() => adapter.start())
				.catch(() => {});
		}
	}

	#isRunning(kind: ChannelKind): boolean {
		return this.#adapters.get(kind)?.status().state !== "off";
	}

	async start(kind: ChannelKind, options?: { botId?: string | null }): Promise<ChannelStatus> {
		const adapter = this.#adapter(kind);
		if (!adapter) throw new Error(`unknown channel kind: ${kind}`);
		const channels = this.#load();
		const persisted = channels.find(c => c.kind === kind);
		if (persisted) await adapter.configure(persisted.config);
		await adapter.start();
		const hasBotPatch = options !== undefined && "botId" in options;
		const nextBotId = typeof options?.botId === "string" && options.botId.trim() ? options.botId.trim() : undefined;
		if (persisted) {
			persisted.enabled = true;
			if (hasBotPatch) persisted.botId = nextBotId;
		} else {
			channels.push({
				kind,
				config: {},
				enabled: true,
				...(hasBotPatch && nextBotId ? { botId: nextBotId } : {}),
			});
		}
		this.#save(channels);
		const effectiveBotId = persisted ? persisted.botId : nextBotId;
		const st = adapter.status();
		const mode = st.capability ?? adapter.capabilities?.mode ?? (kind === "huawei-today" ? "push-only" : "chat");
		return {
			...st,
			capability: mode,
			capabilities: adapter.capabilities ?? st.capabilities ?? defaultChannelCapabilities(kind, mode),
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

	/** Unbind a channel: stop the adapter AND drop its persisted config
	 *  (credentials included) — the next start() needs a fresh login/config.
	 *  Destructive, hence the GUI confirm-dialog in front of the RPC. */
	async unlink(kind: ChannelKind): Promise<ChannelStatus> {
		const adapter = this.#adapter(kind);
		if (adapter) {
			await adapter.stop().catch(() => {});
			this.#adapters.delete(kind);
		}
		const channels = this.#load().filter(c => c.kind !== kind);
		this.#save(channels);
		return { kind, state: "off", configured: false, config: {} };
	}

	async stop(kind: ChannelKind): Promise<ChannelStatus> {
		const adapter = this.#adapter(kind);
		if (!adapter) throw new Error(`unknown channel kind: ${kind}`);
		await adapter.stop();
		const channels = this.#load();
		const persisted = channels.find(c => c.kind === kind);
		if (persisted) persisted.enabled = false;
		this.#save(channels);
		return adapter.status();
	}

	async startAll(): Promise<void> {
		for (const c of this.#load()) {
			if (!c.enabled) continue;
			const adapter = this.#adapter(c.kind);
			if (!adapter) continue;
			await adapter.configure(c.config).catch(() => {});
			await adapter.start().catch(() => {});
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
