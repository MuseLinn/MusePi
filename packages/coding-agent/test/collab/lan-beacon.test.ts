/**
 * Contract: the LAN beacon announces name + pair port as UDP JSON, and the
 * parser accepts only our own payloads (anything else on the port is noise).
 */
import { describe, expect, it } from "bun:test";
import { createSocket } from "node:dgram";
import {
	LAN_BEACON_APP,
	LAN_BEACON_PORT,
	parseLanBeacon,
	startLanBeacon,
} from "@musepi/pi-coding-agent/collab/lan-beacon";

describe("parseLanBeacon", () => {
	it("accepts our payload and defaults the pair port", () => {
		expect(parseLanBeacon(JSON.stringify({ app: LAN_BEACON_APP, v: 1, name: "Studio", pairPort: 8301 }))).toEqual({
			name: "Studio",
			pairPort: 8301,
		});
		expect(parseLanBeacon(JSON.stringify({ app: LAN_BEACON_APP, v: 1, name: "", pairPort: "x" }))).toEqual({
			name: null,
			pairPort: 8301,
		});
	});

	it("refuses foreign or malformed datagrams", () => {
		expect(parseLanBeacon("hello")).toBeNull();
		expect(parseLanBeacon(JSON.stringify({ app: "other", v: 1 }))).toBeNull();
		expect(parseLanBeacon(JSON.stringify({ app: LAN_BEACON_APP, v: 99 }))).toBeNull();
		expect(parseLanBeacon(JSON.stringify([1, 2, 3]))).toBeNull();
	});
});

describe("startLanBeacon", () => {
	it("announces over UDP loopback until closed", async () => {
		const received: string[] = [];
		const receiver = createSocket("udp4");
		await new Promise<void>(resolve => receiver.bind(LAN_BEACON_PORT, "127.0.0.1", resolve));
		receiver.on("message", message => received.push(message.toString()));
		const beacon = await startLanBeacon({
			name: "Studio PC",
			pairPort: 8301,
			target: "127.0.0.1",
			intervalMs: 50,
		});
		try {
			const deadline = Date.now() + 3000;
			while (received.length === 0 && Date.now() < deadline) {
				await new Promise(resolve => setTimeout(resolve, 25));
			}
			expect(received.length).toBeGreaterThan(0);
			expect(parseLanBeacon(received[0] as string)).toEqual({ name: "Studio PC", pairPort: 8301 });
		} finally {
			await beacon.close();
			await new Promise<void>(resolve => receiver.close(() => resolve()));
		}
	});
});
