import { describe, expect, test } from "bun:test";
import {
	canGoBack,
	canGoForward,
	createNavHistory,
	currentNavPlace,
	goBack,
	goForward,
	pushNavPlace,
} from "../src/lib/nav-history";

/**
 * The header arrows' stack. Places are destinations and the settings
 * shell — never session switches — so these transitions pin the browser
 * rules the arrows promise: Back never lands where you already are, a new
 * navigation after Back discards the forward tail, and the ends disable.
 */

describe("nav history", () => {
	test("starts at the initial place with nowhere to go", () => {
		const history = createNavHistory("home");
		expect(currentNavPlace(history)).toBe("home");
		expect(canGoBack(history)).toBe(false);
		expect(canGoForward(history)).toBe(false);
		expect(goBack(history).place === null).toBe(true);
		expect(goForward(history).place === null).toBe(true);
	});

	test("pushing the current place is a no-op (Back must move)", () => {
		const history = pushNavPlace(createNavHistory("home"), "home");
		expect(history.stack).toEqual(["home"]);
		expect(canGoBack(history)).toBe(false);
	});

	test("back and forward walk the stack and report their ends", () => {
		let history = createNavHistory("home");
		history = pushNavPlace(history, "board");
		history = pushNavPlace(history, "settings");
		expect(canGoBack(history)).toBe(true);
		expect(canGoForward(history)).toBe(false);

		const back1 = goBack(history);
		expect(back1.place).toBe("board");
		const back2 = goBack(back1.history);
		expect(back2.place).toBe("home");
		expect(canGoBack(back2.history)).toBe(false);
		expect(goBack(back2.history).place === null).toBe(true);

		const fwd = goForward(back2.history);
		expect(fwd.place).toBe("board");
		expect(canGoForward(fwd.history)).toBe(true);
	});

	test("navigating after Back truncates the forward tail", () => {
		let history = createNavHistory("home");
		history = pushNavPlace(history, "board");
		history = pushNavPlace(history, "prboard");
		const { history: atBoard } = goBack(history);
		const branched = pushNavPlace(atBoard, "capability");
		expect(branched.stack).toEqual(["home", "board", "capability"]);
		expect(currentNavPlace(branched)).toBe("capability");
		expect(canGoForward(branched)).toBe(false);
	});

	test("contributed places round-trip verbatim", () => {
		let history = createNavHistory("home");
		history = pushNavPlace(history, "ext:bot");
		expect(goBack(history).place).toBe("home");
		expect(goForward(goBack(history).history).place).toBe("ext:bot");
	});

	test("the stack is capped without losing the current place", () => {
		let history = createNavHistory("home");
		for (let i = 0; i < 80; i++) history = pushNavPlace(history, `board-${i}`);
		expect(history.stack.length).toBe(50);
		expect(currentNavPlace(history)).toBe("board-79");
		expect(canGoBack(history)).toBe(true);
		expect(canGoForward(history)).toBe(false);
	});
});
