/**
 * 能力缝声明（CAD 与仿真插件）：
 * - 名称+ns：`musepi-cad-simulation` Cordis 插件（默认关闭）、扩展隔离的
 *   `cad-simulation.*` RPC、`cad_simulation` Agent 工具、
 *   `panel.tab.cad-viewport` 右侧按需视口插槽。
 * - 输入：可选内核可执行路径配置（`pythonPath`/`freecadPath`/`openscadPath`/
 *   `kicadCliPath`/`ngspicePath`/`calculixPath`/`gmshPath`、`preferCommercial`）、
 *   工作区内 `.stl`/`.step`/`.stp`/`.dxf`/`.s1p`/`.s2p`/`.raw`/`.cir`/`.py`/
 *   `.scad`/`.kicad_pcb`/`.inp` 文件。
 * - 输出：真实本地内核审计报告、纯 TS 实测几何/头信息解析结果、真实子进程
 *   仿真/DRC/FEA 执行结果（缺失内核返回诚实 `tool_unavailable`），以及无后台
 *   `rAF` 的 Canvas2D 交互式右侧视口。
 * - 生命周期：挂载时创建共享服务；卸载时标记 disposed 阻止后续调用。
 * - 启停：默认关闭（`defaultEnabled: false`）；启用后随 Cordis fiber 启停。
 * - 冲突：独占 `cad-simulation.*` RPC、同名工具与 `panel.tab.cad-viewport` 插槽；
 *   严格禁止伪造任何质量、体积、应力、DRC 或 SPICE 数值（`STRICT_REAL_SOLVE = true`）。
 * - 检视入口：`src/plugins/capabilities/cad-simulation/`、`docs/extensions-dev.md`。
 */
import { type as arktype } from "@musepi/musepi-type";
import type { ExtensionRpcHandler, PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { CadSimulationService } from "./cad-service";
import type { Config } from "./config";
import { createCadSimulationTool } from "./tools";

export { Config } from "./config";

export const name = "musepi-cad-simulation";
export const inject = ["tools", "slots", "rpc"] as const;
export const provide = [] as const;

function params<T>(value: unknown): T {
	if (!value || typeof value !== "object") {
		throw new Error("CAD simulation parameters must be an object");
	}
	return value as T;
}

export function apply(ctx: PluginAPI, config?: Config): void {
	const ready = Promise.resolve(
		new CadSimulationService({
			pythonPath: config?.pythonPath || undefined,
			freecadPath: config?.freecadPath || undefined,
			openscadPath: config?.openscadPath || undefined,
			kicadCliPath: config?.kicadCliPath || undefined,
			ngspicePath: config?.ngspicePath || undefined,
			calculixPath: config?.calculixPath || undefined,
			gmshPath: config?.gmshPath || undefined,
			preferCommercial: config?.preferCommercial ?? true,
		}),
	);
	const register = (
		method: string,
		handler: (service: CadSimulationService, value: unknown, cwd: string) => unknown | Promise<unknown>,
	) => {
		const rpc: ExtensionRpcHandler = async (value, rpcCtx) => handler(await ready, value, rpcCtx.cwd);
		ctx.rpc.register(method, rpc);
	};

	register("audit", async cad => cad.audit());
	register("inspectArtifact", async (cad, value, cwd) => {
		const input = params<{ filePath: string; maxSegments?: number }>(value);
		return cad.inspectArtifact(cwd, input.filePath, { maxSegments: input.maxSegments });
	});
	register("runCadScript", async (cad, value, cwd) => {
		const input = params<{ filePath: string; engine?: string; timeoutMs?: number }>(value);
		return cad.runCadScript(cwd, input);
	});
	register("openscadRender", async (cad, value, cwd) => {
		const input = params<{
			filePath: string;
			outputPath?: string;
			defines?: Record<string, string | number | boolean>;
			imgSize?: string;
			timeoutMs?: number;
		}>(value);
		return cad.openscadRender(cwd, input);
	});
	register("kicadDrc", async (cad, value, cwd) => {
		const input = params<{ filePath: string; outputPath?: string; timeoutMs?: number }>(value);
		return cad.kicadDrc(cwd, input);
	});
	register("ngspiceSim", async (cad, value, cwd) => {
		const input = params<{ filePath: string; rawOutputPath?: string; timeoutMs?: number }>(value);
		return cad.ngspiceSim(cwd, input);
	});
	register("calculixFea", async (cad, value, cwd) => {
		const input = params<{ filePath: string; timeoutMs?: number }>(value);
		return cad.calculixFea(cwd, input);
	});

	ctx.tools.register(createCadSimulationTool(arktype, ready));
	ctx.tools.registerView("cad_simulation", {
		moduleUrl: "./ui/tool-view.tsx",
		label: "CAD 与仿真",
	});
	ctx.slots.register({
		slot: "panel.tab.cad-viewport",
		moduleUrl: "./ui/cad-viewport-panel.tsx",
		label: "CAD 视口",
		order: 35,
		availability: "on-demand",
	});
	ctx.effect(() => () => {
		void ready.then(cad => cad.dispose());
	});
}
