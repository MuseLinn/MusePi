import "./happy-dom-shim"; // MUST be first: the module under test reads window.location.
import { afterEach, describe, expect, it, vi } from "bun:test";
import { importCompiledModule } from "@musepi/client-core/src/lib/artifact-module";

/**
 * Compiled-module cache contracts (dsh-materialization parity, adapted to the
 * blob delivery path): a revisioned artifact URL materializes once — a second
 * import returns the same module without fetching again — and loading a new
 * revision of the same slot evicts the predecessor (releaseReplaced), so a
 * remount after a reload cycle fetches fresh bytes instead of replaying the
 * previous revision forever. Inline code dedupes by its exact source.
 */

const ORIGIN = "http://127.0.0.1:9/extensions/artifacts";

/** Force the blob delivery path: importCompiledModule only fetches+blobs
 *  when the document is file:// or a dev server (port present); happy-dom's
 *  default location has an empty port and would take the direct-import path. */
function forceDevDocument(): void {
	Object.defineProperty(window, "location", {
		configurable: true,
		value: { protocol: "http:", port: "3000", hostname: "localhost" },
	});
}

describe("importCompiledModule cache", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("fetches a revisioned URL once and returns the same module afterwards", async () => {
		forceDevDocument();
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
			return new Response("export default { rev: 1 };", { status: 200 });
		});
		const url = `${ORIGIN}/slot-abc-r1`;
		const first = (await importCompiledModule({ url })) as { default: unknown };
		const second = (await importCompiledModule({ url })) as { default: unknown };
		expect(second).toBe(first);
		expect(fetchSpy.mock.calls.length).toBe(1);
	});

	it("evicts the predecessor revision when a new one loads", async () => {
		forceDevDocument();
		const bodies = new Map<string, string>([
			[`${ORIGIN}/slot-def-r1`, "export default { rev: 1 };"],
			[`${ORIGIN}/slot-def-r2`, "export default { rev: 2 };"],
		]);
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
			const url = String(input);
			const body = bodies.get(url);
			return body === undefined ? new Response("missing", { status: 404 }) : new Response(body, { status: 200 });
		});
		const r1 = `${ORIGIN}/slot-def-r1`;
		const r2 = `${ORIGIN}/slot-def-r2`;
		await importCompiledModule({ url: r1 });
		await importCompiledModule({ url: r2 });
		await importCompiledModule({ url: r2 });
		expect(fetchSpy.mock.calls.filter(c => String(c[0]) === r2).length).toBe(1);
		// r1 was evicted when r2 loaded: asking for it again fetches again.
		await importCompiledModule({ url: r1 });
		expect(fetchSpy.mock.calls.filter(c => String(c[0]) === r1).length).toBe(2);
	});

	it("dedupes identical inline code to one module evaluation", async () => {
		const code = "export default { inline: true };";
		const first = await importCompiledModule({ code });
		const second = await importCompiledModule({ code });
		expect(second).toBe(first);
	});
});
