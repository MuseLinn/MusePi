/**
 * The host's sandbox provider, created once and shared.
 *
 * The provider is a Cordis service, but this host does not run a Cordis application:
 * `DaemonHostContext` is its own container. The provider only ever touches `ctx` for two
 * cleanup log lines, so a standalone `Context` is enough — proven by driving the real
 * backend through it on Windows (a confined child's outside write is refused, while the
 * same write without the sandbox lands).
 *
 * Nothing here is created until a confined execution is actually requested: a host running
 * in `yolo` must not pay to probe a runner it will never use, and a host with no backend
 * available must not fail at import time.
 */

import { Context } from "@deepseek-ai/cordis";
import type { ConfinedArgv, SandboxPolicy, SandboxProvider } from "@musepi/sandbox";
import { SandboxUnavailableError } from "@musepi/sandbox";

/** Cached provider, or a recorded "this host cannot confine" verdict. */
let cached: SandboxProvider | null | undefined;

/**
 * Load the platform backend.
 *
 * Imported lazily so the Windows ACL machinery (koffi, Win32 bindings) never loads on a
 * host that only ever runs unconfined — and so a missing backend degrades to `null` here
 * rather than breaking the module graph.
 */
async function loadProvider(): Promise<SandboxProvider | null> {
	if (cached !== undefined) return cached;
	try {
		const { LocalSandboxProvider } = await import("@musepi/sandbox-local");
		const ctx = new Context();
		cached = new LocalSandboxProvider(ctx, {
			runnerCommand: [],
			runnerFailureSignatures: [],
			probeTimeoutMs: 5_000,
		}) as unknown as SandboxProvider;
		return cached;
	} catch {
		// No backend on this platform, or its runtime is missing. Recorded once so the
		// cost is a single failed import rather than one per command.
		cached = null;
		return null;
	}
}

/** Whether this host can enforce confinement at all. */
export async function sandboxAvailable(): Promise<boolean> {
	return (await loadProvider()) !== null;
}

/**
 * Wrap `argv` for one confined execution.
 *
 * Returns the argv to spawn instead. A host that cannot confine THROWS rather than
 * returning the original argv: silently running unconfined would remove the boundary the
 * caller's mode promised, which is the one failure this layer exists to prevent.
 */
export async function confineArgv(
	argv: readonly string[],
	policy: SandboxPolicy,
	signal?: AbortSignal,
): Promise<ConfinedArgv> {
	const provider = await loadProvider();
	if (provider === null) {
		throw new SandboxUnavailableError(
			policy.mode,
			"no sandbox backend is available on this host",
		);
	}
	return provider.confine(argv, policy, signal);
}

/** Release the provider (tests, and daemon shutdown). */
export function disposeSandbox(): void {
	const provider = cached;
	cached = undefined;
	if (provider && typeof (provider as unknown as { dispose?: () => void }).dispose === "function") {
		(provider as unknown as { dispose: () => void }).dispose();
	}
}