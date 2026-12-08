import { describe, expect, test } from "bun:test";
import {
	ConfinementRequiredError,
	needsConfinement,
	sandboxModeFor,
} from "../../../src/tools/execution/confine";

/**
 * Which file-effect mode an approval level implies.
 *
 * This is the join between two decisions that used to be made independently: the approval
 * gate decided "may this run", and nothing decided "where may it run". `review` is the case
 * that made the gap visible — the model approving an exec call was the only thing between
 * the command and the whole filesystem, while ds-bot pairs the same approval with a
 * workspace sandbox.
 *
 * The tests pin the pairing, and the direction of every failure: an unknown level must
 * never resolve to something wider than it asked for.
 */
describe("sandboxModeFor", () => {
	test("review is the level that needs a boundary", () => {
		// Review auto-approves writes and hands exec to the model; without a sandbox the
		// model's "yes" means "yes anywhere".
		expect(sandboxModeFor("review")).toBe("workspace-write");
	});

	test("yolo is explicitly unconfined", () => {
		expect(sandboxModeFor("yolo")).toBe("danger-full-access");
	});

	test("levels that prompt before writing need no process boundary", () => {
		// `always-ask` only auto-approves reads and `write` stops at exec, so neither
		// reaches the point a boundary would govern.
		expect(sandboxModeFor("always-ask")).toBe("danger-full-access");
		expect(sandboxModeFor("write")).toBe("danger-full-access");
	});

	test("an unrecognised level resolves to unconfined, not to a wider sandbox", () => {
		// This looks backwards but is the safe direction: the approval gate already refused
		// to widen an unknown level, so the sandbox must not invent one either. Treating
		// unknown as "confine me more" would silently change what an existing session does.
		expect(sandboxModeFor("nonsense" as never)).toBe("danger-full-access");
	});

	test("only review needs confinement", () => {
		expect(needsConfinement(sandboxModeFor("review"))).toBe(true);
		for (const mode of ["always-ask", "write", "yolo"] as const) {
			expect(needsConfinement(sandboxModeFor(mode))).toBe(false);
		}
	});
});

describe("ConfinementRequiredError", () => {
	test("names the mode and the reason, with a routable code", () => {
		// A caller must be able to act on this without parsing prose.
		const error = new ConfinementRequiredError("workspace-write", "no provider installed");
		expect(error.code).toBe("CONFINEMENT_REQUIRED");
		expect(error.message).toContain("workspace-write");
		expect(error.message).toContain("no provider installed");
		expect(error).toBeInstanceOf(Error);
	});
});
