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

import { createHash } from "node:crypto";
import type { UsageReport } from "@musepi/pi-ai";
import { getConfigRootDir, mapWithConcurrency } from "@musepi/pi-utils";
import type { DaemonService } from "../daemon/services/types";
import { DRIVABLE_KINDS } from "./binding";
import {
	type CustomLocalAgent,
	removeCustomLocalAgent,
	sanitizeCustomLocalAgents,
	upsertCustomLocalAgent,
} from "./custom";
import {
	type DetectDeps,
	detectLocalAgent,
	detectSignIn,
	findExecutable,
	type LocalAgentDetection,
	signInCommandFor,
} from "./detect";
import { LocalAgentInstallManager, type LocalAgentInstallStatus } from "./installer";
import { guidedRowFields, LocalLoginRunner, LoginFlowError, type LoginRunSnapshot } from "./login";
import { type LocalAgentProbeResult, probeAcpCatalog, probeLocalAgentHandshake } from "./probe";
import {
	type LocalAgentProfile,
	parseProfileEngineRef,
	profileCredentialFiles,
	profileEnvFor,
	profileSpawnArgs,
	sanitizeLocalAgentProfiles,
	slugifyProfileId,
	validateProfileInput,
} from "./profiles";
import { localEngineIdOf } from "./provider";
import {
	defaultLocalAgentQuotaStore,
	engineSupportsQuota,
	type LocalAgentQuotaResult,
	type LocalAgentQuotaStore,
	localQuotaToUsageReport,
} from "./quota";
import { BUILTIN_LOCAL_AGENTS, builtinLocalAgent, type LocalAgentEngine } from "./registry";
import { type CliUpdateRow, LocalAgentUpdateManager } from "./updates";

export const DETECT_CACHE_MS = 30_000;
/** Effort-ladder cache per engine+model: the ladder changes only when the CLI
 *  or config changes; a picker reopen within this window reuses the probe. */
export const MODEL_EFFORT_CACHE_MS = 60_000;

/** Detection probes spawn CLI processes per engine; bound how many run at
 *  once. Login-status probes get a tighter cap inside detect.ts. */
const DETECT_CONCURRENCY = 5;

export interface LocalAgentRow extends LocalAgentDetection {
	custom?: boolean;
	/** A driver exists for this kind today (binding.DRIVABLE_KINDS); the
	 *  management pane badges it instead of re-deriving the set client-side. */
	drivable: boolean;
}

export interface LocalAgentsSettingsPort {
	get(key: "localAgents.custom" | "localAgents.profiles"): Promise<unknown>;
	set(key: "localAgents.custom" | "localAgents.profiles", value: unknown): Promise<void>;
}

/** A bot binding snapshot for the profile-delete guard (id/name/engine). */
export interface BoundBotRef {
	id: string;
	name: string;
	engine?: string;
}

export interface LocalAgentsServiceOptions {
	settings: LocalAgentsSettingsPort;
	detectDeps?: DetectDeps;
	/** Guided-login runner override (tests inject a fake spawn). */
	loginRunner?: LocalLoginRunner;
	/** Bots currently bound anywhere (profile delete guard). */
	boundBots?: () => readonly BoundBotRef[];
	/** Config root for default profile dirs (tests inject a temp root). */
	configRoot?: string;
	/** Official-CLI quota store override (tests inject a fake prober). */
	quotaStore?: LocalAgentQuotaStore;
	/** CLI update manager override (tests inject fake registry/runner). */
	updateManager?: LocalAgentUpdateManager;
	/** Managed CLI install manager override (tests inject fake runner). */
	installManager?: LocalAgentInstallManager;
	now?: () => number;
}

export class LocalAgentsService implements DaemonService {
	readonly key = "localAgents";
	readonly routes = {
		"localAgents.list": "list",
		"localAgents.refresh": "refresh",
		"localAgents.probe": "probe",
		"localAgents.quotas": "quotas",
		"localAgents.quota": "quota",
		"localAgents.updatesList": "updatesList",
		"localAgents.updateStart": "updateStart",
		"localAgents.updateAll": "updateAll",
		"localAgents.install": "install",
		"localAgents.installStatus": "installStatus",
		"localAgents.uninstallManaged": "uninstallManaged",
		"localAgents.customList": "customList",
		"localAgents.customUpsert": "customUpsert",
		"localAgents.customRemove": "customRemove",
		"localAgents.loginBegin": "loginBegin",
		"localAgents.loginStatus": "loginStatus",
		"localAgents.loginSubmit": "loginSubmit",
		"localAgents.loginCancel": "loginCancel",
		"localAgents.loginLogout": "loginLogout",
		"localAgents.profileList": "profileList",
		"localAgents.profileUpsert": "profileUpsert",
		"localAgents.profileRemove": "profileRemove",
	} as const;

	readonly #settings: LocalAgentsSettingsPort;
	readonly #detectDeps: DetectDeps;
	readonly #loginRunnerOption?: LocalLoginRunner;
	#loginRunner: LocalLoginRunner | null = null;
	readonly #boundBots?: () => readonly BoundBotRef[];
	readonly #configRoot?: string;
	readonly #quotaStore: LocalAgentQuotaStore;
	readonly #updateManagerOption?: LocalAgentUpdateManager;
	#updateManager: LocalAgentUpdateManager | null = null;
	readonly #installManagerOption?: LocalAgentInstallManager;
	#installManager: LocalAgentInstallManager | null = null;
	readonly #now: () => number;
	#cache: { at: number; rows: LocalAgentRow[] } | null = null;
	#inflight: Promise<LocalAgentRow[]> | null = null;
	#detectGen = 0;
	#effortCache = new Map<string, { at: number; efforts: string[]; defaultModel?: { id: string; label?: string } }>();

	constructor(options: LocalAgentsServiceOptions) {
		this.#settings = options.settings;
		this.#detectDeps = options.detectDeps ?? {};
		this.#loginRunnerOption = options.loginRunner;
		this.#boundBots = options.boundBots;
		this.#configRoot = options.configRoot;
		this.#quotaStore = options.quotaStore ?? defaultLocalAgentQuotaStore;
		this.#updateManagerOption = options.updateManager;
		this.#installManagerOption = options.installManager;
		this.#now = options.now ?? Date.now;
	}

	#root(): string {
		return this.#configRoot ?? getConfigRootDir();
	}

	#login(): LocalLoginRunner {
		this.#loginRunner ??= this.#loginRunnerOption ?? new LocalLoginRunner({ detectDeps: this.#detectDeps });
		return this.#loginRunner;
	}

	/** Engine (+ optional named profile) from login params, with the
	 *  custom-entry refusal spelled out (customs have no guided flow —
	 *  manual command only). Accepts a bare engine id, a full
	 *  `engine@profile` ref, or id + explicit profileId. */
	async #loginTarget(params: Record<string, unknown>): Promise<{ engineId: string; profile?: LocalAgentProfile }> {
		const rawId =
			typeof params.id === "string" ? params.id : typeof params.engineId === "string" ? params.engineId : "";
		if (!rawId) throw new LoginFlowError("bot/invalid", "local agent id is required");
		const parsed = parseProfileEngineRef(rawId);
		const profileId =
			parsed.profileId ?? (typeof params.profileId === "string" && params.profileId ? params.profileId : undefined);
		if (builtinLocalAgent(parsed.engineId)) {
			if (!profileId) return { engineId: parsed.engineId };
			const profile = (await this.#profiles()).find(
				candidate => candidate.engineId === parsed.engineId && candidate.id === profileId,
			);
			if (!profile) {
				throw new LoginFlowError("bot/not-found", `unknown profile "${profileId}" for ${parsed.engineId}`);
			}
			return { engineId: parsed.engineId, profile };
		}
		const customs = await this.customList();
		if (customs.some(entry => entry.id === rawId)) {
			throw new LoginFlowError(
				"bot/unsupported",
				"custom local agents have no guided login flow; use their manual sign-in command",
			);
		}
		throw new LoginFlowError("bot/not-found", `unknown local agent ${rawId}`);
	}

	async loginBegin(params: Record<string, unknown> = {}): Promise<LoginRunSnapshot> {
		const target = await this.#loginTarget(params);
		return this.#login().beginLogin(target.engineId, target.profile);
	}

	async loginStatus(params: Record<string, unknown> = {}): Promise<LoginRunSnapshot> {
		const target = await this.#loginTarget(params);
		return this.#login().status(target.engineId, target.profile);
	}

	async loginSubmit(params: Record<string, unknown> = {}): Promise<LoginRunSnapshot> {
		const target = await this.#loginTarget(params);
		const value = typeof params.value === "string" ? params.value : "";
		return this.#login().submitLogin(target.engineId, target.profile, value);
	}

	async loginCancel(params: Record<string, unknown> = {}): Promise<LoginRunSnapshot> {
		const target = await this.#loginTarget(params);
		return this.#login().cancelLogin(target.engineId, target.profile);
	}

	async loginLogout(params: Record<string, unknown> = {}): Promise<{ ok: true; engineId: string }> {
		const target = await this.#loginTarget(params);
		return this.#login().logout(target.engineId, target.profile);
	}

	// ── named-account profiles (settings-backed) ───────────────────────────

	async #profiles(): Promise<LocalAgentProfile[]> {
		return sanitizeLocalAgentProfiles(await this.#settings.get("localAgents.profiles"));
	}

	async profileList(): Promise<LocalAgentProfile[]> {
		return this.#profiles();
	}

	async profileUpsert(
		params: Record<string, unknown> = {},
	): Promise<{ entry: LocalAgentProfile; list: LocalAgentProfile[] }> {
		const input = (params.entry ?? params) as Record<string, unknown>;
		const current = await this.#profiles();
		const rawName = typeof input.name === "string" ? input.name.trim() : "";
		const wantedEngine = typeof input.engineId === "string" ? input.engineId.trim() : "";
		const explicitId = typeof input.id === "string" && input.id.trim() ? input.id.trim().toLowerCase() : "";
		let wantedId = explicitId || slugifyProfileId(rawName);
		if (!explicitId && wantedId === "account" && /[^\x00-\x7f]/.test(rawName)) {
			const base = `account-${createHash("sha256").update(rawName).digest("hex").slice(0, 6)}`;
			let candidate = base;
			let suffix = 2;
			while (
				current.some(
					profile => profile.engineId === wantedEngine && profile.id === candidate && profile.name !== rawName,
				)
			) {
				candidate = `${base}-${suffix++}`;
			}
			wantedId = candidate;
		}
		const existing = current.filter(profile => !(profile.engineId === wantedEngine && profile.id === wantedId));
		const entry = validateProfileInput(explicitId ? input : { ...input, id: wantedId }, existing, {
			configRoot: this.#root(),
			homeDir: this.#detectDeps.homeDir,
			platform: this.#detectDeps.platform ?? process.platform,
		});
		const at = current.findIndex(profile => profile.engineId === entry.engineId && profile.id === entry.id);
		const list = at >= 0 ? current.map((profile, index) => (index === at ? entry : profile)) : [...current, entry];
		await this.#settings.set("localAgents.profiles", list);
		this.#invalidateCache();
		this.#effortCache.clear();
		return { entry, list };
	}

	async profileRemove(params: Record<string, unknown> = {}): Promise<{ list: LocalAgentProfile[] }> {
		const rawId = typeof params.id === "string" ? params.id : "";
		const engineId = typeof params.engineId === "string" ? params.engineId : parseProfileEngineRef(rawId).engineId;
		const profileId =
			typeof params.profileId === "string" && params.profileId
				? params.profileId
				: (parseProfileEngineRef(rawId).profileId ?? rawId);
		if (!engineId || !profileId) throw new Error("localAgents.profileRemove: engineId and profile id are required");
		const profiles = await this.#profiles();
		const target = profiles.find(profile => profile.engineId === engineId && profile.id === profileId);
		if (!target) throw new Error(`localAgents.profileRemove: unknown profile "${profileId}" for ${engineId}`);
		// Bound-bot guard (main-bot guard shape): refuse while any bot is
		// bound, naming it. Deleting never touches the user's configDir —
		// this only unregisters the profile.
		for (const bot of this.#boundBots?.() ?? []) {
			const bound = bot.engine ? parseProfileEngineRef(localEngineIdOf(bot.engine) ?? "") : null;
			if (bound && bound.engineId === engineId && bound.profileId === profileId) {
				throw new Error(
					`profile "${target.name}" is bound to bot "${bot.name}" (${bot.id}) — unbind the bot before deleting the profile`,
				);
			}
		}
		const list = profiles.filter(profile => profile !== target);
		await this.#settings.set("localAgents.profiles", list);
		this.#invalidateCache();
		this.#effortCache.clear();
		return { list };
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
		this.#invalidateCache();
		this.#effortCache.clear();
		return { entry, list };
	}

	async customRemove(params: { id?: unknown } = {}): Promise<{ list: CustomLocalAgent[] }> {
		const id = typeof params.id === "string" ? params.id : "";
		if (!id) throw new Error("localAgents.customRemove: id is required");
		const list = removeCustomLocalAgent(await this.customList(), id);
		await this.#settings.set("localAgents.custom", list);
		this.#invalidateCache();
		this.#effortCache.clear();
		return { list };
	}

	// ── detection ───────────────────────────────────────────────────────────

	#invalidateCache(): void {
		this.#cache = null;
		this.#detectGen += 1;
		this.#inflight = null;
	}

	#startDetect(): Promise<LocalAgentRow[]> {
		if (this.#inflight) return this.#inflight;
		const gen = this.#detectGen;
		const run = this.#detectAll()
			.then(rows => {
				if (this.#detectGen === gen) {
					this.#cache = { at: this.#now(), rows };
				}
				return rows;
			})
			.finally(() => {
				if (this.#inflight === run) this.#inflight = null;
			});
		this.#inflight = run;
		return run;
	}

	async list(): Promise<LocalAgentRow[]> {
		const now = this.#now();
		if (this.#cache) {
			if (now - this.#cache.at >= DETECT_CACHE_MS && !this.#inflight) {
				// Stale-while-revalidate: serve last known rows immediately so
				// opening a picker never blocks on CLI probes after the TTL.
				void this.#startDetect().catch(() => {});
			}
			return this.#cache.rows;
		}
		return this.#startDetect();
	}

	async refresh(): Promise<LocalAgentRow[]> {
		this.#invalidateCache();
		return this.#startDetect();
	}

	/** Kick off non-blocking startup detection when cache is cold. */
	warmUp(): void {
		if (this.#cache || this.#inflight) return;
		void this.#startDetect().catch(() => {});
	}

	/**
	 * Run a live handshake diagnostic against one local agent (builtin,
	 * profiled `engine@profile`, or custom entry). Returns structured
	 * `{ ok, protocolVersion, agentInfo, capabilities, models, latencyMs, error }`.
	 */
	async probe(params: Record<string, unknown> = {}): Promise<LocalAgentProbeResult> {
		const rawId =
			typeof params.id === "string"
				? params.id.trim()
				: typeof params.engineId === "string"
					? params.engineId.trim()
					: "";
		if (!rawId) {
			throw new Error("localAgents.probe: id or engineId is required");
		}
		const normalizedId = rawId.startsWith("local:") ? (localEngineIdOf(rawId) ?? rawId) : rawId;
		const parsed = parseProfileEngineRef(normalizedId);
		const profileId =
			parsed.profileId ??
			(typeof params.profileId === "string" && params.profileId.trim() ? params.profileId.trim() : undefined);
		const timeoutMs =
			typeof params.timeoutMs === "number" && Number.isFinite(params.timeoutMs)
				? Math.max(500, Math.min(30_000, Math.round(params.timeoutMs)))
				: 10_000;
		const platform = this.#detectDeps.platform ?? process.platform;

		const custom = (await this.customList()).find(entry => entry.id === normalizedId);
		if (custom) {
			return probeLocalAgentHandshake(
				{
					id: custom.id,
					command: custom.command,
					args: custom.args,
					...(custom.env ? { env: custom.env } : {}),
				},
				{
					kind: custom.kind,
					timeoutMs,
					homeDir: this.#detectDeps.homeDir,
					pathEnv: this.#detectDeps.pathEnv,
					platform,
					fileExists: this.#detectDeps.fileExists,
					runVersion: this.#detectDeps.runVersion,
				},
			);
		}
		const builtin = builtinLocalAgent(parsed.engineId);
		if (!builtin) {
			return {
				ok: false,
				engineId: normalizedId,
				...(profileId ? { profileId } : {}),
				kind: "acp",
				latencyMs: 0,
				error: `Unknown local agent "${normalizedId}"`,
			};
		}
		let args = builtin.args;
		let env = this.#detectDeps.env;
		if (profileId) {
			const profile = (await this.#profiles()).find(
				candidate => candidate.engineId === builtin.id && candidate.id === profileId,
			);
			if (!profile) {
				return {
					ok: false,
					engineId: `${builtin.id}@${profileId}`,
					profileId,
					kind: builtin.kind,
					latencyMs: 0,
					error: `Unknown profile "${profileId}" for ${builtin.id}`,
				};
			}
			args = profileSpawnArgs(builtin.id, profile.configDir, builtin.args);
			env = { ...(this.#detectDeps.env ?? {}), ...profileEnvFor(builtin.id, profile.configDir, platform) };
		}
		return probeLocalAgentHandshake(
			{
				id: profileId ? `${builtin.id}@${profileId}` : builtin.id,
				command: builtin.command,
				...(args ? { args } : {}),
				...(env ? { env } : {}),
			},
			{
				kind: builtin.kind,
				...(profileId ? { profileId } : {}),
				timeoutMs,
				homeDir: this.#detectDeps.homeDir,
				pathEnv: this.#detectDeps.pathEnv,
				platform,
				fileExists: this.#detectDeps.fileExists,
				runVersion: this.#detectDeps.runVersion,
			},
		);
	}

	async #detectAll(): Promise<LocalAgentRow[]> {
		// One bounded pool over every row kind. Task order is preserved in
		// the result (engines, then customs, then profiles — the serial
		// scan's segment order), so rows come back identical, just sooner.
		const engines: LocalAgentEngine[] = [...BUILTIN_LOCAL_AGENTS];
		const customs = await this.customList();
		const profiles = await this.#profiles();
		const tasks: Array<() => Promise<LocalAgentRow>> = [
			...engines.map(engine => async (): Promise<LocalAgentRow> => {
				const detected = await detectLocalAgent(engine, this.#detectDeps);
				return {
					...detected,
					drivable: DRIVABLE_KINDS.includes(engine.kind) && engine.driver !== "none",
					...guidedRowFields(engine.id, this.#detectDeps.platform ?? process.platform),
				};
			}),
			...customs.map(custom => () => this.#detectCustom(custom)),
			...profiles.map(profile => () => this.#detectProfile(profile)),
		];
		return mapWithConcurrency(tasks, DETECT_CONCURRENCY, task => task());
	}

	/** One named-account row: same binary, profile-isolated probes. */
	async #detectProfile(profile: LocalAgentProfile): Promise<LocalAgentRow> {
		const platform = this.#detectDeps.platform ?? process.platform;
		const base = builtinLocalAgent(profile.engineId);
		if (!base) {
			// Registry rows for a vanished builtin stay visible as undetected
			// placeholders (the picker greys them; binding refuses).
			return {
				id: `${profile.engineId}@${profile.id}`,
				name: profile.name,
				kind: "acp",
				detected: false,
				signedIn: null,
				loginState: null,
				drivable: false,
				profileId: profile.id,
				profileName: profile.name,
			};
		}
		const engine: LocalAgentEngine = {
			...base,
			args: profileSpawnArgs(base.id, profile.configDir, base.args),
			credentialPaths:
				profileCredentialFiles(base.id, profile.configDir, platform).length > 0
					? profileCredentialFiles(base.id, profile.configDir, platform)
					: base.credentialPaths,
		};
		const detected = await detectLocalAgent(engine, {
			...this.#detectDeps,
			env: { ...(this.#detectDeps.env ?? {}), ...profileEnvFor(base.id, profile.configDir, platform) },
		});
		// The copyable sign-in string must target THIS account: env prefix
		// (posix assignment / PowerShell $env:) plus antigravity's
		// --gemini-dir flag form (W338; dsbot signInFor caliber).
		const envMap = profileEnvFor(base.id, profile.configDir, platform);
		let signIn = detected.signIn;
		if (base.id === "antigravity" && detected.command) {
			signIn = signInCommandFor(
				{
					command: base.command,
					signIn: `agy acp --gemini-dir ${profile.configDir} --app-data-dir antigravity-acp --login`,
				},
				detected.command,
				platform,
			);
		}
		if (signIn && Object.keys(envMap).length > 0) {
			signIn =
				platform === "win32"
					? `${Object.entries(envMap)
							.map(([key, value]) => `$env:${key}="${value.replace(/"/g, "")}"`)
							.join("; ")}; ${signIn}`
					: `${Object.entries(envMap)
							.map(([key, value]) => `${key}="${value.replace(/"/g, "")}"`)
							.join(" ")} ${signIn}`;
		}
		return {
			...detected,
			...(signIn !== undefined ? { signIn } : {}),
			id: `${base.id}@${profile.id}`,
			profileId: profile.id,
			profileName: profile.name,
			drivable: DRIVABLE_KINDS.includes(base.kind) && base.driver !== "none",
			...guidedRowFields(base.id, platform),
		};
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

	/** Resolve custom entry's command without probing (settings page rows). */
	resolveCustomCommand(custom: CustomLocalAgent): string | undefined {
		return findExecutable(expandHome(custom.command, this.#detectDeps.homeDir), this.#detectDeps);
	}

	/**
	 * Thinking-effort ladder for one `local:<engineId>[/<model>]` selector,
	 * read lazily from the engine's ACP session config option (OpenCode names a
	 * model's efforts only after that model is selected). Returns null when the
	 * engine is unknown, unavailable, not ACP-driven, or exposes no effort
	 * option — callers hide the ladder rather than inventing levels.
	 */
	async modelEfforts(selector: string): Promise<string[] | null> {
		const details = await this.modelDetails(selector);
		return details ? details.efforts : null;
	}

	async modelDetails(
		selector: string,
	): Promise<{ efforts: string[]; defaultModel?: { id: string; label?: string } } | null> {
		const raw = selector.trim();
		if (!raw.startsWith("local:")) return null;
		const rest = raw.slice("local:".length);
		if (rest === "") return null;
		const slash = rest.indexOf("/");
		const engineId = slash < 0 ? rest : rest.slice(0, slash);
		const model = slash < 0 ? undefined : rest.slice(slash + 1).trim() || undefined;
		if (!engineId) return null;
		const cacheKey = `${engineId}\0${model ?? ""}`;
		const cached = this.#effortCache.get(cacheKey);
		const now = this.#now();
		if (cached && now - cached.at < MODEL_EFFORT_CACHE_MS) {
			return {
				efforts: cached.efforts,
				...(cached.defaultModel ? { defaultModel: cached.defaultModel } : {}),
			};
		}

		const custom = await this.customList();
		const customEntry = custom.find(entry => entry.id === engineId);
		let spec:
			| { id: string; command: string; args?: readonly string[]; env?: Record<string, string>; model?: string }
			| undefined;
		let kind: string | undefined;
		if (customEntry) {
			kind = customEntry.kind;
			spec = {
				id: customEntry.id,
				command: customEntry.command,
				...(customEntry.args ? { args: customEntry.args } : {}),
				...(customEntry.env ? { env: customEntry.env } : {}),
				...(model ? { model } : {}),
			};
		} else {
			const ref = parseProfileEngineRef(engineId);
			const base = builtinLocalAgent(ref.engineId);
			if (!base) return null;
			kind = base.kind;
			let args = base.args;
			let env: Record<string, string> | undefined;
			if (ref.profileId) {
				const profile = (await this.#profiles()).find(
					candidate => candidate.engineId === ref.engineId && candidate.id === ref.profileId,
				);
				if (!profile) return null;
				args = profileSpawnArgs(base.id, profile.configDir, base.args);
				env = profileEnvFor(base.id, profile.configDir);
			}
			spec = {
				id: engineId,
				command: base.command,
				...(args ? { args } : {}),
				...(env ? { env } : {}),
				...(model ? { model } : {}),
			};
		}
		// Only ACP sessions expose a generic model/effort config option today.
		// Other kinds keep no ladder (native drivers advertise no generic
		// effort protocol yet) — hidden, never fabricated.
		if (kind !== "acp") return null;
		const timeoutMs = this.#detectDeps.modelProbeTimeoutMs ?? 15_000;
		let probed: { efforts: string[]; defaultModel?: { id: string; label?: string } } | null = null;
		try {
			const probe = this.#detectDeps.acpCatalogProbe ?? probeAcpCatalog;
			probed = await probe(spec, { timeoutMs });
		} catch {
			probed = null;
		}
		if (!probed) return null;
		const defaultModel = !model ? probed.defaultModel : undefined;
		this.#effortCache.set(cacheKey, {
			at: this.#now(),
			efforts: probed.efforts,
			...(defaultModel ? { defaultModel } : {}),
		});
		if (defaultModel && this.#cache) {
			const cachedRow = this.#cache.rows.find(row => row.id === engineId);
			if (cachedRow && !cachedRow.defaultModel) cachedRow.defaultModel = defaultModel;
		}
		return {
			efforts: probed.efforts,
			...(defaultModel ? { defaultModel } : {}),
		};
	}

	// ── official-CLI subscription quotas ────────────────────────────────────

	async #resolveQuotaEnv(row: LocalAgentRow): Promise<Record<string, string | undefined>> {
		const platform = this.#detectDeps.platform ?? process.platform;
		const base: Record<string, string | undefined> = { ...(this.#detectDeps.env ?? {}) };
		if (!row.profileId) return base;
		const ref = parseProfileEngineRef(row.id);
		const profile = (await this.#profiles()).find(
			candidate => candidate.engineId === ref.engineId && candidate.id === row.profileId,
		);
		if (!profile) return base;
		return { ...base, ...profileEnvFor(ref.engineId, profile.configDir, platform) };
	}

	async quotas(params: Record<string, unknown> = {}): Promise<{ quotas: Record<string, LocalAgentQuotaResult> }> {
		const refresh = params.refresh === true;
		const rows = await this.list();
		const targets = rows.filter(
			row =>
				row.custom !== true && row.detected && row.command && engineSupportsQuota(row.id) && row.signedIn !== false,
		);
		if (!refresh && params.cachedOnly === true) {
			return { quotas: this.#quotaStore.peekAll() };
		}
		const quotas: Record<string, LocalAgentQuotaResult> = {};
		await mapWithConcurrency(targets, 3, async row => {
			const env = await this.#resolveQuotaEnv(row);
			quotas[row.id] = await this.#quotaStore.read(row.id, row.command!, {
				env,
				version: row.version,
				refresh,
			});
		});
		return { quotas };
	}

	async quota(params: Record<string, unknown> = {}): Promise<LocalAgentQuotaResult> {
		const rawId =
			typeof params.route === "string" ? params.route.trim() : typeof params.id === "string" ? params.id.trim() : "";
		if (!rawId) throw new Error("localAgents.quota: id or route is required");
		const normalizedId = rawId.startsWith("local:") ? (localEngineIdOf(rawId) ?? rawId) : rawId;
		if (!engineSupportsQuota(normalizedId)) {
			return {
				status: "unsupported",
				fetchedAt: this.#now(),
				groups: [],
				unsupportedReason: "unavailable",
				error: null,
			};
		}
		const rows = await this.list();
		const row = rows.find(candidate => candidate.id === normalizedId);
		if (!row?.detected || !row.command) {
			return {
				status: "unsupported",
				fetchedAt: this.#now(),
				groups: [],
				unsupportedReason: "unavailable",
				error: null,
			};
		}
		if (row.signedIn === false) {
			return {
				status: "unsupported",
				fetchedAt: this.#now(),
				groups: [],
				unsupportedReason: "not-signed-in",
				error: null,
			};
		}
		const env = await this.#resolveQuotaEnv(row);
		return this.#quotaStore.read(row.id, row.command, {
			env,
			version: row.version,
			refresh: params.refresh === true,
		});
	}

	/** Convert all detected local-agent quota readings into normalized UsageReports. */
	async quotaReports(opts: { refresh?: boolean } = {}): Promise<UsageReport[]> {
		const rows = await this.list();
		const targets = rows.filter(
			row =>
				row.custom !== true && row.detected && row.command && engineSupportsQuota(row.id) && row.signedIn !== false,
		);
		const reports: UsageReport[] = [];
		await mapWithConcurrency(targets, 3, async row => {
			const env = await this.#resolveQuotaEnv(row);
			const reading = await this.#quotaStore.read(row.id, row.command!, {
				env,
				version: row.version,
				refresh: opts.refresh === true,
			});
			const baseEngineId = parseProfileEngineRef(row.id).engineId;
			const report = localQuotaToUsageReport(row.id, reading, {
				engineId: baseEngineId,
				engineName: row.name,
				...(row.profileId ? { profileId: row.profileId } : {}),
				...(row.profileName ? { profileName: row.profileName } : {}),
				...(row.accountLabel ? { accountLabel: row.accountLabel } : {}),
			});
			if (report) reports.push(report);
		});
		return reports;
	}

	// ── CLI version checks & updates ────────────────────────────────────────

	#updates(): LocalAgentUpdateManager {
		this.#updateManager ??=
			this.#updateManagerOption ??
			new LocalAgentUpdateManager({
				listTargets: async () => {
					const rows = await this.list();
					return rows
						.filter(row => row.custom !== true && !row.profileId && row.detected && row.command && row.version)
						.map(row => ({
							engineId: row.id,
							name: row.name,
							foundPath: row.command!,
							version: row.version!,
						}));
				},
				onUpdated: () => {
					this.#invalidateCache();
				},
			});
		return this.#updateManager;
	}

	async updatesList(params: Record<string, unknown> = {}): Promise<{ rows: CliUpdateRow[] }> {
		const rows = await this.#updates().list({ fresh: params.fresh === true });
		return { rows };
	}

	async updateStart(params: Record<string, unknown> = {}): Promise<{
		status: "started" | "manual" | "unavailable";
		row?: CliUpdateRow;
	}> {
		const key =
			typeof params.key === "string"
				? params.key.trim()
				: typeof params.engineId === "string"
					? params.engineId.trim()
					: "";
		if (!key) throw new Error("localAgents.updateStart: key or engineId is required");
		const result = await this.#updates().start(key);
		if (result === null) return { status: "unavailable" };
		if (result === "manual") return { status: "manual" };
		return { status: "started", row: result };
	}

	async updateAll(): Promise<{ rows: CliUpdateRow[] }> {
		const rows = await this.#updates().startAll();
		return { rows };
	}

	// ── managed one-click CLI installer ─────────────────────────────────────

	#installer(): LocalAgentInstallManager {
		this.#installManager ??=
			this.#installManagerOption ??
			new LocalAgentInstallManager({
				platform: this.#detectDeps.platform ?? process.platform,
				onChanged: () => {
					this.#invalidateCache();
				},
			});
		return this.#installManager;
	}

	async install(params: Record<string, unknown> = {}): Promise<LocalAgentInstallStatus> {
		const engineId =
			typeof params.engineId === "string"
				? params.engineId.trim()
				: typeof params.id === "string"
					? params.id.trim()
					: "";
		if (!engineId) throw new Error("localAgents.install: engineId or id is required");
		return this.#installer().startInstall(engineId);
	}

	async installStatus(
		params: Record<string, unknown> = {},
	): Promise<LocalAgentInstallStatus | { statuses: Record<string, LocalAgentInstallStatus> }> {
		const engineId =
			typeof params.engineId === "string"
				? params.engineId.trim()
				: typeof params.id === "string"
					? params.id.trim()
					: "";
		if (engineId) return this.#installer().status(engineId);
		return { statuses: this.#installer().allStatuses() };
	}

	async uninstallManaged(
		params: Record<string, unknown> = {},
	): Promise<{ ok: boolean; engineId: string; error?: string }> {
		const engineId =
			typeof params.engineId === "string"
				? params.engineId.trim()
				: typeof params.id === "string"
					? params.id.trim()
					: "";
		if (!engineId) throw new Error("localAgents.uninstallManaged: engineId or id is required");
		return this.#installer().uninstallManaged(engineId);
	}
}

/** Expand a leading `~/` against the injected (or real) home directory. */
export function expandHome(command: string, homeDir?: string): string {
	if (!command.startsWith("~/") && command !== "~") return command;
	const home = homeDir ?? "";
	if (!home) return command;
	return home + command.slice(1);
}
