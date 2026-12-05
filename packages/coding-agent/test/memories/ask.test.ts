/**
 * Reading the memory model's answer.
 *
 * The model is asked for JSON and will sometimes wrap it in prose, sometimes
 * return prose and no JSON at all, and sometimes name an entry that does not
 * exist. Each of those has to be handled in a way that does not silently change
 * the wrong fact — that is the whole risk of a feature whose output is applied
 * without a human reading it first.
 */
import { describe, expect, test } from "bun:test";
import { type MemoryAskChange, parseMemoryAnswer, planMemoryChanges } from "../../src/memories/ask";
import type { MemoryEntry } from "../../src/memory-backend/types";

const entry = (id: string, text: string): MemoryEntry => ({ id, text, scope: "project" });

const ENTRIES = [entry("learned.md:aaa", "The user writes Go"), entry("learned.md:bbb", "The user is in Shanghai")];

describe("parseMemoryAnswer", () => {
	test("reads a clean JSON object", () => {
		const answer = parseMemoryAnswer('{"reply":"You like Go.","changes":[]}', 2);
		expect(answer.reply).toBe("You like Go.");
		expect(answer.changes).toEqual([]);
	});

	test("finds the JSON inside prose the model added around it", () => {
		// Models wrap JSON in a sentence or a fence often enough that failing here
		// would make the feature feel broken.
		const answer = parseMemoryAnswer('Sure, here you go:\n```json\n{"reply":"Done.","changes":[]}\n```', 2);
		expect(answer.reply).toBe("Done.");
	});

	test("a reply with no JSON is still shown as the answer", () => {
		// The person asked a question and got a sentence. Turning that into an
		// error would lose a usable answer over a formatting miss.
		const answer = parseMemoryAnswer("You write Go and live in Shanghai.", 2);
		expect(answer.reply).toBe("You write Go and live in Shanghai.");
		expect(answer.changes).toEqual([]);
	});

	test("broken JSON falls back to the raw text", () => {
		const answer = parseMemoryAnswer('{"reply": "unterminated', 2);
		expect(answer.changes).toEqual([]);
		expect(answer.reply.length).toBeGreaterThan(0);
	});

	test("an entry number outside the list is dropped, not clamped", () => {
		// Clamping 9 to the last entry would silently edit the wrong fact.
		const answer = parseMemoryAnswer(
			'{"reply":"ok","changes":[{"op":"forget","entry":9},{"op":"forget","entry":1}]}',
			2,
		);
		expect(answer.changes).toHaveLength(1);
		expect(answer.changes[0]).toEqual({ op: "forget", entry: 1 });
	});

	test("entry 0 and negative numbers are refused", () => {
		const answer = parseMemoryAnswer(
			'{"reply":"ok","changes":[{"op":"forget","entry":0},{"op":"forget","entry":-1}]}',
			2,
		);
		expect(answer.changes).toEqual([]);
	});

	test("an update with no text is dropped", () => {
		const answer = parseMemoryAnswer('{"reply":"ok","changes":[{"op":"update","entry":1,"text":"  "}]}', 2);
		expect(answer.changes).toEqual([]);
	});

	test("an unknown op is ignored rather than guessed at", () => {
		const answer = parseMemoryAnswer('{"reply":"ok","changes":[{"op":"rename","entry":1,"text":"x"}]}', 2);
		expect(answer.changes).toEqual([]);
	});
});

describe("planMemoryChanges", () => {
	test("adds go to saves, updates and removals go to edits", () => {
		const changes: MemoryAskChange[] = [
			{ op: "add", text: "The user prefers Vim" },
			{ op: "update", entry: 1, text: "The user writes Rust" },
			{ op: "forget", entry: 2 },
		];
		const plan = planMemoryChanges(changes, ENTRIES);
		// Two different backend operations, kept apart on purpose.
		expect(plan.adds).toEqual(["The user prefers Vim"]);
		expect(plan.edits.map(edit => edit.op)).toEqual(["update", "forget"]);
		expect(plan.edits[0]?.id).toBe("learned.md:aaa");
		expect(plan.edits[1]?.id).toBe("learned.md:bbb");
		expect(plan.rejected).toEqual([]);
	});

	test("an out-of-range entry is reported as rejected", () => {
		const plan = planMemoryChanges([{ op: "forget", entry: 5 }], ENTRIES);
		expect(plan.edits).toEqual([]);
		// Reported, not swallowed: the person asked for a change that did not happen.
		expect(plan.rejected).toEqual([5]);
	});

	test("an empty add is not saved", () => {
		const plan = planMemoryChanges([{ op: "add", text: "   " }], ENTRIES);
		expect(plan.adds).toEqual([]);
	});

	test("edits carry the id the list gave them, never the number", () => {
		const plan = planMemoryChanges([{ op: "update", entry: 2, text: "Lives in Beijing" }], ENTRIES);
		// The number is how the model referred to it; the id is what the backend
		// acts on. Mixing them up is how a wrong row gets edited.
		expect(plan.edits[0]?.id).toBe("learned.md:bbb");
		const edit = plan.edits[0];
		expect(edit?.op === "update" ? edit.text : null).toBe("Lives in Beijing");
	});
});
