import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ScheduledTasksPage } from "../src/plugins/scheduled-tasks/ScheduledTasksPage";
import { TaskCalendarView } from "../src/plugins/scheduled-tasks/TaskCenterViews";

const today = new Date();
const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

function task(id: string, name: string) {
	return {
		id,
		name,
		enabled: true,
		schedule: { kind: "once" as const, date: iso, time: "09:00" },
		triggers: [{ kind: "schedule", schedule: { kind: "once" as const, date: iso, time: "09:00" } }],
		prompt: `Prompt ${id}`,
		cwd: "/repo",
		state: { createdAt: Date.now(), nextRunAt: today.getTime() + 60_000 },
	};
}

let host: HTMLDivElement | null = null;
let root: Root | null = null;

function mount(element: ReturnType<typeof createElement>): void {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root!.render(element));
}

afterEach(() => {
	if (root) act(() => root!.unmount());
	host?.remove();
	host = null;
	root = null;
});

describe("task-center selection", () => {
	test("a calendar day exposes every task as an actionable item", async () => {
		const selected: string[] = [];
		mount(
			createElement(TaskCalendarView, {
				tasks: [task("a", "Alpha"), task("b", "Beta")],
				runs: [],
				onSelectTask: (id: string) => selected.push(id),
			}),
		);
		await act(async () => host!.querySelector<HTMLButtonElement>(".gui-taskcal-cell--today")?.click());
		const items = host!.querySelectorAll<HTMLButtonElement>(".gui-taskcal-day-task");
		expect(items.length).toBe(2);
		items[0]?.click();
		items[1]?.click();
		expect(selected).toEqual(["a", "b"]);
	});

	test("choosing a calendar task opens its visible detail", async () => {
		const rpc = {
			request: (method: string) => {
				if (method === "cron.list")
					return Promise.resolve({ tasks: [task("a", "Alpha"), task("b", "Beta")], runs: [] });
				if (method === "cron.runs") return Promise.resolve({ runs: [] });
				return Promise.resolve({});
			},
		};
		mount(createElement(ScheduledTasksPage, { rpc, onBack: () => {} }));
		await act(async () => Bun.sleep(0));
		// The view switch is the shared sliding Segmented (radiogroup): pick
		// the Calendar segment by its label rather than by position.
		const calendarTab = Array.from(host!.querySelectorAll<HTMLButtonElement>(".gui-seg-item")).find(
			item => item.title === "Calendar" || item.textContent?.includes("Calendar"),
		);
		await act(async () => calendarTab?.click());
		await act(async () => host!.querySelector<HTMLButtonElement>(".gui-taskcal-cell--today")?.click());
		const item = host!.querySelector<HTMLButtonElement>(".gui-taskcal-day-task");
		expect(item?.textContent).toContain("Alpha");
		await act(async () => item?.click());
		expect(host!.querySelector(".gui-scheduled-detail-title")?.textContent).toBe("Alpha");
	});
});

describe("the task detail", () => {
	test("shows what the last run said", async () => {
		// The daemon records the run's last words on the task; without a reader
		// here the only place to find them was the run's conversation.
		const said = {
			...task("t1", "Morning queue check"),
			state: {
				createdAt: Date.now(),
				lastStatus: "success" as const,
				lastRunAt: Date.now() - 60_000,
				lastResult: "queue is empty",
			},
		};
		const rpc = {
			request: async (method: string) => {
				if (method === "cron.list") return { tasks: [said], runs: [] };
				if (method === "cron.runs") return { runs: [] };
				return {};
			},
		};
		mount(
			createElement(ScheduledTasksPage, {
				rpc: rpc as never,
				onBack: () => {},
				initialTaskId: "t1",
			}),
		);
		await act(async () => {
			for (let index = 0; index < 6; index++) await Bun.sleep(10);
		});
		expect(host!.textContent).toContain("queue is empty");
	});

	test("shows no result block for a task whose run said nothing", async () => {
		const silent = {
			...task("t2", "Quiet"),
			state: { createdAt: Date.now(), lastStatus: "success" as const, lastRunAt: Date.now() },
		};
		const rpc = {
			request: async (method: string) => {
				if (method === "cron.list") return { tasks: [silent], runs: [] };
				if (method === "cron.runs") return { runs: [] };
				return {};
			},
		};
		mount(
			createElement(ScheduledTasksPage, {
				rpc: rpc as never,
				onBack: () => {},
				initialTaskId: "t2",
			}),
		);
		await act(async () => {
			for (let index = 0; index < 6; index++) await Bun.sleep(10);
		});
		expect(host!.textContent).not.toContain("Last result");
	});
});

describe("the task editor", () => {
	test("offers the silent switch beside enabled", async () => {
		// A routine that reports every run turns the notification center into a
		// ticker; the switch is where that is turned off, and it must be reachable
		// without opening the task's conversation.
		const rpc = {
			request: async (method: string) => {
				if (method === "cron.list") return { tasks: [], runs: [] };
				return {};
			},
		};
		mount(createElement(ScheduledTasksPage, { rpc: rpc as never, onBack: () => {} }));
		await act(async () => {
			for (let index = 0; index < 4; index++) await Bun.sleep(10);
		});
		await act(async () => {
			const { emitTaskNavAction } = await import("@musepi/client-core/src/lib/scheduled-task-nav");
			emitTaskNavAction({ type: "new" });
		});
		await act(async () => {
			for (let index = 0; index < 6; index++) await Bun.sleep(10);
		});
		const labels = Array.from(document.querySelectorAll(".gui-cron-enabled span")).map(node => node.textContent);
		expect(labels).toContain("Silent");
		expect(labels).toContain("Enabled");
	});
});
