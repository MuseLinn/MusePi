import { describe, expect, it } from "bun:test";
import { CollabDeviceDirectory, CollabDeviceRevokedError, sanitizeClaimedDeviceId } from "./device-directory";

/**
 * The collab device directory: claimed devices merge across peers/connections,
 * unclaimed peers stay ephemeral, revocation refuses future binds. Identity
 * claims are display facts only — the write token still decides canWrite.
 */
describe("CollabDeviceDirectory", () => {
	it("sanitizes claimed ids", () => {
		expect(sanitizeClaimedDeviceId("phone-12345678")).toBe("phone-12345678");
		expect(sanitizeClaimedDeviceId("short")).toBeUndefined();
		expect(sanitizeClaimedDeviceId("../evil-device-id")).toBeUndefined();
		expect(sanitizeClaimedDeviceId(42)).toBeUndefined();
		expect(sanitizeClaimedDeviceId("  padded-id-1234  ")).toBe("padded-id-1234");
	});

	it("merges two peers of one claimed device and tracks canWrite across them", () => {
		let now = 1000;
		const dir = new CollabDeviceDirectory(() => now);
		dir.bind(1, { id: "phone-12345678", kind: "phone", platform: "Android" }, "Pixel", false);
		now = 2000;
		dir.bind(2, { id: "phone-12345678", browser: "Chrome" }, "Pixel", true);

		const [device] = dir.list();
		expect(dir.list()).toHaveLength(1);
		expect(device?.online).toBe(true);
		expect(device?.canWrite).toBe(true);
		expect(device?.kind).toBe("phone");
		expect(device?.browser).toBe("Chrome");
		expect(device?.firstSeenAt).toBe(1000);
		expect(device?.lastSeenAt).toBe(2000);

		now = 3000;
		dir.unbind(2);
		expect(dir.list()[0]?.online).toBe(true);
		expect(dir.list()[0]?.canWrite).toBe(false);

		dir.unbind(1);
		const offline = dir.list()[0];
		expect(offline?.online).toBe(false);
		expect(offline?.lastSeenAt).toBe(3000);
		// Claimed records are retained while offline.
		expect(dir.has("phone-12345678")).toBe(true);
	});

	it("keeps unclaimed peers ephemeral", () => {
		const dir = new CollabDeviceDirectory(() => 5000);
		const deviceId = dir.bind(7, undefined, "peer-seven", true);
		expect(deviceId).toBe("peer:7");
		expect(dir.list()).toHaveLength(1);
		dir.unbind(7);
		expect(dir.list()).toHaveLength(0);
		expect(dir.has("peer:7")).toBe(false);
	});

	it("moves a re-helloed peer off its previous device", () => {
		const dir = new CollabDeviceDirectory(() => 100);
		dir.bind(1, { id: "phone-12345678" }, "A", true);
		dir.bind(1, { id: "laptop-87654321" }, "B", true);
		expect(dir.deviceOfPeer(1)).toBe("laptop-87654321");
		expect(dir.list().find(d => d.id === "phone-12345678")?.online).toBe(false);
		expect(dir.list().find(d => d.id === "laptop-87654321")?.online).toBe(true);
	});

	it("revokes a device and refuses its rebind", () => {
		const dir = new CollabDeviceDirectory(() => 100);
		dir.bind(1, { id: "phone-12345678" }, "A", true);
		expect(dir.revoke("phone-12345678")).toEqual([1]);
		expect(dir.isRevoked("phone-12345678")).toBe(true);
		expect(() => dir.bind(2, { id: "phone-12345678" }, "A", true)).toThrow(CollabDeviceRevokedError);
		// Revoking an unknown device still records the refusal.
		expect(dir.revoke("ghost-device-1")).toEqual([]);
		expect(() => dir.bind(3, { id: "ghost-device-1" }, "G", true)).toThrow(CollabDeviceRevokedError);
	});

	it("evicts oldest offline records beyond the cap but keeps revocations", () => {
		let now = 0;
		const dir = new CollabDeviceDirectory(() => ++now);
		for (let i = 0; i < 300; i++) {
			const id = `device-${String(i).padStart(4, "0")}`;
			dir.bind(1000 + i, { id }, `D${i}`, true);
			dir.unbind(1000 + i);
		}
		const listed = dir.list();
		expect(listed.length).toBeLessThanOrEqual(256);
		// The oldest device was evicted from the list...
		expect(listed.some(d => d.id === "device-0000")).toBe(false);
		// ...but a revocation recorded before eviction still refuses binds.
		dir.revoke("device-0001");
		expect(() => dir.bind(9999, { id: "device-0001" }, "X", true)).toThrow(CollabDeviceRevokedError);
	});
});
