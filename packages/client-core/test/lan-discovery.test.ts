import { describe, expect, it } from "bun:test";
import { discoveredHostFromEvent, upsertDiscovered } from "../src/lib/lan-discovery";

describe("discoveredHostFromEvent", () => {
	it("validates a beacon sighting", () => {
		expect(discoveredHostFromEvent({ name: "Studio", address: "192.168.1.5", pairPort: 8301 }, 100)).toEqual({
			id: "192.168.1.5:8301",
			name: "Studio",
			address: "192.168.1.5",
			pairPort: 8301,
			lastSeenAt: 100,
		});
	});

	it("defaults the pair port and drops the name when absent", () => {
		const host = discoveredHostFromEvent({ address: "10.0.0.2" });
		expect(host?.pairPort).toBe(8301);
		expect(host?.name).toBeNull();
	});

	it("refuses noise without an address", () => {
		expect(discoveredHostFromEvent(null)).toBeNull();
		expect(discoveredHostFromEvent("found")).toBeNull();
		expect(discoveredHostFromEvent({ name: "x" })).toBeNull();
		expect(discoveredHostFromEvent({ address: "  " })).toBeNull();
	});
});

describe("upsertDiscovered", () => {
	it("refreshes in place (newest first) instead of duplicating", () => {
		const first = discoveredHostFromEvent({ address: "192.168.1.5", name: "Old" }, 1)!;
		const other = discoveredHostFromEvent({ address: "192.168.1.9", name: "Other" }, 2)!;
		const refreshed = discoveredHostFromEvent({ address: "192.168.1.5", name: "New" }, 3)!;
		const list = upsertDiscovered(upsertDiscovered([first], other), refreshed);
		expect(list.map(host => host.address)).toEqual(["192.168.1.5", "192.168.1.9"]);
		expect(list[0]?.name).toBe("New");
	});
});
