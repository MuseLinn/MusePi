import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConnectScreen } from "../src/components/shell/ConnectScreen";
import {
	isMobileOnboardingDone,
	MOBILE_LOCAL_WORKBENCH_ROUTE_EVENT,
	MOBILE_ONBOARDING_DONE_KEY,
	MobileOnboarding,
	readMobileWorkMode,
} from "../src/components/shell/MobileOnboarding";
import { MobileSettings } from "../src/components/shell/MobileSettings";
import { getLocaleSnapshot, setLocale } from "../src/i18n/index.js";
import { readMobilePref } from "../src/lib/mobile-prefs";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;
let previousLocale: ReturnType<typeof getLocaleSnapshot>;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("en-US");
	localStorage.clear();
});

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	localStorage.clear();
	document.body.innerHTML = "";
	setLocale(previousLocale);
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
	delete (window as unknown as { Capacitor?: unknown }).Capacitor;
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

async function renderNode(node: ReturnType<typeof createElement>): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoot = root;
	await act(async () => {
		root.render(node);
	});
	return host;
}

describe("MobileOnboarding showcase flow", () => {
	it("walks all 3 slides, updates pager state, and morphs Skip to Maybe later on the final slide", async () => {
		let completed = 0;
		const host = await renderNode(
			createElement(MobileOnboarding, {
				onComplete: () => {
					completed += 1;
				},
			}),
		);

		expect(host.textContent).toContain("Meet your agents");
		expect(host.querySelector(".mobo-skip")?.textContent).toBe("Skip");

		const tabs = (): HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
		expect(tabs().length).toBe(3);
		expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");

		await act(async () => {
			host.querySelector<HTMLButtonElement>(".mobo-next")?.click();
		});
		expect(host.textContent).toContain("Local, remote & paired");
		expect(tabs()[1]?.getAttribute("aria-selected")).toBe("true");
		expect(host.querySelector(".mobo-skip")?.textContent).toBe("Skip");

		await act(async () => {
			host.querySelector<HTMLButtonElement>(".mobo-next")?.click();
		});
		expect(host.textContent).toContain("You stay in charge");
		expect(tabs()[2]?.getAttribute("aria-selected")).toBe("true");
		expect(host.querySelector(".mobo-skip")?.textContent).toBe("Maybe later");
		expect(host.querySelector(".mobo-next")?.textContent).toContain("Turn on notifications");

		// Jumping back via pager dot and keyboard arrows works cleanly.
		await act(async () => {
			tabs()[0]?.click();
		});
		expect(host.textContent).toContain("Meet your agents");

		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
		});
		expect(host.textContent).toContain("Local, remote & paired");
		expect(completed).toBe(0);
	});

	it("persists notification alerts preference and adapts the final CTA label", async () => {
		let completed = 0;
		const host = await renderNode(
			createElement(MobileOnboarding, {
				initialSlide: 2,
				onComplete: () => {
					completed += 1;
				},
			}),
		);

		const toggle = host.querySelector<HTMLButtonElement>('[role="switch"]');
		expect(toggle === null).toBe(false);
		expect(toggle?.getAttribute("aria-checked")).toBe("true");
		expect(host.querySelector(".mobo-next")?.textContent).toContain("Turn on notifications");

		await act(async () => {
			toggle?.click();
		});
		expect(toggle?.getAttribute("aria-checked")).toBe("false");
		expect(readMobilePref("notifyOnFinish", true)).toBe(false);
		expect(readMobilePref("notifyOnAsk", true)).toBe(false);
		expect(host.querySelector(".mobo-next")?.textContent).toContain("Get started");

		await act(async () => {
			host.querySelector<HTMLButtonElement>(".mobo-next")?.click();
		});
		expect(completed).toBe(1);
		expect(localStorage.getItem(MOBILE_ONBOARDING_DONE_KEY)).toBe("1");
		expect(isMobileOnboardingDone()).toBe(true);
	});

	it("renders localized zh-CN copy across slides", async () => {
		setLocale("zh-CN");
		const host = await renderNode(createElement(MobileOnboarding, { onComplete: () => {} }));
		expect(host.textContent).toContain("认识你的智能体");
		expect(host.querySelector(".mobo-skip")?.textContent).toBe("跳过");

		await act(async () => {
			host.querySelector<HTMLButtonElement>(".mobo-next")?.click();
		});
		expect(host.textContent).toContain("本地运行，多端掌控");

		await act(async () => {
			host.querySelector<HTMLButtonElement>(".mobo-next")?.click();
		});
		expect(host.textContent).toContain("一切尽在掌控");
		expect(host.querySelector(".mobo-skip")?.textContent).toBe("稍后再说");
		expect(host.textContent).toContain("审批与完成通知");
		expect(host.textContent).toContain("选择你的工作方式");
		expect(host.textContent).toContain("仅远程连接电脑");
		expect(host.textContent).toContain("同时配置本机离线 Linux 工作台");
		expect(host.querySelector(".mobo-next")?.textContent).toContain("开启通知");
	});

	it("defaults to remote-only mode and routes to Settings workbench when opting into local offline Linux workbench without forcing a download", async () => {
		let completed = 0;
		let workbenchCallback = 0;
		let routeEvents = 0;
		const tabSwitches: string[] = [];
		const onRoute = (): void => {
			routeEvents += 1;
		};
		window.addEventListener(MOBILE_LOCAL_WORKBENCH_ROUTE_EVENT, onRoute);
		(window as unknown as { __musepiTab?: (tab: string) => void }).__musepiTab = (tab: string) => {
			tabSwitches.push(tab);
		};

		try {
			const host = await renderNode(
				createElement(MobileOnboarding, {
					initialSlide: 2,
					onComplete: () => {
						completed += 1;
					},
					onOpenLocalWorkbench: () => {
						workbenchCallback += 1;
					},
				}),
			);

			const remoteBtn = host.querySelector<HTMLButtonElement>('[data-work-mode="remote"]');
			const localBtn = host.querySelector<HTMLButtonElement>('[data-work-mode="local-workbench"]');
			expect(remoteBtn?.getAttribute("aria-checked")).toBe("true");
			expect(localBtn?.getAttribute("aria-checked")).toBe("false");
			expect(readMobileWorkMode()).toBe("remote");

			await act(async () => {
				localBtn?.click();
			});
			expect(localBtn?.getAttribute("aria-checked")).toBe("true");
			expect(readMobileWorkMode()).toBe("local-workbench");
			expect(host.querySelector(".mobo-next")?.textContent).toContain("Continue to Workbench Setup");

			await act(async () => {
				host.querySelector<HTMLButtonElement>(".mobo-next")?.click();
			});

			expect(completed).toBe(1);
			expect(workbenchCallback).toBe(1);
			expect(routeEvents).toBe(1);
			expect(tabSwitches).toEqual(["settings"]);
			expect(localStorage.getItem(MOBILE_ONBOARDING_DONE_KEY)).toBe("1");
		} finally {
			window.removeEventListener(MOBILE_LOCAL_WORKBENCH_ROUTE_EVENT, onRoute);
			delete (window as unknown as { __musepiTab?: unknown }).__musepiTab;
		}
	});

	it("choreographs staggered slide cards and fires semantic haptics on slide switch, mode select, toggle, and finish", async () => {
		const hapticKinds: string[] = [];
		(
			window as unknown as {
				Capacitor?: { Plugins?: { MuseHaptics?: { trigger: (o: { kind: string }) => void } } };
			}
		).Capacitor = {
			Plugins: { MuseHaptics: { trigger: ({ kind }) => hapticKinds.push(kind) } },
		};

		const host = await renderNode(createElement(MobileOnboarding, { onComplete: () => {} }));

		// Slide 0 renders 3 staggered floating mockup cards with explicit indices.
		const indices = (): Array<string | null> =>
			[...host.querySelectorAll(".mobo-card")].map(el => el.getAttribute("data-card-index"));
		expect(indices()).toEqual(["0", "1", "2"]);
		expect(host.querySelector(".mobo-slide-anim")?.getAttribute("data-dir")).toBe("fwd");

		// Slide 0 -> 1 -> 2 fires crisp tick haptics.
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".mobo-next")?.click();
		});
		expect(indices()).toEqual(["0", "1", "2"]);
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".mobo-next")?.click();
		});
		expect(indices()).toEqual(["0", "1", "2"]);

		// Workspace mode card fires select haptic, alerts switch fires toggle, finish fires confirm.
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-work-mode="local-workbench"]')?.click();
		});
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[role="switch"]')?.click();
		});
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".mobo-next")?.click();
		});

		expect(hapticKinds).toEqual(["tick", "tick", "select", "toggle", "confirm"]);
	});
});

describe("ConnectScreen & MobileSettings onboarding wiring", () => {
	it("shows MobileOnboarding on first-run ConnectScreen and reveals pairing immediately after Skip", async () => {
		const host = await renderNode(
			createElement(ConnectScreen, {
				defaultName: "Phone",
				error: null,
				onConnect: () => {},
			}),
		);

		expect(host.querySelector('[role="dialog"]') === null).toBe(false);
		expect(host.textContent).toContain("Meet your agents");

		await act(async () => {
			host.querySelector<HTMLButtonElement>(".mobo-skip")?.click();
		});

		expect(localStorage.getItem(MOBILE_ONBOARDING_DONE_KEY)).toBe("1");
		expect(host.querySelector('[role="dialog"]') === null).toBe(true);
		expect(host.textContent).toContain("Pair code");
	});

	it("never shows onboarding when ConnectScreen renders as a connected tab destination", async () => {
		const host = await renderNode(
			createElement(ConnectScreen, {
				defaultName: "Phone",
				error: null,
				onConnect: () => {},
				destination: true,
			}),
		);

		expect(host.querySelector('[role="dialog"]') === null).toBe(true);
		expect(host.textContent).toContain("Pair code");
	});

	it("replays onboarding from MobileSettings and returns cleanly on dismiss", async () => {
		const host = await renderNode(createElement(MobileSettings, {}));
		const replayBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(btn =>
			btn.textContent?.includes("Replay onboarding"),
		);
		expect(replayBtn === undefined).toBe(false);

		await act(async () => {
			replayBtn?.click();
		});
		expect(host.querySelector('[role="dialog"]') === null).toBe(false);
		expect(host.textContent).toContain("Meet your agents");

		await act(async () => {
			host.querySelector<HTMLButtonElement>(".mobo-skip")?.click();
		});
		expect(host.querySelector('[role="dialog"]') === null).toBe(true);
		expect(host.textContent).toContain("Replay onboarding");
	});
});
