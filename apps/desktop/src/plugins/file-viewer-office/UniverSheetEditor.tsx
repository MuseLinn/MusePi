import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
import { CommandType, createUniver, LocaleType, mergeLocales } from "@univerjs/presets";
import { type ReactNode, useEffect, useRef } from "react";
import {
	type UniverWorkbookSnapshot,
	univerDataToWorkbookDraft,
	type WorkbookDraft,
	workbookDraftToUniverData,
} from "./univer-workbook-adapter";

/**
 * Load Univer's stylesheet on demand instead of statically importing it:
 * Bun's CSS splitter hoists statically imported CSS from lazy chunks into the
 * cold-boot entry stylesheet (~122 KB minified + a global `*{scrollbar-color}`
 * reset). `fix-dist-html.mjs` copies the CSS into `dist/univer/sheets.css`.
 */
let univerCssRequested = false;
function ensureUniverStyles(): void {
	if (univerCssRequested || typeof document === "undefined") return;
	univerCssRequested = true;
	const link = document.createElement("link");
	link.rel = "stylesheet";
	link.href = "./univer/sheets.css";
	document.head.appendChild(link);
}

interface UniverSheetEditorProps {
	draft: WorkbookDraft;
	onChange(draft: WorkbookDraft): void;
	onSave(): void;
	onMountError?(): void;
}

function detectLocale(): LocaleType {
	const lang = typeof navigator !== "undefined" ? navigator.language.toLowerCase() : "zh-cn";
	return lang.startsWith("zh") ? LocaleType.ZH_CN : LocaleType.EN_US;
}

/**
 * Real-time interactive spreadsheet editor backed by Apache-2.0 Univer OSS core.
 * Strictly avoids any `@univerjs-pro/*` packages; `.xlsx` import/export stays
 * owned by MusePi's `office-documents.ts` via `univer-workbook-adapter.ts`.
 */
export function UniverSheetEditor({ draft, onChange, onSave, onMountError }: UniverSheetEditorProps): ReactNode {
	const containerRef = useRef<HTMLDivElement | null>(null);
	const draftRef = useRef(draft);
	draftRef.current = draft;
	const onChangeRef = useRef(onChange);
	onChangeRef.current = onChange;
	const onSaveRef = useRef(onSave);
	onSaveRef.current = onSave;
	const onMountErrorRef = useRef(onMountError);
	onMountErrorRef.current = onMountError;

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;
		ensureUniverStyles();

		let disposed = false;
		let flushTimer: ReturnType<typeof setTimeout> | null = null;
		let cleanupCommand: (() => void) | null = null;
		let disposeUniver: (() => void) | null = null;
		let cleanupKeyDown: (() => void) | null = null;

		const locale = detectLocale();
		const loadLocale =
			locale === LocaleType.ZH_CN
				? import("@univerjs/preset-sheets-core/locales/zh-CN")
				: import("@univerjs/preset-sheets-core/locales/en-US");

		void loadLocale
			.then(localeMod => {
				if (disposed) return;
				const { univer, univerAPI } = createUniver({
					locale,
					locales: {
						[locale]: mergeLocales(localeMod.default),
					},
					presets: [
						UniverSheetsCorePreset({
							container,
							header: true,
							toolbar: true,
							formulaBar: true,
							footer: { sheetBar: true, statisticBar: true },
						}),
					],
				});

				disposeUniver = () => univer.dispose();

				const initialSnapshot = workbookDraftToUniverData(draftRef.current);
				const workbook = univerAPI.createWorkbook(
					initialSnapshot as Parameters<typeof univerAPI.createWorkbook>[0],
				);

				const emitChange = (): void => {
					if (disposed || draftRef.current.readOnlyReason) return;
					const saved = workbook.save() as unknown as UniverWorkbookSnapshot;
					if (!saved?.sheets) return;
					const next = univerDataToWorkbookDraft(saved, draftRef.current);
					if (next !== draftRef.current) {
						draftRef.current = next;
						onChangeRef.current(next);
					}
				};

				const scheduleEmit = (): void => {
					if (flushTimer !== null) clearTimeout(flushTimer);
					flushTimer = setTimeout(() => {
						flushTimer = null;
						emitChange();
					}, 120);
				};

				const eventDisposable = univerAPI.addEvent(univerAPI.Event.CommandExecuted, command => {
					if (command?.type === CommandType.MUTATION) scheduleEmit();
				});
				cleanupCommand = () => eventDisposable.dispose();

				const onKeyDown = (event: KeyboardEvent): void => {
					if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
						event.preventDefault();
						if (flushTimer !== null) {
							clearTimeout(flushTimer);
							flushTimer = null;
						}
						emitChange();
						onSaveRef.current();
					}
				};
				window.addEventListener("keydown", onKeyDown);
				cleanupKeyDown = () => window.removeEventListener("keydown", onKeyDown);
			})
			.catch(() => {
				if (disposed) return;
				disposeUniver?.();
				onMountErrorRef.current?.();
			});

		return () => {
			disposed = true;
			cleanupKeyDown?.();
			if (flushTimer !== null) clearTimeout(flushTimer);
			cleanupCommand?.();
			disposeUniver?.();
		};
	}, []);

	return (
		<div
			ref={containerRef}
			className="gui-filepane-univer-host"
			style={{ width: "100%", height: "100%", minHeight: 420, flex: 1 }}
		/>
	);
}
