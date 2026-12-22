/**
 * 独立 Office 文件预览与编辑插件：文档预览与侧栏分层，宿主按需懒加载。
 *
 * - 宿主懒加载入口：`apps/desktop/src/lib/file-preview-loaders.ts` (`loadFileOfficePreview`)。
 * - 组件边界：Word (`OfficeWordEditor`)、Excel (`WorkbookSurface`)、PowerPoint (`PresentationSurface`)
 *   均与 `file-workspace` 解耦，后续可单独演进或替换底层引擎（如 Univer / SuperDoc）。
 */
export const name = "musepi-file-viewer-office";
export const inject = [] as const;
export const provide = [] as const;

export function apply(): void {
	// UI is loaded on demand through the host-owned `loadFileOfficePreview` loader.
}
