/**
 * Getting the `sandbox` service from the plugin that provides it.
 *
 * The sandbox is a plugin (`musepi-sandbox`), not a module-level helper — dsh registers it as
 * a plugin row in `bundle/base/cordis.patch.yml`, which is what lets a deployment swap the
 * backend, disable it per platform, and configure the profile. MusePi publishes host-scope
 * plugin services in `host-services.ts`, so the consumer reads the same registry that
 * `ctx.service("sandbox")` reads.
 *
 * Two hard rules:
 *
 * - **No provider means no confinement**, and a mode that asked for a boundary must THROW
 *   rather than run loose (`CONFINEMENT_REQUIRED`). A missing plugin must never silently
 *   become a missing boundary.
 * - **The service can be absent at any time**, because a plugin can unload; every reader
 *   handles `undefined` rather than assuming presence.
 */

import type { ConfinedArgv, SandboxPolicy } from "@musepi/sandbox";
import { SandboxUnavailableError } from "@musepi/sandbox";
import { getHostService } from "../../extensibility/plugins/runtime/host-services";

/** The shape the `musepi-sandbox` plugin provides under the name `sandbox`. */
export interface SandboxService {
	confine(argv: readonly string[], policy: SandboxPolicy, signal?: AbortSignal): Promise<ConfinedArgv>;
	available(): Promise<boolean>;
	dispose(): void;
}

/** The service, or undefined when no plugin provides it on this host. */
export function sandboxService(): SandboxService | undefined {
	return getHostService<SandboxService>("sandbox");
}

/** Whether this host can enforce a boundary at all. */
export async function sandboxAvailable(): Promise<boolean> {
	const service = sandboxService();
	return service === undefined ? false : service.available();
}

/**
 * Wrap `argv` for one confined execution.
 *
 * Throws `SandboxUnavailableError` when no provider exists: returning the original argv
 * would remove the boundary the caller's mode promised.
 */
export async function confineArgv(
	argv: readonly string[],
	policy: SandboxPolicy,
	signal?: AbortSignal,
): Promise<ConfinedArgv> {
	const service = sandboxService();
	if (service === undefined) {
		throw new SandboxUnavailableError(policy.mode, "the musepi-sandbox plugin is not mounted on this host");
	}
	return service.confine(argv, policy, signal);
}

/** Release the provider (tests, daemon shutdown). */
export function disposeSandbox(): void {
	sandboxService()?.dispose();
}