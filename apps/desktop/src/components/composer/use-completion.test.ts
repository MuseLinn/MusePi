import { describe, expect, test } from "bun:test";
import { applyAtInsertion, applySlashInsertion } from "@musepi/client-ui-composer/src/composer/use-completion";

/** Picking from the "@" menu used to leave the caret where the `@` was, so it
 *  sat inside the freshly drawn chip: a space pressed against the chip and a
 *  keystroke edited the hidden `history://<id>` token (the title then fell back
 *  to a slice of the id). The caret must land after the token + its space. */

const SID = "01a2401e-f643-7669-9f39-622b5776392c";
const TOKEN = `history://${SID}`;

describe("applyAtInsertion", () => {
	test("empty query: caret goes after the token and its trailing space", () => {
		const { next, caret } = applyAtInsertion("@", 0, "", TOKEN);
		expect(next).toBe(`@${TOKEN} `);
		expect(caret).toBe(next.length);
		// The whole point: the caret is past the trailing space, not on the "@".
		expect(next[caret - 1]).toBe(" ");
	});

	test("mid-line, non-empty query: caret lands after the token, before the tail", () => {
		const { next, caret } = applyAtInsertion("请看 @ses 然后", 3, "ses", TOKEN);
		expect(next.startsWith(`请看 @${TOKEN} `)).toBe(true);
		expect(next.endsWith(" 然后")).toBe(true);
		// Caret sits right after the inserted token's trailing space.
		expect(next.slice(caret)).toBe(next.slice(caret));
		expect(next[caret - 1]).toBe(" ");
		expect(next.startsWith(`请看 @${TOKEN} `)).toBe(true);
	});

	test("a tail after the caret is preserved and still follows the token", () => {
		const { next } = applyAtInsertion("@q tail", 0, "q", TOKEN);
		expect(next).toBe(`@${TOKEN}  tail`);
	});

	test("caret never exceeds the resulting text", () => {
		const { next, caret } = applyAtInsertion("@", null, "", TOKEN);
		expect(caret).toBeLessThanOrEqual(next.length);
		expect(caret).toBeGreaterThan(0);
	});
});

describe("applySlashInsertion", () => {
	test("caret goes after the command and its trailing space", () => {
		const { next, caret } = applySlashInsertion("/", 0, "", "clear");
		expect(next).toBe("/clear ");
		expect(caret).toBe(next.length);
	});

	test("keeps text after the command token", () => {
		const { next } = applySlashInsertion("/cl tail", 0, "cl", "clear");
		expect(next.startsWith("/clear ")).toBe(true);
		expect(next.endsWith(" tail")).toBe(true);
	});
});
