/**
 * 预览帧的读取：从运行中的 `computer` 调用里取出最新一帧。
 *
 * 这些帧走的是工具更新的旁路（`details.viewer`），从不进入模型可见的输出，
 * 也从不落进 journal——一次 500ms 一帧的 base64 图会给 JSONL 每秒写几百 KB，
 * 而重放的客户端对一张过期的屏保没有用处。
 *
 * 所以读取必须发生在**内存里的运行中工具表**上，而且只有一处能读：这里。
 * 抽出来的理由是右面板和「这台电脑」窗口都要读同一份，两份读取逻辑迟早
 * 会对"什么算一帧合法"给出不同答案。
 */

/** 一帧预览。字段与 `ComputerViewerFrame`（工具协议）一致。 */
export interface ViewerFrame {
	data: string;
	mimeType: string;
	width: number;
	height: number;
	target: string;
	at?: number;
}

/** 运行中的一个工具调用（会话快照 `activeTools` 的一项）。 */
export interface ActiveToolLike {
	toolCallId: string;
	toolName: string;
	partialResult?: unknown;
}

function isFrame(value: unknown): value is ViewerFrame {
	if (!value || typeof value !== "object") return false;
	const frame = value as Partial<ViewerFrame>;
	return (
		typeof frame.data === "string" &&
		frame.data.length > 0 &&
		typeof frame.mimeType === "string" &&
		typeof frame.width === "number" &&
		typeof frame.height === "number" &&
		typeof frame.target === "string"
	);
}

/** 从一次部分结果里取帧；不是帧就返回 undefined（不抛）。 */
export function readViewerFrame(partialResult: unknown): ViewerFrame | undefined {
	if (!partialResult || typeof partialResult !== "object") return undefined;
	const details = (partialResult as { details?: unknown }).details;
	if (!details || typeof details !== "object") return undefined;
	const viewer = (details as { viewer?: unknown }).viewer;
	return isFrame(viewer) ? viewer : undefined;
}

/**
 * 找出正在运行的那个 `computer` 调用。
 *
 * 只看第一个命中的：同一个会话同一时刻只有一个 computer 在跑（工具本身是
 * 串行的），多选没有意义，而遍历全部会在一个不该有多个的情况下掩盖问题。
 */
export function findComputerTool(tools: ReadonlyMap<string, ActiveToolLike> | undefined): ActiveToolLike | undefined {
	if (!tools) return undefined;
	for (const tool of tools.values()) if (tool.toolName === "computer") return tool;
	return undefined;
}

/** 现有最新一帧：运行中的帧优先，没有就用保留下来的静帧。 */
export function currentFrame(
	tools: ReadonlyMap<string, ActiveToolLike> | undefined,
	retained: ViewerFrame | undefined,
): { frame: ViewerFrame | undefined; live: boolean } {
	const running = findComputerTool(tools);
	const live = running ? readViewerFrame(running.partialResult) : undefined;
	if (live) return { frame: live, live: true };
	return { frame: retained, live: false };
}
