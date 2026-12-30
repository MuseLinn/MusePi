import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
/**
 * A bot's settings dialog, rendered with the real stylesheets.
 *
 * The dialog exists because the lane's list has no room for the identity's
 * other fields, so what this must prove is that they are (a) all present, (b)
 * labelled, and (c) readable — a form whose hints collide with its inputs is
 * the failure mode of a two-column layout in a narrow dialog.
 */
import type { CSSProperties } from "react";
import { BotSettingsDialog } from "../../src/plugins/bot-lane/settings";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const baseBot = {
	id: "hagen",
	name: "Hagen·统筹",
	main: true,
	model: "mock/mock-model",
	preset: "work",
	workspace: "D:\\projects\\hagen",
};

const engineProbeRpc = () => ({
	request: async (method: string) => {
		if (method === "bot.get") return { ...baseBot, engine: "local:opencode" };
		if (method === "bot.persona") return { identity: "统筹", soul: "先确认再动手。", user: "林，常驻上海。" };
		if (method === "cron.list") return { tasks: [], runs: [] };
		if (method === "models.listAvailable")
			return [{ id: "mock-model", name: "Mock Model", provider: "mock", providerLabel: "Mock" }];
		if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
		if (method === "localAgents.list" || method === "localAgents.refresh")
			return [
				{
					id: "opencode",
					name: "OpenCode",
					kind: "acp",
					command: "/usr/bin/opencode",
					detected: true,
					loginState: true,
				},
				{
					id: "codex",
					name: "Codex",
					kind: "codex",
					command: "/usr/bin/codex",
					detected: true,
					loginState: false,
					models: ["gpt-5-codex", "gpt-5-mini"],
				},
				{ id: "kimi", name: "Kimi Code", kind: "acp", detected: false, loginState: null },
			];
		return { ok: true };
	},
});

const paneFor = (bot: typeof baseBot) => (
	<div style={{ width: 900, height: 700, background: "var(--color-background)" } as CSSProperties}>
		<PromptProvider>
			<BotSettingsDialog
				rpc={
					{
						request: async (method: string) =>
							method === "cron.list"
								? {
										tasks: [
											{
												id: "r1",
												name: "每日梳理配色",
												enabled: true,
												botId: "hagen",
												state: { nextRunAt: Date.now() + 5_400_000 },
											},
											// Another bot's routine: the dialog is about THIS bot.
											{ id: "r2", name: "别人的任务", enabled: true, botId: "leo", state: {} },
										],
										runs: [],
									}
								: method === "bot.persona"
									? { identity: "统筹", soul: "先确认再动手。", user: "林，常驻上海。" }
									: method === "models.listAvailable"
										? [{ id: "mock-model", name: "Mock Model", provider: "mock", providerLabel: "Mock" }]
										: method === "presets.list"
											? { modes: [{ id: "work", label: "Work" }] }
											: { ok: true },
					} as never
				}
				bot={bot}
				open
				onClose={() => {}}
			/>
		</PromptProvider>
	</div>
);

/** The parts of the dialog every scenario reads: fields, labels, visibility. */
function measureDialog(body: ParentNode) {
	const dialog = body.querySelector<HTMLElement>(".gui-bot-settings");
	const rows = dialog ? Array.from(dialog.querySelectorAll<HTMLElement>(".gui-bot-settings-field")) : [];
	const inputs = dialog ? Array.from(dialog.querySelectorAll<HTMLInputElement>(".gui-bot-settings-input")) : [];
	const hints = dialog ? Array.from(dialog.querySelectorAll<HTMLElement>(".gui-bot-settings-hint")) : [];
	return {
		elements: {
			dialog: readElement(dialog),
			hero: readElement(dialog?.querySelector(".gui-bot-settings-hero") ?? null),
			firstRow: readElement(rows[0] ?? null),
			firstHint: readElement(hints[0] ?? null),
			// The placement group holds the pin (always) and the hide (not for
			// the main bot); both are measured so a missing group is visible.
			placement: readElement(dialog?.querySelectorAll(".gui-bot-settings-switchrow")?.[0] ?? null),
			hideRow: readElement(dialog?.querySelectorAll(".gui-bot-settings-switchrow")?.[1] ?? null),
			// The routines summary: only this bot's tasks. It adds no text field —
			// it is a list, not another identity field — but each row now carries
			// its own pause and run controls.
			routineIds: [...(dialog?.querySelectorAll<HTMLElement>("[data-routine-id]") ?? [])].map(
				node => node.dataset.routineId ?? "",
			),
			routineActions: [...(dialog?.querySelectorAll<HTMLElement>("[data-routine-action]") ?? [])].map(node => ({
				action: node.dataset.routineAction ?? "",
				checked: node.getAttribute("aria-checked"),
			})),
		},
		rows: rows.length,
		inputs: inputs.length,
		// Every field starts with the identity's own value, so opening the
		// dialog and pressing save is a no-op rather than a silent write.
		values: inputs.map(input => input.value),
		labels: dialog
			? Array.from(dialog.querySelectorAll<HTMLElement>(".gui-bot-settings-label")).map(l => l.textContent ?? "")
			: [],
		// Visibility is a switch and reports its own state; a missing control is
		// the bug this reads for, since the main bot legitimately has none.
		hideSwitch: dialog?.querySelector<HTMLElement>("[data-bot-hidden]")?.dataset.botHidden ?? null,
		// One lane, one shape: a settings block is a card, and the hero is a
		// header above them rather than a card of its own.
		firstRowHasBorder: rows[0] ? getComputedStyle(rows[0]).borderTopWidth !== "0px" : null,
		heroHasBorder: (() => {
			const hero = dialog?.querySelector<HTMLElement>(".gui-bot-settings-hero");
			return hero ? getComputedStyle(hero).borderTopWidth !== "0px" : null;
		})(),
		pinSwitch: dialog?.querySelector<HTMLElement>("[data-bot-pinned]")?.dataset.botPinned ?? null,
		// Hero crown disc (main bot only): fixed 17px straddling the avatar's
		// top-left — measured against the avatar box, not the hero wrapper
		// (the 72px face box centers a 64px avatar, offsetting both).
		heroBadgeW: (() => {
			const badge = dialog?.querySelector<HTMLElement>(".gui-bot-settings-face .gui-agent-avatar-badge");
			return badge ? Math.round(badge.getBoundingClientRect().width) : -1;
		})(),
		heroBadgeOverhang: (() => {
			const avatar = dialog?.querySelector<HTMLElement>(".gui-bot-settings-face .gui-agent-avatar");
			const badge = avatar?.querySelector<HTMLElement>(".gui-agent-avatar-badge");
			if (!avatar || !badge) return -1;
			const a = avatar.getBoundingClientRect();
			const b = badge.getBoundingClientRect();
			return Math.round(Math.max(a.left - b.left, a.top - b.top));
		})(),
		// Content inset from the dialog's own edge: the tall-form tier's 20px.
		// This dialog once declared 2px, pinning every field against the
		// glass border while the radius curved away — measured, not eyeballed.
		insetLeft:
			dialog && rows[0]
				? Math.round(rows[0].getBoundingClientRect().left - dialog.getBoundingClientRect().left)
				: null,
		// The dialog is in the modal band, not inside the pane.
		portalled: body.querySelector(".gui-dialog--bot-settings") !== null,
	};
}

const scenarios = {
	"bot-settings-dialog": {
		async render(root: HTMLElement) {
			await mount(paneFor({ ...baseBot, main: false }), root);
		},
		async measure(body: ParentNode) {
			return measureDialog(body);
		},
		expect: {
			// A hint must be smaller than its label, or each field reads as two
			// headings and the form loses its hierarchy.
			firstHint: { "box.h": { min: 14 } },
			firstRow: { "box.w": { min: 200 } },
			dialog: { "box.w": { min: 300 } },
			placement: { "box.w": { min: 200 } },
			hideRow: { "box.w": { min: 200 } },
			// The tall-form tier's inline padding (20px), never the old 2px.
			insetLeft: { min: 16 },
		},
	},
	// The face grid: a bot's avatar used to be a typed id, which meant the one
	// field about "how this bot is told apart" was the one that changed nothing
	// visible. What this proves is that the flat look library offers every
	// shipped face (all AVATAR_PRESETS sections, each with selectable tiles),
	// and that choosing a tile in the LAST section writes a value the save
	// path carries — a grid that renders but writes an unreadable string
	// would look correct and change nothing.
	"bot-settings-face-grid": {
		capture: ".gui-bot-settings",
		async render(root: HTMLElement) {
			const calls: Array<{ method: string; params: unknown }> = [];
			const monitored = (
				<div style={{ width: 900, height: 700, background: "var(--color-background)" } as CSSProperties}>
					<PromptProvider>
						<BotSettingsDialog
							rpc={
								{
									request: async (method: string, params?: unknown) => {
										calls.push({ method, params });
										if (method === "bot.get") return { ...baseBot, id: "hagen", name: "Hagen·统筹" };
										if (method === "bot.persona") return { identity: "", soul: "", user: "" };
										if (method === "cron.list") return { tasks: [], runs: [] };
										if (method === "models.listAvailable") return [{ id: "m", name: "M", provider: "mock" }];
										if (method === "presets.list") return [];
										return { ok: true };
									},
								} as never
							}
							bot={{ ...baseBot, id: "hagen", name: "Hagen·统筹" }}
							draft
							open
							onClose={() => {}}
						/>
					</PromptProvider>
					<output data-call-log hidden />
				</div>
			);
			await mount(monitored, root);
			const host = document.body;
			// The face grid lives on the CREATE form (an existing bot changes
			// its look in the right pane), open in the form. Pick the first
			// tile of the LAST section: reachable only if the flat-scroll
			// library really mounts every family, not just the first rows.
			const sections = [...host.querySelectorAll<HTMLElement>(".gui-bot-look-section")];
			const lastTile = sections[sections.length - 1]?.querySelector<HTMLElement>(
				".gui-bot-look-flat button[role='radio']",
			);
			lastTile?.click();
			await new Promise(resolve => setTimeout(resolve, 80));
			const log = host.querySelector<HTMLElement>("[data-call-log]");
			// The commit button by class, not by its label: the probe renders in
			// whichever locale the bundle resolves, and matching a translated
			// string made this step silently skipped instead of failing loudly.
			const save = host.querySelector<HTMLElement>(".gui-bot-settings-actions .gui-btn-primary");
			save?.click();
			await new Promise(resolve => setTimeout(resolve, 80));
			if (log) log.textContent = JSON.stringify(calls);
		},
		async measure(body: ParentNode) {
			const raw = body.querySelector<HTMLElement>("[data-call-log]")?.textContent ?? "[]";
			const calls = JSON.parse(raw || "[]") as Array<{ method: string; params: unknown }>;
			const sections = [...body.querySelectorAll<HTMLElement>(".gui-bot-look-section")];
			const tilesPerSection = sections.map(
				section => section.querySelectorAll(".gui-bot-look-flat button[role='radio']").length,
			);
			const tiles = [...body.querySelectorAll<HTMLElement>(".gui-bot-look-flat button[role='radio']")];
			const stages = [...body.querySelectorAll<HTMLElement>(".gui-bot-look-family-stage")];
			const selectedTiles = tiles.filter(tile => tile.getAttribute("aria-checked") === "true");
			const upsert = calls.find(call => call.method === "bot.upsert");
			const written = (upsert?.params as { avatar?: string } | undefined)?.avatar ?? null;
			// The clicked tile is in the last section; the written avatar must
			// name that tile's preset/style rather than the draft default.
			const clicked = selectedTiles[0];
			const clickedFace =
				clicked?.dataset.botAoraShape ?? clicked?.dataset.botPetBody ?? clicked?.dataset.botFaceId ?? null;
			// A tile is only usable if the art inside it has a real box: the
			// pet/orb renderers size themselves, and a zero-height stage is a
			// row of blank tiles that still measures as present.
			const smallestStage = stages.reduce(
				(min, node) => Math.min(min, node.getBoundingClientRect().height),
				Infinity,
			);
			return {
				elements: {
					grid: readElement(body.querySelector(".gui-bot-look-flat-scroll")),
					firstCard: readElement(tiles[0] ?? null),
				},
				sections: sections.length,
				tiles: tiles.length,
				everySectionHasTiles: tilesPerSection.every(count => count >= 1),
				selected: selectedTiles.length,
				selectedInLastSection: clicked && sections[sections.length - 1]?.contains(clicked) ? 1 : 0,
				writtenMatchesClick: written !== null && clickedFace !== null && written.includes(clickedFace) ? 1 : 0,
				stageHeight: Number.isFinite(smallestStage) ? Math.round(smallestStage) : 0,
				written,
			};
		},
		expect: {
			// Every AVATAR_PRESETS family section renders with selectable
			// tiles (82 faces total across sections), one selected at a time.
			grid: { "box.w": { min: 260 } },
			firstCard: { "box.w": { min: 28 } },
			sections: { min: 5 },
			tiles: { min: 80 },
			everySectionHasTiles: true,
			selected: 1,
			selectedInLastSection: 1,
			writtenMatchesClick: 1,
			stageHeight: { min: 18 },
		},
	},
	// The main bot has no switch: hiding the one the lane opens on would leave
	// it opening on nothing, and the daemon refuses it — so the dialog must not
	// offer it either.
	"bot-settings-dialog-main": {
		async render(root: HTMLElement) {
			await mount(paneFor({ ...baseBot, main: true }), root);
		},
		async measure(body: ParentNode) {
			return measureDialog(body);
		},
		expect: {
			// The contract this scenario exists for: the main bot carries NO hide
			// switch, because hiding the bot the lane opens on would leave the lane
			// opening on nothing. The daemon refuses it; the dialog must not offer
			// it. Measured as `null` — the attribute is absent, not false.
			hideSwitch: null,
			// The rest of the form is unchanged: it is still a full identity card.
			dialog: { "box.w": { min: 300 } },
			placement: { "box.w": { min: 200 } },
			// The main bot's crown: fixed 17px disc straddling the hero
			// avatar's corner, whole inside the dialog.
			heroBadgeW: { min: 16, max: 18 },
			heroBadgeOverhang: { min: 3, max: 7 },
		},
	},
	// The model and preset fields are pickers, not text boxes. This proves the
	// three things a picker is for: the closed trigger names the stored value,
	// opening lists the catalog grouped by provider, and choosing a row writes
	// exactly that identity (`provider/id`) into `bot.upsert` — not a label.
	"bot-settings-catalog-pickers": {
		capture: ".gui-bot-settings",
		async render(root: HTMLElement) {
			const calls: Array<{ method: string; params: unknown }> = [];
			const monitored = (
				<div style={{ width: 900, height: 700, background: "var(--color-background)" } as CSSProperties}>
					<PromptProvider>
						<BotSettingsDialog
							rpc={
								{
									request: async (method: string, params?: unknown) => {
										calls.push({ method, params });
										if (method === "bot.get") return { ...baseBot, model: "mock/old-model", preset: "work" };
										if (method === "bot.persona") return { identity: "", soul: "", user: "" };
										if (method === "cron.list") return { tasks: [], runs: [] };
										if (method === "models.listAvailable")
											return [
												{ id: "old-model", name: "Old Model", provider: "mock", providerLabel: "Mock" },
												{ id: "new-model", name: "New Model", provider: "mock", providerLabel: "Mock" },
												{ id: "flash", name: "Flash", provider: "other", providerLabel: "Other" },
											];
										if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
										return { ok: true };
									},
								} as never
							}
							bot={{ ...baseBot, model: "mock/old-model", preset: "work" }}
							open
							onClose={() => {}}
						/>
					</PromptProvider>
					<output data-call-log hidden />
				</div>
			);
			await mount(monitored, root);
			const host = document.body;
			const log = host.querySelector<HTMLElement>("[data-call-log]");
			const pick = async (row: string): Promise<void> => {
				await new Promise(resolve => setTimeout(resolve, 90));
				host.querySelector<HTMLElement>(`[data-bot-picker-kind='option'][data-bot-picker-value='${row}']`)?.click();
				await new Promise(resolve => setTimeout(resolve, 90));
			};
			// Closed state first: the trigger must already name the stored model.
			const trigger = host.querySelector<HTMLElement>("[data-bot-picker='model']");
			const closedExpanded = trigger?.getAttribute("aria-expanded") ?? "missing";
			const closedLabel = trigger?.textContent ?? "";
			// Open it, then pick a model from another provider.
			trigger?.click();
			await new Promise(resolve => setTimeout(resolve, 140));
			const openState = {
				expanded: host.querySelector<HTMLElement>("[data-bot-picker='model']")?.getAttribute("aria-expanded"),
				groups: [...host.querySelectorAll<HTMLElement>(".gui-bot-picker-group")].map(
					node => node.textContent ?? "",
				),
				rows: host.querySelectorAll<HTMLElement>("[data-bot-picker-kind='option']").length,
			};
			await pick("other/flash");
			const save = host.querySelector<HTMLElement>(".gui-bot-settings-actions .gui-btn-primary");
			save?.click();
			await new Promise(resolve => setTimeout(resolve, 120));
			if (log) {
				log.textContent = JSON.stringify({
					calls,
					closedExpanded,
					closedLabel,
					openState,
				});
			}
		},
		async measure(body: ParentNode) {
			const raw = body.querySelector<HTMLElement>("[data-call-log]")?.textContent ?? "{}";
			const parsed = JSON.parse(raw || "{}") as {
				calls?: Array<{ method: string; params: unknown }>;
				closedExpanded?: string;
				closedLabel?: string;
				openState?: { expanded?: string | null; groups?: string[]; rows?: number };
			};
			const upsert = parsed.calls?.find(call => call.method === "bot.upsert");
			return {
				elements: {
					modelTrigger: readElement(body.querySelector("[data-bot-picker='model']")),
					presetTrigger: readElement(body.querySelector("[data-bot-picker='preset']")),
				},
				closedExpanded: parsed.closedExpanded ?? "",
				closedNamesTheStoredModel: (parsed.closedLabel ?? "").includes("Old Model"),
				openExpanded: parsed.openState?.expanded ?? "",
				openGroups: parsed.openState?.groups ?? [],
				openRows: parsed.openState?.rows ?? 0,
				// The exact identity written: the row's value, not its label.
				writtenModel: (upsert?.params as { model?: string } | undefined)?.model ?? null,
				// Whole-identity rule still holds with the new control.
				writtenPreset: (upsert?.params as { preset?: string } | undefined)?.preset ?? null,
			};
		},
		expect: {
			// 32px control, the same height as every other field in the card.
			modelTrigger: { "box.w": { min: 200 }, "box.h": { min: 28 } },
			closedExpanded: "false",
			closedNamesTheStoredModel: true,
			openExpanded: "true",
			// Grouped by provider label, not a flat alphabet.
			openGroups: ["Mock", "Other"],
			openRows: 3,
			writtenModel: "other/flash",
			writtenPreset: "work",
		},
	},
	// The list itself, left open so the capture shows what a person sees while
	// choosing: two provider groups, the stored row marked, and the search
	// field holding the keyboard. A picker that only ever appears in
	// screenshots as a closed trigger has not been looked at.
	"bot-settings-catalog-picker-open": {
		capture: ".gui-bot-settings",
		// The open STATE is proven by measurement below, not by the picture: any
		// Puppeteer capture overrides device metrics (`captureBeyondViewport`),
		// which fires `resize`, and `useFloatingMenu` closes every menu on
		// resize — correct in the app, where a moved anchor invalidates the
		// placement. So the frame is captured after the harness's own resize has
		// dismissed the list; the measurements were taken before it, and they
		// assert the layer existed, was grouped, had the stored row selected and
		// held focus in its search field. A screenshot showing the closed
		// trigger is what remains truthful about the frame itself.
		//
		// The runner scans only the first 400 characters after the key for
		// `capture`, so it must stay at the top of the scenario.
		async render(root: HTMLElement) {
			// The bot's model must exist in this scenario's catalog, or the stored
			// value renders as the "unnamed by the catalog" row instead of a
			// selected catalog row — a different state, covered by unit tests.
			await mount(paneFor({ ...baseBot, preset: "work" }), root);
			const host = document.body;
			host.querySelector<HTMLElement>("[data-bot-picker='model']")?.click();
			// The two-phase enter is two rAF hops before `--entered` paints the
			// panel at opacity 1; headless Chromium ticks rAF slowly, so a short
			// wait measured (and captured) the panel mid-fade at opacity 0.
			await new Promise(resolve => setTimeout(resolve, 900));
		},
		async measure(body: ParentNode) {
			const panel = body.querySelector<HTMLElement>(".gui-bot-picker-panel");
			const options = [...body.querySelectorAll<HTMLElement>("[data-bot-picker-kind='option']")];
			const selected = [
				...body.querySelectorAll<HTMLElement>("[data-bot-picker-kind='option'][aria-selected='true']"),
			];
			const search = body.querySelector<HTMLInputElement>(".gui-bot-picker-input");
			return {
				elements: {
					panel: readElement(panel),
					firstOption: readElement(options[0] ?? null),
					search: readElement(search),
				},
				groups: [...body.querySelectorAll<HTMLElement>(".gui-bot-picker-group")].map(
					node => node.textContent ?? "",
				),
				// Exactly one catalog row is marked, and it is the stored model.
				selected: selected.map(node => node.dataset.botPickerValue ?? ""),
				// The search field is where the keyboard lands, so typing narrows
				// without a pointer detour.
				searchFocused: document.activeElement === search,
			};
		},
		expect: {
			// A usable list, not a sliver: the panel is wider than its trigger's
			// content column and tall enough for several rows.
			panel: { "box.w": { min: 240 }, "box.h": { min: 120 } },
			firstOption: { "box.h": { min: 24 } },
			groups: ["Mock"],
			selected: ["mock/mock-model"],
			searchFocused: true,
		},
	},
	// Agent-rail engine picker (W549): opens on the stored engine's rail
	// category, each local engine is its own category with its CLI default +
	// model rows directly in the right list, and an undetected engine keeps a
	// rail entry with an off dot. Search filters the current category only.
	"bot-settings-engine-rail": {
		capture: ".gui-bot-settings",
		// Like bot-settings-catalog-picker-open: the capture's own resize closes
		// the floating menu before the shot; the open state is proven by
		// the measurements taken before it.
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: 900, height: 700, background: "var(--color-background)" } as CSSProperties}>
					<PromptProvider>
						<BotSettingsDialog
							rpc={engineProbeRpc() as never}
							bot={{ ...baseBot, engine: "local:opencode" }}
							open
							onClose={() => {}}
						/>
					</PromptProvider>
				</div>,
				root,
			);
			const host = document.body;
			host.querySelector<HTMLElement>("[data-bot-picker='model']")?.click();
			for (let i = 0; i < 30 && host.querySelector("[data-bot-picker-category='local:codex']") === null; i++) {
				await new Promise(resolve => setTimeout(resolve, 50));
			}
			host.querySelector<HTMLElement>("[data-bot-picker-category='local:codex']")?.click();
			await new Promise(resolve => setTimeout(resolve, 200));
			// Search narrows the current category's model rows.
			const search = host.querySelector<HTMLInputElement>(".gui-bot-picker-input");
			if (search) {
				const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
				setter?.call(search, "gpt-5-mini");
				search.dispatchEvent(new Event("input", { bubbles: true }));
			}
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure(body: ParentNode) {
			const active = body.querySelector<HTMLElement>("[data-bot-picker-category][aria-selected='true']");
			const head = body.querySelector<HTMLElement>("[data-bot-picker-category-head]");
			const options = [...body.querySelectorAll<HTMLElement>("[data-bot-picker-kind='option']")];
			const kimi = body.querySelector<HTMLElement>("[data-bot-picker-category='local:kimi']");
			return {
				elements: {
					panel: readElement(body.querySelector<HTMLElement>(".gui-bot-picker-panel")),
					activeCategory: readElement(active),
					optionRow: readElement(options[0] ?? null),
				},
				activeCategoryId: active?.dataset.botPickerCategory ?? "",
				headCategoryId: head?.dataset.botPickerCategoryHead ?? "",
				optionValues: options.map(row => row.dataset.botPickerValue ?? ""),
				kimiDot: kimi?.dataset.botPickerCategoryDot ?? "",
			};
		},
		expect: {
			panel: { "box.w": { min: 240 } },
			activeCategoryId: "local:codex",
			headCategoryId: "local:codex",
			optionValues: ["local:codex/gpt-5-mini"],
			kimiDot: "off",
		},
	},
	// The same contract the room's pane is held to: pressing a routine control
	// has to reach the daemon. Without this the bot dialog could keep a button
	// that renders and does nothing, and only the room's copy would notice.
	"bot-settings-routine-actions": {
		async render(root: HTMLElement) {
			const calls: Array<{ method: string; params: unknown }> = [];
			// Mutable, like the daemon's store: a toggle writes, and the reply is
			// the whole current list. A seed rebuilt per call would make a second
			// press undo the first one's effect.
			let tasks = [
				{
					id: "r1",
					name: "每日梳理配色",
					enabled: true,
					botId: "hagen",
					state: { nextRunAt: Date.now() + 5_400_000 },
				},
			];
			const monitored = (
				<div style={{ width: 900, height: 700, background: "var(--color-background)" } as CSSProperties}>
					<PromptProvider>
						<BotSettingsDialog
							rpc={
								{
									request: async (method: string, params?: unknown) => {
										calls.push({ method, params });
										if (method === "cron.list") return { tasks, runs: [] };
										if (method === "cron.toggle") {
											const wanted = (params as { id?: string; enabled?: boolean }) ?? {};
											tasks = tasks.map(task =>
												task.id === wanted.id ? { ...task, enabled: wanted.enabled === true } : task,
											);
											return { tasks };
										}
										if (method === "cron.runNow") return { ok: true, tasks };
										if (method === "bot.persona") {
											return { identity: "统筹", soul: "先确认再动手。", user: "林，常驻上海。" };
										}
										if (method === "models.listAvailable") {
											return [{ id: "mock-model", name: "Mock Model", provider: "mock" }];
										}
										if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
										return { ok: true };
									},
								} as never
							}
							bot={baseBot}
							open
							onClose={() => {}}
						/>
					</PromptProvider>
					{/* The call log rides the DOM: `window` lives in another module scope. */}
					<output data-call-log hidden />
				</div>
			);
			await mount(monitored, root);
			// The dialog portals to `document.body`, so the controls are NOT under
			// `root` — querying there found nothing and every assertion read empty.
			const host = document.body;
			const log = host.querySelector<HTMLElement>("[data-call-log]");
			const shoot = async (selector: string): Promise<void> => {
				host.querySelector<HTMLElement>(selector)?.click();
				await new Promise(resolve => setTimeout(resolve, 60));
			};
			await shoot("[data-routine-id='r1'] [data-routine-action='toggle']");
			await shoot("[data-routine-id='r1'] [data-routine-action='run']");
			if (log) log.textContent = JSON.stringify(calls);
		},
		async measure(body: ParentNode) {
			const raw = body.querySelector<HTMLElement>("[data-call-log]")?.textContent ?? "[]";
			const calls = JSON.parse(raw || "[]") as Array<{ method: string; params: unknown }>;
			const writes = calls.filter(call => call.method !== "cron.list" && !call.method.includes("."));
			const routineWrites = calls.filter(call => call.method === "cron.toggle" || call.method === "cron.runNow");
			const toggle = routineWrites.find(call => call.method === "cron.toggle");
			const toggleNode = body.querySelector<HTMLElement>("[data-routine-id='r1'] [data-routine-action='toggle']");
			return {
				elements: {},
				routineWrites: routineWrites.map(call => call.method),
				toggleParams: toggle ? (toggle.params as { id?: string; enabled?: boolean }) : null,
				runParams: routineWrites.filter(call => call.method === "cron.runNow").map(call => call.params),
				// The switch's own state followed the reply, not the click.
				stateAfter: toggleNode?.getAttribute("aria-checked") ?? "",
				// A guard on the observation itself: if the dialog stopped reading its
				// own identity, `calls` would be short and the assertions vacuous.
				identityReads: calls.filter(call => call.method === "bot.persona").length,
			};
		},
		expect: {
			routineWrites: ["cron.toggle", "cron.runNow"],
			toggleParams: { id: "r1", enabled: false },
			stateAfter: "false",
		},
	},
	// The memory panel: a gauge that says how much of the budget is spent, and
	// the files that spend it. A gauge with no fill or a file list with no rows
	// would still "render"; only measurement sees the difference.
	// The privacy switch: a non-main bot's placement group carries four
	// switches (main/pin/hide/private), the private one reporting its own
	// state. The main bot has none of hide/private (bot-settings-dialog-main
	// covers hide); this one proves the switch exists and reads ON for a
	// bot stored private.
	"bot-settings-private": {
		async render(root: HTMLElement) {
			await mount(paneFor({ ...baseBot, main: false, private: true } as typeof baseBot), root);
			await new Promise(resolve => setTimeout(resolve, 150));
			// The placement group is the dialog's last section; park the scroller
			// there so the capture shows the switch it exists for.
			const scrollBody = document.body.querySelector<HTMLElement>(".gui-bot-settings-body");
			if (scrollBody) scrollBody.scrollTop = scrollBody.scrollHeight;
		},
		async measure(body: ParentNode) {
			const measured = measureDialog(body);
			const dialog = body.querySelector<HTMLElement>(".gui-bot-settings");
			const priv = dialog?.querySelector<HTMLElement>("[data-bot-private]");
			return {
				...measured,
				elements: {
					...measured.elements,
					privateSwitch: readElement(priv ?? null),
					privateRow: readElement(priv?.closest<HTMLElement>(".gui-bot-settings-switchrow") ?? null),
				},
				privateState: priv?.dataset.botPrivate ?? null,
				switchRows: dialog?.querySelectorAll(".gui-bot-settings-switchrow").length ?? 0,
			};
		},
		expect: {
			privateState: "true",
			privateRow: { "box.w": { min: 200 } },
			switchRows: 4,
		},
	},
	"bot-settings-memory": {
		capture: ".gui-bot-settings",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: 900, height: 700, background: "var(--color-background)" } as CSSProperties}>
					<PromptProvider>
						<BotSettingsDialog
							rpc={
								{
									request: async (method: string) => {
										if (method === "bot.persona") return { identity: "", soul: "", user: "" };
										if (method === "cron.list") return { tasks: [], runs: [] };
										if (method === "models.listAvailable") return [{ id: "m", name: "M", provider: "mock" }];
										if (method === "presets.list") return [];
										if (method === "memory.workspace")
											return {
												supported: true,
												root: "/mem/--owner-bot-hagen--",
												slug: "--owner-bot-hagen--",
												workspaces: [],
												files: [
													{ name: "MEMORY.md", size: 9_000, mtimeMs: 3 },
													{ name: "learned.md", size: 7_000, mtimeMs: 2 },
													{ name: "memory_summary.md", size: 2_000, mtimeMs: 1 },
												],
											};
										if (method === "memory.workspaceRead") return { content: "- Client A pays in EUR." };
										return { ok: true };
									},
								} as never
							}
							bot={baseBot}
							open
							onClose={() => {}}
						/>
					</PromptProvider>
				</div>,
				root,
			);
			// The gauge fill only exists once memory.workspace lands; poll for
			// it instead of a fixed sleep that now races the dialog's loads.
			for (let attempt = 0; attempt < 40; attempt++) {
				await new Promise(resolve => setTimeout(resolve, 50));
				const fill = document.querySelector<HTMLElement>(".gui-bot-memory-gauge-fill");
				if (fill && fill.getBoundingClientRect().width > 0) break;
			}
		},
		async measure(body: ParentNode) {
			const gauge = body.querySelector<HTMLElement>(".gui-bot-memory-gauge");
			const fill = body.querySelector<HTMLElement>(".gui-bot-memory-gauge-fill");
			const files = [...body.querySelectorAll<HTMLElement>("[data-bot-memory-file]")];
			const gaugeBox = gauge?.getBoundingClientRect();
			const fillBox = fill?.getBoundingClientRect();
			const ratio = gaugeBox && fillBox && gaugeBox.width > 0 ? (fillBox.width / gaugeBox.width) * 100 : 0;
			return {
				elements: {
					gauge: readElement(gauge),
					preview: readElement(body.querySelector(".gui-bot-memory-preview")),
				},
				tone: gauge?.dataset.botMemoryGauge ?? "",
				files: files.map(node => node.dataset.botMemoryFile ?? ""),
				// The fill must actually fill: a zero-width bar inside a visible track
				// is exactly the "renders but says nothing" failure. Sub-pixel
				// rounding makes the measured share 73–77, so this is a range.
				fillShareLooksRight: ratio >= 70 && ratio <= 80,
				used: Math.round(ratio),
			};
		},
		expect: {
			tone: "calm",
			files: ["MEMORY.md", "learned.md", "memory_summary.md"],
			fillShareLooksRight: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
