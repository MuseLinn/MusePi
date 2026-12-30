import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import { type SessionTodoBoard, useSessionTodos } from "@musepi/client-ui-agents/src/client/use-session-todos";
import { TodoPanel, type TodoPhaseView } from "@musepi/client-ui-composer/src/composer/todo-panel";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mount(node: React.ReactNode): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () => root.render(node));
	return host;
}

function setInputValue(el: HTMLInputElement, value: string): void {
	const propsKey = Object.keys(el).find(key => key.startsWith("__reactProps$"));
	const props = propsKey
		? (el as unknown as Record<string, { onChange?: (event: unknown) => void }>)[propsKey]
		: undefined;
	if (!props?.onChange) throw new Error("input has no React onChange handler");
	el.value = value;
	props.onChange({ target: el, currentTarget: el });
}

function todoResult(phases: unknown): SessionEntry {
	return {
		type: "message",
		id: `toolResult:${Math.random()}`,
		parentId: null,
		timestamp: new Date().toISOString(),
		message: {
			role: "toolResult",
			toolName: "todo",
			isError: false,
			details: { phases },
		},
	} as unknown as SessionEntry;
}

describe("TodoPanel per-phase drafts", () => {
	it("isolates append inputs across phases and submits against the edited phase", async () => {
		const calls: Array<[string, string | undefined, string | undefined]> = [];
		const phases: TodoPhaseView[] = [
			{ name: "Design", done: 1, total: 1, tasks: [{ content: "Plan", status: "completed" }] },
			{ name: "Verify", done: 0, total: 1, tasks: [{ content: "Test", status: "pending" }] },
		];
		const host = await mount(
			<TodoPanel
				phases={phases}
				onOp={(op, content, phase) => {
					calls.push([op, content, phase]);
				}}
			/>,
		);
		const inputs = [...host.querySelectorAll<HTMLInputElement>(".gui-todo-append-input")];
		expect(inputs).toHaveLength(2);
		await act(async () => {
			setInputValue(inputs[1], "Add scroll test");
		});
		expect(inputs[0].value).toBe("");
		expect(inputs[1].value).toBe("Add scroll test");
		const addButtons = [...host.querySelectorAll<HTMLButtonElement>(".gui-todo-act--add")];
		await act(async () => {
			addButtons[1].click();
		});
		expect(calls).toEqual([["append", "Add scroll test", "Verify"]]);
		expect(inputs[1].value).toBe("");
	});
});

describe("useSessionTodos immediate RPC sync", () => {
	it("reflects session.todo response phases immediately and yields to newer transcript entries", async () => {
		let latest!: SessionTodoBoard;
		const rpc = {
			request: async (_method: string, params: { content?: string }) => ({
				todo: [
					{
						name: "Verify",
						done: 0,
						total: 2,
						tasks: [
							{ content: "Test", status: "pending" },
							{ content: params.content ?? "", status: "pending" },
						],
					},
				],
			}),
		} as unknown as RpcClient;
		function Harness({ entries }: { entries: readonly SessionEntry[] }) {
			latest = useSessionTodos(rpc, "sess-1", entries);
			return null;
		}
		const initial = [todoResult([{ name: "Verify", tasks: [{ content: "Test", status: "pending" }] }])];
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		await act(async () => root.render(<Harness entries={initial} />));
		expect(latest.total).toBe(1);

		await act(async () => {
			latest.op("append", "Check wheel", "Verify");
			await Bun.sleep(20);
		});
		expect(latest.total).toBe(2);
		expect(latest.phases[0].tasks.map(t => t.content)).toEqual(["Test", "Check wheel"]);

		// A newer transcript entry supersedes the local RPC override.
		const updated = [
			...initial,
			todoResult([
				{
					name: "Verify",
					tasks: [{ content: "Fresh", status: "pending" }],
				},
			]),
		];
		await act(async () => root.render(<Harness entries={updated} />));
		expect(latest.total).toBe(1);
		expect(latest.phases[0].tasks.map(t => t.content)).toEqual(["Fresh"]);
	});
});
