import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { t } from "@musepi/client-core";
import { BOT_TINTS } from "@musepi/client-core/src/lib/bot-tints";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import { localEngineOptions } from "@musepi/client-ui-agents/src/client/model-picker";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

/** Wait until `probe` returns truthy, polling across act() ticks.
 *  One-shot flushes (60ms) passed on an idle machine but flaked under
 *  load: three worktrees running this file concurrently starved the
 *  module-graph import and first renders past the flush window, so
 *  mounted faces never appeared (the 2-pass/13-fail cascade). Polling
 *  waits for the DOM fact itself instead of a wall-clock guess; the
 *  deadline still fails loudly when the fact never lands. */
async function until(probe: () => boolean, label: string, ticks = 120): Promise<void> {
	for (let index = 0; index < ticks; index++) {
		if (probe()) return;
		await act(async () => {
			await Bun.sleep(10);
		});
	}
	throw new Error(`until(${label}): condition never became true`);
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
	// The hero face renders synchronously, but its inputs mount behind the
	// pane's first effect frame: a fixed flush raced that frame under load
	// (see {@link until}) and later cases queried a half-mounted tree.
	await until(() => container.querySelector(".gui-agent-info-head > .gui-agent-avatar") !== null, "hero avatar");
	return container;
}

const bot = {
	id: "hagen",
	name: "Hagen",
	avatar: "punk:notes",
	color: "#4f7cff",
	model: "mock/alpha",
	preset: "helpful",
	workspace: "/tmp/hagen",
	main: true,
};

describe("localEngineOptions route isolation (modelsFor caliber)", () => {
	it("children stay prefixed by their own engine route only", () => {
		const labels = {
			notDetected: "ND",
			signedIn: "IN",
			signInNeeded: "OUT",
			loginUnknown: "UNK",
			noDriver: "NoDriver",
			defaultSource: "fallback",
		};
		const options = localEngineOptions(
			[
				{ id: "codex", name: "Codex", kind: "codex", detected: true, loginState: true, models: ["gpt-5-codex"] },
				{ id: "opencode", name: "OpenCode", kind: "acp", detected: true, loginState: true, models: ["glm-5"] },
				{ id: "kimi", name: "Kimi", kind: "acp", detected: true, loginState: true, drivable: false },
			],
			labels,
		);
		const byId = new Map(options.map(option => [option.value, option]));
		expect(byId.get("codex")?.children?.map(c => c.value)).toEqual(["local:codex", "local:codex/gpt-5-codex"]);
		expect(byId.get("opencode")?.children?.map(c => c.value)).toEqual(["local:opencode", "local:opencode/glm-5"]);
		// Daemon-computed drivable=false greys the row even for a drivable kind.
		expect(byId.get("kimi")?.disabled).toBe(true);
		expect(byId.get("kimi")?.description).toContain("NoDriver");
	});
});

describe("BotManagePane local engine presentation", () => {
	it("resolves the CLI-default route to the engine label without adding an engine badge to the hero", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "localAgents.list")
					return [
						{
							id: "opencode",
							name: "OpenCode",
							kind: "acp",
							command: "/usr/bin/opencode",
							detected: true,
							loginState: true,
							drivable: true,
							models: ["m-1"],
						},
					];
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				if (method === "bot.get") return { ...bot, engine: "local:opencode", model: undefined };
				return {};
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={rpc as never} bot={{ ...bot, engine: "local:opencode", model: undefined }} />
			</PromptProvider>,
		);
		expect(container.querySelector(".gui-agent-info-head [data-bot-engine-badge]") === null).toBe(true);
		const trigger = container.querySelector<HTMLElement>('[data-bot-picker="model"]')!;
		// Bound to the CLI-default route (`local:opencode`): the trigger must
		// name the engine, never fall back to the raw route string.
		await until(() => trigger.textContent?.includes("OpenCode") === true, "local engine label");
		expect(trigger.textContent).not.toContain("local:opencode");
		await act(async () => trigger.click());
		await until(
			() => document.querySelector('[data-bot-picker-category="local:opencode"]') !== null,
			"local engine category",
		);
		// Opens on the bound engine's rail category with its CLI-default row
		// directly in the right list (no expandable base-engine group).
		const category = document.querySelector<HTMLElement>('[data-bot-picker-category="local:opencode"]')!;
		expect(category.getAttribute("aria-selected")).toBe("true");
		expect(
			document.querySelector<HTMLElement>("[data-bot-picker-category-head]")?.dataset.botPickerCategoryHead,
		).toBe("local:opencode");
		expect(document.querySelector('[data-bot-picker-kind="current"]') === null).toBe(true);
		const cliDefault = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].find(
			row => row.dataset.botPickerValue === "local:opencode",
		);
		expect(cliDefault?.className).toContain("gui-bot-picker-option--selected");
		expect(cliDefault?.textContent).toContain(t("agents.botEngineCliDefault"));
	});
});

describe("BotManagePane", () => {
	it("shows the bot's face, name and identity facts", async () => {
		const container = await mount(<BotManagePane rpc={{ request: async () => ({}) } as never} bot={bot} />);
		const root = container.querySelector("[data-bot-manage]");
		expect(root?.getAttribute("data-bot-manage")).toBe("hagen");
		expect(container.querySelector(".gui-agent-info-head > .gui-agent-avatar") === null).toBe(false);
		expect(container.querySelector("[data-bot-face]")?.getAttribute("data-bot-face")).toBe("punk");
		expect(container.textContent).toContain("Hagen");
		expect(container.textContent).toContain("mock/alpha");
		expect(container.textContent).toContain("helpful");
		expect(container.textContent).toContain("/tmp/hagen");
		expect(container.querySelector(".gui-agent-info-head")?.getAttribute("style") ?? "").toContain("#4f7cff");
		expect(container.querySelector("[data-bot-look]") === null).toBe(true);
	});

	it("keeps crown and model marks off the hero and the settings identity", async () => {
		// The main bot with a branded provider is the loudest case: before W478
		// the right pane hung a crown on both identity faces (and a model disc
		// where the provider resolved). Placement marks belong to tiles and list
		// rows, which is where a person picks a bot.
		const marked = { ...bot, model: "openai/gpt-5" };
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.get") return { ...marked };
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				if (method === "bot.persona") return { identity: "", soul: "", user: "" };
				if (method === "cron.list") return { tasks: [], runs: [] };
				if (method === "memory.workspace") return { supported: false };
				if (method === "notes.list") return { notes: [] };
				return { ok: true };
			},
		};
		const container = await mount(<BotManagePane rpc={rpc as never} bot={marked} />);
		const hero = container.querySelector(".gui-agent-info-head")!;
		expect(hero.querySelector(".gui-agent-avatar") !== null).toBe(true);
		expect(hero.querySelectorAll(".gui-agent-avatar-badge").length).toBe(0);

		await act(async () => container.querySelector<HTMLElement>("[data-bot-manage-settings-open]")?.click());
		await until(() => container.querySelector('[data-bot-manage-page="settings"]') !== null, "settings page");
		// Settings subpage drops the duplicated identity card, name/title inputs, and 12-color swatches.
		expect(container.querySelector(".bm-settings-id") === null).toBe(true);
		expect(container.querySelector("[data-bot-manage-look]") === null).toBe(true);
		expect(container.querySelectorAll(".gui-agent-avatar-badge").length).toBe(0);
	});

	it("opens the appearance editor popover only from the edit button, not by clicking the avatar", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.get") return { ...bot };
				return { ...bot, ...(params as object) };
			},
		};
		const container = await mount(<BotManagePane rpc={rpc as never} bot={bot} />);
		// Clicking the avatar itself only plays its interactive poke animation.
		const avatar = container.querySelector<HTMLElement>(".gui-agent-info-head > .gui-agent-avatar");
		expect(avatar === null).toBe(false);
		await act(async () => avatar?.click());
		await flush(4);
		expect(document.querySelector("[data-bot-look]") === null).toBe(true);
		// The dedicated edit pencil button opens the appearance popover.
		const editBtn = container.querySelector<HTMLButtonElement>("[data-bot-look-edit]");
		expect(editBtn === null).toBe(false);
		await act(async () => editBtn?.click());
		await until(() => document.querySelector("[data-bot-look]") !== null, "look popover");
		// The editor is a popover portal (not an inline block): its surface
		// mounts on document.body, so queries run against the document.
		expect(document.querySelector("[data-bot-look]") === null).toBe(false);
		expect(document.querySelector("input[type='color']") === null).toBe(true);
		expect(document.querySelectorAll("[data-bot-tint]")).toHaveLength(12);
		const next = document.querySelector<HTMLButtonElement>(`[data-bot-tint='${BOT_TINTS[0]}']`);
		await act(async () => next?.click());
		await flush(8);
		const upsert = calls.find(call => call.method === "bot.upsert");
		expect(upsert?.params).toMatchObject({ id: "hagen", name: "Hagen", color: BOT_TINTS[0] });
	});

	it("exposes thinking ladder for the default model and persists effort on the bot", async () => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const rpc = {
			request: async (method: string, params: Record<string, unknown> = {}) => {
				calls.push({ method, params });
				if (method === "bot.get") return { ...bot, model: undefined };
				if (method === "models.listAvailable") {
					return [{ id: "muse-ember-1.1", provider: "opencode-go", name: "Muse Ember 1.1" }];
				}
				if (method === "settings.get") {
					return { modelRoles: { default: "opencode-go/muse-ember-1.1" } };
				}
				if (method === "models.detail") {
					return { efforts: ["low", "medium", "high"] };
				}
				return { ...bot, model: undefined, ...params };
			},
		};
		const container = await mount(<BotManagePane rpc={rpc as never} bot={{ ...bot, model: undefined }} />);
		await until(() => container.querySelector("[data-bot-thinking]") !== null, "default model thinking row");
		expect(
			calls.some(call => call.method === "models.detail" && call.params.id === "opencode-go/muse-ember-1.1"),
		).toBe(true);
		const highStop = container.querySelector<HTMLButtonElement>("[data-bot-thinking] [data-thinking-stop='high']");
		if (highStop) {
			await act(async () => highStop.click());
			await flush(8);
			const upsert = calls.find(call => call.method === "bot.upsert");
			expect(upsert?.params).toMatchObject({ id: "hagen", effort: "high" });
		}
	});

	it("avatar library tab applies a saved face and saves a generated candidate", async () => {
		const png = `data:image/png;base64,${Buffer.from("libpng").toString("base64")}`;
		const entry = { name: "photo-abc12345-deadbeef.png", mime: "image/png", bytes: 6, modifiedAt: 1 };
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const rpc = {
			request: async (method: string, params: Record<string, unknown> = {}) => {
				calls.push({ method, params });
				if (method === "bot.get") return { ...bot };
				if (method === "bot.avatarLibraryList") return { entries: [entry], total: 1 };
				if (method === "bot.avatarLibraryRead") return { dataUrl: png };
				if (method === "bot.avatarLibrarySetCurrent") return { token: "photo", dataUrl: png };
				if (method === "bot.avatarGenerate") return { candidates: [png], failures: [] };
				if (method === "bot.avatarLibraryAdd") {
					return { entries: [{ ...entry, name: "photo-xyz98765-01234567.png" }], errors: [] };
				}
				return { ...bot, ...params };
			},
		};
		const container = await mount(<BotManagePane rpc={rpc as never} bot={bot} />);
		const editBtn = container.querySelector<HTMLButtonElement>("[data-bot-look-edit]");
		await act(async () => editBtn?.click());
		await flush();
		const tabBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
			button => button.textContent === t("agents.botsAvatarLibraryTab"),
		);
		expect(tabBtn !== undefined).toBe(true);
		await act(async () => tabBtn?.click());
		await flush(8);
		const tile = document.querySelector<HTMLButtonElement>("[data-bot-avatar-library-entry]");
		expect(tile !== null).toBe(true);
		await act(async () => tile?.click());
		await flush(8);
		expect(calls.some(call => call.method === "bot.avatarLibrarySetCurrent" && call.params.name === entry.name)).toBe(
			true,
		);
		expect(calls.some(call => call.method === "bot.upsert" && call.params.avatar === "photo")).toBe(true);

		// Generate a candidate, then save it into the library.
		const prompt = document.querySelector<HTMLInputElement>("[data-bot-avatar-generate-prompt]")!;
		expect(prompt === null).toBe(false);
		Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(prompt, "a fox");
		prompt.focus();
		for (const type of ["keydown", "keypress", "input", "keyup"] as const) {
			prompt.dispatchEvent(new window.KeyboardEvent(type, { bubbles: true, key: "x" }));
		}
		await flush();
		const generateBtn = document.querySelector<HTMLButtonElement>("[data-bot-avatar-generate]");
		await act(async () => generateBtn?.click());
		await flush(8);
		expect(calls.some(call => call.method === "bot.avatarGenerate" && call.params.prompt === "a fox")).toBe(true);
		const saveBtn = document.querySelector<HTMLButtonElement>("[data-bot-avatar-candidate-save='0']");
		expect(saveBtn !== null).toBe(true);
		await act(async () => saveBtn?.click());
		await flush(8);
		expect(calls.some(call => call.method === "bot.avatarLibraryAdd")).toBe(true);
	});

	it("lists memory and knowledge in the pane and can open the knowledge library", async () => {
		const calls: string[] = [];
		let opened = false;
		const rpc = {
			request: async (method: string) => {
				calls.push(method);
				if (method === "memory.workspace") {
					return { supported: true, files: [{ name: "MEMORY.md", size: 120 }] };
				}
				if (method === "notes.list") {
					return { notes: [{ id: "note-1", body: "# Brief\nKeep the plan short." }] };
				}
				return {};
			},
		};
		const container = await mount(
			<BotManagePane
				rpc={rpc as never}
				bot={bot}
				onOpenKnowledge={() => {
					opened = true;
				}}
			/>,
		);
		await flush(8);
		expect(calls).toContain("memory.workspace");
		expect(calls).toContain("notes.list");
		expect(container.querySelector("[data-bot-manage-content]") === null).toBe(false);
		// The home is a details list: files live on the Memory and Knowledge pages.
		expect(container.textContent).not.toContain("MEMORY.md");
		expect(container.querySelector("[data-bot-manage-about]") === null).toBe(false);
		// The memory row opens the summary dialog (DS parity), not a page.
		const memory = container.querySelector<HTMLButtonElement>("[data-bot-manage-memory]");
		await act(async () => memory?.click());
		await until(() => document.querySelector(".gui-mem") !== null, "memory dialog");
		// MemoryDialog renders through DialogFrame's portal on document.body.
		expect(document.querySelector(".gui-mem") === null).toBe(false);
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		// DialogFrame plays a 180ms exit before unmounting.
		await flush(30);
		expect(document.querySelector(".gui-mem") === null).toBe(true);
		const knowledge = container.querySelector<HTMLButtonElement>("[data-bot-manage-knowledge]");
		await act(async () => knowledge?.click());
		await flush();
		expect(container.textContent).toContain("Brief");
		const open = container.querySelector<HTMLButtonElement>("[data-bot-manage-knowledge-open]");
		expect(open === null).toBe(false);
		await act(async () => open?.click());
		expect(opened).toBe(true);
	});

	it("edits model and preset in the pane instead of opening a settings dialog", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params?: unknown) => {
				calls.push({ method, params });
				if (method === "models.listAvailable") {
					return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" }];
				}
				if (method === "presets.list") return { modes: [{ id: "helpful", label: "Helpful" }] };
				if (method === "settings.get") return { modelRoles: { default: "mock/alpha" } };
				if (method === "bot.get") return { ...bot };
				if (method === "bot.upsert") return { ...bot, ...(params as object) };
				return {};
			},
		};
		const container = await mount(<BotManagePane rpc={rpc as never} bot={{ ...bot, model: undefined }} />);
		await until(() => container.querySelector("[data-bot-manage-model]") !== null, "model field");
		expect(container.querySelector("[data-bot-manage-model]") === null).toBe(false);
		expect(container.querySelector("[data-bot-picker='model']") === null).toBe(false);
		expect(container.querySelector("[data-bot-picker-value='']") === null).toBe(false);
		expect(document.querySelector(".gui-dialog--bot-settings") === null).toBe(true);
		const edit = container.querySelector<HTMLButtonElement>("[data-bot-manage-settings-open]");
		expect(edit === null).toBe(false);
		await act(async () => edit?.click());
		await flush();
		// The pane pushes its own settings page; it does not open the centered dialog.
		expect(document.querySelector(".gui-dialog--bot-settings") === null).toBe(true);
		expect(container.querySelector('[data-bot-manage-page="settings"]') === null).toBe(false);
	});

	it("shows the thinking slider inline under the model picker and writes the :level suffix back", async () => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const rpc = {
			request: async (method: string, params: Record<string, unknown> = {}) => {
				calls.push({ method, params });
				if (method === "models.listAvailable") {
					return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" }];
				}
				if (method === "models.detail") return { efforts: ["off", "low", "high", "max"] };
				if (method === "settings.get") return { modelRoles: { default: "mock/alpha" } };
				if (method === "bot.get") return { ...bot, model: "mock/alpha:high" };
				if (method === "bot.upsert") return { ...bot, ...params };
				return {};
			},
		};
		const container = await mount(<BotManagePane rpc={rpc as never} bot={{ ...bot, model: "mock/alpha:high" }} />);
		await until(() => container.querySelector("[data-bot-thinking]") !== null, "thinking slider");
		const row = container.querySelector("[data-bot-thinking]");
		expect(row === null).toBe(false);
		expect(row?.querySelector(".gui-slider") === null).toBe(false);
		// The ladder's own head is hidden in this pane: the outer row is the
		// single label+value line, the slider below carries no second head.
		expect(row?.querySelector(".gui-slider-head") === null).toBe(true);
		// Current rung reads back as the stored suffix.
		expect(row?.querySelector("[data-bot-thinking-value]")?.textContent).toContain("High");
		// W435: the list only picks the model — its popup carries no ladder;
		// the one slider is the panel row below the field.
		await act(async () => container.querySelector<HTMLElement>('[data-bot-picker="model"]')?.click());
		await flush(6);
		const pickerPanel = document.querySelector<HTMLElement>(".gui-bot-picker-panel");
		expect(pickerPanel).toBeTruthy();
		expect(pickerPanel?.querySelector(".gui-model-think") === null).toBe(true);
		expect(document.querySelectorAll("[data-bot-thinking]").length).toBe(1);
		const thumb = row?.querySelector<HTMLElement>('[role="slider"]');
		expect(thumb === null || thumb === undefined).toBe(false);
		await act(async () => {
			thumb?.focus();
			thumb?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
		});
		await flush(10);
		const upsert = calls.find(call => call.method === "bot.upsert");
		expect(upsert?.params).toMatchObject({ id: "hagen", model: "mock/alpha:max" });
	});

	it("hides the thinking row when the model has no ladder", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "models.listAvailable") {
					return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" }];
				}
				if (method === "models.detail") return { efforts: [] };
				if (method === "settings.get") return { modelRoles: {} };
				if (method === "bot.get") return { ...bot };
				return {};
			},
		};
		const container = await mount(<BotManagePane rpc={rpc as never} bot={{ ...bot, model: "mock/alpha" }} />);
		await flush(10);
		expect(container.querySelector("[data-bot-thinking]") === null).toBe(true);
	});

	it("opens the workspace editor as a pane page from the home row", async () => {
		const container = await mount(<BotManagePane rpc={{ request: async () => ({}) } as never} bot={bot} />);
		const workspace = container.querySelector<HTMLButtonElement>("[data-bot-manage-workspace]");
		expect(workspace === null).toBe(false);
		await act(async () => workspace?.click());
		await flush();
		expect(container.querySelector('[data-bot-manage-page="settings"]') === null).toBe(false);
		expect(document.querySelector(".gui-dialog--bot-settings") === null).toBe(true);
	});

	describe("inline identity editing", () => {
		function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
			// Native-setter + a bare `input` dispatch no longer reaches React's
			// onChange under happy-dom 20.14/React 19 (the value tracker never
			// sees a change — verified by probe: state stays put, DOM value is
			// left dangling). A real key sequence (keydown→keypress→input→
			// keyup) after the native set drives onChange again, the same way
			// a person's typing does.
			const proto =
				el instanceof HTMLTextAreaElement
					? window.HTMLTextAreaElement.prototype
					: window.HTMLInputElement.prototype;
			Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
			el.focus();
			for (const type of ["keydown", "keypress", "input", "keyup"] as const) {
				el.dispatchEvent(new window.KeyboardEvent(type, { bubbles: true, key: value.slice(-1) }));
			}
		}

		function inlineRpc(failUpsert = false) {
			const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
			// Fresh record differs from the prop: the model changed elsewhere.
			const fresh = { ...bot, model: "mock/fresh" };
			const rpc = {
				request: async (method: string, params: Record<string, unknown> = {}) => {
					calls.push({ method, params });
					if (method === "bot.get") return { ...fresh };
					if (method === "bot.list") return [{ ...fresh }];
					if (method === "bot.upsert") {
						if (failUpsert) throw new Error("daemon refused");
						return params;
					}
					if (method === "memory.workspace") return { supported: true, files: [] };
					return {};
				},
			};
			return { rpc: rpc as never, calls };
		}

		it("edits the name inline and preserves fields changed elsewhere (fresh merge)", async () => {
			const { rpc, calls } = inlineRpc();
			const container = await mount(<BotManagePane rpc={rpc} bot={bot} />);
			await act(async () => container.querySelector<HTMLElement>("[data-bot-manage-name]")?.click());
			await until(() => container.querySelector("[data-bot-manage-name-input]") !== null, "name input");
			const input = container.querySelector<HTMLInputElement>("[data-bot-manage-name-input]")!;
			expect(input).toBeTruthy();
			await act(async () => setFieldValue(input, "Hagen II"));
			await act(async () => {
				input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
			});
			await flush(10);
			const upsert = calls.find(call => call.method === "bot.upsert");
			expect(upsert?.params).toMatchObject({ id: "hagen", name: "Hagen II", model: "mock/fresh" });
			expect(container.querySelector("[data-bot-manage-name-input]") === null).toBe(true);
		});

		it("cancels the name edit with Escape and writes nothing", async () => {
			const { rpc, calls } = inlineRpc();
			const container = await mount(<BotManagePane rpc={rpc} bot={bot} />);
			await act(async () => container.querySelector<HTMLElement>("[data-bot-manage-name]")?.click());
			await until(() => container.querySelector("[data-bot-manage-name-input]") !== null, "name input");
			const input = container.querySelector<HTMLInputElement>("[data-bot-manage-name-input]")!;
			await act(async () => setFieldValue(input, "Discarded"));
			await act(async () => {
				input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
			});
			await flush(6);
			expect(calls.some(call => call.method === "bot.upsert")).toBe(false);
			expect(container.querySelector("[data-bot-manage-name-input]") === null).toBe(true);
			expect(container.textContent).toContain("Hagen");
		});

		it("commits the name on blur (click-the-text form has no buttons)", async () => {
			const { rpc, calls } = inlineRpc();
			const container = await mount(<BotManagePane rpc={rpc} bot={bot} />);
			await act(async () => container.querySelector<HTMLElement>("[data-bot-manage-name]")?.click());
			await until(() => container.querySelector("[data-bot-manage-name-input]") !== null, "name input");
			const input = container.querySelector<HTMLInputElement>("[data-bot-manage-name-input]")!;
			await act(async () => setFieldValue(input, "Blurred Name"));
			await act(async () => {
				input.dispatchEvent(new Event("focusout", { bubbles: true }));
			});
			await flush(10);
			const upsert = calls.find(call => call.method === "bot.upsert");
			expect(upsert?.params).toMatchObject({ id: "hagen", name: "Blurred Name" });
			expect(container.querySelector("[data-bot-manage-name-input]") === null).toBe(true);
		});

		it("keeps the draft and shows an inline error when the name is emptied", async () => {
			const { rpc, calls } = inlineRpc();
			const container = await mount(<BotManagePane rpc={rpc} bot={bot} />);
			await act(async () => container.querySelector<HTMLElement>("[data-bot-manage-name]")?.click());
			await until(() => container.querySelector("[data-bot-manage-name-input]") !== null, "name input");
			const input = container.querySelector<HTMLInputElement>("[data-bot-manage-name-input]")!;
			await act(async () => setFieldValue(input, "   "));
			await act(async () => {
				input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
			});
			await flush(6);
			expect(calls.some(call => call.method === "bot.upsert")).toBe(false);
			expect(container.querySelector("[data-bot-manage-name-input]")).toBeTruthy();
			expect(container.textContent).toContain(t("agents.botsNameRequired"));
		});

		it("keeps the draft inline when the save is refused", async () => {
			const { rpc } = inlineRpc(true);
			const container = await mount(<BotManagePane rpc={rpc} bot={bot} />);
			await act(async () => container.querySelector<HTMLElement>("[data-bot-manage-name]")?.click());
			await until(() => container.querySelector("[data-bot-manage-name-input]") !== null, "name input");
			const input = container.querySelector<HTMLInputElement>("[data-bot-manage-name-input]")!;
			await act(async () => setFieldValue(input, "Hagen II"));
			await act(async () => {
				input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
			});
			await flush(10);
			const again = container.querySelector<HTMLInputElement>("[data-bot-manage-name-input]")!;
			expect(again).toBeTruthy();
			expect(again.value).toBe("Hagen II");
			expect(container.textContent).toContain("daemon refused");
		});

		it("edits the short role label inline", async () => {
			const { rpc, calls } = inlineRpc();
			const container = await mount(<BotManagePane rpc={rpc} bot={bot} />);
			await act(async () => container.querySelector<HTMLElement>("[data-bot-manage-title]")?.click());
			await until(() => container.querySelector("[data-bot-manage-title-input]") !== null, "title input");
			const input = container.querySelector<HTMLInputElement>("[data-bot-manage-title-input]")!;
			expect(input).toBeTruthy();
			await act(async () => setFieldValue(input, "Lead"));
			await act(async () => {
				input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
			});
			await flush(10);
			const upsert = calls.find(call => call.method === "bot.upsert");
			expect(upsert?.params).toMatchObject({ id: "hagen", title: "Lead", model: "mock/fresh" });
		});

		it("commits the resident description textarea on blur, preserving fresh fields", async () => {
			const { rpc, calls } = inlineRpc();
			const container = await mount(<BotManagePane rpc={rpc} bot={{ ...bot, description: "Old brief" }} />);
			await until(() => container.querySelector("textarea[data-bot-manage-about]") !== null, "about textarea");
			const area = container.querySelector<HTMLTextAreaElement>("textarea[data-bot-manage-about]")!;
			expect(area).toBeTruthy();
			await act(async () => setFieldValue(area, "New brief\nsecond line"));
			await act(async () => {
				area.dispatchEvent(new Event("focusout", { bubbles: true }));
			});
			await flush(12);
			const upsert = calls.find(call => call.method === "bot.upsert");
			expect(upsert?.params).toMatchObject({
				id: "hagen",
				description: "New brief\nsecond line",
				model: "mock/fresh",
			});
			expect(container.querySelector("textarea[data-bot-manage-about]")).toBeTruthy();
		});

		it("cancels the description edit with Escape and writes nothing", async () => {
			const { rpc, calls } = inlineRpc();
			const container = await mount(<BotManagePane rpc={rpc} bot={{ ...bot, description: "Old brief" }} />);
			await until(() => container.querySelector("textarea[data-bot-manage-about]") !== null, "about textarea");
			const area = container.querySelector<HTMLTextAreaElement>("textarea[data-bot-manage-about]")!;
			await act(async () => setFieldValue(area, "Discarded"));
			await act(async () => {
				area.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
			});
			await flush(6);
			expect(calls.some(call => call.method === "bot.upsert")).toBe(false);
			expect(container.querySelector<HTMLTextAreaElement>("textarea[data-bot-manage-about]")?.value).toBe(
				"Old brief",
			);
		});
	});

	it("model row is the dual-tab picker: local tab opens for a bound bot and switching asks + rolls a part", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const opened: string[] = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.get") return { ...bot, model: "mock/alpha:high", engine: "local:opencode" };
				if (method === "models.listAvailable")
					return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock", isDefault: true }];
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list") return [];
				if (method === "bot.newPart") return { ok: true, sessionId: "s2", archivedSessionId: "s1" };
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotManagePane
					rpc={rpc as never}
					bot={{ ...bot, model: "mock/alpha:high", engine: "local:opencode" }}
					onOpenSession={sessionId => opened.push(sessionId)}
				/>
			</PromptProvider>,
		);
		const trigger = container.querySelector<HTMLElement>('[data-bot-picker="model"]')!;
		expect(trigger).toBeTruthy();
		await act(async () => trigger.click());
		await until(
			() => document.querySelector('[data-bot-picker-category="local:__empty__"]') !== null,
			"local engine category",
		);
		// Bound bot opens on the local rail side; with no detected engines the
		// placeholder local category is active (same state as the old local tab).
		expect(
			document
				.querySelector<HTMLElement>('[data-bot-picker-category="local:__empty__"]')
				?.getAttribute("aria-selected"),
		).toBe("true");
		// Switch back to builtin via the rail, then pick the inherit row →
		// confirmation card → save + roll.
		const builtinCategory = document.querySelector<HTMLElement>('[data-bot-picker-category="builtin"]')!;
		expect(builtinCategory).toBeTruthy();
		await act(async () => builtinCategory.click());
		await flush(4);
		expect(
			document.querySelector<HTMLElement>("[data-bot-picker-category-head]")?.dataset.botPickerCategoryHead,
		).toBe("builtin");
		const inherit = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="inherit"]')][0];
		expect(inherit).toBeTruthy();
		await act(async () => inherit?.click());
		await flush(6);
		const confirmBtn = [...document.querySelectorAll<HTMLElement>("button")].find(
			button => button.textContent?.trim() === t("agents.botEngineConfirmOk"),
		);
		expect(confirmBtn).toBeTruthy();
		await act(async () => confirmBtn!.click());
		await Bun.sleep(400);
		await flush(10);
		const upsert = calls.find(call => call.method === "bot.upsert");
		expect(upsert).toBeTruthy();
		expect((upsert!.params as Record<string, unknown>).engine).toBeUndefined();
		expect(calls.map(c => c.method)).toContain("bot.newPart");
		// The new part must be opened: leaving the chat on the archived session
		// lets the next message run on the previous engine.
		expect(opened).toEqual(["s2"]);
	});

	it("an unset model spells the resolved default (provider/model) in the trigger", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.get") return { ...bot, model: undefined };
				if (method === "models.listAvailable")
					return [
						{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" },
						{ id: "beta", name: "Beta", provider: "mock", providerLabel: "Mock", isDefault: true },
					];
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list") return [];
				if (method === "settings.get") return { modelRoles: {} };
				return { ok: true };
			},
		};
		const container = await mount(<BotManagePane rpc={rpc as never} bot={{ ...bot, model: undefined }} />);
		await until(
			() =>
				container.querySelector<HTMLElement>('[data-bot-picker="model"]')?.textContent?.includes("mock/beta") ===
				true,
			"resolved default in trigger",
		);
		const trigger = container.querySelector<HTMLElement>('[data-bot-picker="model"]')!;
		expect(trigger.textContent).toContain(t("agents.botsModelPlaceholder"));
		expect(trigger.textContent).toContain("mock/beta");
	});

	it("an empty catalog spells no available model instead of a blank field", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.get") return { ...bot, model: undefined };
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list") return [];
				if (method === "settings.get") return { modelRoles: {} };
				return { ok: true };
			},
		};
		const container = await mount(<BotManagePane rpc={rpc as never} bot={{ ...bot, model: undefined }} />);
		await until(
			() =>
				container
					.querySelector<HTMLElement>('[data-bot-picker="model"]')
					?.textContent?.includes("No available model") === true ||
				container.querySelector<HTMLElement>('[data-bot-picker="model"]')?.textContent?.includes("无可用模型") ===
					true,
			"no available model spelled",
		);
	});
});

describe("W522 local engine model/effort confirmation and ladder", () => {
	const opencodeRow = {
		id: "opencode",
		name: "OpenCode",
		kind: "acp",
		command: "/usr/bin/opencode",
		detected: true,
		loginState: true,
		drivable: true,
		modelsCapable: true,
		models: [{ id: "magpie/group/deepseek-v4.1-flash-1214", label: "magpie / DeepSeek V4.1 Flash" }],
	};

	it("shows the target local engine + model (not the old built-in model) and local warnings in the confirm", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const builtinModel = "magpie/group/deepseek-v4.1-flash-1214";
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.get") return { ...bot, model: builtinModel, engine: undefined };
				if (method === "models.listAvailable")
					return [{ id: "magpie/group/deepseek-v4.1-flash-1214", provider: "magpie", isDefault: true }];
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list" || method === "localAgents.refresh") return [opencodeRow];
				if (method === "models.detail") return { efforts: ["low", "high", "max"] };
				if (method === "bot.upsert") return { ok: true };
				if (method === "bot.newPart") return { ok: true };
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={rpc as never} bot={{ ...bot, model: builtinModel, engine: undefined }} />
			</PromptProvider>,
		);
		await until(
			() =>
				container.querySelector<HTMLElement>('[data-bot-picker="model"]')?.textContent?.includes("Magpie") ===
					true ||
				container
					.querySelector<HTMLElement>('[data-bot-picker="model"]')
					?.textContent?.includes("deepseek-v4.1-flash-1214") === true,
			"built-in model trigger",
		);
		await act(async () => container.querySelector<HTMLElement>('[data-bot-picker="model"]')?.click());
		await until(
			() => document.querySelector('[data-bot-picker-category="local:opencode"]') !== null,
			"agent categories",
		);
		const localCategory = document.querySelector<HTMLElement>('[data-bot-picker-category="local:opencode"]');
		expect(localCategory).toBeTruthy();
		await act(async () => localCategory!.click());
		await flush(4);
		const target = `local:opencode/${builtinModel}`;
		const option = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].find(
			node => node.dataset.botPickerValue === target,
		);
		expect(option).toBeTruthy();
		await act(async () => option!.click());
		await flush(6);
		const body = document.body.textContent ?? "";
		const dialog = document.querySelector<HTMLElement>("[data-engine-switch]");
		expect(dialog !== null).toBe(true);
		expect(dialog?.querySelector("[data-engine-switch-engine]")?.textContent).toBe("OpenCode");
		expect(dialog?.querySelector("[data-engine-switch-model]")?.textContent).toBe(builtinModel);
		expect(dialog?.querySelector("[data-engine-switch-model]")?.getAttribute("data-default") === null).toBe(true);
		expect(dialog?.querySelector("[data-engine-switch-target]")?.textContent).toContain(
			t("agents.botEngineConfirmTarget"),
		);
		expect(dialog?.querySelector("[data-engine-switch-kept]")?.textContent).toContain(
			t("agents.botEngineConfirmHistory"),
		);
		expect(dialog?.querySelector("[data-engine-switch-kept]")?.textContent).toContain(
			t("agents.botEngineConfirmMemory"),
		);
		expect(dialog?.querySelector("[data-engine-switch-changes]")?.textContent).toContain(
			t("agents.botEngineConfirmRooms"),
		);
		expect(dialog?.querySelector("[data-engine-switch-warnings]")?.textContent).toContain(
			t("agents.botEngineConfirmLocalMcp"),
		);
		expect(dialog?.querySelector("[data-engine-switch-warnings]")?.textContent).toContain(
			t("agents.botEngineConfirmPrivate"),
		);
		expect(dialog?.querySelector("[data-engine-switch-warning='signIn']") === null).toBe(true);
		expect(body).not.toContain(t("agents.botEngineConfirmModel").replace("{model}", "unused"));
		const confirmBtn = [...document.querySelectorAll<HTMLElement>("button")].find(
			button => button.textContent?.trim() === t("agents.botEngineConfirmOk"),
		);
		expect(confirmBtn).toBeTruthy();
		await act(async () => confirmBtn!.click());
		await Bun.sleep(400);
		await flush(8);
		const upsert = calls.find(call => call.method === "bot.upsert");
		expect(upsert?.params).toMatchObject({ engine: target, model: undefined });
	});

	it("renders the local effort ladder from models.detail and saves the chosen effort", async () => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const route = "local:opencode/magpie/group/deepseek-v4.1-flash-1214";
		const rpc = {
			request: async (method: string, params: Record<string, unknown> = {}) => {
				calls.push({ method, params });
				if (method === "bot.get") return { ...bot, model: undefined, engine: route, effort: "high" };
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list") return [opencodeRow];
				if (method === "models.detail") return { efforts: ["low", "medium", "high", "max"] };
				if (method === "bot.upsert") return { ...bot, ...params };
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={rpc as never} bot={{ ...bot, model: undefined, engine: route, effort: "high" }} />
			</PromptProvider>,
		);
		await until(() => container.querySelector("[data-bot-thinking]") !== null, "local effort row");
		const detail = calls.find(call => call.method === "models.detail");
		expect(detail?.params).toEqual({ id: route });
		const row = container.querySelector<HTMLElement>("[data-bot-thinking]")!;
		expect(row.querySelector("[data-bot-thinking-value]")?.textContent).toContain("High");
		// Rungs: the engine default (null) + low/medium/high/max; no synthetic auto.
		expect(row.querySelectorAll(".gui-slider-dot").length).toBe(5);
		const thumb = row.querySelector<HTMLElement>('[role="slider"]');
		expect(thumb).toBeTruthy();
		await act(async () => {
			thumb!.focus();
			thumb!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
		});
		await flush(8);
		const upsert = calls.find(call => call.method === "bot.upsert");
		expect(upsert?.params).toMatchObject({ id: "hagen", effort: "medium" });
	});

	it("hides the local effort row when models.detail reports no efforts", async () => {
		const route = "local:opencode/magpie/group/deepseek-v4.1-flash-1214";
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.get") return { ...bot, model: undefined, engine: route };
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list") return [opencodeRow];
				if (method === "models.detail") return { efforts: [] };
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={rpc as never} bot={{ ...bot, model: undefined, engine: route }} />
			</PromptProvider>,
		);
		await flush(12);
		expect(container.querySelector("[data-bot-thinking]") === null).toBe(true);
	});

	it("switching back to built-in shows the chosen built-in model and omits local warnings", async () => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const route = "local:opencode/magpie/group/deepseek-v4.1-flash-1214";
		const rpc = {
			request: async (method: string, params: Record<string, unknown> = {}) => {
				calls.push({ method, params });
				if (method === "bot.get") return { ...bot, model: undefined, engine: route };
				if (method === "models.listAvailable")
					return [
						{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" },
						{ id: "beta", name: "Beta", provider: "mock", providerLabel: "Mock", isDefault: true },
					];
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list") return [opencodeRow];
				if (method === "models.detail") return { efforts: [] };
				if (method === "bot.upsert") return { ...bot, ...params };
				if (method === "bot.newPart") return { ok: true };
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={rpc as never} bot={{ ...bot, model: undefined, engine: route }} />
			</PromptProvider>,
		);
		await flush(8);
		await act(async () => container.querySelector<HTMLElement>('[data-bot-picker="model"]')?.click());
		await until(() => document.querySelector('[data-bot-picker-category="builtin"]') !== null, "agent categories");
		const modelTab = document.querySelector<HTMLElement>('[data-bot-picker-category="builtin"]');
		expect(modelTab).toBeTruthy();
		await act(async () => modelTab!.click());
		await flush(4);
		const option = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].find(
			node => node.dataset.botPickerValue === "mock/alpha",
		);
		expect(option).toBeTruthy();
		await act(async () => option!.click());
		await flush(6);
		const dialog = document.querySelector<HTMLElement>("[data-engine-switch]");
		expect(dialog !== null).toBe(true);
		expect(dialog?.querySelector("[data-engine-switch-engine]")?.textContent).toBe(
			t("agents.botEngineConfirmBuiltin"),
		);
		expect(dialog?.querySelector("[data-engine-switch-model]")?.textContent).toBe("mock/alpha");
		expect(dialog?.querySelector("[data-engine-switch-warnings]") === null).toBe(true);
		expect(document.body.textContent).not.toContain(t("agents.botEngineConfirmLocalMcp"));
		expect(document.body.textContent).not.toContain(t("agents.botEngineConfirmPrivate"));
		// Old blob-template line is gone: the target is structured instead.
		expect(document.body.textContent).not.toContain(
			`${t("agents.botEngineConfirmModel").split("{model}")[0]}mock/alpha`,
		);
	});

	it("cancelling the engine switch dialog writes nothing and closes without an upsert or part roll", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const builtinModel = "magpie/group/deepseek-v4.1-flash-1214";
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.get") return { ...bot, model: builtinModel, engine: undefined };
				if (method === "models.listAvailable")
					return [{ id: "magpie/group/deepseek-v4.1-flash-1214", provider: "magpie", isDefault: true }];
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list" || method === "localAgents.refresh") return [opencodeRow];
				if (method === "models.detail") return { efforts: ["low", "high", "max"] };
				if (method === "bot.upsert") return { ok: true };
				if (method === "bot.newPart") return { ok: true };
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={rpc as never} bot={{ ...bot, model: builtinModel, engine: undefined }} />
			</PromptProvider>,
		);
		await until(
			() =>
				container.querySelector<HTMLElement>('[data-bot-picker="model"]')?.textContent?.includes("Magpie") ===
					true ||
				container
					.querySelector<HTMLElement>('[data-bot-picker="model"]')
					?.textContent?.includes("deepseek-v4.1-flash-1214") === true,
			"built-in model trigger",
		);
		await act(async () => container.querySelector<HTMLElement>('[data-bot-picker="model"]')?.click());
		await until(
			() => document.querySelector('[data-bot-picker-category="local:opencode"]') !== null,
			"agent categories",
		);
		const localTab = document.querySelector<HTMLElement>('[data-bot-picker-category="local:opencode"]');
		expect(localTab).toBeTruthy();
		await act(async () => localTab!.click());
		await flush(4);
		const option = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].find(
			node => node.dataset.botPickerValue === `local:opencode/${builtinModel}`,
		);
		expect(option).toBeTruthy();
		await act(async () => option!.click());
		await flush(6);
		const dialog = document.querySelector<HTMLElement>("[data-engine-switch]");
		expect(dialog !== null).toBe(true);
		const cancel = [...(dialog?.querySelectorAll<HTMLElement>("button") ?? [])].find(
			button => button.textContent?.trim() === t("settings.cancel"),
		);
		expect(cancel).toBeTruthy();
		await act(async () => cancel!.click());
		await act(async () => {
			await Bun.sleep(260);
		});
		await flush(6);
		expect(document.querySelector("[data-engine-switch]") === null).toBe(true);
		expect(calls.some(call => call.method === "bot.upsert")).toBe(false);
		expect(calls.some(call => call.method === "bot.newPart")).toBe(false);
	});
});

describe("BotManagePane integrations disclosure and RoutineList", () => {
	it("folds Connectors, MCP (masked by default), and Webhook inside a single Disclosure", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		let servers = [
			{ name: "connector:github", status: "connected", connectorId: "conn-gh", offForBots: [] as string[] },
			{
				name: "connector:notion",
				status: "disconnected",
				connectorId: "conn-nt",
				offForBots: [bot.id],
				authRequired: true,
			},
		];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.get") return { ...bot };
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list") return [];
				if (method === "connectors.list") return { servers };
				if (method === "connectors.setBotOff") {
					const { id, botId, off } = params as { id: string; botId: string; off: boolean };
					servers = servers.map(s =>
						s.connectorId !== id
							? s
							: {
									...s,
									offForBots: off
										? Array.from(new Set([...s.offForBots, botId]))
										: s.offForBots.filter(b => b !== botId),
								},
					);
					return { ok: true };
				}
				if (method === "bot.mcpToken") return { token: "mcp-secret-token-xyz" };
				if (method === "bot.mcpEndpoint") return { url: null };
				if (method === "bot.webhookSecret") return { secret: "wh-secret-token-abc" };
				if (method === "bot.webhookEndpoint") return { url: null };
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={rpc as never} bot={bot} sessionId="sess-1" />
			</PromptProvider>,
		);
		await until(
			() => container.querySelector("[data-bot-integrations-meta]")?.textContent === "1/2 · MCP · Webhook",
			"integrations summary meta",
		);
		const summary = container.querySelector<HTMLButtonElement>("[data-bot-integrations] .bm-disclosure-summary")!;
		expect(summary.getAttribute("aria-expanded")).toBe("false");

		await act(async () => summary.click());
		await flush(4);
		expect(summary.getAttribute("aria-expanded")).toBe("true");
		expect(container.querySelector("[data-bot-mcp-open-global]") !== null).toBe(true);
		expect(container.querySelector("[data-bot-mcp-token]")?.textContent).toBe("••••••••••••");

		await act(async () => container.querySelector<HTMLButtonElement>("[data-bot-mcp-reveal]")?.click());
		await flush(2);
		expect(container.querySelector("[data-bot-mcp-token]")?.textContent).toBe("mcp-secret-token-xyz");

		const notionToggle = container.querySelector<HTMLButtonElement>('[data-bot-connector-toggle="conn-nt"]')!;
		const authBadge = container.querySelector('[data-bot-connector="conn-nt"] [data-bot-connector-auth]');
		expect(authBadge !== null).toBe(true);
		expect(authBadge?.textContent).toBe(t("marketplace.pluginAuthUnauthenticated"));
		expect(notionToggle.getAttribute("role")).toBe("switch");
		expect(notionToggle.getAttribute("aria-checked")).toBe("false");
		await act(async () => notionToggle.click());
		await until(
			() => container.querySelector("[data-bot-integrations-meta]")?.textContent === "2/2 · MCP · Webhook",
			"updated connector count",
		);
		expect(calls.find(c => c.method === "connectors.setBotOff")?.params).toEqual({
			id: "conn-nt",
			botId: bot.id,
			off: false,
		});
	});

	it("links to global External API settings, gates legacy token revoke behind confirm, and clears token on bot switch", async () => {
		let revokeCalls = 0;
		let resolveBot2Token: ((value: { token: string | null }) => void) | undefined;
		const rpc = {
			request: async (method: string, params: unknown) => {
				if (method === "bot.get")
					return { ...((params as { id: string }).id === bot.id ? bot : { ...bot, id: "bot-2", name: "Bot 2" }) };
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list") return [];
				if (method === "connectors.list") return { servers: [] };
				if (method === "bot.mcpToken") {
					if ((params as { id: string }).id === bot.id) return { token: "mp_bot1_legacy" };
					return new Promise<{ token: string | null }>(resolve => {
						resolveBot2Token = resolve;
					});
				}
				if (method === "bot.mcpTokenRevoke") {
					revokeCalls += 1;
					return { ok: true };
				}
				if (method === "bot.webhookSecret") return { secret: null };
				if (method === "bot.webhookEndpoint") return { url: null };
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={rpc as never} bot={bot} sessionId="sess-1" />
			</PromptProvider>,
		);
		await until(() => container.querySelector("[data-bot-integrations-meta]")?.textContent === "MCP", "mcp loaded");
		await act(async () =>
			container.querySelector<HTMLButtonElement>("[data-bot-integrations] .bm-disclosure-summary")?.click(),
		);
		await flush(4);
		expect(container.querySelector("[data-bot-mcp-open-global]") !== null).toBe(true);
		expect(container.querySelector("[data-bot-mcp-issue]") === null).toBe(true);

		await act(async () => container.querySelector<HTMLButtonElement>("[data-bot-mcp-revoke]")?.click());
		await flush(2);
		expect(revokeCalls).toBe(0);
		const confirmBtn = Array.from(document.body.querySelectorAll("button")).find(
			b => b.textContent?.trim() === t("agents.botMcpRevoke") && !b.hasAttribute("data-bot-mcp-revoke"),
		);
		expect(confirmBtn !== undefined).toBe(true);
		await act(async () => confirmBtn!.click());
		await until(() => revokeCalls === 1, "revoke after confirm");
		await until(() => container.querySelector("[data-bot-mcp-token]") === null, "token cleared after revoke");

		const rerenderRoot = Array.from(mounted).at(-1);
		await act(async () =>
			rerenderRoot?.render(
				<PromptProvider>
					<BotManagePane rpc={rpc as never} bot={{ ...bot, id: "bot-2", name: "Bot 2" }} sessionId="sess-2" />
				</PromptProvider>,
			),
		);
		await flush(2);
		expect(container.querySelector("[data-bot-mcp-token]") === null).toBe(true);
		resolveBot2Token?.({ token: null });
		await flush(2);
	});

	it("renders full RoutineList on the routines subpage with runNow, switch toggle, and live refresh", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const listeners = new Set<(event: { kind: string; payload?: unknown }) => void>();
		let tasks = [
			{
				id: "routine-1",
				name: "Daily Standup",
				enabled: true,
				state: { nextRunAt: Date.now() + 3_600_000 },
				create: { botId: bot.id },
			},
		];
		const rpc = {
			addEventListener: (fn: (event: { kind: string; payload?: unknown }) => void) => {
				listeners.add(fn);
				return () => listeners.delete(fn);
			},
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.get") return { ...bot };
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list") return [];
				if (method === "connectors.list") return { servers: [] };
				if (method === "cron.list") return { tasks };
				if (method === "cron.runNow") return { ok: true };
				if (method === "cron.toggle") {
					const { id, enabled } = params as { id: string; enabled: boolean };
					tasks = tasks.map(item => (item.id === id ? { ...item, enabled } : item));
					return { tasks };
				}
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={rpc as never} bot={bot} />
			</PromptProvider>,
		);
		await until(() => container.querySelector("[data-bot-manage-routines]") !== null, "routines entry");
		await act(async () => container.querySelector<HTMLElement>("[data-bot-manage-routines]")?.click());
		await until(() => container.querySelector('[data-routine-id="routine-1"]') !== null, "routine row");

		expect(container.querySelector("[data-routine-new]") !== null).toBe(true);
		await act(async () => container.querySelector<HTMLButtonElement>('[data-routine-action="run"]')?.click());
		await flush(4);
		expect(calls.find(c => c.method === "cron.runNow")?.params).toEqual({ id: "routine-1" });

		const toggle = container.querySelector<HTMLButtonElement>('[data-routine-action="toggle"]')!;
		expect(toggle.getAttribute("role")).toBe("switch");
		expect(toggle.getAttribute("aria-checked")).toBe("true");
		await act(async () => toggle.click());
		await until(
			() => container.querySelector('[data-routine-action="toggle"]')?.getAttribute("aria-checked") === "false",
			"routine paused",
		);
		expect(calls.find(c => c.method === "cron.toggle")?.params).toEqual({ id: "routine-1", enabled: false });

		const listCallsBefore = calls.filter(c => c.method === "cron.list").length;
		await act(async () => {
			for (const fn of listeners) fn({ kind: "global-event", payload: { type: "crons.changed" } });
		});
		await until(() => calls.filter(c => c.method === "cron.list").length > listCallsBefore, "crons.changed reload");
	});
});
