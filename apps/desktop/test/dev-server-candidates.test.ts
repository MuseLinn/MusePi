import { describe, expect, test } from "bun:test";
import {
	clearHiddenDevServerPorts,
	hideDevServerPort,
	mergeDevServerCandidates,
	placeDevServerCandidates,
	readHiddenDevServerPorts,
} from "@musepi/client-core/src/lib/dev-servers";
import type { DevServerListener } from "../src/lib/electron";

const listener = (port: number, extra: Partial<DevServerListener> = {}): DevServerListener => ({
	port,
	url: `http://localhost:${port}/`,
	pid: port * 10,
	command: "node",
	...extra,
});

/** Port scan + terminal announcement, as the start page consumes them. */
describe("dev-server candidates", () => {
	test("an announced URL wins its port and is preferred over the scanned origin", () => {
		const merged = mergeDevServerCandidates({
			announced: ["http://localhost:5173/app"],
			discovered: [listener(5173), listener(3000)],
		});
		expect(merged.map(entry => [entry.port, entry.url, entry.announced])).toEqual([
			[5173, "http://localhost:5173/app", true],
			[3000, "http://localhost:3000/", false],
		]);
	});

	test("a failed scan still lists what the terminal announced", () => {
		const merged = mergeDevServerCandidates({ announced: ["http://localhost:8080/"], discovered: null });
		expect(merged).toEqual([{ url: "http://localhost:8080/", port: 8080, announced: true }]);
	});

	test("an announced port the scan missed is not dropped", () => {
		const merged = mergeDevServerCandidates({
			announced: ["http://localhost:4173/"],
			discovered: [listener(3000)],
		});
		expect(merged.map(entry => entry.port)).toEqual([4173, 3000]);
		expect(merged[0]?.announced).toBe(true);
	});

	test("one port is listed once even when the terminal printed it twice", () => {
		const merged = mergeDevServerCandidates({
			announced: ["http://localhost:5173/", "http://127.0.0.1:5173/"],
			discovered: null,
		});
		expect(merged).toHaveLength(1);
		expect(merged[0]?.url).toBe("http://localhost:5173/");
	});

	test("scanned servers are named by the work folder that owns them and ranked by proximity", () => {
		const placed = placeDevServerCandidates({
			candidates: mergeDevServerCandidates({
				announced: [],
				discovered: [
					listener(5000, { directory: "D:/Projects/other/site" }),
					listener(3000, { directory: "D:/Projects/app/packages/web" }),
					listener(4000, { directory: "D:/Projects/app" }),
				],
			}),
			folders: [
				{ path: "D:/Projects/app", projectPath: "D:/Projects/app" },
				{ path: "D:/Projects/other", projectPath: "D:/Projects/other" },
			],
			directory: "D:/Projects/app",
		});
		// A nested package belongs to the folder that contains it, not to its
		// own last segment — the row names the work folder, not the subdirectory.
		expect(placed.map(entry => [entry.port, entry.folderName, entry.outsideWork])).toEqual([
			[3000, "app", false],
			[4000, "app", false],
			[5000, "other", false],
		]);
	});

	test("a server under no known folder is marked outside the work", () => {
		const placed = placeDevServerCandidates({
			candidates: mergeDevServerCandidates({
				announced: [],
				discovered: [listener(7000, { directory: "C:/Windows/Temp" })],
			}),
			folders: [{ path: "D:/Projects/app", projectPath: "D:/Projects/app" }],
			directory: "D:/Projects/app",
		});
		expect(placed[0]?.outsideWork).toBe(true);
		expect(placed[0]?.folderName === null).toBe(true);
	});

	test("an announced candidate is never marked outside the work", () => {
		const placed = placeDevServerCandidates({
			candidates: mergeDevServerCandidates({ announced: ["http://localhost:5173/"], discovered: null }),
			folders: [{ path: "D:/Projects/app", projectPath: "D:/Projects/app" }],
			directory: "D:/Projects/app",
		});
		expect(placed[0]?.outsideWork).toBe(false);
	});

	test("hidden ports are remembered per directory", () => {
		// A storage stub: bun:test runs outside a renderer, and the store's own
		// contract is "no storage = nothing hidden", which the second half checks.
		const memory = new Map<string, string>();
		const stub = {
			getItem: (key: string) => memory.get(key) ?? null,
			setItem: (key: string, value: string) => void memory.set(key, value),
			removeItem: (key: string) => void memory.delete(key),
		};
		Object.defineProperty(globalThis, "localStorage", { value: stub, configurable: true });
		try {
			clearHiddenDevServerPorts("D:/Projects/app");
			clearHiddenDevServerPorts("D:/Projects/other");
			hideDevServerPort("D:/Projects/app", 5173);
			hideDevServerPort("D:/Projects/app", 3000);
			hideDevServerPort("D:/Projects/app", 5173);
			expect(readHiddenDevServerPorts("D:/Projects/app")).toEqual([3000, 5173]);
			expect(readHiddenDevServerPorts("D:/Projects/other")).toEqual([]);
			clearHiddenDevServerPorts("D:/Projects/app");
			expect(readHiddenDevServerPorts("D:/Projects/app")).toEqual([]);
		} finally {
			Object.defineProperty(globalThis, "localStorage", { value: undefined, configurable: true });
		}
	});

	test("without storage the hidden set reads empty instead of throwing", () => {
		expect(readHiddenDevServerPorts("D:/Projects/app")).toEqual([]);
		expect(() => hideDevServerPort("D:/Projects/app", 5173)).not.toThrow();
		expect(() => clearHiddenDevServerPorts("D:/Projects/app")).not.toThrow();
	});
});
