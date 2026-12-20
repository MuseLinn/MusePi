import { useLocale } from "@musepi/client-core";
import {
	isValidHexColor,
	PIXEL_PET_FRAMES,
	type PixelPetDefinition,
	type PixelPetFrameName,
	sanitizePixelPet,
} from "@musepi/client-core/src/lib/pixel-pets";
import {
	Copy,
	Download,
	Eraser,
	FlipHorizontal2,
	PaintBucket,
	Pause,
	Pencil,
	Play,
	Trash2,
	Undo2,
	Upload,
} from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { AnimatedPixelPet } from "./AnimatedPixelPet";

type Tool = "pencil" | "eraser" | "fill";

const FRAME_LABELS: Record<PixelPetFrameName, { zh: string; en: string }> = {
	idle: { zh: "待机", en: "Idle" },
	working: { zh: "工作中", en: "Working" },
	happy: { zh: "开心", en: "Happy" },
	sleep: { zh: "休眠", en: "Sleep" },
};

const PALETTE_KEYS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function floodFill(rows: string[], x: number, y: number, w: number, h: number, replacement: string): string[] {
	const target = rows[y]?.[x] ?? ".";
	if (target === replacement) return rows;
	const grid = rows.map(r => r.split(""));
	const stack: Array<[number, number]> = [[x, y]];
	while (stack.length > 0) {
		const [cx, cy] = stack.pop()!;
		if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue;
		if (grid[cy][cx] !== target) continue;
		grid[cy][cx] = replacement;
		stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
	}
	return grid.map(r => r.join(""));
}

function setPixelAt(rows: string[], x: number, y: number, ch: string, mirrorX: boolean, w: number): string[] {
	const next = [...rows];
	const row = next[y] ?? ".".repeat(w);
	const chars = row.split("");
	chars[x] = ch;
	if (mirrorX) {
		chars[w - 1 - x] = ch;
	}
	next[y] = chars.join("");
	return next;
}

/**
 * Interactive pixel-pet studio: click/drag paint canvas, palette editor,
 * mirror-X, fill bucket, undo stack, frame tabs, live preview, and JSON import/export.
 */
export function PixelPetEditor({
	initialPet,
	onSave,
	onCancel,
	onDelete,
	canDelete = false,
}: {
	initialPet: PixelPetDefinition;
	onSave(pet: PixelPetDefinition): void;
	onCancel(): void;
	onDelete?(): void;
	canDelete?: boolean;
}): ReactNode {
	const locale = useLocale();
	const isZh = locale.toLowerCase().startsWith("zh");
	const [draft, setDraft] = useState<PixelPetDefinition>(() => ({
		...initialPet,
		palette: { ...initialPet.palette },
		frames: {
			idle: [...initialPet.frames.idle],
			working: [...initialPet.frames.working],
			happy: [...initialPet.frames.happy],
			sleep: [...initialPet.frames.sleep],
		},
	}));
	const [activeFrame, setActiveFrame] = useState<PixelPetFrameName>("idle");
	const [tool, setTool] = useState<Tool>("pencil");
	const [mirrorX, setMirrorX] = useState(true);
	const [activeKey, setActiveKey] = useState<string>(() => Object.keys(initialPet.palette)[0] ?? "k");
	const [newColor, setNewColor] = useState("#6366f1");
	const [history, setHistory] = useState<Array<Record<PixelPetFrameName, string[]>>>([]);
	const [error, setError] = useState<string | null>(null);
	const [previewPaused, setPreviewPaused] = useState(false);
	const paintingRef = useRef(false);
	const importInputRef = useRef<HTMLInputElement | null>(null);

	const pushUndo = (): void => {
		setHistory(prev => [
			...prev.slice(-19),
			{
				idle: [...draft.frames.idle],
				working: [...draft.frames.working],
				happy: [...draft.frames.happy],
				sleep: [...draft.frames.sleep],
			},
		]);
	};

	const undo = (): void => {
		setHistory(prev => {
			if (prev.length === 0) return prev;
			const last = prev[prev.length - 1]!;
			setDraft(cur => ({ ...cur, frames: last }));
			return prev.slice(0, -1);
		});
	};

	const applyAt = (x: number, y: number, recordUndo: boolean): void => {
		if (recordUndo) pushUndo();
		setDraft(cur => {
			const rows = cur.frames[activeFrame];
			const ch = tool === "eraser" ? "." : activeKey;
			const nextRows =
				tool === "fill"
					? floodFill(rows, x, y, cur.width, cur.height, ch)
					: setPixelAt(rows, x, y, ch, mirrorX, cur.width);
			return {
				...cur,
				frames: { ...cur.frames, [activeFrame]: nextRows },
			};
		});
	};

	const addPaletteColor = (): void => {
		if (!isValidHexColor(newColor)) return;
		const used = new Set(Object.keys(draft.palette));
		const key = PALETTE_KEYS.split("").find(k => !used.has(k));
		if (!key) return;
		setDraft(cur => ({ ...cur, palette: { ...cur.palette, [key]: newColor } }));
		setActiveKey(key);
		setTool("pencil");
	};

	const updatePaletteColor = (key: string, hex: string): void => {
		if (!isValidHexColor(hex)) return;
		setDraft(cur => ({ ...cur, palette: { ...cur.palette, [key]: hex } }));
	};

	const copyIdleToActive = (): void => {
		if (activeFrame === "idle") return;
		pushUndo();
		setDraft(cur => ({
			...cur,
			frames: { ...cur.frames, [activeFrame]: [...cur.frames.idle] },
		}));
	};

	const clearFrame = (): void => {
		pushUndo();
		const blank = Array.from({ length: draft.height }, () => ".".repeat(draft.width));
		setDraft(cur => ({
			...cur,
			frames: { ...cur.frames, [activeFrame]: blank },
		}));
	};

	const exportJson = (): void => {
		const blob = new Blob([JSON.stringify(draft, null, 2)], { type: "application/json" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `${draft.name || "pixel-pet"}.json`;
		a.click();
		URL.revokeObjectURL(url);
	};

	const onImportFile = async (file: File): Promise<void> => {
		try {
			const parsed: unknown = JSON.parse(await file.text());
			const sanitized = sanitizePixelPet(parsed);
			if (!sanitized) {
				setError(isZh ? "JSON 格式无效，请检查像素宠物定义。" : "Invalid pixel pet JSON file.");
				return;
			}
			setError(null);
			setDraft({ ...sanitized, id: draft.id });
			setActiveKey(Object.keys(sanitized.palette)[0] ?? "k");
		} catch {
			setError(isZh ? "无法读取该 JSON 文件。" : "Could not parse JSON file.");
		}
	};

	const submit = (): void => {
		const clean = sanitizePixelPet({
			...draft,
			name: draft.name.trim() || (isZh ? "自定义像素宠" : "Custom Pixel Pet"),
		});
		if (!clean) {
			setError(isZh ? "请填写名称并至少保留一个有效像素色。" : "Please enter a name and valid palette.");
			return;
		}
		setError(null);
		onSave(clean);
	};

	return (
		<div className="gui-pixel-editor">
			<div className="gui-pixel-editor__top">
				<div className="gui-pixel-editor__meta">
					<input
						type="text"
						className="gui-input"
						value={draft.name}
						onChange={e => setDraft(cur => ({ ...cur, name: e.target.value }))}
						placeholder={isZh ? "宠物名称" : "Pet name"}
						aria-label={isZh ? "宠物名称" : "Pet name"}
					/>
					<input
						type="text"
						className="gui-input"
						value={draft.description}
						onChange={e => setDraft(cur => ({ ...cur, description: e.target.value }))}
						placeholder={isZh ? "简短描述（可选）" : "Short description (optional)"}
						aria-label={isZh ? "描述" : "Description"}
					/>
				</div>
				<div className="gui-pixel-editor__preview">
					<AnimatedPixelPet pet={draft} state={activeFrame} size={56} paused={previewPaused} />
					<AnimatedPixelPet pet={draft} state={activeFrame} size={26} paused={previewPaused} />
					<button
						type="button"
						className="gui-pixel-tool"
						onClick={() => setPreviewPaused(v => !v)}
						title={previewPaused ? (isZh ? "播放动画" : "Play preview") : isZh ? "暂停动画" : "Pause preview"}
						aria-label={
							previewPaused ? (isZh ? "播放动画" : "Play preview") : isZh ? "暂停动画" : "Pause preview"
						}
					>
						{previewPaused ? <Play size={12} /> : <Pause size={12} />}
					</button>
				</div>
			</div>

			<div className="gui-pixel-editor__bar">
				<div className="gui-pixel-editor__frames" role="tablist" aria-label={isZh ? "动画帧" : "Animation frames"}>
					{PIXEL_PET_FRAMES.map(frame => (
						<button
							key={frame}
							type="button"
							role="tab"
							aria-selected={activeFrame === frame}
							className={`gui-pixel-chip${activeFrame === frame ? " gui-pixel-chip--active" : ""}`}
							onClick={() => setActiveFrame(frame)}
						>
							{isZh ? FRAME_LABELS[frame].zh : FRAME_LABELS[frame].en}
						</button>
					))}
				</div>
				<div className="gui-pixel-editor__tools">
					<button
						type="button"
						className={`gui-pixel-tool${tool === "pencil" ? " gui-pixel-tool--active" : ""}`}
						onClick={() => setTool("pencil")}
						title={isZh ? "画笔" : "Pencil"}
						aria-label={isZh ? "画笔" : "Pencil"}
					>
						<Pencil size={13} />
					</button>
					<button
						type="button"
						className={`gui-pixel-tool${tool === "eraser" ? " gui-pixel-tool--active" : ""}`}
						onClick={() => setTool("eraser")}
						title={isZh ? "橡皮" : "Eraser"}
						aria-label={isZh ? "橡皮" : "Eraser"}
					>
						<Eraser size={13} />
					</button>
					<button
						type="button"
						className={`gui-pixel-tool${tool === "fill" ? " gui-pixel-tool--active" : ""}`}
						onClick={() => setTool("fill")}
						title={isZh ? "填充" : "Fill"}
						aria-label={isZh ? "填充" : "Fill"}
					>
						<PaintBucket size={13} />
					</button>
					<button
						type="button"
						className={`gui-pixel-tool${mirrorX ? " gui-pixel-tool--active" : ""}`}
						onClick={() => setMirrorX(v => !v)}
						title={isZh ? "左右对称" : "Mirror X"}
						aria-label={isZh ? "左右对称" : "Mirror X"}
					>
						<FlipHorizontal2 size={13} />
					</button>
					<button
						type="button"
						className="gui-pixel-tool"
						onClick={undo}
						disabled={history.length === 0}
						title={isZh ? "撤销" : "Undo"}
						aria-label={isZh ? "撤销" : "Undo"}
					>
						<Undo2 size={13} />
					</button>
					{activeFrame !== "idle" ? (
						<button
							type="button"
							className="gui-pixel-tool"
							onClick={copyIdleToActive}
							title={isZh ? "从待机帧复制" : "Copy from idle"}
							aria-label={isZh ? "从待机帧复制" : "Copy from idle"}
						>
							<Copy size={13} />
						</button>
					) : null}
					<button
						type="button"
						className="gui-pixel-tool"
						onClick={clearFrame}
						title={isZh ? "清空当前帧" : "Clear frame"}
						aria-label={isZh ? "清空当前帧" : "Clear frame"}
					>
						<Trash2 size={13} />
					</button>
				</div>
			</div>

			<div className="gui-pixel-editor__workspace">
				<div
					className="gui-pixel-canvas"
					style={{ gridTemplateColumns: `repeat(${draft.width}, 1fr)` }}
					onPointerUp={() => {
						paintingRef.current = false;
					}}
					onPointerLeave={() => {
						paintingRef.current = false;
					}}
				>
					{draft.frames[activeFrame].map((row, y) =>
						row.split("").map((ch, x) => {
							const color = ch === "." ? undefined : draft.palette[ch];
							return (
								<button
									key={`${x}-${y}`}
									type="button"
									className="gui-pixel-cell"
									style={color ? { backgroundColor: color } : undefined}
									aria-label={`${x},${y}`}
									onPointerDown={ev => {
										ev.preventDefault();
										paintingRef.current = true;
										applyAt(x, y, true);
									}}
									onPointerEnter={() => {
										if (paintingRef.current && tool !== "fill") {
											applyAt(x, y, false);
										}
									}}
								/>
							);
						}),
					)}
				</div>

				<div className="gui-pixel-palette">
					<div className="gui-pixel-palette__title">{isZh ? "调色板" : "Palette"}</div>
					<div className="gui-pixel-palette__swatches">
						{Object.entries(draft.palette).map(([key, hex]) => (
							<div
								key={key}
								className={`gui-pixel-swatch${activeKey === key && tool !== "eraser" ? " gui-pixel-swatch--active" : ""}`}
							>
								<button
									type="button"
									className="gui-pixel-swatch__btn"
									style={{ backgroundColor: hex }}
									onClick={() => {
										setActiveKey(key);
										if (tool === "eraser") setTool("pencil");
									}}
									title={`${hex} · ${isZh ? "点击选用" : "Select color"}`}
									aria-label={hex}
								/>
								<label className="gui-pixel-swatch__hex" title={isZh ? "点击修改颜色" : "Edit hex color"}>
									<span>{hex.toUpperCase()}</span>
									<input
										type="color"
										className="gui-pixel-swatch__picker"
										value={hex}
										aria-label={`${isZh ? "调整颜色" : "Edit color"} ${hex}`}
										onChange={e => updatePaletteColor(key, e.target.value)}
									/>
								</label>
							</div>
						))}
					</div>
					<div className="gui-pixel-palette__add">
						<input
							type="color"
							value={newColor}
							onChange={e => setNewColor(e.target.value)}
							aria-label={isZh ? "新颜色" : "New color"}
						/>
						<button type="button" className="gui-btn gui-btn--small" onClick={addPaletteColor}>
							{isZh ? "添加色块" : "Add"}
						</button>
					</div>
				</div>
			</div>

			{error ? (
				<p className="gui-pet-import-error" role="alert">
					{error}
				</p>
			) : null}

			<div className="gui-pixel-editor__foot">
				<div className="flex items-center gap-2">
					<button type="button" className="gui-btn gui-btn--small" onClick={exportJson}>
						<Download size={13} />
						<span>{isZh ? "导出 JSON" : "Export"}</span>
					</button>
					<button type="button" className="gui-btn gui-btn--small" onClick={() => importInputRef.current?.click()}>
						<Upload size={13} />
						<span>{isZh ? "导入 JSON" : "Import"}</span>
					</button>
					<input
						ref={importInputRef}
						type="file"
						accept=".json,application/json"
						className="hidden"
						onChange={e => {
							const file = e.target.files?.[0];
							if (file) void onImportFile(file);
							e.target.value = "";
						}}
					/>
					{canDelete && onDelete ? (
						<button type="button" className="gui-btn gui-btn--small" onClick={onDelete}>
							<Trash2 size={13} />
							<span>{isZh ? "删除" : "Delete"}</span>
						</button>
					) : null}
				</div>
				<div className="flex items-center gap-2">
					<button type="button" className="gui-btn" onClick={onCancel}>
						{isZh ? "取消" : "Cancel"}
					</button>
					<button type="button" className="gui-btn gui-btn-primary" onClick={submit}>
						{isZh ? "保存并应用" : "Save & Apply"}
					</button>
				</div>
			</div>
		</div>
	);
}
