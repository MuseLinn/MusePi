/**
 * Local-agent detection + custom registry service (daemon side).
 *
 * Routes (`localAgents.*`):
 * - `localAgents.list` — built-in detections (find/version/sign-in) with the
 *   custom entries merged in as rows (detected the same way when their
 *   command resolves).
 * - `localAgents.refresh` — same, forcing a fresh probe round.
 * - `localAgents.customList` — the stored custom entries (no probing).
 * - `localAgents.customUpsert` / `localAgents.customRemove` — CRUD over the
 *   settings-backed list, validated by `custom.ts` before anything lands.
 *
 * Detection is cached per engine for {@link DETECT_CACHE_MS} so a page open
 * and its refresh button do not re-spawn seven version probes within the
 * same breath; refresh bypasses the cache.
 *
 * Guided login (`localAgents.loginBegin`/`loginStatus`/`loginSubmit`/
 * `loginCancel`/`loginLogout`, W318) spawns the CLI's own login command
 * through `login.ts` — per-engine mutex, sanitized URL/user-code
 * challenges, terminal states lingering for the polling UI. Engines
 * without a guided flow keep the copy-manual-command path.
 */
import type { DaemonService } from "../daemon/services/types";
import { DRIVABLE_KINDS } from "./binding";
import {
	type CustomLocalAgent,
	removeCustomLocalAgent,
	sanitizeCustomLocalAgents,
	upsertCustomLocalAgent,
} from "./custom";
import { type DetectDeps, detectLocalAgent, detectSignIn, findExecutable, type LocalAgentDetection } from "./detect";
import { guidedRowFields, LocalLoginRunner, LoginFlowError, type LoginRunSnapshot } from "./login";
import { BUILTIN_LOCAL_AGENTS, builtinLocalAgent, type LocalAgentEngine } from "./registry";

export const DETECT_CACHE_MS = 30_000;

export interface LocalAgentRow extends LocalAgentDetection {
	custom?: boolean;
	/** A driver exists for this kind today (binding.DRIVABLE_KINDS); the
	 *  management pane badges it instead of re-deriving the set client-side. */
	drivable: boolean;
}

export interface LocalAgentsSettingsPort {
	get(key: "localAgents.custom"): Promise<unknown>;
	set(key: "localAgents.custom", value: unknown): Promise<void>;
}

export interface LocalAgentsServiceOptions {
	settings: LocalAgentsSettingsPort;
	detectDeps?: DetectDeps;
	/** Guided-login runner override (tests inject a fake spawn). */
	loginRunner?: LocalLoginRunner;
	now?: () => number;
}

export class LocalAgentsService implements DaemonService {
	readonly key = "localAgents";
	readonly routes = {
		"localAgents.list": "list",
		"localAgents.refresh": "refresh",
		"localAgents.customList": "customList",
		"localAgents.customUpsert": "customUpsert",
		"localAgents.customRemove": "customRemove",
		"localAgents.loginBegin": "loginBegin",
		"localAgents.loginStatus": "loginStatus",
		"localAgents.loginSubmit": "loginSubmit",
		"localAgents.loginCancel": "loginCancel",
		"localAgents.loginLogout": "loginLogout",
	} as const;

	readonly #settings: LocalAgentsSettingsPort;
	readonly #detectDeps: DetectDeps;
	readonly #loginRunnerOption?: LocalLoginRunner;
	#loginRunner: LocalLoginRunner | null = null;
	readonly #now: () => number;
	#cache: { at: number; rows: LocalAgentRow[] } | null = null;
	#inflight: Promise<LocalAgentRow[]> | null = null;

	constructor(options: LocalAgentsServiceOptions) {
		this.#settings = options.settings;
		this.#detectDeps = options.detectDeps ?? {};
		this.#loginRunnerOption = options.loginRunner;
		this.#now = options.now ?? Date.now;
	}

	#login(): LocalLoginRunner {
		this.#loginRunner ??= this.#loginRunnerOption ?? new LocalLoginRunner({ detectDeps: this.#detectDeps });
		return this.#loginRunner;
	}

	/** Engine id from login params, with the custom-entry refusal spelled
	 *  out (customs have no guided flow — manual command only). */
	async #loginEngineId(params: Record<string, unknown>): Promise<string> {
		const id = typeof params.id === "string" ? params.id : typeof params.engineId === "string" ? params.engineId : "";
		if (!id) throw new LoginFlowError("bot/invalid", "local agent id is required");
		if (builtinLocalAgent(id)) return id;
		const customs = await this.customList();
		if (customs.some(entry => entry.id === id)) {
			throw new LoginFlowError(
				"bot/unsupported",
				"custom local agents have no guided login flow; use their manual sign-in command",
			);
		}
		throw new LoginFlowError("bot/not-found", `unknown local agent ${id}`);
	}

	async loginBegin(params: Record<string, unknown> = {}): Promise<LoginRunSnapshot> {
		return this.#login().beginLogin(await this.#loginEngineId(params));
	}

	async loginStatus(params: Record<string, unknown> = {}): Promise<LoginRunSnapshot> {
		return this.#login().status(await this.#loginEngineId(params));
	}

	async loginSubmit(params: Record<string, unknown> = {}): Promise<LoginRunSnapshot> {
		const value = typeof params.value === "string" ? params.value : "";
		return this.#login().submitLogin(await this.#loginEngineId(params), value);
	}

	async loginCancel(params: Record<string, unknown> = {}): Promise<LoginRunSnapshot> {
		return this.#login().cancelLogin(await this.#loginEngineId(params));
	}

	async loginLogout(params: Record<string, unknown> = {}): Promise<{ ok: true; engineId: string }> {
		return this.#login().logout(await this.#loginEngineId(params));
	}

	// ── custom storage (settings-backed) ────────────────────────────────────

	async customList(): Promise<CustomLocalAgent[]> {
		const raw = await this.#settings.get("localAgents.custom");
		return sanitizeCustomLocalAgents(raw);
	}

	async customUpsert(
		params: Record<string, unknown> = {},
	): Promise<{ entry: CustomLocalAgent; list: CustomLocalAgent[] }> {
		const current = await this.customList();
		const { list, entry } = upsertCustomLocalAgent(current, params.entry ?? params);
		await this.#settings.set("localAgents.custom", list);
		this.#cache = null;
		return { entry, list };
	}

	async customRemove(params: { id?: unknown } = {}): Promise<{ list: CustomLocalAgent[] }> {
		const id = typeof params.id === "string" ? params.id : "";
		if (!id) throw new Error("localAgents.customRemove: id is required");
		const list = removeCustomLocalAgent(await this.customList(), id);
		await this.#settings.set("localAgents.custom", list);
		this.#cache = null;
		return { list };
	}

	// ── detection ───────────────────────────────────────────────────────────

	async list(): Promise<LocalAgentRow[]> {
		const now = this.#now();
		if (this.#cache && now - this.#cache.at < DETECT_CACHE_MS) return this.#cache.rows;
		if (this.#inflight) return this.#inflight;
		const run = this.#detectAll()
			.then(rows => {
				this.#cache = { at: this.#now(), rows };
				return rows;
			})
			.finally(() => {
				this.#inflight = null;
			});
		this.#inflight = run;
		return run;
	}

	async refresh(): Promise<LocalAgentRow[]> {
		this.#cache = null;
		return this.list();
	}

	async #detectAll(): Promise<LocalAgentRow[]> {
		const engines: LocalAgentEngine[] = [...BUILTIN_LOCAL_AGENTS];
		const rows: LocalAgentRow[] = [];
		for (const engine of engines) {
			const detected = await detectLocalAgent(engine, this.#detectDeps);
			rows.push({
				...detected,
				drivable: DRIVABLE_KINDS.includes(engine.kind) && engine.driver !== "none",
				...guidedRowFields(engine.id, this.#detectDeps.platform ?? process.platform),
			});
		}
		for (const custom of await this.customList()) {
			rows.push(await this.#detectCustom(custom));
		}
		return rows;
	}

	async #detectCustom(custom: CustomLocalAgent): Promise<LocalAgentRow> {
		const engine: LocalAgentEngine = {
			id: custom.id,
			name: custom.name,
			kind: custom.kind,
			driver: custom.kind === "acp" ? "acp" : "native",
			badge: {
				glyph:
					custom.name
						.replace(/[^A-Za-z0-9]/g, "")
						.slice(0, 2)
						.toUpperCase() || "CU",
				ink: "muted",
			},
			command: expandHome(custom.command, this.#detectDeps.homeDir),
			args: custom.args,
			credentialPaths: [],
		};
		const detected = await detectLocalAgent(engine, this.#detectDeps);
		return {
			...detected,
			custom: true,
			drivable: DRIVABLE_KINDS.includes(custom.kind),
			signedIn: detectSignIn(engine, undefined, this.#detectDeps.fileExists),
		};
	}

	/** Resolve a custom entry's command without probing (settings page rows). */
	resolveCustomCommand(custom: CustomLocalAgent): string | undefined {
		return findExecutable(expandHome(custom.command, this.#detectDeps.homeDir), this.#detectDeps);
	}
}

/** Expand a leading `~/` against the injected (or real) home directory. */
export function expandHome(command: string, homeDir?: string): string {
	if (!command.startsWith("~/") && command !== "~") return command;
	const home = homeDir ?? "";
	if (!home) return command;
	return home + command.slice(1);
}
