import { describe, expect, it } from "bun:test";
import { botFace } from "./bot-face";

const KNOWN = ["orbs", "pet", "hex", "spark", "punk", "aora"];

describe("botFace mascotFaceColor/material (#W204)", () => {
	it("reads valid face ink and material off the identity", () => {
		const face = botFace(
			{ id: "marvin", avatar: "pet/heart", mascotFaceColor: "black", material: "metallic" },
			KNOWN,
		);
		expect(face).toEqual({ preset: "pet", style: "heart", seed: "marvin", faceColor: "black", material: "metallic" });
	});

	it("ignores illegal stored values instead of throwing", () => {
		const face = botFace({ id: "marvin", avatar: "pet", mascotFaceColor: "blue", material: "shiny" }, KNOWN);
		expect(face.faceColor).toBeUndefined();
		expect(face.material).toBeUndefined();
		expect(face.preset).toBe("pet");
	});

	it("leaves both absent when the identity never chose them", () => {
		const face = botFace({ id: "marvin", avatar: "hex" }, KNOWN);
		expect(face.faceColor).toBeUndefined();
		expect(face.material).toBeUndefined();
	});
});
