/**
 * Example MusePi plugin package.
 *
 * A plugin package is the unit a profile stacks (see `musepi.profile.bundles`):
 * one npm package that contributes capabilities at load time, rather than a
 * static entry in the host's built-in registry. It is a **named Cordis entry**
 * (`name` / `inject` / `apply(ctx)`) and reaches every capability as a service
 * on the real `Context`:
 *
 * - **`ctx.magicKeywords.register`** — a composer keyword with a hidden notice,
 *   the same contract the three compiled-in keywords have.
 * - **`ctx.slots.register`** — its own settings panel in the GUI.
 * - **`ctx.rpc.register`** — a daemon-side method the panel calls back into.
 *
 * The notice text lives in `prompts/deepdive-notice.md` and is imported as a
 * static asset: prompts belong in files, not in code.
 */
import type { PluginAPI } from "../../src/extensibility/extensions/types";
import deepdiveNotice from "./prompts/deepdive-notice.md" with { type: "text" };

const KEYWORD_NAME = "deepdive";

export const name = "deepdive-keyword";
export const inject = ["magicKeywords", "slots", "rpc"] as const;

export function apply(ctx: PluginAPI): void {
	ctx.setLabel("Deepdive Keyword");

	// The keyword: a standalone word in the composer that appends a hidden
	// notice on submit. Enabled only when its own setting is on — see the
	// panel below and the `magicKeywords.deepdive` key it writes.
	ctx.magicKeywords.register({
		name: KEYWORD_NAME,
		description: "在输入框里单独输入 deepdive，即请求一次带证据链的深度分析",
		notice: deepdiveNotice.trim(),
		noticeType: "deepdive-notice",
		// Editor gradient, the same affordance the built-in keywords have: the
		// word paints itself cyan→indigo as you type, so it reads as active.
		highlight: { from: 190, to: 265 },
	});

	// A settings panel, so the keyword has a switch like any built-in. Two
	// slots: a full page in the settings window, and the panel embedded in the
	// plugin's detail dialog.
	ctx.slots.register({
		slot: "settings.section",
		id: "deepdive",
		moduleUrl: "./ui/panel.tsx",
		label: "Deepdive",
		order: 60,
	});
	ctx.slots.register({
		slot: "settings.extensions",
		moduleUrl: "./ui/panel.tsx",
		label: "Deepdive",
		order: 60,
	});

	// The panel's callback channel. Runs in the daemon's plugin context:
	// computation is fine, session-bound actions are not wired here.
	ctx.rpc.register("deepdive.describe", () => ({
		keyword: KEYWORD_NAME,
		settingKey: `magicKeywords.${KEYWORD_NAME}`,
		noticeChars: deepdiveNotice.trim().length,
	}));

	ctx.logger.info(`[deepdive] keyword plugin loaded (${KEYWORD_NAME})`);
}
