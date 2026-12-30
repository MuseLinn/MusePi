import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { fetchRepoStars, formatStarCount } from "../src/lib/repo-stars";
import GeneralSettingsPage from "../src/plugins/ui-settings-general/page";

/**
 * 通用 page after the 关于 merge (#W456):
 *  - product banner with shared π mark, MusePi + version, GitHub Star button;
 *    the count only appears when the repo API answers a real integer;
 *  - the 关于 tab's unique rows (release notes, repo, issue report) live here;
 *  - version / update-check rows exist once (no duplicate rows);
 *  - update channel control reads `update.channel`, writes through
 *    `settings.set` and dispatches the settings-changed event the Electron
 *    updater mirror listens to; errors revert the choice.
 */

const mounted = new Set<Root>();
const previousLocale = getLocaleSnapshot();
const realFetch = globalThis.fetch;
setLocale("zh-CN");

beforeEach(() => {
	localStorage.clear();
});

afterAll(() => {
	setLocale(previousLocale);
	globalThis.fetch = realFetch;
});

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	localStorage.clear();
	globalThis.fetch = realFetch;
});

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	await act(async () => {
		for (let i = 0; i < 3; i++) await Bun.sleep(10);
	});
	return container;
}

function rpcStub(options: { channel?: string; failWrite?: boolean } = {}) {
	const calls: Array<{ method: string; params: unknown }> = [];
	let channel = options.channel ?? "stable";
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push({ method, params });
			if (method === "system.meta") {
				return {
					version: "1.2.3",
					musepiVersion: "1.2.3",
					engineVersion: "0.9.0",
					dataRoot: "C:\\data\\musepi",
					configDir: "C:\\cfg\\musepi",
				};
			}
			if (method === "settings.schema") return {};
			if (method === "settings.get") {
				return String(params.keys ?? "").includes("update.channel") ? { "update.channel": channel } : {};
			}
			if (method === "settings.set") {
				if (options.failWrite) throw new Error("disk full");
				if (params.key === "update.channel") channel = String(params.value);
				return { ok: true };
			}
			return null;
		},
		addEventListener: () => () => {},
	};
	return { rpc: rpc as never, calls };
}

function mockStars(count: number | null): { ok: boolean; json(): Promise<unknown> } | Promise<never> {
	if (count === null) return Promise.reject(new Error("offline"));
	return { ok: true, json: async () => ({ stargazers_count: count }) };
}

describe("repo stars helper", () => {
	it("returns a real integer, caches it, and never invents a value on failure", async () => {
		const memory = new Map<string, string>();
		const store = {
			getItem: (key: string) => memory.get(key) ?? null,
			setItem: (key: string, value: string) => void memory.set(key, value),
			removeItem: (key: string) => void memory.delete(key),
		};
		let calls = 0;
		const okFetch = async () => {
			calls += 1;
			return { ok: true, json: async () => ({ stargazers_count: 12345 }) };
		};
		expect(await fetchRepoStars({ fetchImpl: okFetch, store, now: 1_000 })).toBe(12345);
		expect(calls).toBe(1);
		// Fresh cache answers without another network call.
		expect(await fetchRepoStars({ fetchImpl: okFetch, store, now: 2_000 })).toBe(12345);
		expect(calls).toBe(1);
		// Malformed payload / failure on an empty store → null, no fake number.
		expect(
			await fetchRepoStars({
				fetchImpl: async () => ({ ok: true, json: async () => ({ stargazers_count: "many" }) }),
				store: null,
			}),
		).toBeNull();
		expect(
			await fetchRepoStars({
				fetchImpl: async () => {
					throw new Error("offline");
				},
				store: null,
			}),
		).toBeNull();
		expect(
			await fetchRepoStars({ fetchImpl: async () => ({ ok: false, json: async () => ({}) }), store: null }),
		).toBeNull();
	});

	it("formats counts compactly in the current locale", () => {
		expect(formatStarCount(987, "en-US")).toBe("987");
		expect(formatStarCount(1234, "en-US")).toMatch(/^1\.2K$/i);
	});
});

describe("GeneralSettingsPage after merging About (#W456)", () => {
	it("shows the product banner, real star count and ask line", async () => {
		globalThis.fetch = (async () => mockStars(12345)) as never;
		const { rpc } = rpcStub();
		const container = await mount(<GeneralSettingsPage rpc={rpc} />);
		const banner = container.querySelector<HTMLElement>("[data-settings-banner]")!;
		expect(banner !== null).toBe(true);
		expect(banner.textContent).toContain("MusePi");
		expect(banner.textContent).toContain("1.2.3");
		// #W457: the shared headphone-orb brand art (BrandMark), not the π
		// placeholder glyph.
		const mark = banner.querySelector<HTMLElement>("[data-settings-banner-mark]");
		expect(mark !== null).toBe(true);
		expect(mark?.querySelector(".gui-brand-mark-svg") !== null).toBe(true);
		expect(mark?.textContent?.trim()).toBe("");
		expect(banner.querySelector(".gui-brand-mark") === null).toBe(true);
		const star = banner.querySelector<HTMLButtonElement>("[data-settings-repo-star]")!;
		expect(star !== null).toBe(true);
		expect(star.title).toBe(t("settings.aboutStar"));
		expect(star.getAttribute("aria-label")).toContain("12345");
		expect(star.querySelector("[data-repo-star-count]")?.textContent).toBe(formatStarCount(12345, "zh-CN"));
		expect(container.querySelector(".gui-settings-banner-ask")?.textContent).toBe(t("settings.aboutStarAsk"));
	});

	it("hides the star count instead of showing a placeholder when the repo API fails", async () => {
		globalThis.fetch = (async () => mockStars(null)) as never;
		const { rpc } = rpcStub();
		const container = await mount(<GeneralSettingsPage rpc={rpc} />);
		const star = container.querySelector<HTMLButtonElement>("[data-settings-repo-star]")!;
		expect(star.getAttribute("aria-label")).toBe(t("settings.aboutStar"));
		expect(star.querySelector("[data-repo-star-count]") === null).toBe(true);
		expect(star.textContent).not.toMatch(/\d/);
	});

	it("moves About's unique rows into General without duplicating update/version rows", async () => {
		globalThis.fetch = (async () => mockStars(42)) as never;
		const { rpc } = rpcStub();
		const container = await mount(<GeneralSettingsPage rpc={rpc} />);
		const text = container.textContent ?? "";
		expect(text).toContain(t("settings.aboutReleaseNotes"));
		expect(text).toContain(t("settings.aboutRepo"));
		expect(text).toContain(t("settings.aboutReportIssue"));
		expect(text).toContain("https://github.com/MuseLinn/MusePi");
		// One update-check label row and one MusePi version line after dedupe.
		const labels = [...container.querySelectorAll<HTMLElement>(".gui-settings-row-label")].map(
			node => node.textContent?.trim() ?? "",
		);
		expect(labels.filter(label => label === t("settings.checkUpdates"))).toHaveLength(1);
		expect(text.split("MusePi 1.2.3").length - 1).toBe(1);
		expect(container.querySelector("[data-settings-about-group]") !== null).toBe(true);
		// Opening the config folder is available beside the storage path; no
		// second config-directory row repeats the path.
		const openFolder = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
			button => button.textContent?.trim() === t("settings.aboutOpenFolder"),
		);
		expect(openFolder !== undefined).toBe(true);
	});

	it("offers update channel stable/beta, reflects the stored value and writes update.channel", async () => {
		globalThis.fetch = (async () => mockStars(7)) as never;
		const { rpc, calls } = rpcStub({ channel: "beta" });
		const container = await mount(<GeneralSettingsPage rpc={rpc} />);
		const row = container.querySelector<HTMLElement>("[data-setting-row='update.channel']")!;
		expect(row !== null).toBe(true);
		expect(row.textContent).toContain(t("settings.updateChannel"));
		const buttons = [...row.querySelectorAll<HTMLButtonElement>("button")];
		const labels = buttons.map(button => button.textContent?.trim());
		expect(labels).toContain(t("settings.updateChannelStable"));
		expect(labels).toContain(t("settings.updateChannelBeta"));
		// Stored beta is the selected option (shared Segmented radio).
		const beta = buttons.find(button => button.textContent?.trim() === t("settings.updateChannelBeta"))!;
		expect(beta.getAttribute("role")).toBe("radio");
		expect(beta.getAttribute("aria-checked")).toBe("true");
		const stable = buttons.find(button => button.textContent?.trim() === t("settings.updateChannelStable"))!;
		const changed: string[] = [];
		const onChange = (event: Event): void => {
			changed.push((event as CustomEvent<{ key?: string }>).detail?.key ?? "");
		};
		window.addEventListener("musepi-settings-changed", onChange);
		try {
			await act(async () => stable.click());
			await act(async () => {
				await Bun.sleep(20);
			});
		} finally {
			window.removeEventListener("musepi-settings-changed", onChange);
		}
		expect(calls.some(call => call.method === "settings.set" && call.params.key === "update.channel")).toBe(true);
		const write = calls.find(call => call.method === "settings.set")!;
		expect(write.params).toEqual({ key: "update.channel", value: "stable" });
		expect(changed).toContain("update.channel");
		expect(stable.getAttribute("aria-checked")).toBe("true");
		expect(beta.getAttribute("aria-checked")).toBe("false");
	});

	it("reverts the channel choice when the write fails", async () => {
		globalThis.fetch = (async () => mockStars(7)) as never;
		const { rpc } = rpcStub({ channel: "stable", failWrite: true });
		const container = await mount(<GeneralSettingsPage rpc={rpc} />);
		const row = container.querySelector<HTMLElement>("[data-setting-row='update.channel']")!;
		const buttons = [...row.querySelectorAll<HTMLButtonElement>("button")];
		const stable = buttons.find(button => button.textContent?.trim() === t("settings.updateChannelStable"))!;
		const beta = buttons.find(button => button.textContent?.trim() === t("settings.updateChannelBeta"))!;
		expect(stable.getAttribute("aria-checked")).toBe("true");
		await act(async () => beta.click());
		await act(async () => {
			await Bun.sleep(30);
		});
		expect(stable.getAttribute("aria-checked")).toBe("true");
		expect(beta.getAttribute("aria-checked")).toBe("false");
	});

	it("persists the composer Markdown toggle and defaults it on", async () => {
		globalThis.fetch = (async () => mockStars(7)) as never;
		const { rpc } = rpcStub();
		const container = await mount(<GeneralSettingsPage rpc={rpc} />);
		expect(container.textContent).toContain(t("settings.generalGroupInput"));
		expect(container.textContent).toContain(t("settings.renderMarkdownInComposer"));
		expect(container.textContent).toContain(t("settings.renderMarkdownInComposerDescription"));
		const row = container.querySelector<HTMLElement>("[data-setting-row='composer.markdown']")!;
		const toggle = row.querySelector<HTMLButtonElement>("button[role='switch']")!;
		expect(toggle.getAttribute("aria-checked")).toBe("true");
		await act(async () => toggle.click());
		expect(localStorage.getItem("musepi-gui-composer-markdown")).toBe("0");
		expect(toggle.getAttribute("aria-checked")).toBe("false");
	});

	it("switches splash mascot mode, persists localStorage, and reveals custom picker", async () => {
		globalThis.fetch = (async () => mockStars(7)) as never;
		const { rpc } = rpcStub();
		const container = await mount(<GeneralSettingsPage rpc={rpc} />);
		const row = container.querySelector<HTMLElement>("[data-setting-row='splash.mascot']")!;
		expect(row !== null).toBe(true);
		const radios = [...row.querySelectorAll<HTMLButtonElement>("button[role='radio']")];
		const followBtn = radios.find(btn => btn.textContent?.trim() === t("settings.splashMascotCompanion"))!;
		const customBtn = radios.find(btn => btn.textContent?.trim() === t("settings.splashMascotCustom"))!;
		await act(async () => followBtn.click());
		expect(localStorage.getItem("musepi-gui-splash-mascot")).toBe("companion");
		await act(async () => customBtn.click());
		const stored = localStorage.getItem("musepi-gui-splash-mascot");
		expect(stored && stored !== "brand" && stored !== "companion").toBe(true);
		expect(row.querySelector(`[aria-label='${t("settings.splashMascotSelect")}']`) !== null).toBe(true);
	});
});
