import { describe, expect, it } from "bun:test";
import { createSocket } from "node:dgram";
import type { NetworkInterfaceInfo } from "node:os";
import { computeLanBroadcastAddresses, parseLanBeacon, startLanBeacon } from "./lan-beacon";

function ipv4(address: string, netmask: string, internal = false): NetworkInterfaceInfo {
	return {
		address,
		netmask,
		family: "IPv4",
		mac: "00:00:00:00:00:00",
		internal,
		cidr: null,
	};
}

function ipv6(address: string): NetworkInterfaceInfo {
	return {
		address,
		netmask: "ffff:ffff:ffff:ffff::",
		family: "IPv6",
		mac: "00:00:00:00:00:00",
		internal: false,
		scopeid: 0,
		cidr: null,
	};
}

describe("computeLanBroadcastAddresses", () => {
	it("computes directed broadcast addresses for physical IPv4 subnets and deduplicates", () => {
		const result = computeLanBroadcastAddresses({
			WLAN: [ipv4("192.168.1.42", "255.255.255.0"), ipv6("fe80::1")],
			Ethernet: [ipv4("10.20.30.4", "255.255.0.0")],
			"Wi-Fi 2": [ipv4("192.168.1.99", "255.255.255.0")],
			Campus: [ipv4("172.27.26.181", "255.255.240.0")],
		});
		expect(result).toEqual(["192.168.1.255", "10.20.255.255", "172.27.31.255"]);
	});

	it("skips loopback, internal, virtual/VPN adapters, 198.18/15, 169.254/16, and invalid netmasks", () => {
		const result = computeLanBroadcastAddresses({
			lo: [ipv4("127.0.0.1", "255.0.0.0", true)],
			"Loopback Pseudo-Interface 1": [ipv4("127.0.0.2", "255.0.0.0")],
			"vEthernet (WSL (Hyper-V firewall))": [ipv4("172.21.32.1", "255.255.240.0")],
			"Hyper-V Virtual Ethernet Adapter": [ipv4("172.24.0.1", "255.255.240.0")],
			docker0: [ipv4("172.17.0.1", "255.255.0.0")],
			"VMware Network Adapter VMnet8": [ipv4("192.168.233.1", "255.255.255.0")],
			"VirtualBox Host-Only Network": [ipv4("192.168.56.1", "255.255.255.0")],
			tap0: [ipv4("10.8.0.2", "255.255.255.0")],
			utun3: [ipv4("10.9.0.2", "255.255.255.0")],
			Clash: [ipv4("198.18.0.1", "255.255.0.0")],
			Meta: [ipv4("198.18.0.1", "255.255.0.0")],
			"Wi-Fi LinkLocal": [ipv4("169.254.12.34", "255.255.0.0")],
			"Wi-Fi NonContig": [ipv4("192.168.50.10", "255.0.255.0")],
			"Wi-Fi HostRoute": [ipv4("192.168.50.11", "255.255.255.255")],
			"Wi-Fi ZeroMask": [ipv4("192.168.50.12", "0.0.0.0")],
			"Wi-Fi Real": [ipv4("192.168.10.25", "255.255.255.0")],
		});
		expect(result).toEqual(["192.168.10.255"]);
	});

	it("returns valid IPv4 broadcast addresses when inspecting the live host interfaces", () => {
		const result = computeLanBroadcastAddresses();
		for (const addr of result) {
			expect(addr).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
			expect(addr).not.toBe("255.255.255.255");
			expect(addr).not.toMatch(/^(127\.|169\.254\.|198\.18\.|198\.19\.)/);
		}
	});
});

describe("startLanBeacon", () => {
	it("announces on pinned 127.0.0.1 and closes cleanly", async () => {
		const received: string[] = [];
		const receiver = createSocket("udp4");
		await new Promise<void>(resolve => receiver.bind(0, "127.0.0.1", resolve));
		const addr = receiver.address();
		if (typeof addr === "string") throw new Error("expected UDP AddressInfo");
		receiver.on("message", message => received.push(message.toString()));
		const beacon = await startLanBeacon({
			name: "Studio Beacon",
			pairPort: 8301,
			port: addr.port,
			target: "127.0.0.1",
			intervalMs: 40,
		});
		try {
			const deadline = Date.now() + 2000;
			while (received.length === 0 && Date.now() < deadline) {
				await new Promise(resolve => setTimeout(resolve, 20));
			}
			expect(received.length).toBeGreaterThan(0);
			expect(parseLanBeacon(received[0] as string)).toEqual({ name: "Studio Beacon", pairPort: 8301 });
		} finally {
			await beacon.close();
			await beacon.close();
			await new Promise<void>(resolve => receiver.close(() => resolve()));
		}
		const countAfterClose = received.length;
		await new Promise(resolve => setTimeout(resolve, 100));
		expect(received.length).toBe(countAfterClose);
	});
});
