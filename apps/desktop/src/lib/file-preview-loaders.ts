/**
 * Host-owned dynamic loaders for heavy file preview engines.
 *
 * Compiled single-file plugin bundles run with `splitting` off, so a `lazy()`
 * or `await import()` written directly inside a plugin still inlines the full
 * engine into that plugin artifact. Delegating the dynamic import through this
 * host module lets the app bundler emit real on-demand chunks instead — zero
 * bytes added to initial app boot, and megabytes kept out of `file-workspace`.
 */

function memoizeLoader<T>(load: () => Promise<T>): () => Promise<T> {
	let cached: Promise<T> | null = null;
	return () => {
		if (cached === null) {
			cached = load().catch(error => {
				// Clear rejected loads so a transient error does not poison retries.
				cached = null;
				throw error;
			});
		}
		return cached;
	};
}

export const loadFilePdfPreview = memoizeLoader(() => import("../plugins/file-workspace/FilePdfPreview"));
export const loadDocxPreview = memoizeLoader(() => import("docx-preview"));
export const loadXlsx = memoizeLoader(() => import("xlsx"));
export const loadFileCodeEditor = memoizeLoader(() =>
	import("../plugins/file-workspace/FileCodeEditor").then(mod => ({ default: mod.FileCodeEditor })),
);
export const loadFileMarkdownEditor = memoizeLoader(() =>
	import("../plugins/file-workspace/FileMarkdownEditor").then(mod => ({ default: mod.FileMarkdownEditor })),
);
export const loadFileOfficePreview = memoizeLoader(() =>
	import("../plugins/file-viewer-office/FileOfficePreview").then(mod => ({ default: mod.FileOfficePreview })),
);
export const loadOfficeWorkbook = memoizeLoader(() => import("@musepi/client-core/src/lib/office-workbook"));
export const loadOfficeWordEditor = memoizeLoader(() =>
	import("../plugins/file-viewer-office/OfficeWordEditor").then(mod => ({ default: mod.OfficeWordEditor })),
);
export const loadUniverSheetEditor = memoizeLoader(() =>
	import("../plugins/file-viewer-office/UniverSheetEditor").then(mod => ({ default: mod.UniverSheetEditor })),
);
