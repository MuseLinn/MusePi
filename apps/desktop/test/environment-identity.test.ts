import { describe, expect, test } from "bun:test";
import {
	compareVersionSkew,
	verifyEnvironmentIdentity,
} from "@musepi/client-core/src/lib/connection/environment-identity";
import { createTarget } from "@musepi/client-core/src/lib/connection/targets";

describe("verifyEnvironmentIdentity", () => {
	test("pins the server environmentId on first connect", () => {
		expect(verifyEnvironmentIdentity(undefined, { environmentId: "env-a" })).toEqual({
			kind: "pin",
			environmentId: "env-a",
		});
		expect(verifyEnvironmentIdentity(undefined, null)).toEqual({ kind: "match" });
	});

	test("accepts matching ids and flags older servers that omit environmentId", () => {
		expect(verifyEnvironmentIdentity("env-a", { environmentId: "env-a" })).toEqual({ kind: "match" });
		expect(verifyEnvironmentIdentity("env-a", { version: "0.8.0" })).toEqual({ kind: "missing" });
	});

	test("reports mismatch loudly when a reused endpoint points to another machine", () => {
		expect(verifyEnvironmentIdentity("env-a", { environmentId: "env-b" })).toEqual({
			kind: "mismatch",
			expectedId: "env-a",
			actualId: "env-b",
		});
	});

	test("preserves expectedEnvironmentId on ConnectionTarget creation", () => {
		const target = createTarget({
			id: "ssh-rog",
			label: "ROG WSL",
			url: "ws://127.0.0.1:8300",
			kind: "ssh",
			sshHost: "rog-wsl",
			expectedEnvironmentId: "11111111-2222-4333-8444-555555555555",
		});
		expect(target.expectedEnvironmentId).toBe("11111111-2222-4333-8444-555555555555");
	});
});

describe("compareVersionSkew", () => {
	test("classifies aligned, server-older, client-older and unknown versions", () => {
		expect(compareVersionSkew("0.8.6", "0.8.6")).toBe("aligned");
		expect(compareVersionSkew("v0.8.6-beta.1", "0.8.6")).toBe("aligned");
		expect(compareVersionSkew("0.8.6", "0.8.5")).toBe("server-older");
		expect(compareVersionSkew("0.8.6", "0.9.0")).toBe("client-older");
		expect(compareVersionSkew("0.8.6", "dev")).toBe("unknown");
		expect(compareVersionSkew(undefined, "0.8.6")).toBe("unknown");
	});
});
