/**
 * Core browser platform `@deepseek-ai/cordis` services (`i18n`, `theme`, `rpc`).
 *
 * Mounted synchronously alongside `slots` on the browser Cordis root so any
 * client plugin can declare `inject: ["slots", "i18n", "theme", "rpc"]` and
 * receive lifecycle-managed subscriptions, namespace registration, and RPC
 * access that clean up automatically when its Cordis fiber unloads.
 */
import { type Context, Service } from "@deepseek-ai/cordis";
import {
	bindTranslationNamespace,
	getLocaleSnapshot,
	registerTranslationNamespace,
	subscribeLocale,
	t,
	tLoose,
	unregisterTranslationNamespace,
} from "../i18n/index.js";
import type { RpcClient, RpcRequestOptions } from "./rpc";
import {
	type ActiveUiThemeId,
	getResolvedSystemTheme,
	getThemePreference,
	resolveActiveThemeId,
	setThemePreference,
	subscribeTheme,
	type SystemTheme,
	type ThemePreference,
} from "./theme";

export type ServiceDisposer = () => void;

export interface ClientI18nServiceApi {
	readonly locale: string;
	readonly t: typeof t;
	readonly tLoose: typeof tLoose;
	registerNamespace(namespace: string, dictionaries: Record<string, Record<string, string>>): ServiceDisposer;
	bindNamespace(namespace: string): ReturnType<typeof bindTranslationNamespace>;
	subscribe(listener: () => void): ServiceDisposer;
}

export interface ClientThemeServiceApi {
	readonly preference: ThemePreference;
	readonly resolved: SystemTheme;
	readonly activeThemeId: ActiveUiThemeId;
	setPreference(next: ThemePreference): void;
	subscribe(listener: () => void): ServiceDisposer;
}

export interface ClientRpcServiceApi {
	readonly client: RpcClient | null;
	readonly connected: boolean;
	request<T = unknown>(method: string, params?: unknown, opts?: RpcRequestOptions): Promise<T>;
	bind(client: RpcClient | null): ServiceDisposer;
	subscribe(listener: (client: RpcClient | null) => void): ServiceDisposer;
}

declare module "@deepseek-ai/cordis" {
	interface Context {
		i18n: ClientI18nServiceApi;
		theme: ClientThemeServiceApi;
		rpc: ClientRpcServiceApi;
	}
}

/** Browser Cordis `i18n` service with fiber-scoped namespace & locale subscriptions. */
export class ClientI18nService extends Service implements ClientI18nServiceApi {
	readonly t = t;
	readonly tLoose = tLoose;

	constructor(ctx: Context) {
		super(ctx, "i18n");
	}

	get locale(): string {
		return getLocaleSnapshot();
	}

	registerNamespace(namespace: string, dictionaries: Record<string, Record<string, string>>): ServiceDisposer {
		registerTranslationNamespace(namespace, dictionaries);
		let released = false;
		const rawDispose = () => {
			if (released) return;
			released = true;
			unregisterTranslationNamespace(namespace);
		};
		return this.ctx.effect(() => rawDispose);
	}

	bindNamespace(namespace: string): ReturnType<typeof bindTranslationNamespace> {
		return bindTranslationNamespace(namespace);
	}

	subscribe(listener: () => void): ServiceDisposer {
		const unsub = subscribeLocale(listener);
		return this.ctx.effect(() => unsub);
	}
}

/** Browser Cordis `theme` service exposing reactive color-scheme & theme state. */
export class ClientThemeService extends Service implements ClientThemeServiceApi {
	constructor(ctx: Context) {
		super(ctx, "theme");
	}

	get preference(): ThemePreference {
		return getThemePreference();
	}

	get resolved(): SystemTheme {
		return getResolvedSystemTheme();
	}

	get activeThemeId(): ActiveUiThemeId {
		return resolveActiveThemeId();
	}

	setPreference(next: ThemePreference): void {
		setThemePreference(next);
	}

	subscribe(listener: () => void): ServiceDisposer {
		const unsub = subscribeTheme(listener);
		return this.ctx.effect(() => unsub);
	}
}

/** Browser Cordis `rpc` service tracking the active daemon JSON-RPC client. */
export class ClientRpcService extends Service implements ClientRpcServiceApi {
	private ownerSeq = 0;
	private readonly stack: Array<{ owner: number; client: RpcClient | null }> = [];
	private readonly listeners = new Set<(client: RpcClient | null) => void>();

	constructor(ctx: Context) {
		super(ctx, "rpc");
	}

	get client(): RpcClient | null {
		const top = this.stack[this.stack.length - 1];
		return top ? top.client : null;
	}

	get connected(): boolean {
		return this.client !== null;
	}

	private notify(): void {
		const current = this.client;
		for (const listener of this.listeners) listener(current);
	}

	request<T = unknown>(method: string, params?: unknown, opts?: RpcRequestOptions): Promise<T> {
		const active = this.client;
		if (!active) {
			return Promise.reject(new Error(`RPC client is not connected (method: ${method})`));
		}
		return active.request<T>(method, params, opts);
	}

	bind(client: RpcClient | null): ServiceDisposer {
		const entry = { owner: ++this.ownerSeq, client };
		this.stack.push(entry);
		this.notify();
		let released = false;
		const rawDispose = () => {
			if (released) return;
			released = true;
			const index = this.stack.indexOf(entry);
			if (index >= 0) {
				this.stack.splice(index, 1);
				this.notify();
			}
		};
		return this.ctx.effect(() => rawDispose);
	}

	subscribe(listener: (client: RpcClient | null) => void): ServiceDisposer {
		this.listeners.add(listener);
		const rawDispose = () => {
			this.listeners.delete(listener);
		};
		return this.ctx.effect(() => rawDispose);
	}
}
