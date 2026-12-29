import { afterAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const { setLocale } = await import("@musepi/client-core");
const { DictationHudView } = await import("@musepi/client-ui-composer/src/composer/dictation-hud");
afterAll(() => void GlobalRegistrator.unregister());

describe("global dictation HUD", () => {
	test("shows one cumulative transcript through recording and transcription", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const transcript = "第一句。第二句正在实时识别，文字应该完整保留而不会在标题里重复。";
		await act(async () =>
			root.render(
				createElement(DictationHudView, { state: { phase: "recording", seconds: 2, partialText: transcript } }),
			),
		);
		const detail = () => host.querySelector(".hud-sub");
		expect(detail()?.textContent).toContain(transcript);
		expect(detail()?.classList.contains("hud-sub--transcript")).toBe(true);
		expect(host.querySelector(".hud-title")?.textContent).not.toContain(transcript);
		expect(host.querySelectorAll("button").length).toBe(1);

		await act(async () =>
			root.render(createElement(DictationHudView, { state: { phase: "transcribing", partialText: transcript } })),
		);
		expect(detail()?.textContent).toContain(transcript);
		expect(host.querySelector(".hud-title")?.textContent).not.toContain(transcript);
		expect(host.querySelector(".hud-spinner") !== null).toBe(true);
		await act(async () => root.unmount());
		host.remove();
	});

	test("renders level meter, model badge, timer, and hold hint matching composer strip", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		setLocale("zh-CN");
		try {
			await act(async () =>
				root.render(
					createElement(DictationHudView, {
						state: { phase: "recording", seconds: 4, level: 0.6, modelKey: "sensevoice", trigger: "hold" },
					}),
				),
			);
			expect(host.querySelector(".gui-dotlevel") !== null).toBe(true);
			expect(host.querySelector(".hud-model")?.textContent).toBe("sensevoice");
			expect(host.querySelector(".hud-time")?.textContent).toBe("4s");
			expect(host.querySelector(".hud-sub")?.textContent?.replace(/\u00a0/g, " ")).toBe("松开快捷键结束，Esc 取消");
		} finally {
			setLocale("en-US");
			await act(async () => root.unmount());
			host.remove();
		}
	});
});
