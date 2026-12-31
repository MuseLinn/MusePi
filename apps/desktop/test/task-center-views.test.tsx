import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CronEditor, ScheduledTasksPage } from "../src/plugins/scheduled-tasks/ScheduledTasksPage";
import { TaskBoardView, TaskCalendarView } from "../src/plugins/scheduled-tasks/TaskCenterViews";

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

	test("editor shows tool watch fields (name, JSON args, track) for a tool trigger", async () => {
		const toolTask = {
			...task("t3", "Issue watch"),
			triggers: [
				{
					kind: "watch",
					watch: { kind: "tool", toolName: "list_issues", args: { repo: "musepi" }, track: ["id", "status"] },
					everyMinutes: 15,
				},
			],
		};
		mount(
			createElement(CronEditor, {
				open: true,
				task: toolTask,
				busy: false,
				onCancel: () => {},
				onSave: () => {},
			}),
		);
		await act(async () => {
			for (let index = 0; index < 4; index++) await Bun.sleep(10);
		});
		const nameInput = document.querySelector<HTMLInputElement>("[data-cron-watch-tool-name-edit]");
		expect(nameInput?.value).toBe("list_issues");
		const argsInput = document.querySelector<HTMLTextAreaElement>("[data-cron-watch-tool-args-edit]");
		expect(argsInput?.value).toContain('"repo": "musepi"');
		const trackInput = document.querySelector<HTMLInputElement>("[data-cron-watch-track-edit]");
		expect(trackInput?.value).toBe("id, status");
		expect(document.body.textContent).toContain("Tool result changes");
	});

	test("round-trips endsAt and the destination bot through save", async () => {
		// happy-dom does not surface native input events to React's delegated
		// listener; drive onChange through React props (bot-lane test pattern).
		async function setInputValue(input: HTMLInputElement, value: string): Promise<void> {
			const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"));
			if (!propsKey) throw new Error("input has no React props");
			const props = (input as unknown as Record<string, { onChange?: (e: { target: Element }) => void }>)[propsKey];
			if (!props?.onChange) throw new Error("input has no React onChange");
			Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
			await act(async () => props.onChange!({ target: input }));
			await act(async () => {
				for (let index = 0; index < 4; index++) await Bun.sleep(10);
			});
		}

		const endsAt = new Date(2030, 11, 31, 9, 30).getTime();
		let saved: Record<string, unknown> | null = null;
		mount(
			createElement(CronEditor, {
				open: true,
				task: {
					...task("t1", "Bounded"),
					endsAt,
					create: { botId: "b1" },
					target: { kind: "new_once" },
				},
				botNames: { b1: "Hagen", b2: "Trillian" },
				busy: false,
				onCancel: () => {},
				onSave: (next: unknown) => {
					saved = next as Record<string, unknown>;
				},
			}),
		);
		await act(async () => {
			for (let index = 0; index < 6; index++) await Bun.sleep(10);
		});

		// The destination-bot tier echoes: target select reads "A bot", the bot
		// select under it names the stored bot (not its id).
		const selectTriggers = [...document.querySelectorAll<HTMLElement>(".gui-cron-dialog .gui-select-trigger")].map(
			node => node.textContent?.trim() ?? "",
		);
		expect(selectTriggers).toContain("A bot");
		// Two destination bots → the shared two-option select renders as a
		// segmented toggle (GuiSelect's binary shape), names as segments.
		const segLabels = [...document.querySelectorAll<HTMLElement>(".gui-cron-dialog .gui-seg-item")].map(
			node => node.textContent?.trim() ?? "",
		);
		expect(segLabels).toContain("Hagen");

		const timeInput = document.querySelector<HTMLInputElement>('input[type="time"][aria-label="Ends at"]');
		expect(timeInput !== null).toBe(true);
		expect(timeInput!.value).toBe("09:30");
		await setInputValue(timeInput!, "10:45");

		const save = [...document.querySelectorAll<HTMLElement>(".gui-cron-form-actions button")].find(b =>
			b.classList.contains("gui-scheduled-new"),
		)!;
		await act(async () => save.click());
		await act(async () => {
			for (let index = 0; index < 6; index++) await Bun.sleep(10);
		});
		expect(saved !== null).toBe(true);
		expect((saved as unknown as { endsAt?: number }).endsAt).toBe(new Date(2030, 11, 31, 10, 45).getTime());
		expect((saved as unknown as { create?: { botId?: string } }).create?.botId).toBe("b1");
	});
});

describe("ended tasks and run sources", () => {
	test("detail shows the ended mark, the task id, and run source + note", async () => {
		const ended = {
			...task("t9", "Old routine"),
			endsAt: Date.now() - 60_000,
		};
		const rpc = {
			request: async (method: string) => {
				if (method === "cron.list") return { tasks: [ended], runs: [] };
				if (method === "cron.runs")
					return {
						runs: [
							{
								id: "r1",
								taskId: "t9",
								startedAt: Date.now() - 3_600_000,
								finishedAt: Date.now() - 3_590_000,
								status: "success",
								trigger: "watch:files",
								note: "files changed: /repo/CHANGELOG.md",
								summary: "noted the change",
							},
						],
					};
				return {};
			},
		};
		mount(createElement(ScheduledTasksPage, { rpc: rpc as never, onBack: () => {}, initialTaskId: "t9" }));
		await act(async () => {
			for (let index = 0; index < 6; index++) await Bun.sleep(10);
		});
		expect(document.querySelector(".gui-scheduled-detail-id")?.textContent).toBe("t9");
		expect(document.querySelector(".gui-scheduled-detail-ended")?.textContent).toBe("Ended");

		const summary = document.querySelector<HTMLElement>(".gui-scheduled-runs-summary")!;
		await act(async () => summary.click());
		await act(async () => {
			for (let index = 0; index < 6; index++) await Bun.sleep(10);
		});
		expect(document.querySelector(".gui-scheduled-run-source")?.textContent).toBe("Files change");
		expect(document.querySelector(".gui-scheduled-run-note")?.textContent).toBe("files changed: /repo/CHANGELOG.md");
	});
});

describe("bot display and calendar delegation", () => {
	test("TaskBoardView resolves bot-<uuid> cwd to bot name + avatar and shortens unknown bot IDs", async () => {
		const botId = "bot-01a2be0e-e4e7-7726-9657-4a93fdea828a";
		mount(
			createElement(TaskBoardView, {
				tasks: [],
				sessions: [
					{
						id: "s1",
						label: "Daily brief",
						cwd: `/home/u/.musepi/bots/${botId}`,
						working: false,
						needsYou: false,
						failed: false,
						paused: false,
					},
					{
						id: "s2",
						label: "Repo work",
						cwd: "/work/MusePi",
						working: false,
						needsYou: false,
						failed: false,
						paused: false,
					},
				],
				botNames: { [botId]: "Miso" },
				botIdentities: { [botId]: { name: "Miso", avatar: "cat", color: "#d49b6a" } },
				onArchiveSession: () => {},
			}),
		);
		const pills = Array.from(host!.querySelectorAll(".gui-taskboard-proj-pill")).map(el => el.textContent?.trim());
		expect(pills).toContain("All sources");
		expect(pills).toContain("Miso");
		expect(pills.some(text => text?.includes(botId))).toBe(false);
		expect(host!.querySelector(".gui-taskboard-filter-sep") !== null).toBe(true);
		expect(host!.querySelector(".gui-taskboard-card-meta .gui-task-bot-chip")?.textContent).toContain("Miso");
		// Bot-mode sessions must not offer an archive button, while project sessions do.
		const archiveBtns = host!.querySelectorAll('button[aria-label="Archive"]');
		expect(archiveBtns.length).toBe(1);
	});

	test("TaskCalendarView delegates an agenda item to the default Agent or a named Bot", async () => {
		const delegated: Array<{ id: string; botId?: string }> = [];
		const item = { id: "a1", title: "Review release notes", date: iso, time: "14:00", notes: "v0.9.5", done: false };
		mount(
			createElement(TaskCalendarView, {
				tasks: [],
				runs: [],
				agendaItems: [item],
				botNames: { b1: "Echo" },
				botIdentities: { b1: { name: "Echo", avatar: "fox" } },
				onDelegateAgenda: (ag, botId) => {
					delegated.push({ id: ag.id, botId });
				},
			}),
		);
		await act(async () => host!.querySelector<HTMLButtonElement>(".gui-taskcal-cell--today")?.click());
		const trigger = host!.querySelector<HTMLButtonElement>('button[aria-label="Hand off to Agent / Bot"]');
		expect(trigger !== null).toBe(true);
		await act(async () => trigger?.click());
		const options = Array.from(document.querySelectorAll<HTMLButtonElement>(".gui-taskcal-delegate-item"));
		expect(options.length).toBe(2);
		await act(async () => options[1]?.click());
		expect(delegated).toEqual([{ id: "a1", botId: "b1" }]);
	});

	test("ScheduledTasksPage falls back to prefilled composer when session.create returns no sessionId", async () => {
		const calls: Array<{ method: string; params?: unknown }> = [];
		const opened: string[] = [];
		const fallbacks: string[] = [];
		const onFallback = (event: Event): void => {
			fallbacks.push((event as CustomEvent<{ prompt?: string }>).detail?.prompt ?? "");
		};
		window.addEventListener("musepi-fix-plugin", onFallback);
		try {
			const item = { id: "a2", title: "Audit backlog", date: iso, time: "15:00", notes: "Q4 list", done: false };
			const rpc = {
				request: async (method: string, params?: unknown) => {
					calls.push({ method, params });
					if (method === "cron.list") return { tasks: [], runs: [] };
					if (method === "agenda.list") return { items: [item], feeds: [] };
					if (method === "session.create") return {};
					return {};
				},
			};
			mount(
				createElement(ScheduledTasksPage, {
					rpc: rpc as never,
					onBack: () => {},
					onOpenSession: (id: string) => opened.push(id),
				}),
			);
			await act(async () => {
				for (let index = 0; index < 4; index++) await Bun.sleep(10);
			});
			const calendarTab = Array.from(host!.querySelectorAll<HTMLButtonElement>(".gui-seg-item")).find(
				el => el.title === "Calendar" || el.textContent?.includes("Calendar"),
			);
			await act(async () => calendarTab?.click());
			await act(async () => host!.querySelector<HTMLButtonElement>(".gui-taskcal-cell--today")?.click());
			const trigger = host!.querySelector<HTMLButtonElement>('button[aria-label="Hand off to Agent / Bot"]');
			expect(trigger !== null).toBe(true);
			await act(async () => trigger?.click());
			const option = document.querySelector<HTMLButtonElement>(".gui-taskcal-delegate-item");
			expect(option !== null).toBe(true);
			await act(async () => option?.click());
			await act(async () => {
				for (let index = 0; index < 4; index++) await Bun.sleep(10);
			});
			expect(calls.some(call => call.method === "session.create")).toBe(true);
			expect(calls.some(call => call.method === "session.send")).toBe(false);
			expect(calls.some(call => call.method === "session.delete")).toBe(false);
			expect(opened).toEqual([]);
			expect(fallbacks.length).toBe(1);
			expect(fallbacks[0]).toContain("Audit backlog");
			expect(fallbacks[0]).toContain("Q4 list");
		} finally {
			window.removeEventListener("musepi-fix-plugin", onFallback);
		}
	});

	test("ScheduledTasksPage deletes orphaned session and falls back when session.send throws", async () => {
		const calls: Array<{ method: string; params?: unknown }> = [];
		const opened: string[] = [];
		const fallbacks: string[] = [];
		const onFallback = (event: Event): void => {
			fallbacks.push((event as CustomEvent<{ prompt?: string }>).detail?.prompt ?? "");
		};
		window.addEventListener("musepi-fix-plugin", onFallback);
		try {
			const item = {
				id: "a3",
				title: "Prepare changelog",
				date: iso,
				time: "16:30",
				notes: "Include PR links",
				done: false,
			};
			const rpc = {
				request: async (method: string, params?: unknown) => {
					calls.push({ method, params });
					if (method === "cron.list") return { tasks: [], runs: [] };
					if (method === "agenda.list") return { items: [item], feeds: [] };
					if (method === "session.create") return { sessionId: "orphan-sess-1" };
					if (method === "session.send") throw new Error("send failed");
					return {};
				},
			};
			mount(
				createElement(ScheduledTasksPage, {
					rpc: rpc as never,
					onBack: () => {},
					onOpenSession: (id: string) => opened.push(id),
				}),
			);
			await act(async () => {
				for (let index = 0; index < 4; index++) await Bun.sleep(10);
			});
			const calendarTab = Array.from(host!.querySelectorAll<HTMLButtonElement>(".gui-seg-item")).find(
				el => el.title === "Calendar" || el.textContent?.includes("Calendar"),
			);
			await act(async () => calendarTab?.click());
			await act(async () => host!.querySelector<HTMLButtonElement>(".gui-taskcal-cell--today")?.click());
			const trigger = host!.querySelector<HTMLButtonElement>('button[aria-label="Hand off to Agent / Bot"]');
			expect(trigger !== null).toBe(true);
			await act(async () => trigger?.click());
			const option = document.querySelector<HTMLButtonElement>(".gui-taskcal-delegate-item");
			expect(option !== null).toBe(true);
			await act(async () => option?.click());
			await act(async () => {
				for (let index = 0; index < 4; index++) await Bun.sleep(10);
			});
			expect(calls.find(call => call.method === "session.delete")).toEqual({
				method: "session.delete",
				params: { sessionId: "orphan-sess-1" },
			});
			expect(opened).toEqual([]);
			expect(fallbacks.length).toBe(1);
			expect(fallbacks[0]).toContain("Prepare changelog");
			expect(fallbacks[0]).toContain("Include PR links");
		} finally {
			window.removeEventListener("musepi-fix-plugin", onFallback);
		}
	});
});
