import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, it } from "bun:test";
import { COMPOSER_MARKDOWN_KEY, readComposerMarkdown, writeComposerMarkdown } from "./composer-markdown-pref";

afterEach(() => {
	localStorage.removeItem(COMPOSER_MARKDOWN_KEY);
});

describe("composer markdown preference", () => {
	it("defaults to enabled when the key is unset", () => {
		localStorage.removeItem(COMPOSER_MARKDOWN_KEY);
		expect(readComposerMarkdown()).toBe(true);
	});

	it("persists an explicit off value and reads it back", () => {
		writeComposerMarkdown(false);
		expect(localStorage.getItem(COMPOSER_MARKDOWN_KEY)).toBe("0");
		expect(readComposerMarkdown()).toBe(false);
		writeComposerMarkdown(true);
		expect(localStorage.getItem(COMPOSER_MARKDOWN_KEY)).toBe("1");
		expect(readComposerMarkdown()).toBe(true);
	});
});
