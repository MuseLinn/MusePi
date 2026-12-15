import { describe, expect, it } from "bun:test";
import { ComputerHolderRegistry, sanitizeHolderTask, taskFromComputerCode } from "./holder";

describe("sanitizeHolderTask", () => {
	it("keeps a plain one-line task, collapsed to one line", () => {
		expect(sanitizeHolderTask("整理这周的发布说明")).toBe("整理这周的发布说明");
		expect(sanitizeHolderTask("  打开记事本   写周报  ")).toBe("打开记事本 写周报");
		expect(sanitizeHolderTask("// 注释行\n第二行正文")).toBe("注释行");
	});

	it("drops path/URL-shaped text entirely (screen-share leak guard)", () => {
		expect(sanitizeHolderTask("打开 C:\\Users\\me\\secret.txt 继续编辑")).toBeUndefined();
		expect(sanitizeHolderTask("编辑 /home/me/project/notes.md")).toBeUndefined();
		expect(sanitizeHolderTask("看 https://example.com/x 页面")).toBeUndefined();
		expect(sanitizeHolderTask("截图保存为 result.png")).toBeUndefined();
		expect(sanitizeHolderTask("~/Documents/简历.pdf")).toBeUndefined();
	});

	it("truncates to 40 graphemes with an ellipsis", () => {
		const long = "整理这周的发布说明并核对每一处链接与数字是否准确无误然后同步给团队各位成员确认收尾";
		const out = sanitizeHolderTask(long);
		expect(out).toBeDefined();
		expect([...(out ?? "")].length).toBeLessThanOrEqual(40);
		expect(out?.endsWith("…")).toBe(true);
	});

	it("rejects empty and non-string input", () => {
		expect(sanitizeHolderTask("")).toBeUndefined();
		expect(sanitizeHolderTask("   ")).toBeUndefined();
		expect(sanitizeHolderTask(42)).toBeUndefined();
		expect(sanitizeHolderTask(undefined)).toBeUndefined();
	});
});

describe("taskFromComputerCode", () => {
	it("reads the leading comment line", () => {
		expect(taskFromComputerCode("// 打开记事本写周报\nawait click(1)")).toBe("// 打开记事本写周报");
		expect(taskFromComputerCode("\n\n# 截图确认结果\ncode()")).toBe("# 截图确认结果");
	});

	it("returns undefined when code starts with statements", () => {
		expect(taskFromComputerCode("await click(10, 10)")).toBeUndefined();
		expect(taskFromComputerCode("")).toBeUndefined();
	});
});

describe("ComputerHolderRegistry task", () => {
	it("stores the sanitized task and refreshes it on same-bot re-acquire", async () => {
		const registry = new ComputerHolderRegistry(() => 1000);
		const first = await registry.acquire({
			botId: "bot-1",
			botName: "鲸娘",
			task: "// 整理发布说明",
		});
		expect(registry.current()?.task).toBe("整理发布说明");
		first.release();
		const second = await registry.acquire({ botId: "bot-1", task: "// 打开 /etc/passwd 看看" });
		// Path-shaped candidate sanitizes away; no task carried over.
		expect(registry.current()?.task).toBeUndefined();
		second.release();
	});

	it("old-shape acquire without task carries none (payload compat)", async () => {
		const registry = new ComputerHolderRegistry(() => 1000);
		const lease = await registry.acquire({ botId: "bot-1", level: "background" });
		expect(registry.current()?.task).toBeUndefined();
		lease.release();
	});
});
