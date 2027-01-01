/**
 * Local-agent capability & handshake probes that need a real protocol session.
 *
 * 1. `probeAcpCatalog`: opens a short-lived, MCP-less session in a throwaway
 *    directory, lets the driver select the requested model, and reports the
 *    advertised models + effort ladder (`models.detail` for `local:` selectors).
 * 2. `probeLocalAgentHandshake`: powers `localAgents.probe` diagnostics — runs
 *    a fast real ACP `initialize` (and lightweight `newSession` to read models,
 *    modes, and capabilities) or native CLI probe for Codex/Claude, returning
 *    latency, protocol version, agentInfo, capabilities, models, and any error.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { flattenSessionConfigSelectOptions, type SessionConfigOption } from "@musepi/pi-utils/acp";
import { type AcpAgentSpec, AcpDriver, acpEffortLevels, type AcpInitializeInfo } from "./acp-driver";
import { defaultRunVersion, findExecutable, parseCliVersion, type ProbeRunner } from "./detect";
import type { LocalAgentKind } from "./registry";
import { expandHome } from "./service";

export interface AcpCatalogProbe {
	/** Model choices the engine names in its session config options. */
	models: Array<{ id: string; label: string }>;
	/** Supported thinking levels, weakest first. Empty = engine offers none. */
	efforts: string[];
	/** Default model reported by the engine's initial ACP session, when known. */
	defaultModel?: { id: string; label?: string };
}

export interface LocalAgentProbeCapabilities {
	streaming: boolean;
	tools: boolean;
	mcp: boolean;
	models: boolean;
	modes: boolean;
	effort: boolean;
	loadSession: boolean;
	mcpHttp?: boolean;
	mcpSse?: boolean;
	promptImage?: boolean;
	promptAudio?: boolean;
	embeddedContext?: boolean;
	raw?: Record<string, unknown>;
}

export interface LocalAgentProbeResult {
	ok: boolean;
	engineId: string;
	profileId?: string;
	kind: LocalAgentKind;
	protocolVersion?: number | string;
	agentInfo?: { name?: string; title?: string; version?: string } | null;
	capabilities?: LocalAgentProbeCapabilities;
	models?: Array<{ id: string; label: string }>;
	modes?: Array<{ id: string; label: string; description?: string }>;
	efforts?: string[];
	latencyMs: number;
	error?: string;
}

const EFFORT_RANK: Record<string, number> = {
	none: 0,
	off: 0,
	minimal: 1,
	low: 2,
	medium: 3,
	high: 4,
	xhigh: 5,
	max: 6,
};

/** Order engine-advertised efforts weakest→strongest, dropping the default
 *  reset marker; engine order is kept for unknown labels. */
export function sortEffortLevels(levels: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: Array<{ level: string; index: number; rank: number }> = [];
	for (const raw of levels) {
		const level = raw?.trim();
		if (!level || level === "default" || seen.has(level)) continue;
		seen.add(level);
		out.push({ level, index: out.length, rank: EFFORT_RANK[level.toLowerCase()] ?? 100 });
	}
	return out.sort((a, b) => (a.rank === b.rank ? a.index - b.index : a.rank - b.rank)).map(entry => entry.level);
}

/** Model choices from an ACP session's config options. */
export function acpModelOptions(
	options: readonly SessionConfigOption[] | null | undefined,
): Array<{ id: string; label: string }> {
	const selects = (options ?? []).filter(
		(option): option is Extract<SessionConfigOption, { type: "select" }> => option.type === "select",
	);
	const modelOption =
		selects.find(option => option.id.toLowerCase() === "model") ??
		selects.find(option => option.category?.toLowerCase() === "model") ??
		selects.find(option => option.id.toLowerCase().includes("model"));
	if (!modelOption) return [];
	const seen = new Set<string>();
	const models: Array<{ id: string; label: string }> = [];
	for (const candidate of flattenSessionConfigSelectOptions(modelOption.options)) {
		const id = candidate.value?.trim();
		if (!id || seen.has(id)) continue;
		seen.add(id);
		models.push({ id, label: candidate.name?.trim() || id });
	}
	return models;
}

function acpDefaultModelId(options: readonly SessionConfigOption[] | null | undefined): string | undefined {
	const selects = (options ?? []).filter(
		(option): option is Extract<SessionConfigOption, { type: "select" }> => option.type === "select",
	);
	const modelOption =
		selects.find(option => option.id.toLowerCase() === "model") ??
		selects.find(option => option.category?.toLowerCase() === "model") ??
		selects.find(option => option.id.toLowerCase().includes("model"));
	const current = modelOption?.currentValue?.trim();
	return current || undefined;
}

export interface ProbeDriverLike {
	start(options?: { timeoutMs?: number; skipNewSession?: boolean }): Promise<{
		sessionId: string;
		initializeInfo?: AcpInitializeInfo;
	}>;
	dispose(): Promise<void>;
	readonly initializeInfo?: AcpInitializeInfo;
	readonly configOptions?: readonly SessionConfigOption[];
	readonly effortLevels?: string[];
	readonly availableModels?: Array<{ id: string; label: string }>;
	readonly currentModelId?: string;
	readonly availableModes?: Array<{ id: string; label: string; description?: string }>;
}

export interface ProbeOptions {
	timeoutMs?: number;
	/** Test seam: build the driver around a fake ACP fixture. */
	createDriver?: (spec: AcpAgentSpec) => ProbeDriverLike;
	/** Keep the probe directory when a test inspects it (never used in prod). */
	cwd?: string;
}

const PROBE_TIMEOUT_MS = 20_000;
const HANDSHAKE_PROBE_TIMEOUT_MS = 10_000;

/** Open one MCP-less ACP session and read the advertised models/efforts. */
export async function probeAcpCatalog(spec: AcpAgentSpec, options: ProbeOptions = {}): Promise<AcpCatalogProbe | null> {
	const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
	const dir = options.cwd ?? fs.mkdtempSync(path.join(os.tmpdir(), "musepi-local-probe-"));
	const probeSpec: AcpAgentSpec = {
		...spec,
		cwd: dir,
		// The spec may carry the binding's own effort; start from a clean
		// selection so probing works even if that value is now stale.
		effort: undefined,
	};
	const driver = options.createDriver?.(probeSpec) ?? new AcpDriver(probeSpec, {});
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			reject(new Error(`local agent "${spec.id}" probe timed out after ${timeoutMs}ms`));
		}, timeoutMs);
	});
	try {
		await Promise.race([driver.start({ timeoutMs }), timeout]);
		const configOptions = driver.configOptions ?? [];
		const rawEfforts = driver.effortLevels ?? acpEffortLevels(configOptions);
		const models = driver.availableModels?.length ? driver.availableModels : acpModelOptions(configOptions);
		const defaultModelId = driver.currentModelId?.trim() || acpDefaultModelId(configOptions);
		const defaultModelMatch = defaultModelId ? models.find(m => m.id === defaultModelId) : undefined;
		const defaultModel = defaultModelId
			? { id: defaultModelId, ...(defaultModelMatch?.label ? { label: defaultModelMatch.label } : {}) }
			: undefined;
		return {
			models,
			efforts: sortEffortLevels(rawEfforts),
			...(defaultModel ? { defaultModel } : {}),
		};
	} catch {
		return null;
	} finally {
		if (timer) clearTimeout(timer);
		await driver.dispose().catch(() => {});
		if (!options.cwd) {
			try {
				fs.rmSync(dir, { recursive: true, force: true });
			} catch {
				// temp cleanup is best-effort
			}
		}
	}
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function normalizeAcpCapabilities(
	rawCaps: Record<string, unknown> | undefined,
	modelsCount: number,
	modesCount: number,
	effortsCount: number,
): LocalAgentProbeCapabilities {
	const mcpCaps = asRecord(rawCaps?.mcpCapabilities);
	const promptCaps = asRecord(rawCaps?.promptCapabilities);
	const mcpHttp = typeof mcpCaps?.http === "boolean" ? mcpCaps.http : true;
	const mcpSse = typeof mcpCaps?.sse === "boolean" ? mcpCaps.sse : undefined;
	return {
		streaming: true,
		tools: true,
		mcp: mcpHttp || mcpSse === true,
		models: modelsCount > 0,
		modes: modesCount > 0,
		effort: effortsCount > 0,
		loadSession: rawCaps?.loadSession === true,
		...(mcpCaps !== undefined ? { mcpHttp } : {}),
		...(mcpSse !== undefined ? { mcpSse } : {}),
		...(typeof promptCaps?.image === "boolean" ? { promptImage: promptCaps.image } : {}),
		...(typeof promptCaps?.audio === "boolean" ? { promptAudio: promptCaps.audio } : {}),
		...(typeof promptCaps?.embeddedContext === "boolean" ? { embeddedContext: promptCaps.embeddedContext } : {}),
		...(rawCaps ? { raw: rawCaps } : {}),
	};
}

export interface HandshakeProbeOptions extends ProbeOptions {
	kind?: LocalAgentKind;
	profileId?: string;
	homeDir?: string;
	pathEnv?: string;
	platform?: NodeJS.Platform;
	fileExists?: (candidate: string) => boolean;
	runVersion?: ProbeRunner;
}

/**
 * Run a fast real handshake diagnostic against an ACP, Codex, or Claude local
 * agent spec. Never throws for connection/binary failures — always returns a
 * structured {@link LocalAgentProbeResult} with `latencyMs`.
 */
export async function probeLocalAgentHandshake(
	spec: AcpAgentSpec,
	options: HandshakeProbeOptions = {},
): Promise<LocalAgentProbeResult> {
	const kind: LocalAgentKind = options.kind ?? "acp";
	const timeoutMs = Math.max(500, Math.min(30_000, options.timeoutMs ?? HANDSHAKE_PROBE_TIMEOUT_MS));
	const startedAt = performance.now();
	const elapsed = () => Math.max(0, Math.round(performance.now() - startedAt));

	const expanded = expandHome(spec.command, options.homeDir);
	const resolved = findExecutable(expanded, {
		pathEnv: options.pathEnv,
		homeDir: options.homeDir,
		platform: options.platform,
		fileExists: options.fileExists,
	});
	if (!resolved && !options.createDriver) {
		return {
			ok: false,
			engineId: spec.id,
			...(options.profileId ? { profileId: options.profileId } : {}),
			kind,
			latencyMs: elapsed(),
			error: `Executable "${spec.command}" was not found on PATH or standard install directories.`,
		};
	}

	if (kind !== "acp") {
		// Native drivers (Codex app-server, Claude stream-json): run a fast
		// bounded `--version` probe to confirm the binary launches cleanly.
		const run = options.runVersion ?? defaultRunVersion;
		try {
			const res = await run([resolved ?? expanded, "--version"], {
				env: spec.env,
				timeoutMs,
			});
			if (!res.ok) {
				const detail = (res.stderr || res.stdout || "command exited with non-zero status").trim();
				return {
					ok: false,
					engineId: spec.id,
					...(options.profileId ? { profileId: options.profileId } : {}),
					kind,
					latencyMs: elapsed(),
					error: detail.slice(0, 400),
				};
			}
			const version = parseCliVersion(`${res.stdout}\n${res.stderr}`);
			return {
				ok: true,
				engineId: spec.id,
				...(options.profileId ? { profileId: options.profileId } : {}),
				kind,
				protocolVersion: kind === "codex" ? "codex-app-server" : "claude-stream-json",
				agentInfo: {
					name: spec.id,
					...(version ? { version } : {}),
				},
				capabilities: {
					streaming: true,
					tools: true,
					mcp: false,
					models: true,
					modes: false,
					effort: false,
					loadSession: false,
				},
				latencyMs: elapsed(),
			};
		} catch (error) {
			return {
				ok: false,
				engineId: spec.id,
				...(options.profileId ? { profileId: options.profileId } : {}),
				kind,
				latencyMs: elapsed(),
				error: error instanceof Error ? error.message : String(error),
			};
		}
	}

	const dir = options.cwd ?? fs.mkdtempSync(path.join(os.tmpdir(), "musepi-acp-probe-"));
	const probeSpec: AcpAgentSpec = {
		...spec,
		command: resolved ?? expanded,
		cwd: dir,
		model: undefined,
		effort: undefined,
		mode: undefined,
	};
	const driver = options.createDriver?.(probeSpec) ?? new AcpDriver(probeSpec, {});
	try {
		const started = await driver.start({ timeoutMs });
		const init = started.initializeInfo ?? driver.initializeInfo;
		const configOptions = driver.configOptions ?? [];
		const models = driver.availableModels?.length ? driver.availableModels : acpModelOptions(configOptions);
		const modes = driver.availableModes ?? [];
		const efforts = sortEffortLevels(driver.effortLevels ?? acpEffortLevels(configOptions));
		return {
			ok: true,
			engineId: spec.id,
			...(options.profileId ? { profileId: options.profileId } : {}),
			kind,
			...(init?.protocolVersion !== undefined ? { protocolVersion: init.protocolVersion } : {}),
			agentInfo: init?.agentInfo ?? null,
			capabilities: normalizeAcpCapabilities(init?.agentCapabilities, models.length, modes.length, efforts.length),
			models,
			...(modes.length > 0 ? { modes } : {}),
			...(efforts.length > 0 ? { efforts } : {}),
			latencyMs: elapsed(),
		};
	} catch (error) {
		return {
			ok: false,
			engineId: spec.id,
			...(options.profileId ? { profileId: options.profileId } : {}),
			kind,
			latencyMs: elapsed(),
			error: error instanceof Error ? error.message : String(error),
		};
	} finally {
		await driver.dispose().catch(() => {});
		if (!options.cwd) {
			try {
				fs.rmSync(dir, { recursive: true, force: true });
			} catch {
				// best-effort temp cleanup
			}
		}
	}
}
