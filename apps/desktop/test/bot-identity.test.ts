/**
 * Reading a bot identity from a file, and minting its id.
 *
 * This logic is the one path the lane, the first-run page and the settings
 * dialog share, so a wrong rule here is wrong in three places at once. The
 * cases pinned below are the ones that were previously duplicated and could
 * drift: the id grammar, refusing to overwrite, and dropping fields the store
 * would not read back.
 */
import { describe, expect, test } from "bun:test";
import { freeBotId, identityFromImport } from "@musepi/client-core/src/lib/bot-identity";

describe("freeBotId", () => {
	test("slugs a name into the store's grammar", () => {
		// The store accepts letters, digits, dot, dash and underscore.
		expect(freeBotId("Marvin", [])).toBe("marvin");
		expect(freeBotId("Hagen·统筹", [])).toBe("hagen");
		expect(freeBotId("a b/c", [])).toBe("a-b-c");
	});

	test("a name that slugs to nothing falls back to the lane's own prefix", () => {
		expect(freeBotId("🎉🎉", [])).toBe("bot");
	});

	test("collisions take a numeric suffix", () => {
		expect(freeBotId("marvin", ["marvin"])).toBe("marvin-2");
		expect(freeBotId("marvin", ["marvin", "marvin-2"])).toBe("marvin-3");
	});

	test("never produces a leading dot or a trailing separator", () => {
		// A leading dot would be a hidden path in the store's directory layout.
		const id = freeBotId("...x...", []);
		expect(id.startsWith(".")).toBe(false);
		expect(id.endsWith("-")).toBe(false);
	});
});

describe("identityFromImport", () => {
	test("reads a bare identity", () => {
		const { id, identity } = identityFromImport({ name: "Marvin", model: "mock/m" }, []);
		expect(id).toBe("marvin");
		expect(identity).toEqual({ name: "Marvin", model: "mock/m" });
	});

	test("reads a wrapped export", () => {
		const { identity } = identityFromImport({ bot: { name: "Wrapped" } }, []);
		expect(identity).toEqual({ name: "Wrapped" });
	});

	test("never takes the id from the file", () => {
		// A file from another profile must not overwrite the bot it names.
		const { id } = identityFromImport({ id: "existing", name: "Other" }, ["existing"]);
		expect(id).not.toBe("existing");
	});

	test("drops fields the store would not read back", () => {
		// `model: 42` parses as JSON and would then vanish on read, which reads
		// as a successful import that silently lost a field.
		const { identity } = identityFromImport({ name: "M", model: 42, color: "  " }, []);
		expect(identity).toEqual({ name: "M" });
	});

	test("is not importable as the main bot", () => {
		// At most one main bot exists; a file claiming it would re-order a fleet.
		//
		// Asserting `"main" in identity` alone would pass for the wrong reason:
		// the boolean branch only honours `pinned`/`hidden`, so a `main` that
		// reached it would fall through the string branch and vanish anyway. Pin
		// both facts — the flag is absent, and the identity is otherwise intact —
		// so a future change that teaches the boolean branch about every flag
		// cannot start accepting this one unnoticed.
		const { identity } = identityFromImport({ name: "M", main: true, pinned: true }, []);
		expect("main" in identity).toBe(false);
		expect(identity.pinned).toBe(true);
	});

	test("keeps boolean flags only when they are booleans", () => {
		const { identity } = identityFromImport({ name: "M", pinned: true, hidden: "yes" }, []);
		expect(identity.pinned).toBe(true);
		expect("hidden" in identity).toBe(false);
	});

	test("refuses input that is not a bot", () => {
		expect(() => identityFromImport(null, [])).toThrow();
		expect(() => identityFromImport([1, 2], [])).toThrow();
		expect(() => identityFromImport({ model: "x" }, [])).toThrow();
	});
});
