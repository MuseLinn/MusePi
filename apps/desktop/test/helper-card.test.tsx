import "./happy-dom-shim"; // MUST be first: component module graphs define DOM-backed modules at evaluation time.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setLocale } from "@musepi/client-core";
import { HelperCard, type HelperCardData } from "@musepi/client-core/src/components/HelperCard";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

const RUNNING: HelperCardData = {
	helperId: "help-1",
	name: "Research helper",
	task: "查看最近三次发布说明，整理出所有涉及安全修复的条目，并标注对应版本与影响范围。\n第二段：只报告有证据的条目。",
	status: "running",
	progress: "已读取 2 / 5 个页面，正在核对变更记录…",
};

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(5);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

type ReactHandlers = {
	onClick?: (e?: unknown) => void;
	onKeyDown?: (e: {
		key: string;
		shiftKey?: boolean;
		nativeEvent?: { isComposing?: boolean };
		preventDefault?: () => void;
		stopPropagation?: () => void;
	}) => void;
};

function reactProps(node: Element): ReactHandlers {
	const key = Object.keys(node).find(name => name.startsWith("__reactProps$"));
	return (node as unknown as Record<string, ReactHandlers>)[key!] ?? {};
}

function view(helper: HelperCardData, stops: number[], onStop?: () => Promise<void>): ReactNode {
	return (
		<HelperCard
			helper={helper}
			onStop={
				onStop
					? async () => {
							stops.push(1);
							await onStop();
						}
					: undefined
			}
		/>
	);
}

async function renderHelper(
	overrides: Partial<HelperCardData> = {},
	opts: { onStop?: () => Promise<void> } = {},
): Promise<{ root: Root; host: HTMLElement; helper: HelperCardData; stops: number[] }> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	const full = { ...RUNNING, ...overrides };
	const stops: number[] = [];
	await act(async () => root.render(view(full, stops, opts.onStop)));
	await flush();
	return { root, host, helper: full, stops };
}

function button(host: HTMLElement, text: string): HTMLButtonElement {
	const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
		candidate => candidate.textContent?.trim() === text,
	);
	if (!found) throw new Error(`no button ${text}`);
	return found;
}

function toggle(host: HTMLElement): HTMLButtonElement {
	const found = host.querySelector<HTMLButtonElement>(".gui-helper-toggle");
	if (!found) throw new Error("helper toggle not rendered");
	return found;
}

async function toggleCard(host: HTMLElement): Promise<void> {
	await act(async () => toggle(host).click());
	await flush();
}

describe("HelperCard 折叠与展开", () => {
	test("默认折叠：robot tile、名称、运行中胶囊（loader 图标+文字）、下箭头的原生 toggle、一行任务摘要、无正文、弱化停止按钮；无 title / form", async () => {
		const { host } = await renderHelper({}, { onStop: async () => {} });
		const card = host.querySelector(".gui-helper-card");
		expect(card?.getAttribute("data-helper-status")).toBe("running");
		expect(host.querySelector(".gui-cred-tile use")?.getAttribute("href")).toBe("#oc-robot");
		const buttonNode = toggle(host);
		expect(buttonNode.tagName).toBe("BUTTON");
		expect(buttonNode.getAttribute("type")).toBe("button");
		expect(buttonNode.getAttribute("aria-expanded")).toBe("false");
		expect(buttonNode.getAttribute("aria-controls") === null).toBe(true);
		expect(host.querySelector(".gui-helper-name")?.textContent).toBe("Research helper");
		expect(host.querySelector(".gui-helper-status")?.classList.contains("gui-helper-status--running")).toBe(true);
		expect(host.querySelector(".gui-helper-status-text")?.textContent).toBe("运行中");
		expect(host.querySelector(".gui-helper-status-icon use")?.getAttribute("href")).toBe("#oc-loader");
		expect(host.querySelector(".gui-helper-chevron use")?.getAttribute("href")).toBe("#oc-arrow-down-s");
		expect(host.querySelector(".gui-helper-chevron")?.classList.contains("gui-ask-card-chevron--open")).toBe(false);
		expect(host.querySelector(".gui-helper-summary")?.textContent).toBe(RUNNING.task);
		expect(host.querySelector(".gui-helper-body") === null).toBe(true);
		expect(host.querySelector(".gui-helper-progress") === null).toBe(true);
		expect(host.querySelector('[role="alert"]') === null).toBe(true);
		const stop = host.querySelector<HTMLButtonElement>(".gui-helper-stop");
		expect(stop?.textContent).toBe("停止帮手");
		expect(stop?.disabled).toBe(false);
		expect(stop?.classList.contains("gui-btn-quiet")).toBe(true);
		expect(stop?.classList.contains("gui-btn-primary")).toBe(false);
		expect(host.querySelectorAll(".gui-btn-primary").length).toBe(0);
		expect(host.querySelectorAll("[title]").length).toBe(0);
		expect(host.querySelector("form") === null).toBe(true);
	});

	test("展开/收起：原生 toggle 更新 aria-expanded / aria-controls，展开显示 task 全文（保留换行）与进度，收起恢复摘要", async () => {
		const { host } = await renderHelper({}, { onStop: async () => {} });
		await toggleCard(host);
		const openButton = toggle(host);
		expect(openButton.getAttribute("aria-expanded")).toBe("true");
		const body = host.querySelector(".gui-helper-body");
		expect(body !== null).toBe(true);
		expect(openButton.getAttribute("aria-controls")).toBe(body?.id);
		expect(body?.id.length).toBeGreaterThan(0);
		expect(host.querySelector(".gui-helper-summary") === null).toBe(true);
		expect(host.querySelector(".gui-helper-chevron")?.classList.contains("gui-ask-card-chevron--open")).toBe(true);
		expect(host.querySelector(".gui-helper-task")?.textContent).toBe(RUNNING.task);
		expect(host.querySelector(".gui-helper-progress")?.textContent).toBe(RUNNING.progress);
		expect([...host.querySelectorAll(".gui-helper-label")].map(label => label.textContent)).toEqual(["任务", "进度"]);
		expect(host.querySelector(".gui-helper-stop")?.textContent).toBe("停止帮手");
		await toggleCard(host);
		expect(toggle(host).getAttribute("aria-expanded")).toBe("false");
		expect(host.querySelector(".gui-helper-body") === null).toBe(true);
		expect(host.querySelector(".gui-helper-progress") === null).toBe(true);
		expect(host.querySelector(".gui-helper-summary")?.textContent).toBe(RUNNING.task);
		expect(host.querySelector(".gui-helper-chevron")?.classList.contains("gui-ask-card-chevron--open")).toBe(false);
	});

	test("running 且 progress 为空时只显示任务，不渲染进度区段", async () => {
		const { host } = await renderHelper({ progress: undefined }, { onStop: async () => {} });
		await toggleCard(host);
		expect(host.querySelector(".gui-helper-task")?.textContent).toBe(RUNNING.task);
		expect(host.querySelector(".gui-helper-progress") === null).toBe(true);
		expect([...host.querySelectorAll(".gui-helper-label")].map(label => label.textContent)).toEqual(["任务"]);
	});

	test("没有 onStop 时运行中不显示停止按钮；非运行态即使传了 onStop 也不显示", async () => {
		const noStop = await renderHelper({}, {});
		expect(noStop.host.querySelector(".gui-helper-stop") === null).toBe(true);
		expect(noStop.host.querySelectorAll("button").length).toBe(1);

		const completed = await renderHelper({ status: "completed", result: "完成" }, { onStop: async () => {} });
		expect(completed.host.querySelector(".gui-helper-stop") === null).toBe(true);
		const failed = await renderHelper({ status: "failed", result: "错误" }, { onStop: async () => {} });
		expect(failed.host.querySelector(".gui-helper-stop") === null).toBe(true);
		const stopped = await renderHelper({ status: "stopped" }, { onStop: async () => {} });
		expect(stopped.host.querySelector(".gui-helper-stop") === null).toBe(true);
	});
});

describe("HelperCard 四态内容", () => {
	test("completed：胶囊「已完成」+ check 图标，展开显示任务与完整结果，不含进度与停止按钮", async () => {
		const result = `完成。\n${"结果详情 ".repeat(20)}\nhttps://example.com/${"r".repeat(120)}`;
		const { host } = await renderHelper({ status: "completed", result, progress: "ignored" });
		expect(host.querySelector(".gui-helper-status")?.classList.contains("gui-helper-status--completed")).toBe(true);
		expect(host.querySelector(".gui-helper-status-text")?.textContent).toBe("已完成");
		expect(host.querySelector(".gui-helper-status-icon use")?.getAttribute("href")).toBe("#oc-check");
		await toggleCard(host);
		expect([...host.querySelectorAll(".gui-helper-label")].map(label => label.textContent)).toEqual(["任务", "结果"]);
		expect(host.querySelector(".gui-helper-task")?.textContent).toBe(RUNNING.task);
		expect(host.querySelector(".gui-helper-result")?.textContent).toBe(result);
		expect(host.querySelector(".gui-helper-progress") === null).toBe(true);
		expect(host.querySelector(".gui-helper-stop") === null).toBe(true);
	});

	test("failed：胶囊「已失败」+ alert 图标，展开显示错误信息；result 缺失时显示失败兜底", async () => {
		const { host } = await renderHelper({ status: "failed", result: "Error: navigation timeout\nat step 2" });
		expect(host.querySelector(".gui-helper-status")?.classList.contains("gui-helper-status--failed")).toBe(true);
		expect(host.querySelector(".gui-helper-status-text")?.textContent).toBe("已失败");
		expect(host.querySelector(".gui-helper-status-icon use")?.getAttribute("href")).toBe("#oc-alert");
		await toggleCard(host);
		expect([...host.querySelectorAll(".gui-helper-label")].map(label => label.textContent)).toEqual([
			"任务",
			"错误信息",
		]);
		expect(host.querySelector(".gui-helper-result")?.textContent).toBe("Error: navigation timeout\nat step 2");
		expect(host.querySelector(".gui-helper-fallback") === null).toBe(true);

		const noResult = await renderHelper({ status: "failed", helperId: "help-no-result", result: undefined });
		await toggleCard(noResult.host);
		expect(noResult.host.querySelector(".gui-helper-result") === null).toBe(true);
		expect(noResult.host.querySelector(".gui-helper-fallback")?.textContent).toBe("帮手未能完成，没有更多信息。");
	});

	test("stopped：胶囊「已停止」+ stop 图标，展开只显示停止说明（忽略 result/progress），没有停止按钮", async () => {
		const { host } = await renderHelper(
			{ status: "stopped", result: "ignored result", progress: "ignored progress" },
			{ onStop: async () => {} },
		);
		expect(host.querySelector(".gui-helper-status")?.classList.contains("gui-helper-status--stopped")).toBe(true);
		expect(host.querySelector(".gui-helper-status-text")?.textContent).toBe("已停止");
		expect(host.querySelector(".gui-helper-status-icon use")?.getAttribute("href")).toBe("#oc-stop");
		await toggleCard(host);
		expect(host.querySelector(".gui-helper-note")?.textContent).toBe("帮手在完成前被停止了，没有返回结果。");
		expect(host.querySelector(".gui-helper-result") === null).toBe(true);
		expect(host.querySelector(".gui-helper-progress") === null).toBe(true);
		expect(host.querySelector(".gui-helper-stop") === null).toBe(true);
	});
});

describe("HelperCard 停止帮手", () => {
	test("停止：调 onStop，处理中禁用显示停止中…，经 React handler 再次点击不重入；成功后保持停止中直到 props 变为已停止（同 helperId 保留展开）", async () => {
		let release!: () => void;
		const pending = new Promise<void>(resolve => {
			release = resolve;
		});
		const { root, host, stops } = await renderHelper({}, { onStop: () => pending });
		await toggleCard(host);
		const stop = button(host, "停止帮手");
		await act(async () => stop.click());
		await flush();
		expect(stops).toEqual([1]);
		const busy = button(host, "停止中…");
		expect(busy.disabled).toBe(true);
		expect(host.querySelector(".gui-helper-status-text")?.textContent).toBe("运行中");
		await act(async () => reactProps(busy).onClick?.({}));
		await flush();
		expect(stops).toEqual([1]);
		await act(async () => {
			release();
			await pending;
		});
		await flush();
		expect(button(host, "停止中…").disabled).toBe(true);
		// Same helperId status update keeps the reader's open state; the stop button goes away.
		await act(async () =>
			root.render(view({ ...RUNNING, status: "stopped", result: "stopped" }, stops, async () => {})),
		);
		await flush();
		expect(host.querySelector(".gui-helper-status-text")?.textContent).toBe("已停止");
		expect(host.querySelector(".gui-helper-status-icon use")?.getAttribute("href")).toBe("#oc-stop");
		expect(host.querySelector(".gui-helper-stop") === null).toBe(true);
		expect(host.querySelector(".gui-helper-body") !== null).toBe(true);
		expect(host.querySelector(".gui-helper-note")?.textContent).toBe("帮手在完成前被停止了，没有返回结果。");
	});

	test("停止失败：role=alert 显示错误，运行状态与内容不变，按钮恢复「停止帮手」可重试；重试开始后错误清除", async () => {
		let attempt = 0;
		let release!: () => void;
		const pending = new Promise<void>(resolve => {
			release = resolve;
		});
		const { host, stops } = await renderHelper(
			{},
			{
				onStop: async () => {
					attempt += 1;
					if (attempt === 1) throw new Error("Could not stop the helper");
					await pending;
				},
			},
		);
		await toggleCard(host);
		await act(async () => button(host, "停止帮手").click());
		await flush();
		expect(host.querySelector('[role="alert"]')?.textContent).toBe("Could not stop the helper");
		expect(host.querySelector('[role="alert"]')?.getAttribute("role")).toBe("alert");
		// A failed stop attempt does not change the helper's status or content.
		expect(host.querySelector(".gui-helper-card")?.getAttribute("data-helper-status")).toBe("running");
		expect(host.querySelector(".gui-helper-status-text")?.textContent).toBe("运行中");
		expect(host.querySelector(".gui-helper-progress")?.textContent).toBe(RUNNING.progress);
		const retry = button(host, "停止帮手");
		expect(retry.disabled).toBe(false);
		await act(async () => retry.click());
		await flush();
		expect(stops).toEqual([1, 1]);
		expect(host.querySelector('[role="alert"]') === null).toBe(true);
		const busy = button(host, "停止中…");
		expect(busy.disabled).toBe(true);
		await act(async () => {
			release();
			await pending;
		});
		await flush();
	});

	test("Enter 不触发 Stop：卡内按钮/卡片没有把 Enter 绑定到停止；也不是表单", async () => {
		const { host, stops } = await renderHelper({}, { onStop: async () => {} });
		const nodes = [
			host.querySelector<HTMLElement>(".gui-helper-card"),
			toggle(host),
			button(host, "停止帮手"),
		].filter(Boolean) as HTMLElement[];
		for (const node of nodes) {
			const handler = reactProps(node).onKeyDown;
			if (handler) {
				await act(async () => {
					handler({
						key: "Enter",
						nativeEvent: { isComposing: false },
						preventDefault: () => {},
						stopPropagation: () => {},
					});
				});
				await flush();
			}
		}
		await act(async () => {
			toggle(host).focus();
			toggle(host).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
		});
		await flush();
		expect(stops).toEqual([]);
		expect(host.querySelector("[title]") === null).toBe(true);
		expect(host.querySelector("form") === null).toBe(true);
		// The toggle is a real button, so keyboard activation is the native button path.
		expect(toggle(host).tagName).toBe("BUTTON");
		expect(host.querySelector(".gui-helper-body") === null).toBe(true);
	});
});

describe("HelperCard 重置与长文本", () => {
	test("helperId 变化重置折叠态、错误与停止状态；同 helperId 的 running→completed 保留展开", async () => {
		const stops: number[] = [];
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		await act(async () =>
			root.render(
				view({ ...RUNNING, helperId: "help-a" }, stops, async () => {
					throw new Error("stop failed");
				}),
			),
		);
		await flush();
		await toggleCard(host);
		await act(async () => button(host, "停止帮手").click());
		await flush();
		expect(host.querySelector('[role="alert"]')?.textContent).toBe("stop failed");

		const second: HelperCardData = {
			helperId: "help-b",
			name: "Second helper",
			task: "新的后台任务",
			status: "running",
		};
		await act(async () => root.render(view(second, stops, async () => {})));
		await flush();
		expect(toggle(host).getAttribute("aria-expanded")).toBe("false");
		expect(host.querySelector(".gui-helper-body") === null).toBe(true);
		expect(host.querySelector(".gui-helper-summary")?.textContent).toBe("新的后台任务");
		expect(host.querySelector(".gui-helper-name")?.textContent).toBe("Second helper");
		expect(host.querySelector('[role="alert"]') === null).toBe(true);
		expect(button(host, "停止帮手").disabled).toBe(false);

		await toggleCard(host);
		expect(host.querySelector(".gui-helper-body") !== null).toBe(true);
		await act(async () =>
			root.render(view({ ...second, status: "completed", result: "新的结果" }, stops, async () => {})),
		);
		await flush();
		expect(toggle(host).getAttribute("aria-expanded")).toBe("true");
		expect(host.querySelector(".gui-helper-body") !== null).toBe(true);
		expect(host.querySelector(".gui-helper-result")?.textContent).toBe("新的结果");
		expect(host.querySelector(".gui-helper-status-text")?.textContent).toBe("已完成");
		expect(host.querySelector(".gui-helper-stop") === null).toBe(true);
	});

	test("长 name/task/progress/result 原样完整显示（不截断 DOM 文本），无 title", async () => {
		const longName = `后台研究帮手：${"VeryLongHelperName".repeat(6)}`;
		const longTask = `第一行\n${"长任务内容 ".repeat(30)}\nhttps://example.com/${"a".repeat(160)}`;
		const longProgress = `已处理 ${"x".repeat(300)} 项`;
		const running = await renderHelper({ name: longName, task: longTask, progress: longProgress });
		expect(running.host.querySelector(".gui-helper-name")?.textContent).toBe(longName);
		await toggleCard(running.host);
		expect(running.host.querySelector(".gui-helper-task")?.textContent).toBe(longTask);
		expect(running.host.querySelector(".gui-helper-progress")?.textContent).toBe(longProgress);

		const longResult = `完成：\n${"结果详情 ".repeat(40)}\nhttps://example.com/${"b".repeat(180)}`;
		const done = await renderHelper({ helperId: "help-long-result", status: "completed", result: longResult });
		await toggleCard(done.host);
		expect(done.host.querySelector(".gui-helper-result")?.textContent).toBe(longResult);
		expect(done.host.querySelectorAll("[title]").length).toBe(0);
	});

	test("reduced-motion 契约：运行中脉冲 keyframes 存在，gui-motion-off 与 prefers-reduced-motion 都关闭动画", () => {
		const css = readFileSync(resolve(import.meta.dir, "../src/styles/gui-misc.css"), "utf8");
		expect(css).toContain("@keyframes gui-helper-pulse");
		expect(css).toMatch(
			/\.gui-helper-status--running \.gui-helper-status-icon\s*\{[^}]*animation:\s*gui-helper-pulse/,
		);
		expect(css).toMatch(
			/\.gui-motion-off \.gui-helper-status--running \.gui-helper-status-icon\s*\{[^}]*animation:\s*none/,
		);
		expect(css).toMatch(
			/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.gui-helper-status--running \.gui-helper-status-icon\s*\{[^}]*animation:\s*none/,
		);
	});
});
