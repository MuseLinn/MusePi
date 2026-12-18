/**
 * Local-agent capability probes that need a real protocol session.
 *
 * Model discovery (`opencode models`) cannot reveal per-model thinking effort:
 * ACP engines name a model's effort choices only in the session's config
 * options once that model is selected (OpenCode 2.x does exactly this). This
 * probe opens a short-lived, MCP-less session in a throwaway directory, lets
 * the driver select the requested model, and reports the advertised effort
 * ladder. It is lazy (`models.detail` for `local:` selectors), cached by the
 * service, and bounded so a hung CLI can never stall the picker.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { SessionConfigOption } from "@musepi/pi-utils/acp";
import { type AcpAgentSpec, AcpDriver, acpEffortLevels } from "./acp-driver";

export interface AcpCatalogProbe {
	/** Model choices the engine names in its session config options. */
	models: Array<{ id: string; label: string }>;
	/** Supported thinking levels, weakest first. Empty = engine offers none. */
	efforts: string[];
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
	for (const candidate of modelOption.options) {
		const id = candidate.value?.trim();
		if (!id || seen.has(id)) continue;
		seen.add(id);
		models.push({ id, label: candidate.name?.trim() || id });
	}
	return models;
}

export interface ProbeDriverLike {
	start(): Promise<{ sessionId: string }>;
	dispose(): Promise<void>;
	readonly configOptions?: readonly SessionConfigOption[];
	readonly effortLevels?: string[];
}

export interface ProbeOptions {
	timeoutMs?: number;
	/** Test seam: build the driver around a fake ACP fixture. */
	createDriver?: (spec: AcpAgentSpec) => ProbeDriverLike;
	/** Keep the probe directory when a test inspects it (never used in prod). */
	cwd?: string;
}

const PROBE_TIMEOUT_MS = 20_000;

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
		await Promise.race([driver.start(), timeout]);
		const configOptions = driver.configOptions ?? [];
		const rawEfforts = driver.effortLevels ?? acpEffortLevels(configOptions);
		return {
			models: acpModelOptions(configOptions),
			efforts: sortEffortLevels(rawEfforts),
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
