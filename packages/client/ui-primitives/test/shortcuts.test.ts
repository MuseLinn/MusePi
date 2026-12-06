import { describe, expect, it } from "bun:test";
import { modLabel, setShortcutPlatform, shortcutLabel, shortcutPlatform, isMac } from "../src/client/shortcuts";

/**
 * Shortcut labels follow the platform the HOST declares, not one the package
 * guesses.
 *
 * The package used to import the desktop shell's Electron bridge to read
 * `window.electronAPI.platform`. That made a pure formatter depend on the
 * Electron shell: a plain browser or the web build — both of which render
 * shortcut labels — could not use it at all, and a plugin rendering the shortcut
 * list would have pulled the whole bridge in with it.
 *
 * What must hold: macOS shows symbols, everything else (including "no platform
 * declared at all") shows Ctrl/Shift/Alt. The empty case is the one that matters
 * most in practice — outside a desktop shell nothing declares a platform, and the
 * safe label there is the Ctrl form, not a ⌘ that does not exist on the keyboard.
 */
describe("shortcut labels", () => {
	it("shows the symbols as written on macOS", () => {
		setShortcutPlatform("darwin");
		expect(shortcutPlatform()).toBe("darwin");
		expect(isMac()).toBe(true);
		expect(modLabel()).toBe("⌘");
		expect(shortcutLabel("⌘N")).toBe("⌘N");
		expect(shortcutLabel("⌘⇧E")).toBe("⌘⇧E");
	});

	it("translates the symbols to Ctrl/Shift/Alt elsewhere", () => {
		setShortcutPlatform("win32");
		expect(isMac()).toBe(false);
		expect(modLabel()).toBe("Ctrl");
		expect(shortcutLabel("⌘N")).toBe("Ctrl+N");
		expect(shortcutLabel("⌘⇧E")).toBe("Ctrl+Shift+E");
		expect(shortcutLabel("⌥⇧F")).toBe("Alt+Shift+F");
	});

	it("treats an undeclared platform as Ctrl, not as macOS", () => {
		// A guest or a web build never calls the setter. Mac labels there would
		// name a key the keyboard does not have.
		setShortcutPlatform("");
		expect(shortcutPlatform()).toBe("");
		expect(isMac()).toBe(false);
		expect(shortcutLabel("⌘N")).toBe("Ctrl+N");
	});

	it("passes plain keys through unchanged", () => {
		setShortcutPlatform("win32");
		expect(shortcutLabel("Enter")).toBe("Enter");
		expect(shortcutLabel("F5")).toBe("F5");
		expect(shortcutLabel("Esc")).toBe("Esc");
	});

	it("normalises the declared platform's case", () => {
		// Main reports the OS platform; nothing guarantees the case, and a
		// "Darwin" that failed the comparison would silently paint Ctrl on a Mac.
		setShortcutPlatform("Darwin");
		expect(isMac()).toBe(true);
		expect(shortcutLabel("⌘N")).toBe("⌘N");
	});
});
