import { describe, expect, it } from "bun:test";
import {
	friendlyGatewayRpcError,
	gatewayScopeOf,
	isGatewayAuthLoss,
	isOwnerAccessError,
} from "../src/lib/web-gateway-session";

describe("web gateway session helpers", () => {
	it("treats close code 4003 and revoke copy as auth loss", () => {
		expect(isGatewayAuthLoss({ closeCode: 4003 })).toBe(true);
		expect(isGatewayAuthLoss({ closeReason: "device revoked" })).toBe(true);
		expect(isGatewayAuthLoss({ message: "connection closed (code 4003: device revoked)" })).toBe(true);
		expect(isGatewayAuthLoss({ closeCode: 1006, message: "connection closed (code 1006)" })).toBe(false);
	});

	it("maps owner-only RPC failures to view-only copy", () => {
		expect(isOwnerAccessError("session.prompt requires owner access")).toBe(true);
		expect(friendlyGatewayRpcError("session.prompt requires owner access")).not.toContain("requires owner access");
		expect(friendlyGatewayRpcError("disk full")).toBe("disk full");
	});

	it("accepts only owner and viewer scopes", () => {
		expect(gatewayScopeOf("owner")).toBe("owner");
		expect(gatewayScopeOf("viewer")).toBe("viewer");
		expect(gatewayScopeOf("admin")).toBeUndefined();
	});
});
