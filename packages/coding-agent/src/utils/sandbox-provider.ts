/**
 * Confining one execution's argv.
 *
 * The sandbox is a plugin (`musepi-sandbox`) publishing a Cordis service, so the consumer
 * does not import the backend — it is handed the service through the tool context, the same
 * way `collab`, `scheduledTasks` and `connectorRequests` reach the tools that need them.
 *
 * Two hard rules, and both are about what happens when the service is ABSENT:
 *
 * - **No provider means no confinement**, and a mode that asked for a boundary must THROW
 *   rather than run loose. A missing plugin must never silently become a missing boundary.
 * - **The service can be absent at any time**, because a plugin can unload; every reader
 *   handles `undefined` rather than assuming presence.
 *
 * Keeping `SandboxService` structural (not importing the plugin class) is deliberate: the
 * plugin depends on the sandbox packages, and the tool pipeline must not depend on the
 * plugin.
 */

import type { ConfinedArgv, SandboxPolicy } from "@musepi/sandbox";
import { SandboxUnavailableError } from "@musepi/sandbox";
import type { SandboxSurface } from "../tools/context";

/** Where the service came from for this call. */
export interface ConfinementHost {
	/** The `sandbox` service, when one is mounted. */
	sandbox?: SandboxSurface;
}

/** Whether this host can enforce a boundary at all. */
export async function sandboxAvailable(host: ConfinementHost): Promise<boolean> {
	return host.sandbox === undefined ? false : host.sandbox.available();
}

/**
 * Wrap `argv` for one confined execution.
 *
 * Throws `SandboxUnavailableError` when no provider exists: returning the original argv
 * would remove the boundary the caller's mode promised.
 */
export async function confineArgv(
	host: ConfinementHost,
	argv: readonly string[],
	policy: SandboxPolicy,
	signal?: AbortSignal,
): Promise<ConfinedArgv> {
	const service = host.sandbox;
	if (service === undefined) {
		throw new SandboxUnavailableError(policy.mode, "the musepi-sandbox plugin is not mounted on this host");
	}
	return service.confine(argv, policy, signal);
}
