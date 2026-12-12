/**
 * Final pass of the i18n key migration: the remaining files hold keys in
 * template-literal prefixes, `as const` tuples and Record maps. Every quoted
 * literal in these files that has a mapping IS a translation key — verified by
 * reading each file — so a full-literal swap is correct here (this is the same
 * rule the earlier sweeps applied too broadly; the difference is the file list,
 * which is now exhaustive and hand-checked).
 */
import * as fs from "node:fs";
import * as path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const apply = process.argv.includes("--apply");

const raw = JSON.parse(fs.readFileSync(path.resolve(root, "scripts/i18n-key-migration.json"), "utf8"));
const cc: Record<string, string> = raw["client-core"] ?? {};

const FILES = [
	"apps/desktop/src/plugins/panel-artifacts/panel.tsx",
	"packages/client/ui-agents/src/client/ComputerPermissionsDialog.tsx",
	"packages/client/ui-panel/src/client/ContextPanel.tsx",
	"apps/desktop/src/plugins/browser-ui/ManagedBrowserPane.tsx",
	"apps/desktop/src/components/NavRail.tsx",
	"packages/client/ui-composer/src/composer/OnboardingOverlay.tsx",
	"packages/client/ui-sidebar/src/client/SessionList.tsx",
	"packages/client/ui-composer/src/composer/SketchPad.tsx",
	"packages/client/ui-plugin-market/src/client/SkillMarketView.tsx",
	"packages/client/ui-conversation/src/client/TurnMapCanvas.tsx",
	"apps/desktop/src/components/WelcomeComposer.tsx",
	"packages/client/ui-composer/src/composer/approval-mode-button.tsx",
	"packages/client/ui-composer/src/composer/connector-panel.tsx",
	"apps/desktop/src/components/settings-sections/computer-permissions.tsx",
	"apps/desktop/src/components/settings-sections/voice.tsx",
	"apps/desktop/test/design-systems-gui.test.tsx",
	"apps/desktop/test/session-sidebar-search.test.tsx",
	"apps/desktop/test/turn-map-canvas.test.tsx",
].map(f => path.resolve(root, f));

let touched = 0;
let swapped = 0;

for (const file of FILES) {
	if (!fs.existsSync(file)) continue;
	let source = fs.readFileSync(file, "utf8");
	const before = source;
	for (const [oldKey, newKey] of Object.entries(cc)) {
		if (!newKey || oldKey.includes("\u0000")) continue;
		const lit = JSON.stringify(oldKey);
		if (!source.includes(lit)) continue;
		swapped += source.split(lit).length - 1;
		source = source.split(lit).join(JSON.stringify(newKey));
	}
	if (source !== before) {
		if (apply) fs.writeFileSync(file, source);
		touched += 1;
	}
}

console.log(`files ${apply ? "written" : "to write"}: ${touched}, literals swapped: ${swapped}`);
if (!apply) console.log("(dry run — pass --apply to write)");
