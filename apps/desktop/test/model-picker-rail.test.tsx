import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import {
	ALL_MODEL_PROVIDERS,
	type BotChoiceOption,
	BotChoicePicker,
	BUILTIN_MODEL_CATEGORY,
	botModelCategories,
	type EngineOptionLabels,
	type LocalEngineRowView,
	localEngineCategories,
	localEngineCategoryId,
	modelCategoryForRoute,
	modelProviderFilters,
} from "@musepi/client-ui-agents/src/client/model-picker";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

const mounted = new Set<Root>();

async function flush(frames = 5): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(8);
	});
}

/** The floating menu plays a short close animation before unmounting. */
async function settleClose(): Promise<void> {
	await act(async () => {
		await Bun.sleep(320);
	});
	await flush(3);
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	await flush();
	return container;
}

function key(target: EventTarget, name: string, init: KeyboardEventInit = {}): void {
	target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }));
}

async function setSearch(value: string): Promise<void> {
	const input = document.querySelector<HTMLInputElement>(".gui-bot-picker-input")!;
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		setter?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await flush(2);
}

const builtinOptions: BotChoiceOption[] = [
	{ value: "mock/alpha", label: "Alpha", group: "Mock" },
	{ value: "mock/beta", label: "Beta", group: "Mock" },
	// Interleaved providers: grouping uses the provider id, not adjacency.
	{ value: "anthropic/claude-sonnet-4-6", label: "Claude Sonnet 4.6", group: "Anthropic" },
	{ value: "openai/gpt-5", label: "GPT-5", group: "OpenAI" },
	{ value: "anthropic/claude-opus-4-1", label: "Claude Opus 4.1", group: "Anthropic" },
];

const labels: EngineOptionLabels = {
	notDetected: "Not detected",
	signedIn: "Signed in",
	signInNeeded: "Not signed in",
	loginUnknown: "Sign-in unknown",
	noDriver: "No driver",
	defaultSource: "Uses the engine default",
	defaultModel: "Engine default (CLI default)",
	signInHint: "Sign in from settings",
	notDetectedHint: "Install or refresh in settings",
	loginUnknownHint: "Refresh sign-in state",
};

const localRows: LocalEngineRowView[] = [
	{
		id: "opencode",
		name: "OpenCode",
		kind: "acp",
		detected: true,
		loginState: true,
		drivable: true,
		models: [{ id: "big-pickle", label: "Big Pickle" }],
	},
	{
		id: "codex",
		name: "Codex",
		kind: "codex",
		detected: true,
		loginState: false,
		drivable: true,
		models: ["gpt-5-codex", "gpt-5-mini"],
	},
	{ id: "kimi", name: "Kimi Code", kind: "acp", detected: false, loginState: null, drivable: true },
	{ id: "claude", name: "Claude Code", kind: "claude", detected: true, loginState: true, drivable: false },
];

function RailHarness({
	initialCategory = "builtin",
	initialValue = "mock/alpha",
	onPick,
	footer,
	builtin = builtinOptions,
}: {
	initialCategory?: string;
	initialValue?: string;
	onPick?: (value: string) => void;
	footer?: React.ReactNode;
	builtin?: readonly BotChoiceOption[];
}): React.ReactNode {
	const categories = botModelCategories(builtin, localRows);
	const [category, setCategory] = useState(initialCategory);
	const [value, setValue] = useState(initialValue);
	return (
		<PromptProvider>
			<BotChoicePicker
				field="model"
				value={value}
				categories={categories}
				category={category}
				onCategoryChange={setCategory}
				onChange={next => {
					setValue(next);
					onPick?.(next);
				}}
				inheritLabel="Follow the default"
				placeholder="Pick a model"
				searchPlaceholder="Search models"
				emptyLabel="No matching models"
				ariaLabel="Model"
				footer={footer}
			/>
		</PromptProvider>
	);
}

async function openPicker(container: HTMLElement): Promise<void> {
	const trigger = container.querySelector<HTMLElement>('[data-bot-picker="model"]')!;
	await act(async () => trigger.click());
	await flush(6);
}

function headCategory(): string {
	return document.querySelector<HTMLElement>("[data-bot-picker-category-head]")?.dataset.botPickerCategoryHead ?? "";
}

describe("model rail category helpers", () => {
	it("maps stored routes to the rail category that owns them", () => {
		expect(localEngineCategoryId("codex")).toBe("local:codex");
		expect(localEngineCategoryId("local:opencode")).toBe("local:opencode");
		expect(localEngineCategoryId("")).toBe(BUILTIN_MODEL_CATEGORY);
		expect(modelCategoryForRoute("local:codex/gpt-5-codex")).toBe("local:codex");
		expect(modelCategoryForRoute("local:opencode")).toBe("local:opencode");
		expect(modelCategoryForRoute("mock/alpha:high")).toBe(BUILTIN_MODEL_CATEGORY);
		expect(modelCategoryForRoute("")).toBe(BUILTIN_MODEL_CATEGORY);
		expect(modelCategoryForRoute(undefined)).toBe(BUILTIN_MODEL_CATEGORY);
	});

	it("builds one category per local engine with state, hints and mirrored option rows", () => {
		const categories = localEngineCategories(localRows, labels);
		expect(categories.map(item => item.id)).toEqual(["local:opencode", "local:codex", "local:kimi", "local:claude"]);
		const opencode = categories[0]!;
		expect(opencode.kind).toBe("local");
		expect(opencode.allowInherit).toBe(false);
		expect(opencode.dot).toBe("ok");
		expect(opencode.description).toBe("Signed in");
		expect(opencode.options.map(row => row.value)).toEqual(["local:opencode", "local:opencode/big-pickle"]);
		expect(opencode.options[0]?.label).toBe("Engine default (CLI default)");

		const codex = categories[1]!;
		expect(codex.dot).toBe("warn");
		expect(codex.description).toBe("Not signed in · Sign in from settings");
		expect(codex.options.map(row => row.value)).toEqual([
			"local:codex",
			"local:codex/gpt-5-codex",
			"local:codex/gpt-5-mini",
		]);

		const kimi = categories[2]!;
		expect(kimi.dot).toBe("off");
		expect(kimi.description).toBe("Not detected · Install or refresh in settings");
		expect(kimi.options.length).toBeGreaterThan(0);
		expect(kimi.options.every(row => row.disabled === true)).toBe(true);

		const claude = categories[3]!;
		expect(claude.dot).toBe("ok");
		expect(claude.description).toBe("Signed in · No driver");
		expect(claude.options.every(row => row.disabled === true)).toBe(true);
	});

	it("keeps named-account profile groups in their base engine category", () => {
		const rows: LocalEngineRowView[] = [
			...localRows,
			{
				id: "codex@work",
				name: "Codex",
				profileId: "codex@work",
				profileName: "Work",
				kind: "codex",
				detected: true,
				loginState: true,
				drivable: true,
				models: ["gpt-5-work"],
			},
		];
		const codex = localEngineCategories(rows, labels).find(item => item.id === "local:codex")!;
		const profile = codex.options.find(row => row.value === "local:codex@work")!;
		expect(profile.label).toBe("Work");
		expect(profile.children?.map(child => child.value)).toEqual(["local:codex@work/gpt-5-work"]);
	});

	it("botModelCategories puts the built-in engine first and keeps an empty local placeholder", () => {
		const populated = botModelCategories(builtinOptions, localRows);
		expect(populated[0]?.id).toBe(BUILTIN_MODEL_CATEGORY);
		expect(populated[0]?.kind).toBe("builtin");
		expect(populated[0]?.allowInherit).toBe(true);
		expect(populated[0]?.options.map(row => row.value)).toEqual(builtinOptions.map(row => row.value));
		expect(populated.slice(1).map(item => item.id)).toEqual([
			"local:opencode",
			"local:codex",
			"local:kimi",
			"local:claude",
		]);

		const empty = botModelCategories(builtinOptions, []);
		expect(empty.length).toBe(2);
		expect(empty[1]).toMatchObject({
			id: "local:__empty__",
			kind: "local",
			dot: "off",
			allowInherit: false,
			options: [],
			emptyLabel: t("agents.botEngineLocalEmpty"),
		});
		expect(empty[1]?.description).toBe(t("agents.botEngineNone"));
	});

	it("derives provider filters in first-appearance order with labels, counts and sample model ids", () => {
		const filters = modelProviderFilters([
			...builtinOptions,
			{ value: "anthropic/claude-haiku-4-5", label: "Claude Haiku 4.5", group: "Anthropic" },
		]);
		expect(filters).toEqual([
			{ id: "mock", label: "Mock", sampleModelId: "alpha", count: 2 },
			{ id: "anthropic", label: "Anthropic", sampleModelId: "claude-sonnet-4-6", count: 3 },
			{ id: "openai", label: "OpenAI", sampleModelId: "gpt-5", count: 1 },
		]);
		expect(ALL_MODEL_PROVIDERS).toBe("__all__");
		// A value without a slash and no group still gets a stable provider bucket.
		expect(modelProviderFilters([{ value: "bare-model", label: "Bare" }])).toEqual([
			{ id: "bare-model", label: "bare-model", sampleModelId: "bare-model", count: 1 },
		]);
	});
});

describe("BotChoicePicker rail mode", () => {
	it("renders the rail + right pane and filters the right list on category switch", async () => {
		const container = await mount(<RailHarness />);
		await openPicker(container);
		const rail = document.querySelector<HTMLElement>(".gui-bot-picker-rail")!;
		expect(rail).toBeTruthy();
		expect(rail.className).toContain("gui-model-rail");
		expect(rail.getAttribute("role")).toBe("listbox");
		expect(rail.getAttribute("aria-label")).toBe(t("agents.botEngineRailLabel"));
		expect(rail.querySelector(".gui-slide-thumb.gui-model-rail-thumb")).toBeTruthy();
		expect(
			[...rail.querySelectorAll<HTMLElement>("[data-bot-picker-category]")].map(el => el.dataset.botPickerCategory),
		).toEqual(["builtin", "local:opencode", "local:codex", "local:kimi", "local:claude"]);
		// The right pane starts on the built-in category: inherit row + catalog.
		expect(headCategory()).toBe("builtin");
		expect(document.querySelectorAll('[data-bot-picker-kind="inherit"]').length).toBe(1);
		expect(
			[...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].map(
				row => row.dataset.botPickerValue,
			),
		).toEqual(builtinOptions.map(row => row.value));
		const builtin = document.querySelector<HTMLElement>('[data-bot-picker-category="builtin"]')!;
		expect(builtin.getAttribute("aria-selected")).toBe("true");
		expect(builtin.hasAttribute("data-rail-active")).toBe(true);
		expect(builtin.hasAttribute("data-thumb-active")).toBe(true);
		expect(builtin.className).toContain("gui-model-rail-item--on");

		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-category="local:opencode"]')?.click();
		});
		await flush(4);
		expect(headCategory()).toBe("local:opencode");
		expect(
			document
				.querySelector<HTMLElement>("[data-bot-picker-category='local:opencode']")
				?.getAttribute("aria-selected"),
		).toBe("true");
		expect(document.querySelectorAll('[data-bot-picker-kind="inherit"]').length).toBe(0);
		expect(
			[...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].map(
				row => row.dataset.botPickerValue,
			),
		).toEqual(["local:opencode", "local:opencode/big-pickle"]);
	});

	it("commits a picked model, closes, and updates the trigger", async () => {
		const picked: string[] = [];
		const container = await mount(<RailHarness onPick={value => picked.push(value)} />);
		await openPicker(container);
		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-category="local:codex"]')?.click();
		});
		await flush(4);
		await act(async () => {
			document
				.querySelector<HTMLElement>(
					'[data-bot-picker-kind="option"][data-bot-picker-value="local:codex/gpt-5-mini"]',
				)
				?.click();
		});
		await flush(4);
		expect(picked).toEqual(["local:codex/gpt-5-mini"]);
		await settleClose();
		expect(document.querySelector(".gui-bot-picker-panel") === null).toBe(true);
		const trigger = document.querySelector<HTMLElement>('[data-bot-picker="model"]')!;
		expect(trigger.textContent).toContain("gpt-5-mini");
		expect(trigger.textContent).not.toContain("local:codex");
	});

	it("scopes search to the active category and clears the query when switching category", async () => {
		const container = await mount(<RailHarness />);
		await openPicker(container);
		await setSearch("mini");
		expect(document.querySelector(".gui-bot-picker-empty")?.textContent).toContain("No matching models");
		expect(document.querySelectorAll('[data-bot-picker-kind="option"]').length).toBe(0);

		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-category="local:codex"]')?.click();
		});
		await flush(4);
		// The old query never hides the newly selected category.
		expect(document.querySelector<HTMLInputElement>(".gui-bot-picker-input")?.value).toBe("");
		expect(headCategory()).toBe("local:codex");
		await setSearch("mini");
		expect(
			[...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].map(
				row => row.dataset.botPickerValue,
			),
		).toEqual(["local:codex/gpt-5-mini"]);
		// A built-in model name does not match inside the local category.
		await setSearch("alpha");
		expect(document.querySelectorAll('[data-bot-picker-kind="option"]').length).toBe(0);
		expect(headCategory()).toBe("local:codex");
	});

	it("pins a stored value only in the category that owns it", async () => {
		const first = await mount(<RailHarness initialValue="mock/removed" />);
		await openPicker(first);
		const pinnedBuiltin = document.querySelector<HTMLElement>('[data-bot-picker-kind="current"]');
		expect(pinnedBuiltin?.dataset.botPickerValue).toBe("mock/removed");
		expect(pinnedBuiltin?.className).toContain("gui-bot-picker-option--selected");
		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-category="local:opencode"]')?.click();
		});
		await flush(4);
		expect(document.querySelector('[data-bot-picker-kind="current"]') === null).toBe(true);

		for (const root of mounted) await act(async () => root.unmount());
		mounted.clear();
		document.body.innerHTML = "";
		const second = await mount(<RailHarness initialCategory="builtin" initialValue="local:codex/removed-model" />);
		await openPicker(second);
		expect(document.querySelector('[data-bot-picker-kind="current"]') === null).toBe(true);
		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-category="local:codex"]')?.click();
		});
		await flush(4);
		const pinnedLocal = document.querySelector<HTMLElement>('[data-bot-picker-kind="current"]');
		expect(pinnedLocal?.dataset.botPickerValue).toBe("local:codex/removed-model");
		expect(pinnedLocal?.className).toContain("gui-bot-picker-option--selected");
	});

	it("shows inherit only in the built-in category and keeps the CLI-default trigger label", async () => {
		const picked: string[] = [];
		const container = await mount(<RailHarness onPick={value => picked.push(value)} />);
		await openPicker(container);
		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-kind="inherit"]')?.click();
		});
		await flush(4);
		expect(picked).toEqual([""]);

		for (const root of mounted) await act(async () => root.unmount());
		mounted.clear();
		document.body.innerHTML = "";
		const local = await mount(<RailHarness initialCategory="local:codex" initialValue="local:codex" />);
		const trigger = local.querySelector<HTMLElement>('[data-bot-picker="model"]')!;
		expect(trigger.textContent).toContain("Codex");
		expect(trigger.textContent).not.toContain("local:codex");
		await openPicker(local);
		expect(document.querySelectorAll('[data-bot-picker-kind="inherit"]').length).toBe(0);
		const defaultRow = document.querySelector<HTMLElement>(
			'[data-bot-picker-kind="option"][data-bot-picker-value="local:codex"]',
		)!;
		expect(defaultRow.className).toContain("gui-bot-picker-option--selected");
	});

	it("keeps undetected/no-driver engine rows visible but disabled", async () => {
		const picked: string[] = [];
		const container = await mount(<RailHarness onPick={value => picked.push(value)} />);
		await openPicker(container);
		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-category="local:kimi"]')?.click();
		});
		await flush(4);
		expect(headCategory()).toBe("local:kimi");
		const kimiRow = document.querySelector<HTMLElement>(
			'[data-bot-picker-kind="option"][data-bot-picker-value="local:kimi"]',
		)!;
		expect(kimiRow.getAttribute("disabled") !== null).toBe(true);
		await act(async () => kimiRow.click());
		await flush(2);
		expect(picked).toEqual([]);
		expect(document.querySelector(".gui-bot-picker-panel") !== null).toBe(true);
		expect(document.querySelector("[data-bot-picker-category='local:kimi']")?.getAttribute("aria-selected")).toBe(
			"true",
		);
	});

	it("shows the local footer only in local categories and respects the disabled trigger", async () => {
		const container = await mount(
			<RailHarness footer={<span data-testid="local-footer">Local Agent settings</span>} />,
		);
		await openPicker(container);
		expect(document.querySelector("[data-testid='local-footer']") === null).toBe(true);
		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-category="local:opencode"]')?.click();
		});
		await flush(4);
		expect(document.querySelector("[data-testid='local-footer']") !== null).toBe(true);
		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-category="builtin"]')?.click();
		});
		await flush(4);
		expect(document.querySelector("[data-testid='local-footer']") === null).toBe(true);

		for (const root of mounted) await act(async () => root.unmount());
		mounted.clear();
		document.body.innerHTML = "";
		const disabled = await mount(
			<PromptProvider>
				<BotChoicePicker
					field="model"
					value="mock/alpha"
					options={builtinOptions}
					onChange={() => {}}
					inheritLabel="Follow the default"
					placeholder="Pick"
					searchPlaceholder="Search"
					emptyLabel="Empty"
					ariaLabel="Model"
					disabled
				/>
			</PromptProvider>,
		);
		const trigger = disabled.querySelector<HTMLButtonElement>('[data-bot-picker="model"]')!;
		await act(async () => trigger.click());
		await flush(3);
		expect(document.querySelector(".gui-bot-picker-panel") === null).toBe(true);
	});

	it("exposes rail/list aria state and the ←/→ category shortcut from the search field", async () => {
		const container = await mount(<RailHarness />);
		await openPicker(container);
		const search = document.querySelector<HTMLInputElement>(".gui-bot-picker-input")!;
		expect(search.getAttribute("aria-keyshortcuts")).toBe("ArrowLeft ArrowRight");
		expect(search.getAttribute("role")).toBe("combobox");
		expect(document.querySelector("[data-bot-picker-category-head]")?.textContent).toContain(
			t("agents.botEngineTabModel"),
		);
		// Right moves to the next category, left moves back (wrap at the ends).
		await act(async () => key(search, "ArrowRight"));
		await flush(4);
		expect(headCategory()).toBe("local:opencode");
		await act(async () => key(search, "ArrowRight"));
		await flush(4);
		expect(headCategory()).toBe("local:codex");
		expect(document.querySelector<HTMLElement>("[data-bot-picker-category-head]")?.textContent).toContain(
			t("agents.botEngineSignInNeeded"),
		);
		await act(async () => key(search, "ArrowLeft"));
		await flush(4);
		expect(headCategory()).toBe("local:opencode");
		await act(async () => key(search, "ArrowLeft"));
		await flush(4);
		expect(headCategory()).toBe("builtin");
		expect(document.querySelector("[data-bot-picker-category-head]")?.textContent).toContain(
			t("agents.botEngineTabModel"),
		);
	});

	it("keeps list ↑↓/Enter/Escape and adds ↑↓ rail focus + ←→ category switching on the rail", async () => {
		const picked: string[] = [];
		const container = await mount(<RailHarness onPick={value => picked.push(value)} />);
		await openPicker(container);
		const search = document.querySelector<HTMLInputElement>(".gui-bot-picker-input")!;
		search.focus();
		await act(async () => key(search, "ArrowDown"));
		await act(async () => key(search, "ArrowDown"));
		await act(async () => key(search, "Enter"));
		await flush(4);
		expect(picked).toEqual(["mock/beta"]);
		await settleClose();
		expect(document.querySelector(".gui-bot-picker-panel") === null).toBe(true);

		await openPicker(container);
		await act(async () => key(window, "Escape"));
		await settleClose();
		expect(document.querySelector(".gui-bot-picker-panel") === null).toBe(true);

		await openPicker(container);
		const rail = document.querySelector<HTMLElement>(".gui-bot-picker-rail")!;
		const first = rail.querySelector<HTMLElement>('[data-bot-picker-category="builtin"]')!;
		first.focus();
		await act(async () => key(first, "ArrowDown"));
		expect(document.activeElement?.getAttribute("data-bot-picker-category")).toBe("local:opencode");
		await act(async () => key(document.activeElement as HTMLElement, "ArrowDown"));
		expect(document.activeElement?.getAttribute("data-bot-picker-category")).toBe("local:codex");
		await act(async () => key(document.activeElement as HTMLElement, "ArrowUp"));
		expect(document.activeElement?.getAttribute("data-bot-picker-category")).toBe("local:opencode");
		await act(async () => key(document.activeElement as HTMLElement, "ArrowRight"));
		await flush(4);
		expect(headCategory()).toBe("local:codex");
	});

	it("renders the same model rail tips and status dots as the workbench rail", async () => {
		const container = await mount(<RailHarness />);
		await openPicker(container);
		expect(
			document
				.querySelector("[data-bot-picker-category='local:kimi']")
				?.getAttribute("data-bot-picker-category-dot"),
		).toBe("off");
		expect(
			document
				.querySelector("[data-bot-picker-category='local:codex']")
				?.getAttribute("data-bot-picker-category-dot"),
		).toBe("warn");
		expect(
			document
				.querySelector("[data-bot-picker-category='local:opencode']")
				?.getAttribute("data-bot-picker-category-dot"),
		).toBe("ok");
		expect(
			document.querySelector("[data-bot-picker-category='builtin']")?.hasAttribute("data-bot-picker-category-dot"),
		).toBe(false);
		const codex = document.querySelector<HTMLElement>('[data-bot-picker-category="local:codex"]')!;
		await act(async () => {
			codex.focus();
			codex.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
			await Bun.sleep(520);
		});
		const tip = document.querySelector<HTMLElement>('[role="tooltip"].gui-model-rail-tip');
		expect(tip?.textContent).toBe("Codex");
		expect(tip?.className).toContain("gui-model-rail-tip--on");
		await act(async () => {
			codex.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
		});
		await flush(2);
		expect(document.querySelector('[role="tooltip"].gui-model-rail-tip') === null).toBe(true);
	});
	it("filters built-in models by provider chips, composes with search, keeps inherit/pin ownership and hides for local categories", async () => {
		const container = await mount(<RailHarness />);
		await openPicker(container);
		const providerRow = document.querySelector<HTMLElement>("[data-bot-picker-providers]");
		expect(providerRow !== null).toBe(true);
		expect(providerRow?.getAttribute("role")).toBe("radiogroup");
		expect(providerRow?.getAttribute("aria-label")).toBe(t("agents.botModelProviderFilter"));
		expect(providerRow?.getAttribute("aria-controls")).toBe("gui-bot-picker-model-list");
		expect(providerRow?.className).toContain("gui-fade-scroll");
		const chips = [...(providerRow?.querySelectorAll<HTMLElement>("[data-bot-picker-provider]") ?? [])];
		expect(chips.map(chip => chip.dataset.botPickerProvider)).toEqual([
			ALL_MODEL_PROVIDERS,
			"mock",
			"anthropic",
			"openai",
		]);
		expect(chips.map(chip => chip.dataset.botPickerProviderCount)).toEqual(["5", "2", "2", "1"]);
		expect(chips.every(chip => chip.getAttribute("role") === "radio")).toBe(true);
		expect(chips.map(chip => chip.getAttribute("aria-checked"))).toEqual(["true", "false", "false", "false"]);
		expect(chips.map(chip => chip.tabIndex)).toEqual([0, -1, -1, -1]);
		// Provider chips carry the shared workbench ModelBrandIcon; the mock
		// provider is unbranded and keeps its initials fallback.
		expect(chips[1]?.querySelector(".gui-bot-picker-provider-icon")?.textContent).toContain("M");
		expect(chips[2]?.querySelector(".gui-bot-picker-provider-icon svg") !== null).toBe(true);
		expect(providerRow?.querySelectorAll(".gui-bot-picker-provider-icon").length).toBe(4);

		const providerChecked = (id: string): string | null =>
			document.querySelector<HTMLElement>(`[data-bot-picker-provider="${id}"]`)?.getAttribute("aria-checked") ??
			null;
		const optionValues = (): Array<string | undefined> =>
			[...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].map(
				row => row.dataset.botPickerValue,
			);

		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-provider="anthropic"]')?.click();
		});
		await flush(4);
		expect(providerChecked("anthropic")).toBe("true");
		expect(providerChecked(ALL_MODEL_PROVIDERS)).toBe("false");
		expect(document.querySelector<HTMLElement>('[data-bot-picker-provider="anthropic"]')?.tabIndex).toBe(0);
		expect(optionValues()).toEqual(["anthropic/claude-sonnet-4-6", "anthropic/claude-opus-4-1"]);
		// Inherit stays available; the stored mock/alpha model exists elsewhere
		// in the catalog, so it is not treated as a missing pinned value here.
		expect(document.querySelectorAll('[data-bot-picker-kind="inherit"]').length).toBe(1);
		expect(document.querySelector('[data-bot-picker-kind="current"]') === null).toBe(true);
		expect(document.querySelectorAll(".gui-bot-picker-option--selected").length).toBe(0);

		// Search is scoped to the active provider too: "gpt" must not surface
		// OpenAI rows while Anthropic is selected.
		await setSearch("gpt");
		await flush(2);
		expect(optionValues()).toEqual([]);
		expect(document.querySelector(".gui-bot-picker-empty")?.textContent).toContain("No matching models");

		// Search composes with the provider filter.
		await setSearch("4-1");
		await flush(2);
		expect(optionValues()).toEqual(["anthropic/claude-opus-4-1"]);
		expect(document.querySelector<HTMLInputElement>(".gui-bot-picker-input")?.value).toBe("4-1");
		expect(providerChecked("anthropic")).toBe("true");

		// Switching provider keeps the query (composed scope), so a non-match
		// yields the empty state rather than silently dropping the search.
		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-provider="openai"]')?.click();
		});
		await flush(4);
		expect(providerChecked("openai")).toBe("true");
		expect(document.querySelector<HTMLInputElement>(".gui-bot-picker-input")?.value).toBe("4-1");
		expect(optionValues()).toEqual([]);
		expect(document.querySelector(".gui-bot-picker-empty")?.textContent).toContain("No matching models");
		await setSearch("gpt");
		await flush(2);
		expect(optionValues()).toEqual(["openai/gpt-5"]);

		// "All" is one click back to the complete built-in list; the query stays
		// composed until cleared.
		await act(async () => {
			document.querySelector<HTMLElement>(`[data-bot-picker-provider="${ALL_MODEL_PROVIDERS}"]`)?.click();
		});
		await flush(4);
		expect(providerChecked(ALL_MODEL_PROVIDERS)).toBe("true");
		expect(providerChecked("openai")).toBe("false");
		expect(optionValues()).toEqual(["openai/gpt-5"]);
		await setSearch("");
		await flush(2);
		expect(optionValues()).toEqual(builtinOptions.map(option => option.value));

		// Local agent categories never show the provider strip, and returning to
		// the built-in category resets the provider filter to All.
		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-category="local:opencode"]')?.click();
		});
		await flush(4);
		expect(document.querySelector("[data-bot-picker-providers]") === null).toBe(true);
		expect(optionValues()).toEqual(["local:opencode", "local:opencode/big-pickle"]);
		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-category="builtin"]')?.click();
		});
		await flush(4);
		expect(document.querySelector("[data-bot-picker-providers]") !== null).toBe(true);
		expect(providerChecked(ALL_MODEL_PROVIDERS)).toBe("true");
		expect(optionValues()).toEqual(builtinOptions.map(option => option.value));

		// Closing and reopening also starts from All (a leftover provider filter
		// must not silently hide models on the next open).
		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-provider="openai"]')?.click();
		});
		await flush(3);
		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		});
		await settleClose();
		await openPicker(container);
		expect(providerChecked(ALL_MODEL_PROVIDERS)).toBe("true");
		expect(optionValues()).toEqual(builtinOptions.map(option => option.value));
	});

	it("keeps a genuinely removed stored value pinned under any provider filter", async () => {
		const container = await mount(<RailHarness initialValue="mock/removed" />);
		await openPicker(container);
		expect(document.querySelector<HTMLElement>('[data-bot-picker-kind="current"]')?.dataset.botPickerValue).toBe(
			"mock/removed",
		);
		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-provider="openai"]')?.click();
		});
		await flush(4);
		expect(
			[...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].map(
				row => row.dataset.botPickerValue,
			),
		).toEqual(["openai/gpt-5"]);
		const pinned = document.querySelector<HTMLElement>('[data-bot-picker-kind="current"]');
		expect(pinned?.dataset.botPickerValue).toBe("mock/removed");
		expect(pinned?.className).toContain("gui-bot-picker-option--selected");
		expect(document.querySelectorAll('[data-bot-picker-kind="inherit"]').length).toBe(1);
	});

	it("navigates provider chips with arrow/Home/End keys and roving tabindex without touching the rail category", async () => {
		const container = await mount(<RailHarness />);
		await openPicker(container);
		const providerChecked = (id: string): string | null =>
			document.querySelector<HTMLElement>(`[data-bot-picker-provider="${id}"]`)?.getAttribute("aria-checked") ??
			null;
		const focusedProvider = (): string | null =>
			(document.activeElement as HTMLElement | null)?.getAttribute("data-bot-picker-provider") ?? null;
		const all = document.querySelector<HTMLElement>(`[data-bot-picker-provider="${ALL_MODEL_PROVIDERS}"]`)!;
		all.focus();
		await act(async () => key(all, "ArrowRight"));
		await flush(6);
		expect(providerChecked("mock")).toBe("true");
		expect(providerChecked(ALL_MODEL_PROVIDERS)).toBe("false");
		expect(focusedProvider()).toBe("mock");
		expect(document.querySelector<HTMLElement>('[data-bot-picker-provider="mock"]')?.tabIndex).toBe(0);
		expect(document.querySelector<HTMLElement>(`[data-bot-picker-provider="${ALL_MODEL_PROVIDERS}"]`)?.tabIndex).toBe(
			-1,
		);
		expect(headCategory()).toBe("builtin");

		await act(async () => key(document.activeElement as HTMLElement, "ArrowRight"));
		await flush(6);
		expect(providerChecked("anthropic")).toBe("true");
		expect(focusedProvider()).toBe("anthropic");
		await act(async () => key(document.activeElement as HTMLElement, "ArrowLeft"));
		await flush(6);
		expect(providerChecked("mock")).toBe("true");
		expect(focusedProvider()).toBe("mock");
		await act(async () => key(document.activeElement as HTMLElement, "End"));
		await flush(6);
		expect(providerChecked("openai")).toBe("true");
		expect(focusedProvider()).toBe("openai");
		await act(async () => key(document.activeElement as HTMLElement, "Home"));
		await flush(6);
		expect(providerChecked(ALL_MODEL_PROVIDERS)).toBe("true");
		expect(focusedProvider()).toBe(ALL_MODEL_PROVIDERS);
		expect(headCategory()).toBe("builtin");
	});

	it("keeps inherit selectable under a provider filter and hides the provider strip for an empty built-in catalog", async () => {
		const picked: string[] = [];
		const container = await mount(<RailHarness onPick={value => picked.push(value)} />);
		await openPicker(container);
		await act(async () => {
			document.querySelector<HTMLElement>('[data-bot-picker-provider="openai"]')?.click();
		});
		await flush(4);
		const inherit = document.querySelector<HTMLElement>('[data-bot-picker-kind="inherit"]');
		expect(inherit !== null).toBe(true);
		await act(async () => inherit?.click());
		await flush(4);
		expect(picked).toEqual([""]);
		await settleClose();

		for (const root of mounted) await act(async () => root.unmount());
		mounted.clear();
		document.body.innerHTML = "";
		const empty = await mount(<RailHarness builtin={[]} initialValue="" />);
		await openPicker(empty);
		expect(document.querySelector("[data-bot-picker-providers]") === null).toBe(true);
		expect(document.querySelectorAll('[data-bot-picker-kind="inherit"]').length).toBe(1);
		expect(document.querySelectorAll('[data-bot-picker-kind="option"]').length).toBe(0);
		expect(document.querySelector('[data-bot-picker-kind="current"]') === null).toBe(true);
	});
});

describe("BotChoicePicker non-rail fields stay on the flat list", () => {
	it("renders no rail for preset/template/permission pickers and still commits with Enter", async () => {
		const picked: string[] = [];
		const container = await mount(
			<PromptProvider>
				<BotChoicePicker
					field="preset"
					value="work"
					options={[
						{ value: "work", label: "Work" },
						{ value: "play", label: "Play" },
					]}
					onChange={value => picked.push(value)}
					inheritLabel="Follow the default"
					placeholder="Pick a preset"
					searchPlaceholder="Search presets"
					emptyLabel="No presets"
					ariaLabel="Preset"
				/>
			</PromptProvider>,
		);
		const trigger = container.querySelector<HTMLElement>('[data-bot-picker="preset"]')!;
		await act(async () => trigger.click());
		await flush(5);
		expect(document.querySelector(".gui-model-rail") === null).toBe(true);
		expect(document.querySelector(".gui-bot-picker-body--rail") === null).toBe(true);
		expect(document.querySelector(".gui-bot-picker-rail-row") === null).toBe(true);
		expect(document.querySelector("[data-bot-picker-category]") === null).toBe(true);
		const search = document.querySelector<HTMLInputElement>(".gui-bot-picker-input")!;
		search.focus();
		await act(async () => key(search, "ArrowDown"));
		await act(async () => key(search, "ArrowDown"));
		await act(async () => key(search, "Enter"));
		await flush(4);
		expect(picked).toEqual(["play"]);
	});
});
