/**
 * Provider-level routing contract: the process-global `local-acp` API must
 * dispatch each stream to the deps registered for the session id carried in
 * the stream options (not the most recently created session), and disposing
 * one session must leave the other session's driver alone.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { getCustomApi } from "@musepi/pi-ai/api-registry";
import type { AcpAgentSpec } from "../../src/local-agents/acp-driver";
import {
	disposeLocalDrivers,
	disposeLocalDriversForSession,
	LOCAL_ACP_API,
	localAgentModel,
	registerLocalAcpDriver,
} from "../../src/local-agents/provider";
import type { ClientBridge } from "../../src/session/client-bridge";

interface Created {
	spec: AcpAgentSpec;
	bridge: ClientBridge | undefined;
	disposed: boolean;
}

function bridge(label: string): ClientBridge {
	return {
		capabilities: { requestPermission: true },
		requestPermission: async () => ({ outcome: "selected", optionId: "allow-once", kind: "allow_once" }),
		// Only identity matters to the routing assertion.
		label,
	} as unknown as ClientBridge;
}

function makeDriver(call: Created) {
	return {
		sessionId: undefined as string | undefined,
		async start() {
			this.sessionId = "fake-session";
			return { sessionId: "fake-session" };
		},
		async prompt() {
			return { stopReason: "end_turn" };
		},
		async cancel() {},
		async dispose() {
			call.disposed = true;
		},
	};
}

async function until(probe: () => boolean, label: string, ticks = 100): Promise<void> {
	for (let i = 0; i < ticks; i++) {
		if (probe()) return;
		await Bun.sleep(5);
	}
	throw new Error(`until(${label}) timed out`);
}

afterEach(async () => {
	await disposeLocalDrivers();
});

describe("local-acp provider session routing", () => {
	test("each stream uses the deps of its own session id and disposes independently", async () => {
		const created: Created[] = [];
		const bridgeA = bridge("a");
		const bridgeB = bridge("b");
		const register = (sessionId: string, marker: string, permissionBridge: ClientBridge): void => {
			registerLocalAcpDriver({
				sessionId,
				session: {} as never,
				permissionBridge,
				resolveKind: () => "acp",
				resolveSpec: id => ({ id, command: "bun", args: [marker], cwd: "/tmp" }),
				createDriver: (spec, hooks) => {
					const call: Created = { spec, bridge: hooks.permissionBridge, disposed: false };
					created.push(call);
					return makeDriver(call) as never;
				},
			});
		};
		// B registers last: fallback closure routing would send A's stream to B.
		register("session-a", "from-a", bridgeA);
		register("session-b", "from-b", bridgeB);
		const registered = getCustomApi(LOCAL_ACP_API);
		expect(registered !== undefined).toBe(true);
		const api = registered!;

		const context = { messages: [{ role: "user", content: "hi" }] } as never;
		api.streamSimple(localAgentModel("engine-a"), context, { sessionId: "session-a" } as never);
		api.streamSimple(localAgentModel("engine-b"), context, { sessionId: "session-b" } as never);
		await until(() => created.length === 2, "both drivers created");
		const a = created.find(call => call.spec.args?.[0] === "from-a");
		const b = created.find(call => call.spec.args?.[0] === "from-b");
		expect(a).toBeDefined();
		expect(b).toBeDefined();
		expect(a?.spec.id).toBe("engine-a");
		expect(b?.spec.id).toBe("engine-b");
		expect(a?.bridge).toBe(bridgeA);
		expect(b?.bridge).toBe(bridgeB);

		await disposeLocalDriversForSession("session-a");
		expect(a?.disposed).toBe(true);
		expect(b?.disposed).toBe(false);

		// Unknown session id must not fall back to another session's driver.
		const unknown = api.streamSimple(localAgentModel("engine-a"), context, { sessionId: "no-such-session" } as never);
		expect(unknown !== undefined).toBe(true);
		expect(created.length).toBe(2);
	});
});
