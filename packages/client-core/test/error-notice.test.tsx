import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { formatTurnErrorDetails, TurnErrorBody, turnErrorCode } from "../src/components/transcript/error-notice";
import { getLocaleSnapshot, setLocale, t } from "../src/i18n/index.js";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const INITIAL_LOCALE = getLocaleSnapshot();
const roots = new Set<Root>();

afterEach(() => {
	for (const root of roots) act(() => root.unmount());
	roots.clear();
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
	document.body.innerHTML = "";
	setLocale(INITIAL_LOCALE);
});

afterAll(() => {
	setLocale(INITIAL_LOCALE);
	void GlobalRegistrator.unregister();
});

beforeEach(() => {
	setLocale("zh-CN");
});

async function mount(node: ReactNode): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => root.render(node));
	return host;
}

function stubClipboard(writeText: (text: string) => Promise<void>): string[] {
	const writes: string[] = [];
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: async (text: string) => {
				writes.push(text);
				return writeText(text);
			},
		},
	});
	return writes;
}

function assertNoNestedButtons(scope: HTMLElement): void {
	expect(scope.querySelectorAll("button button").length).toBe(0);
	for (const button of scope.querySelectorAll<HTMLButtonElement>("button")) {
		expect(button.parentElement?.closest("button")).toBeNull();
	}
}

describe("TurnErrorBody humanized copy + technical details (W483)", () => {
	it("shows the aborted message, stable code, original and attempt without nested buttons", async () => {
		const host = await mount(<TurnErrorBody kind="aborted" raw="aborted by user" attempt={2} />);
		expect(host.textContent).toContain(t("general.turnInterruptedMessage"));
		expect(host.textContent).not.toContain(t("general.turnFailedMessage"));
		expect(host.textContent).not.toMatch(/DSH|DeepSeek Harness/);
		expect(host.querySelector(".tr-error-body-meta")?.textContent).toBe(
			t("general.retryAttemptWithCount", { count: "2" }),
		);

		const summary = host.querySelector<HTMLButtonElement>(".tr-error-details-summary");
		expect(summary?.textContent).toBe(t("settings.technicalDetails"));
		expect(summary?.getAttribute("aria-expanded")).toBe("false");
		expect(host.querySelector(".tr-error-details-code")?.textContent).toBe("INTERRUPTED");
		expect(host.querySelector(".tr-error-details-original")?.textContent).toBe("aborted by user");
		expect(host.querySelector(".tr-error-details-original")?.getAttribute("tabindex")).toBe("0");
		assertNoNestedButtons(host);
	});

	it("renders the humanized interrupted body even when the raw error is empty", async () => {
		const host = await mount(<TurnErrorBody kind="aborted" raw="   " />);
		expect(host.textContent).toContain(t("general.turnInterruptedMessage"));
		expect(host.querySelector(".tr-error-details-code")?.textContent).toBe("INTERRUPTED");
		expect(host.querySelector(".tr-error-details-original")).toBeNull();
		expect(host.querySelector(".tr-error-details-empty")?.textContent).toBe(t("general.errorNoTechnicalInfo"));
		expect(host.querySelector(".tr-error-details-summary")).not.toBeNull();
		expect(host.querySelector(".tr-error-details-copy")).not.toBeNull();
		expect(formatTurnErrorDetails("aborted")).toContain("INTERRUPTED");
		expect(formatTurnErrorDetails("aborted")).toContain(t("general.errorNoTechnicalInfo"));
	});

	it("maps a failed turn to ERROR and keeps the provider's original text and attempt", async () => {
		const host = await mount(<TurnErrorBody kind="error" raw="429 rate limited" attempt={3} />);
		expect(host.textContent).toContain(t("general.turnFailedMessage"));
		expect(host.textContent).not.toContain(t("general.turnInterruptedMessage"));
		expect(host.querySelector(".tr-error-details-code")?.textContent).toBe("ERROR");
		expect(host.querySelector(".tr-error-details-original")?.textContent).toBe("429 rate limited");
		expect(host.querySelector(".tr-error-body-meta")?.textContent).toBe(
			t("general.retryAttemptWithCount", { count: "3" }),
		);
		expect(turnErrorCode("aborted")).toBe("INTERRUPTED");
		expect(turnErrorCode("error")).toBe("ERROR");
	});

	it("keeps a long original inside the bounded scrollable details box, complete", async () => {
		const raw = `${"provider failure detail. ".repeat(300)}ENDTAIL`;
		const host = await mount(<TurnErrorBody kind="error" raw={raw} />);
		const original = host.querySelector<HTMLElement>(".tr-error-details-original");
		expect(original?.textContent).toBe(raw);
		expect(original?.textContent).toContain("ENDTAIL");
		expect(original?.classList.contains("tr-error-details-original")).toBe(true);
		expect(host.querySelector(".tr-error-details-summary")?.getAttribute("aria-expanded")).toBe("false");
	});

	it("opens and closes the technical details from the shared Disclosure button", async () => {
		const host = await mount(<TurnErrorBody kind="error" raw="socket closed" />);
		const summary = host.querySelector<HTMLButtonElement>(".tr-error-details-summary")!;
		const details = host.querySelector<HTMLElement>(".tr-error-details")!;
		expect(summary.getAttribute("aria-expanded")).toBe("false");
		await act(async () => summary.click());
		expect(summary.getAttribute("aria-expanded")).toBe("true");
		expect(details.getAttribute("data-open")).toBe("true");
		await act(async () => summary.click());
		expect(summary.getAttribute("aria-expanded")).toBe("false");
		expect(details.getAttribute("data-open")).toBeNull();
	});

	it("copies code + original with the shared clipboard bridge and confirms briefly", async () => {
		const writes = stubClipboard(async () => {});
		const raw = "429 rate limited";
		const host = await mount(<TurnErrorBody kind="error" raw={raw} />);
		const summary = host.querySelector<HTMLButtonElement>(".tr-error-details-summary")!;
		await act(async () => summary.click());
		const copy = host.querySelector<HTMLButtonElement>(".tr-error-details-copy")!;
		expect(copy.getAttribute("aria-label")).toBe(t("general.copyTechnicalDetails"));
		expect(copy.textContent).toBe(t("settings.copy"));

		await act(async () => {
			copy.click();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(writes).toHaveLength(1);
		expect(writes[0]).toContain("ERROR");
		expect(writes[0]).toContain(raw);
		expect(writes[0]).toBe(formatTurnErrorDetails("error", raw));
		const status = host.querySelector<HTMLElement>(".tr-error-details-status")!;
		expect(status.textContent).toBe(t("settings.copied"));
		expect(status.getAttribute("role")).toBe("status");
		expect(status.getAttribute("aria-live")).toBe("polite");
	});

	it("announces a clipboard failure accessibly", async () => {
		stubClipboard(async () => {
			throw new Error("denied");
		});
		const originalExecCommand = document.execCommand;
		Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
		try {
			const host = await mount(<TurnErrorBody kind="aborted" raw="aborted" />);
			await act(async () => host.querySelector<HTMLButtonElement>(".tr-error-details-summary")!.click());
			const copy = host.querySelector<HTMLButtonElement>(".tr-error-details-copy")!;
			await act(async () => {
				copy.click();
				await Promise.resolve();
				await Promise.resolve();
			});
			const status = host.querySelector<HTMLElement>(".tr-error-details-status")!;
			expect(status.textContent).toBe(t("settings.copyFailed"));
			expect(status.getAttribute("data-state")).toBe("failed");
			expect(status.getAttribute("aria-live")).toBe("polite");
		} finally {
			if (originalExecCommand === undefined) {
				delete (document as unknown as { execCommand?: unknown }).execCommand;
			} else {
				Object.defineProperty(document, "execCommand", { configurable: true, value: originalExecCommand });
			}
		}
	});

	it("keeps the same shape in English", async () => {
		setLocale("en-US");
		const host = await mount(<TurnErrorBody kind="aborted" raw="process exited" attempt={1} />);
		expect(host.textContent).toContain("This turn didn’t finish — the run was interrupted.");
		expect(host.querySelector(".tr-error-details-summary")?.textContent).toBe("Technical details");
		expect(host.querySelector(".tr-error-details-label")?.textContent).toBe("Code");
		expect(host.querySelector(".tr-error-details-copy")?.textContent).toBe("Copy");
		expect(host.querySelector(".tr-error-details-code")?.textContent).toBe("INTERRUPTED");
		expect(host.querySelector(".tr-error-details-original")?.textContent).toBe("process exited");
	});
});
