import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IrcCard } from "../src/components/transcript/irc-message";
import { t } from "../src/i18n/index.js";
import { dismissActionToastSource, getToasts } from "../src/lib/action-toast";
import type { IrcPresentation } from "../src/lib/irc";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	dismissActionToastSource("irc-copy-failed");
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
	document.body.innerHTML = "";
});

afterAll(() => {
	void GlobalRegistrator.unregister();
});
const BODY = "Forwarded host traffic: ship the artifact.";

function presentation(overrides: Partial<IrcPresentation> = {}): IrcPresentation {
	return { kind: "relay", from: "alpha", to: "beta", body: BODY, ...overrides };
}

async function mountCard(cardPresentation: IrcPresentation, continued = false): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	const element: ReactNode = (
		<IrcCard presentation={cardPresentation} continued={continued}>
			{cardPresentation.body}
		</IrcCard>
	);
	await act(async () => root.render(element));
	return host;
}

function stubClipboard(writeText: (text: string) => Promise<void>): void {
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: { writeText },
	});
}

describe("IRC card copy action", () => {
	it("copies the presented body and confirms with the copied label", async () => {
		const copied: string[] = [];
		stubClipboard(async text => {
			copied.push(text);
		});
		const host = await mountCard(presentation());
		const button = host.querySelector<HTMLButtonElement>(".tr-irc-copy");
		expect(button).not.toBeNull();
		expect(button?.getAttribute("aria-label")).toBe(t("settings.copyMessage"));

		await act(async () => button?.click());

		expect(copied).toEqual([BODY]);
		expect(button?.getAttribute("aria-label")).toBe(t("settings.copied"));
		expect(getToasts()).toEqual([]);
	});

	it("surfaces a clipboard failure through the shared toast surface", async () => {
		stubClipboard(async () => {
			throw new Error("denied");
		});
		const host = await mountCard(presentation());
		const button = host.querySelector<HTMLButtonElement>(".tr-irc-copy");

		await act(async () => button?.click());

		expect(button?.getAttribute("aria-label")).toBe(t("settings.copyMessage"));
		expect(getToasts()).toEqual([
			expect.objectContaining({
				kind: "error",
				message: t("settings.copyFailed"),
				dedupeKey: "irc-copy-failed",
			}),
		]);
	});

	it("keeps the copy action available on a continued row without a header", async () => {
		const host = await mountCard(presentation(), true);

		expect(host.querySelector(".tr-irc-head")).toBeNull();
		expect(host.querySelector(".tr-irc-foot .tr-irc-copy")).not.toBeNull();
	});
});
