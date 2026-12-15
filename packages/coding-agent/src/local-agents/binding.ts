/**
 * Bot ↔ local-agent binding.
 *
 * Shape (decided here, once): `BotIdentity.engine = "local:<engineId>"`.
 * Why a new field instead of extending `bot.model`:
 * - `bot.model` is the `provider/id[:level]` grammar the whole model
 *   pipeline parses (parseModelString fallbacks, thinking suffixes,
 *   catalog-served checks in store.ts). A `local:` value there would be
 *   misparsed as provider `local:`… and silently fall back — exactly the
 *   failure this phase must not have.
 * - `engine` carrying the `local:` route keeps `model` byte-identical for
 *   every existing bot (zero migration), and unbound bots read exactly as
 *   before. When bound, the session-host synthesizes the pseudo-provider
 *   model (`local/<engineId>`, api `local-acp`) and the ordinary pipeline
 *   drives it (provider.ts).
 *
 * Drivable kinds (`acp`, `codex`, `claude`) can bind; any future kind is
 * refused with a "pending driver" message rather than accepted-then-dead. Binding
 * requires the engine to exist AND be detected (executable found); a
 * signed-out CLI still binds (sign-in is the vendor's own state and is
 * reported at session entry, not guessed at write time) — but a missing
 * executable refuses, so a bot never silently runs on a built-in model.
 */
import type { CustomLocalAgent } from "./custom";
import { findExecutable } from "./detect";
import type { LocalAgentProfile } from "./profiles";
import { LOCAL_ENGINE_PREFIX, localEngineIdOf } from "./provider";
import { BUILTIN_LOCAL_AGENTS, builtinLocalAgent, type LocalAgentDriver, type LocalAgentKind } from "./registry";

export interface BindableEngine {
	id: string;
	name: string;
	kind: LocalAgentKind;
	/** Driving attribution (registry `driver`); `none` refuses at bind. */
	driver?: LocalAgentDriver;
	/** Detection state at bind time. */
	detected: boolean;
}

/**
 * Kinds with a driver today `validateEngineBinding` admits (ACP seam,
 * Codex app-server, Claude stream-json). The GUI picker reads the same
 * set to grey out undriven rows instead of hiding them; an entry whose
 * registry `driver` is `none` refuses even inside a drivable kind.
 */
export const DRIVABLE_KINDS: readonly LocalAgentKind[] = ["acp", "codex", "claude"];

export function parseEngineBinding(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	return localEngineIdOf(value);
}

/**
 * Validate a proposed binding against the registry + custom entries.
 * Throws with a readable reason; returns the bound engine id on success.
 */
export function validateEngineBinding(
	engine: string,
	engines: readonly BindableEngine[],
): { engineId: string; kind: LocalAgentKind } {
	const engineId = localEngineIdOf(engine);
	if (!engineId) {
		throw new Error(`engine must be a "${LOCAL_ENGINE_PREFIX}<engineId>" binding`);
	}
	const found = engines.find(candidate => candidate.id === engineId);
	if (!found) {
		throw new Error(`unknown local agent "${engineId}": register or detect it first`);
	}
	if (!DRIVABLE_KINDS.includes(found.kind) || found.driver === "none") {
		throw new Error(
			`local agent "${engineId}" (${found.kind}) has no driver yet — only acp/codex/claude agents can be bound`,
		);
	}
	if (!found.detected) {
		throw new Error(
			`local agent "${engineId}" is not detected on this machine — install it (or fix its command) before binding`,
		);
	}
	return { engineId, kind: found.kind };
}

export interface EngineCatalogInput {
	builtinExecutable?: (command: string) => boolean;
	customEntries?: readonly CustomLocalAgent[];
	/** Named-account profiles (W338): each binds as `<engineId>@<profileId>`. */
	profileEntries?: readonly LocalAgentProfile[];
}

/** The engines a binding may target, with detection folded in. */
export function bindableEngines(input: EngineCatalogInput = {}): BindableEngine[] {
	const out: BindableEngine[] = [];
	for (const engine of BUILTIN_LOCAL_AGENTS) {
		out.push({
			id: engine.id,
			name: engine.name,
			kind: engine.kind,
			driver: engine.driver,
			detected: input.builtinExecutable
				? input.builtinExecutable(engine.command)
				: findExecutable(engine.command) !== undefined,
		});
	}
	for (const profile of input.profileEntries ?? []) {
		const base = builtinLocalAgent(profile.engineId);
		if (!base) continue;
		out.push({
			id: `${profile.engineId}@${profile.id}`,
			name: `${base.name} (${profile.name})`,
			kind: base.kind,
			driver: base.driver,
			detected: input.builtinExecutable
				? input.builtinExecutable(base.command)
				: findExecutable(base.command) !== undefined,
		});
	}
	for (const custom of input.customEntries ?? []) {
		out.push({
			id: custom.id,
			name: custom.name,
			kind: custom.kind,
			driver: custom.kind === "acp" ? "acp" : "native",
			detected: findExecutable(custom.command) !== undefined,
		});
	}
	return out;
}
