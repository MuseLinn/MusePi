import { describe, expect, it } from "bun:test";
import { sessionKindOf, sessionOwnerOf } from "./session-kind";

describe("sessionKindOf", () => {
	it("falls back to coding when the header predates the field", () => {
		expect(sessionKindOf(undefined)).toBe("coding");
		expect(sessionKindOf(null)).toBe("coding");
		expect(sessionKindOf({})).toBe("coding");
	});

	it("reads the recorded kind", () => {
		expect(sessionKindOf({ kind: "coding" })).toBe("coding");
		expect(sessionKindOf({ kind: "bot" })).toBe("bot");
	});
});

describe("sessionOwnerOf", () => {
	it("falls back to the project that owns the cwd", () => {
		expect(sessionOwnerOf(undefined, "/work/api")).toEqual({ kind: "project", id: "/work/api" });
		expect(sessionOwnerOf({}, "/work/api")).toEqual({ kind: "project", id: "/work/api" });
	});

	it("reads a recorded bot owner", () => {
		expect(sessionOwnerOf({ owner: { kind: "bot", id: "marvin" } }, "/work/api")).toEqual({
			kind: "bot",
			id: "marvin",
		});
	});

	it("never turns an empty project id into a bot owner", () => {
		expect(sessionOwnerOf({}, "")).toEqual({ kind: "project", id: "" });
	});

	it("treats a null owner (a row with no recorded owner) as the project", () => {
		expect(sessionOwnerOf({ owner: null }, "/work/api")).toEqual({ kind: "project", id: "/work/api" });
	});
});
