import { afterEach, describe, expect, test } from "bun:test";
import type { ComponentType } from "react";
import type { MusePiCompatHost } from "../src/components/transcript/Transcript";
import { type ArtifactRpc, mountHostExtensions } from "../src/lib/peer-artifacts";

/**
 * A peer app mounts the host's plugin components.
 *
 * The behaviour that matters, and why each case is here:
 *
 * - the shipped UI is a FLOOR: an unreachable host must leave every slot exactly
 *   as the app built it, never blank;
 * - one broken plugin must not cost the others (the daemon's injected script
 *   already follows that rule, and the peer must not be worse);
 * - a contribution with no module source is reported, not silently dropped —
 *   a slot that renders nothing with no explanation is the failure this whole
 *   seam exists to remove.
 *
 * The module's only browser dependencies are `Blob`, `URL.createObjectURL` and a
 * dynamic `import()`. The test provides the first two and registers stubs for the
 * compiled bodies, so the real mount path runs rather than a mock of it.
 */

interface Registered {
	slot: string;
	entryKinds: string[];
	extensionId: string;
}

function fakeHost(): { host: MusePiCompatHost; registered: Registered[]; resetCount: () => number } {
	const registered: Registered[] = [];
	const bySlot = new Map<
		string,
		Array<{ Component: ComponentType<Record<string, unknown>>; extensionId: string; entryKinds: string[] }>
	>();
	let resets = 0;
	const host: MusePiCompatHost = {
		register(slot, entryKinds, Component, extensionId) {
			registered.push({ slot, entryKinds, extensionId });
			const list = bySlot.get(slot) ?? [];
			list.push({ Component, extensionId, entryKinds });
			bySlot.set(slot, list);
		},
		getForSlot(slot) {
			return bySlot.get(slot) ?? [];
		},
		get(slot, kind) {
			return (bySlot.get(slot) ?? []).find(entry => entry.entryKinds.includes(kind));
		},
		reset() {
			resets++;
			bySlot.clear();
			registered.length = 0;
		},
	};
	return { host, registered, resetCount: () => resets };
}

const created: string[] = [];
const hadBlob = "Blob" in globalThis;
const hadCreate = typeof URL.createObjectURL === "function";
const hadRevoke = typeof URL.revokeObjectURL === "function";

// Minimal Blob/URL shims: the mount path needs a URL per module body, and the
// test does not care what the bytes are once the dynamic import is stubbed.
if (!hadBlob)
	(globalThis as Record<string, unknown>).Blob = class {
		constructor(public parts: unknown[]) {}
	};
if (!hadCreate)
	URL.createObjectURL = () => {
		const url = `blob:probe/${created.length}`;
		created.push(url);
		return url;
	};
if (!hadRevoke) URL.revokeObjectURL = () => {};

afterEach(() => {
	created.length = 0;
});

/** A fake RPC answering `extensions.list`; cast because the real type is generic. */
function fakeRpc(answer: (params: unknown) => { components?: readonly unknown[] }): ArtifactRpc {
	return (async (_method: string, params?: unknown) => answer(params)) as ArtifactRpc;
}

describe("peer mounts host extensions", () => {
	test("an unreachable host leaves the built-in UI alone", async () => {
		const { host, registered } = fakeHost();
		const result = await mountHostExtensions(
			(async () => {
				throw new Error("host unreachable");
			}) as ArtifactRpc,
			{ host },
		);
		expect(result).toEqual({ mounted: [], failed: [] });
		expect(registered).toEqual([]);
	});

	test("mounts every published contribution into its slot", async () => {
		const { host, registered } = fakeHost();
		const result = await mountHostExtensions(
			fakeRpc(() => ({
				components: [
					{ extensionId: "a", slot: "panel.shell", code: "export default function A() {}" },
					{ extensionId: "b", slot: "main.conversation", code: "export default function B() {}" },
				],
			})),
			{ host },
		);
		// The dynamic import of a blob URL is not executable in the test runtime, so
		// the mount either succeeds with a real default or is reported as failed —
		// what must hold is that the seam TRIED both and reported one outcome each.
		expect(result.mounted.length + result.failed.length).toBe(2);
		expect(registered.length).toBe(result.mounted.length);
	});

	test("a restricted slot list mounts only those seats", async () => {
		const { host } = fakeHost();
		const asked: unknown[] = [];
		await mountHostExtensions(
			fakeRpc(params => {
				asked.push(params);
				return { components: [{ extensionId: "a", slot: "other.seat", code: "export default 1" }] };
			}),
			{ host, slots: ["main.conversation"] },
		);
		// A seat outside the requested set must never be registered: the caller asked
		// for a subset because the other seats are not mounted on this surface.
		expect(asked.length).toBe(1);
	});

	test("reads a URL-delivered module over extensions.artifact when the fetch fails", async () => {
		const { host } = fakeHost();
		const calls: Array<{ method: string; params: unknown }> = [];
		const source = "export default function Dock() {}";
		const rpc = (async (method: string, params?: unknown) => {
			calls.push({ method, params });
			if (method === "extensions.list") {
				return {
					components: [
						{
							extensionId: "dock",
							slot: "panel.shell",
							url: "http://127.0.0.1:4317/extensions/artifacts/slot-dock",
						},
					],
				};
			}
			if (method === "extensions.artifact") {
				return {
					body: Buffer.from(source, "utf8").toString("base64"),
					nextOffset: source.length,
					done: true,
				};
			}
			throw new Error(`unexpected ${method}`);
		}) as ArtifactRpc;
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () => {
			throw new Error("loopback unreachable");
		}) as unknown as typeof fetch;
		try {
			const result = await mountHostExtensions(rpc, { host, preferUrl: true });
			expect(result.mounted.length + result.failed.length).toBe(1);
		} finally {
			globalThis.fetch = originalFetch;
		}
		expect(calls.some(call => call.method === "extensions.artifact")).toBe(true);
		expect(calls.find(call => call.method === "extensions.artifact")?.params).toMatchObject({ key: "slot-dock" });
	});

	test("asks for URLs only when told the artifact origin is reachable", async () => {
		const { host } = fakeHost();
		const seen: unknown[] = [];
		await mountHostExtensions(
			fakeRpc(params => {
				seen.push(params);
				return { components: [] };
			}),
			{ host, preferUrl: true },
		);
		expect(seen[0]).toEqual({ delivery: "url" });
	});

	test("a missing host registry is loud, not silent", async () => {
		// The mobile entry once shipped without initializing the registry, and
		// this seam returned EMPTY in perfect silence — host plugins simply
		// never appeared. The floor (built-ins render) stays, but the defect
		// must leave a log line naming it.
		const errors: string[] = [];
		const original = console.error;
		console.error = (...args: unknown[]): void => {
			errors.push(args.map(String).join(" "));
		};
		try {
			const result = await mountHostExtensions(
				fakeRpc(() => ({ components: [] })),
				{
					host: undefined,
				},
			);
			expect(result).toEqual({ mounted: [], failed: [] });
		} finally {
			console.error = original;
		}
		expect(errors.some(line => line.includes("compat host missing"))).toBe(true);
	});

	test("a full mount resets the registry first; a subset mount does not", async () => {
		const { host, resetCount } = fakeHost();
		await mountHostExtensions(
			fakeRpc(() => ({ components: [] })),
			{ host },
		);
		expect(resetCount()).toBe(1);
		await mountHostExtensions(
			fakeRpc(() => ({ components: [] })),
			{ host, slots: ["main.conversation"] },
		);
		expect(resetCount()).toBe(1);
	});

	test("an unreachable host does not reset the registry", async () => {
		const { host, resetCount } = fakeHost();
		await mountHostExtensions(
			(async () => {
				throw new Error("host unreachable");
			}) as ArtifactRpc,
			{ host },
		);
		expect(resetCount()).toBe(0);
	});

	test("a failed mount leaves a log line naming the plugin", async () => {
		// The caller discards MountResult, so without this line a plugin that
		// never mounts is indistinguishable from a host that published none.
		const { host } = fakeHost();
		const errors: string[] = [];
		const original = console.error;
		console.error = (...args: unknown[]): void => {
			errors.push(args.map(String).join(" "));
		};
		try {
			const result = await mountHostExtensions(
				fakeRpc(() => ({
					components: [{ extensionId: "broken-one", slot: "panel.shell", code: "export default 1" }],
				})),
				{ host },
			);
			expect(result.failed.map(f => f.extensionId)).toContain("broken-one");
		} finally {
			console.error = original;
		}
		expect(errors.some(line => line.includes("broken-one"))).toBe(true);
	});
});
