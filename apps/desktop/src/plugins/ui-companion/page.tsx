import {
	type RpcClient,
	SearchField,
	Segmented,
	type SegmentedOption,
	SpotlightCard,
	t,
	type TranslationKey,
} from "@musepi/client-core";
import {
	applyCompanionDesign,
	buildCompanionDesignPackage,
	type CompanionDesignCandidate,
	type CompanionDesignError,
	companionDesignPackageId,
	companionDesignPrompt,
	type CompanionDesignUndo,
	parseCompanionDesignList,
	SVG_SET_PREVIEW_STATE,
	undoCompanionDesignApplication,
} from "@musepi/client-core/src/lib/companion-designs";
import { dispatchPetChanged, PET_CHANGED_EVENT } from "@musepi/client-core/src/lib/companion-events";
import { openNewChat } from "@musepi/client-core/src/lib/notification-nav";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { sanitizeSvg, SVG_MAX_BYTES_SINGLE, svgDataUrl, type SvgSanitizeError } from "@musepi/pi-utils/svg-sanitize";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { prefillComposer } from "../../lib/composer-prefill";
import { isRemoteWebBrowser } from "../../lib/web-gateway";
import { PetStageSettingsSection } from "./pet-stage-section";
import "@musepi/client-ui-composer/src/i18n-companion-style";
import {
	artFormatForPackage,
	BUILTIN_AORA_ART_ID,
	BUILTIN_SPRITE_PRESETS,
	BUILTIN_VECTOR_ART_ID,
	COMPANION_SCALE_MAX,
	COMPANION_SCALE_MIN,
	type CompanionArtDescriptor,
	companionArtForId,
	type CompanionArtFormat,
	companionArtId,
	companionArtIdForFormat,
	type CompanionCapsuleStyle,
	companionCapsuleStyle,
	companionEnabled,
	companionMicroReactionsEnabled,
	type CompanionPlacement,
	companionPlacement,
	companionPlacementShowsDesktop,
	companionScale,
	type CompanionState,
	companionSubagentMinisEnabled,
	loadSpritePackages,
	measureSpriteAtlas,
	measureSpriteSheet,
	saveSpritePackages,
	setCompanionArtFormat,
	setCompanionArtId,
	setCompanionCapsuleStyle,
	setCompanionMicroReactionsEnabled,
	setCompanionScale,
	setCompanionSubagentMinisEnabled,
	SPRITE_COLUMNS,
	SPRITE_CONTENT_TARGET_H,
	type SpriteAtlasGeometry,
	type SpriteAtlasState,
	type SpriteMood,
	type SpritePackage,
	type SpritePackageProvenance,
	SVG_SET_STATES,
	type SvgSetState,
} from "@musepi/client-core/src/lib/companion";
// The card previews (BuiltinCompanionArt's gloss/accessory) still read the
// decor record; the EDITING controls moved to general.tsx CompanionDecorSection.
import { BEAD_SIZE_MAX, BEAD_SIZE_MIN, clampBeadSize } from "@musepi/client-core/src/lib/companion-beads";
import {
	type CompanionDecor,
	companionDecor,
	setCompanionBead,
	setCompanionBeadSize,
	setCompanionBody,
} from "@musepi/client-core/src/lib/companion-decor";
import { PET_BODY_IDS } from "@musepi/client-core/src/lib/pet-bodies";
import {
	buildPixelPetDesignPrompt,
	BUILTIN_PIXEL_PETS,
	clonePixelPetAsCustom,
	compilePixelPetToSvgStates,
	createBlankPixelPet,
	deleteCustomPixelPet,
	findPixelPetById,
	loadCustomPixelPets,
	parsePixelPetFromText,
	type PixelPetDefinition,
	type PixelPetFrameName,
	type PixelPetSource,
	quantizeRgbaGridToPixelPet,
	upsertCustomPixelPet,
} from "@musepi/client-core/src/lib/pixel-pets";
import { AnimatedPixelPet } from "@musepi/client-ui-composer/src/composer/AnimatedPixelPet";
import { AoraAvatar } from "@musepi/client-ui-composer/src/composer/AoraAvatar";
import {
	BuiltinCompanionArt,
	CompanionArtBox,
	SpriteSheetArt,
	useCompanionDecor,
} from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { CompanionCapsule } from "@musepi/client-ui-composer/src/composer/CompanionCapsule";
import { PixelPetEditor } from "@musepi/client-ui-composer/src/composer/PixelPetEditor";
import { Button, GuiSelect, HeightMorph, Icon, Reveal } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";

/** Style picker: the mode gate that decides which creation paths the
 *  appearance section offers. Built per render so labels follow live locale. */
function companionStyleSegments(): SegmentedOption<CompanionArtFormat>[] {
	return [
		{ value: "vector", label: t("settings.petStyleVector") },
		{ value: "pixel", label: t("settings.petStylePixel") },
		{ value: "sprite", label: t("settings.petStyleSprite") },
	];
}

/** Desktop display style (W480): classic floating body / face-only capsule /
 *  Muse capsule with the associated bot's name. Only offered in desktop mode. */
function companionCapsuleSegments(): SegmentedOption<CompanionCapsuleStyle>[] {
	return [
		{ value: "classic", label: t("settings.petCapsuleClassic") },
		{ value: "pure", label: t("settings.petCapsulePure") },
		{ value: "muse", label: t("settings.petCapsuleMuse") },
	];
}

const CAPSULE_STYLE_HINT: Record<CompanionCapsuleStyle, TranslationKey> = {
	classic: "settings.petCapsuleClassicHint",
	pure: "settings.petCapsulePureHint",
	muse: "settings.petCapsuleMuseHint",
};

/** Agent companion (伙伴): master switch + display mode
 * (input / floating desktop pet) + appearance (drawing style first — vector
 * orb or spritesheet — then that style's presets and imports). Prefs are
 * renderer-local; the desktop pet window is driven through the Electron
 * bridge (pet-mode IPC). */
interface CompanionGridEntry {
	id: string;
	name: string;
	description: string;
	mode: CompanionArtFormat;
	src: string;
	width: number;
	height: number;
	format?: "sheet" | "atlas" | "svg" | "svgset";
	rows?: readonly number[];
	atlas?: SpriteAtlasGeometry;
	states?: Readonly<Record<string, SpriteAtlasState>>;
	svgStates?: Readonly<Record<string, string>>;
	contentH?: number;
	smooth?: boolean;
	provenance?: SpritePackageProvenance;
	pixelPet?: PixelPetDefinition;
	pixelSource?: PixelPetSource;
	/** Code-owned renderer instead of a spritesheet — `src`/`width`/`height`
	 *  are unused for these entries. */
	renderer?: "note" | "aora";
	source: "preset" | "user" | "agent";
}

const STUDIO_MOODS: ReadonlyArray<{ id: PixelPetFrameName; label: string; sprite: SpriteMood }> = [
	{ id: "idle", label: "待机", sprite: "rest" },
	{ id: "working", label: "工作中", sprite: "working" },
	{ id: "happy", label: "开心", sprite: "hover" },
	{ id: "sleep", label: "休眠", sprite: "waiting" },
];

const SVG_STATE_LABEL_KEY: Record<SvgSetState, TranslationKey> = {
	idle: "settings.agentDesignStateIdle",
	working: "settings.agentDesignStateWorking",
	waiting: "settings.agentDesignStateWaiting",
	failed: "settings.agentDesignStateFailed",
	running_left: "settings.agentDesignStateRunningLeft",
	running_right: "settings.agentDesignStateRunningRight",
	idle_random_1: "settings.agentDesignStateIdleRandom1",
	idle_random_2: "settings.agentDesignStateIdleRandom2",
};

function svgSetPreviewMood(state: SvgSetState): SpriteMood {
	if (state === "working") return "working";
	if (state === "waiting") return "waiting";
	if (state === "failed") return "error";
	if (state === "running_left" || state === "running_right") return "dragging";
	return "rest";
}

function svgSanitizeErrorMessage(error: SvgSanitizeError): TranslationKey {
	switch (error) {
		case "too-large":
			return "settings.petSvgTooLarge";
		case "invalid-dimensions":
			return "settings.petSvgBadDimensions";
		case "forbidden-element":
		case "forbidden-attribute":
		case "external-reference":
			return "settings.petSvgUnsafe";
		default:
			return "settings.petSvgInvalid";
	}
}

function isStorageError(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	return /quota|storage|exceeded/i.test(`${error.name} ${error.message}`);
}

type ImportedSpritePackage = Omit<SpritePackage, "width" | "height" | "rows" | "contentH" | "importedAt"> & {
	width?: number;
	height?: number;
	rows?: readonly number[];
	contentH?: number;
};

function completeSpritePackage(raw: ImportedSpritePackage, img: HTMLImageElement): SpritePackage | null {
	const width = img.naturalWidth;
	const height = img.naturalHeight;
	if (!width || !height) return null;
	const description = typeof raw.description === "string" && raw.description.trim() ? raw.description : undefined;
	if (raw.format === "atlas") {
		if (
			!raw.atlas ||
			!raw.states ||
			raw.atlas.frameWidth * raw.atlas.columns !== width ||
			raw.atlas.frameHeight * raw.atlas.rows !== height
		) {
			return null;
		}
		return {
			...raw,
			description,
			width,
			height,
			contentH: measureSpriteAtlas(img, raw.atlas).contentH,
			importedAt: Date.now(),
		};
	}
	const { rows, contentH } = measureSpriteSheet(img);
	return { ...raw, description, width, height, rows, contentH, importedAt: Date.now() };
}

/** One selectable companion card in the appearance grid: rest-frame
 *  thumbnail, name, truncated description; selected card gets the accent
 *  ring + check. Imported cards get a hover delete button (the delete lives
 *  on the card; stopPropagation keeps it from selecting). */
const BUILTIN_PIXEL_ENTRIES: readonly CompanionGridEntry[] = BUILTIN_PIXEL_PETS.map((p): CompanionGridEntry => {
	const compiled = compilePixelPetToSvgStates(p);
	return {
		id: p.id,
		name: p.name,
		description: p.description,
		mode: "pixel",
		src: compiled.spritesheet,
		width: p.width * 4,
		height: p.height * 4,
		format: "svgset",
		svgStates: compiled.svgStates,
		contentH: p.height * 4,
		smooth: false,
		pixelPet: p,
		pixelSource: p.source,
		source: "preset",
	};
});

export function CompanionCard({
	entry,
	selected,
	onSelect,
	onEdit,
	editLabel,
	onDelete,
}: {
	entry: CompanionGridEntry;
	selected: boolean;
	onSelect(): void;
	onEdit?(): void;
	editLabel?: string;
	onDelete?(): void;
}): ReactNode {
	const cardDecor = useCompanionDecor();
	const [activePreview, setActivePreview] = useState(false);
	return (
		<SpotlightCard
			className={`gui-pet-card${selected ? " gui-pet-card--selected" : ""}`}
			spotlightColor="color-mix(in oklab, var(--color-accent) 14%, transparent)"
		>
			<div
				role="radio"
				aria-checked={selected}
				tabIndex={0}
				onClick={onSelect}
				onPointerEnter={() => setActivePreview(true)}
				onPointerLeave={() => setActivePreview(false)}
				onFocus={() => setActivePreview(true)}
				onBlur={() => setActivePreview(false)}
				onKeyDown={e => {
					if (e.key === "Enter" || e.key === " ") {
						e.preventDefault();
						onSelect();
					}
				}}
			>
				<span className="gui-pet-card__thumb">
					{entry.mode === "vector" && entry.renderer === "aora" ? (
						<AoraAvatar size={48} still />
					) : entry.mode === "vector" && entry.renderer === "note" ? (
						<BuiltinCompanionArt
							mood="rest"
							body={cardDecor.body}
							gloss={cardDecor.gloss}
							accessory={cardDecor.accessory}
							bead={cardDecor.bead}
							beadSize={cardDecor.beadSize}
						/>
					) : entry.pixelPet ? (
						<AnimatedPixelPet
							pet={entry.pixelPet}
							state={selected ? "happy" : "idle"}
							size={48}
							paused={!selected && !activePreview}
						/>
					) : (
						<SpriteSheetArt
							mood="rest"
							src={entry.src}
							width={entry.width}
							height={entry.height}
							format={entry.format}
							rows={entry.rows}
							atlas={entry.atlas}
							states={entry.states}
							svgStates={entry.svgStates}
							contentH={entry.contentH}
							smooth={entry.smooth}
						/>
					)}
				</span>
				<span className="gui-pet-card__body">
					<span className="gui-pet-card__name">
						{entry.name}
						{entry.pixelSource === "musepi" && <span className="gui-pet-source-badge">MusePi</span>}
						{entry.pixelSource === "mit" && (
							<span className="gui-pet-source-badge gui-pet-source-badge--mit">MIT</span>
						)}
						{entry.provenance?.source === "agent" && (
							<span className="gui-badge" data-pet-agent-source="">
								{t("settings.agentDesignSource")}
							</span>
						)}
						{selected && <Icon name="check" className="gui-pet-card__check" />}
					</span>
					<span className="gui-pet-card__desc">{entry.description}</span>
				</span>
				{(onEdit || onDelete) && (
					<div className="gui-pet-card__actions">
						{onEdit && (
							<button
								type="button"
								className="gui-pet-card__edit"
								aria-label={editLabel ?? "编辑像素"}
								title={editLabel ?? "编辑像素"}
								onClick={e => {
									e.stopPropagation();
									onEdit();
								}}
							>
								<Icon name="edit" className="h-3.5 w-3.5" />
							</button>
						)}
						{onDelete && (
							<button
								type="button"
								className="gui-pet-card__delete"
								aria-label={t("settings.deletePet")}
								title={t("settings.deletePet")}
								onClick={e => {
									e.stopPropagation();
									onDelete();
								}}
							>
								<Icon name="delete-bin" className="h-3.5 w-3.5" />
							</button>
						)}
					</div>
				)}
			</div>
		</SpotlightCard>
	);
}

/** One pet from the petdex.dev search API (main-process trimmed shape). */
interface SpriteCatalogEntry {
	slug: string;
	displayName: string;
	description: string | null;
	spritesheetPath: string;
	zipUrl: string | null;
	soundUrl: string | null;
	featured: boolean;
	kind: string | null;
	vibes: string[];
}

/** Compact preview target width for market cards: the 64px thumb with
 *  8px horizontal padding, so a fully-fitted sprite is exactly 56px wide. */
const SPRITE_MARKET_THUMB_PX = 56;

/** One search result in the embedded petdex market: animated preview
 *  (remote spritesheet measured like a local import) + install button. */
export function CompanionMarketCard({
	entry,
	installed,
	installing,
	onInstall,
}: {
	entry: SpriteCatalogEntry;
	installed: boolean;
	installing: boolean;
	onInstall(): void;
}): ReactNode {
	const [meta, setMeta] = useState<{ width: number; height: number; rows: number[]; contentH: number } | null>(null);
	useEffect(() => {
		let alive = true;
		const img = new Image();
		img.src = entry.spritesheetPath;
		img.onload = () => {
			if (!alive) return;
			try {
				const { rows, contentH } = measureSpriteSheet(img);
				setMeta({ width: img.naturalWidth, height: img.naturalHeight, rows, contentH });
			} catch {
				setMeta(null);
			}
		};
		img.onerror = () => {};
		return () => {
			alive = false;
		};
	}, [entry.spritesheetPath]);
	// SpriteSheetArt normalizes to a 100px-tall body; shrink it to fit the
	// compact market thumb (frame ratios differ per pack, so scale per pack).
	const fit = meta
		? SPRITE_MARKET_THUMB_PX / ((meta.width / SPRITE_COLUMNS) * (SPRITE_CONTENT_TARGET_H / meta.contentH))
		: 1;
	return (
		<div className="gui-pet-market-card">
			<span className="gui-pet-market-card__thumb">
				{meta ? (
					<SpriteSheetArt
						mood="rest"
						src={entry.spritesheetPath}
						width={meta.width}
						height={meta.height}
						rows={meta.rows}
						contentH={meta.contentH}
						scale={fit}
					/>
				) : (
					<span className="gui-pet-market-card__loading" />
				)}
			</span>
			<span className="gui-pet-market-card__name">{entry.displayName}</span>
			{installed ? (
				<span className="gui-pet-market-card__installed">
					<Icon name="check" className="h-3 w-3" />
					{t("companion.petInstalled")}
				</span>
			) : (
				<Button size="xs" disabled={installing || !entry.zipUrl} onClick={onInstall}>
					{installing ? "…" : t("companion.petMarketInstall")}
				</Button>
			)}
		</div>
	);
}

/** Embedded petdex.dev market: debounced search (main-process IPC — the
 *  site sends no CORS headers), animated previews, one-click install
 *  (download zip → same unpack path as the local import). */
export function CompanionMarket({
	petdex,
	onInstalled,
}: {
	petdex: SpritePackage[];
	onInstalled(pkg: SpritePackage): void;
}): ReactNode {
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<SpriteCatalogEntry[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [installing, setInstalling] = useState<string | null>(null);
	// Petdex catalog search in-flight flag (the search effect + status line
	// both reference it — this state was dropped in a refactor, making the
	// search handler throw on first use).
	const [searching, setSearching] = useState(false);
	const searchRef = useRef(0);
	const runSearch = useCallback(async (q: string): Promise<void> => {
		const bridge = (
			window as unknown as {
				electronAPI?: { searchPetdex?(q: string): Promise<{ pets?: SpriteCatalogEntry[]; error?: string }> };
			}
		).electronAPI;
		if (!bridge?.searchPetdex) return;
		const seq = ++searchRef.current;
		setSearching(true);
		try {
			const res = await bridge.searchPetdex(q);
			if (seq !== searchRef.current) return;
			if (res?.error) {
				setError(res.error);
				setResults(null);
			} else {
				setResults(res?.pets ?? []);
				setError(null);
			}
		} catch (err) {
			if (seq !== searchRef.current) return;
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			if (seq === searchRef.current) setSearching(false);
		}
	}, []);
	// Debounced: instant on clear, 350ms while typing (search endpoint is
	// cheap but a keystroke-per-request fan-out is not).
	useEffect(() => {
		const timer = setTimeout(() => void runSearch(query.trim()), query.trim() ? 350 : 0);
		return () => clearTimeout(timer);
	}, [query, runSearch]);
	const install = async (entry: SpriteCatalogEntry): Promise<void> => {
		const bridge = (
			window as unknown as {
				electronAPI?: {
					installPetdexUrl?(
						zipUrl: string,
					): Promise<(SpritePackage & { width?: number; height?: number }) | { error: string } | null>;
				};
			}
		).electronAPI;
		if (!bridge?.installPetdexUrl || !entry.zipUrl) return;
		setInstalling(entry.slug);
		try {
			const raw = await bridge.installPetdexUrl(entry.zipUrl);
			if (!raw) return;
			if ("error" in raw) {
				setError(raw.error);
				return;
			}
			// Same measure path as the local import: the main process cannot
			// decode image dimensions, and SpriteSheetArt needs the real frame
			// size + per-row valid frame counts (empty padding columns).
			const img = new Image();
			img.src = raw.spritesheet;
			const { promise: decoded, resolve: resolveDecoded } = Promise.withResolvers<void>();
			img.onload = () => resolveDecoded();
			img.onerror = () => resolveDecoded();
			await decoded;
			const pkg = completeSpritePackage(raw, img);
			if (!pkg) {
				setError("invalid spritesheet geometry");
				return;
			}
			onInstalled(pkg);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setInstalling(null);
		}
	};
	return (
		<div className="gui-pet-market">
			<div className="gui-pet-market__head">
				<span className="gui-pet-group-label">{t("companion.petMarket")}</span>
				<SearchField
					className="gui-pet-market__search"
					value={query}
					onChange={setQuery}
					placeholder={t("companion.petMarketSearchPlaceholder")}
					ariaLabel={t("companion.petMarket")}
				/>
			</div>
			{error && <div className="gui-pet-market__error">{t("companion.petMarketError", { reason: error })}</div>}
			{searching && !results ? (
				<div className="gui-pet-market__status">{t("companion.petMarketSearching")}</div>
			) : null}
			{results && results.length === 0 && !searching ? (
				<div className="gui-pet-market__status">{t("companion.petMarketEmpty")}</div>
			) : null}
			{results && results.length > 0 && (
				<div className="gui-pet-market__grid">
					{results.map(p => (
						<CompanionMarketCard
							key={p.slug}
							entry={p}
							installed={petdex.some(x => x.id === p.slug)}
							installing={installing === p.slug}
							onInstall={() => void install(p)}
						/>
					))}
				</div>
			)}
		</div>
	);
}

/** The ball's gloss / accessory editing lives with the avatar-style cards in
 *  the appearance page (appearance.tsx CompanionDecorSection), where the pet
 *  preset previews it; this page keeps the pick + size + market concerns. */
export default function PetSettingsPage({ rpc }: { rpc?: RpcClient | null } = {}): ReactNode {
	const { confirm } = useConfirm();
	const [enabled, setEnabled] = useState<boolean>(() => companionEnabled());
	const [mode, setMode] = useState<CompanionPlacement>(() => companionPlacement());
	const showsDesktop = !isRemoteWebBrowser() && companionPlacementShowsDesktop(mode);
	const [selectedArtId, setSelectedPetId] = useState<string>(() => companionArtId());
	const [petdex, setPetdex] = useState<SpritePackage[]>(() => loadSpritePackages());
	const [customPixelPets, setCustomPixelPets] = useState<PixelPetDefinition[]>(() => loadCustomPixelPets());
	const [editingPixelPet, setEditingPixelPet] = useState<PixelPetDefinition | null>(null);
	const [lastEditingPixelPet, setLastEditingPixelPet] = useState<PixelPetDefinition | null>(null);
	const [editorSeedSeq, setEditorSeedSeq] = useState(0);
	const [studioMood, setStudioMood] = useState<PixelPetFrameName>("idle");
	const [pixelImportOpen, setPixelImportOpen] = useState(false);
	const [pixelPasteText, setPixelPasteText] = useState("");
	const [pixelPasteError, setPixelPasteError] = useState<string | null>(null);
	const [pixelRefError, setPixelRefError] = useState<string | null>(null);
	const pixelJsonInputRef = useRef<HTMLInputElement | null>(null);
	const pixelRefImgInputRef = useRef<HTMLInputElement | null>(null);

	const openPixelEditor = useCallback((pet: PixelPetDefinition) => {
		setPixelImportOpen(false);
		setPixelRefError(null);
		setEditingPixelPet(pet);
		setLastEditingPixelPet(pet);
		setEditorSeedSeq(s => s + 1);
	}, []);

	const onPixelJsonFilePicked = useCallback(async (file: File) => {
		setPixelPasteError(null);
		try {
			const raw = await file.text();
			const parsed = parsePixelPetFromText(raw);
			if (!parsed) {
				setPixelPasteError("未识别出有效的像素宠物 JSON，请检查包含 palette 与 4 个等长 frames。");
				return;
			}
			const next = upsertCustomPixelPet(parsed);
			setCustomPixelPets(next);
			setPixelPasteText("");
			setPixelImportOpen(false);
			setSelectedPetId(parsed.id);
			setCompanionArtId(parsed.id);
			setLastUndo(null);
			setTrialDesignId(null);
			dispatchPetChanged();
		} catch {
			setPixelPasteError("读取 JSON 文件失败，请确认文件编码为 UTF-8。");
		} finally {
			if (pixelJsonInputRef.current) pixelJsonInputRef.current.value = "";
		}
	}, []);

	const onPixelRefImagePicked = useCallback(
		async (file: File) => {
			setPixelRefError(null);
			try {
				const bitmap = await createImageBitmap(file);
				const w = Math.min(256, Math.max(16, bitmap.width));
				const h = Math.min(256, Math.max(14, bitmap.height));
				const canvas = document.createElement("canvas");
				canvas.width = w;
				canvas.height = h;
				const ctx = canvas.getContext("2d");
				if (!ctx) throw new Error("canvas unavailable");
				ctx.drawImage(bitmap, 0, 0, w, h);
				bitmap.close?.();
				const img = ctx.getImageData(0, 0, w, h);
				const baseName = file.name.replace(/\.[^.]+$/, "").slice(0, 16) || "参考图像素宠物";
				const draft = quantizeRgbaGridToPixelPet(img.data, w, h, { name: baseName, maxColors: 4 });
				if (!draft) {
					setPixelRefError("参考图未能识别出前景轮廓，请换一张背景更简洁的图片。");
					return;
				}
				openPixelEditor(draft);
			} catch {
				setPixelRefError("读取参考图失败，请确认是常见图片格式（PNG / JPG / WebP）。");
			} finally {
				if (pixelRefImgInputRef.current) pixelRefImgInputRef.current.value = "";
			}
		},
		[openPixelEditor],
	);
	const [microReactions, setMicroReactions] = useState<boolean>(() => companionMicroReactionsEnabled());
	const [subagentMinis, setSubagentMinis] = useState<boolean>(() => companionSubagentMinisEnabled());
	const [sizeScale, setSizeScale] = useState<number>(() => companionScale());
	const [decor, setDecor] = useState<CompanionDecor>(() => companionDecor());
	// The decor record (gloss/accessory/body/…) is shared with the appearance
	// page's decor section and the floating pet — re-resolve on the same
	// broadcasts those surfaces fire so the previews never show a stale pick.
	useEffect(() => {
		const refresh = (): void => setDecor(companionDecor());
		window.addEventListener(PET_CHANGED_EVENT, refresh);
		window.addEventListener("storage", refresh);
		return () => {
			window.removeEventListener(PET_CHANGED_EVENT, refresh);
			window.removeEventListener("storage", refresh);
		};
	}, []);
	const [dock, setDock] = useState<boolean>(() => localStorage.getItem("musepi-gui-pet-dock") === "1");
	const [petClickPoint, setPetClickPoint] = useState<boolean>(
		() => localStorage.getItem("musepi-gui-pet-click-point") !== "0",
	);
	const [pointShortcut, setPointShortcut] = useState<{
		enabled: boolean;
		accelerator: string;
		presets: string[];
		conflict: boolean;
	}>({
		enabled: true,
		accelerator: "Alt+Space",
		presets: ["Alt+Space", "Control+Alt+Space", "Alt+Shift+Space"],
		conflict: false,
	});
	useEffect(() => {
		const api = (
			window as unknown as {
				electronAPI?: {
					getPointShortcutState?(): Promise<{
						enabled: boolean;
						accelerator: string;
						presets: string[];
						conflict: boolean;
					}>;
				};
			}
		).electronAPI;
		if (!api?.getPointShortcutState) return;
		void api
			.getPointShortcutState()
			.then(state => {
				if (state && Array.isArray(state.presets)) setPointShortcut(state);
			})
			.catch(() => {});
	}, []);
	const updatePointShortcut = (patch: { enabled?: boolean; accelerator?: string }): void => {
		setPointShortcut(prev => ({ ...prev, ...patch }));
		const api = (
			window as unknown as {
				electronAPI?: {
					setPointShortcutConfig?(cfg: { enabled?: boolean; accelerator?: string }): Promise<{
						enabled: boolean;
						accelerator: string;
						presets: string[];
						conflict: boolean;
					}>;
				};
			}
		).electronAPI;
		if (!api?.setPointShortcutConfig) return;
		void api
			.setPointShortcutConfig(patch)
			.then(next => {
				if (next && Array.isArray(next.presets)) setPointShortcut(next);
			})
			.catch(() => {});
	};
	const [capsuleStyle, setCapsuleStyle] = useState<CompanionCapsuleStyle>(() => companionCapsuleStyle());
	const [importing, setImporting] = useState(false);
	const [importError, setImportError] = useState<string | null>(null);
	const [expanded, setExpanded] = useState(true);
	// ── Agent design candidates（W556）──────────────────────────────────
	const [designs, setDesigns] = useState<CompanionDesignCandidate[]>([]);
	const [designErrors, setDesignErrors] = useState<CompanionDesignError[]>([]);
	const [designsLoaded, setDesignsLoaded] = useState(false);
	const [designsUnavailable, setDesignsUnavailable] = useState(false);
	const [designsLoading, setDesignsLoading] = useState(false);
	const [trialDesignId, setTrialDesignId] = useState<string | null>(null);
	const [trialState, setTrialState] = useState<SvgSetState>("idle");
	const [lastUndo, setLastUndo] = useState<CompanionDesignUndo | null>(null);
	const [designError, setDesignError] = useState<string | null>(null);
	const [designBusy, setDesignBusy] = useState<string | null>(null);
	const [promptOpen, setPromptOpen] = useState(false);
	const [designBrief, setDesignBrief] = useState("");
	const [designName, setDesignName] = useState("");
	const [designStyle, setDesignStyle] = useState("");
	const [designPalette, setDesignPalette] = useState("");
	const [promptCopied, setPromptCopied] = useState(false);
	const commit = (): void => {
		dispatchPetChanged();
	};
	const setPref = (key: "musepi-gui-pet" | "musepi-gui-pet-mode" | "musepi-gui-pet-id", value: string): void => {
		localStorage.setItem(key, value);
		commit();
	};
	const pickPet = (id: string): void => {
		setSelectedPetId(id);
		setCompanionArtId(id);
		setLastUndo(null);
		setTrialDesignId(null);
		commit();
	};
	// Derived from the resolved selection, not tracked separately: picking a
	// pet of the other mode moves the style with it.
	const style = companionArtForId(selectedArtId).mode;
	const pickStyle = (mode: CompanionArtFormat): void => {
		setCompanionArtFormat(mode);
		setSelectedPetId(companionArtId());
		setLastUndo(null);
		setTrialDesignId(null);
		if (mode !== "pixel") {
			setPixelImportOpen(false);
			setEditingPixelPet(null);
		}
		commit();
	};
	const pickCapsuleStyle = (next: CompanionCapsuleStyle): void => {
		setCapsuleStyle(next);
		setCompanionCapsuleStyle(next);
		commit();
	};

	const refreshDesigns = useCallback(async (): Promise<void> => {
		if (!rpc) {
			setDesignsUnavailable(true);
			return;
		}
		setDesignsLoading(true);
		try {
			const raw = await rpc.request<unknown>("companion.designList", {});
			const parsed = parseCompanionDesignList(raw);
			setDesigns(parsed.designs);
			setDesignErrors(parsed.errors ?? []);
			setDesignsUnavailable(false);
		} catch (err) {
			// An older daemon predating companion.designList hides the section
			// instead of breaking the companion settings page.
			console.error("[pet] companion.designList failed:", err);
			setDesignsUnavailable(true);
			setDesigns([]);
			setDesignErrors([]);
		} finally {
			setDesignsLoaded(true);
			setDesignsLoading(false);
		}
	}, [rpc]);

	useEffect(() => {
		void refreshDesigns();
	}, [refreshDesigns]);

	const trialDesign = trialDesignId ? (designs.find(design => design.id === trialDesignId) ?? null) : null;
	const trialPackage = useMemo(() => (trialDesign ? buildCompanionDesignPackage(trialDesign) : null), [trialDesign]);
	const previewArt: CompanionArtDescriptor = trialPackage
		? { mode: "vector", kind: "petdex", pkg: trialPackage }
		: companionArtForId(selectedArtId);
	const previewState: CompanionState | null = trialDesign ? SVG_SET_PREVIEW_STATE[trialState] : null;
	const previewMood: SpriteMood = trialDesign ? svgSetPreviewMood(trialState) : "rest";
	const designPromptText = companionDesignPrompt({
		brief: designBrief,
		name: designName,
		style: designStyle,
		palette: designPalette,
	});

	const applyDesign = async (design: CompanionDesignCandidate): Promise<void> => {
		if (designBusy) return;
		setDesignError(null);
		const pkgId = companionDesignPackageId(design.id);
		if (selectedArtId !== pkgId) {
			const ok = await confirm(t("settings.agentDesignConfirmReplace"), undefined, {
				body: t("settings.agentDesignConfirmReplaceBody", { name: design.name }),
			});
			if (!ok) return;
		}
		setDesignBusy(design.id);
		try {
			const result = applyCompanionDesign(design);
			setPetdex(result.packages);
			setSelectedPetId(result.pkg.id);
			setLastUndo(result.undo);
			setTrialDesignId(null);
			setExpanded(true);
		} catch (err) {
			console.error("[pet] apply design failed:", err);
			setDesignError(t(isStorageError(err) ? "settings.petStorageFull" : "settings.agentDesignApplyFailed"));
		} finally {
			setDesignBusy(null);
		}
	};

	const undoDesignApply = async (): Promise<void> => {
		if (!lastUndo || designBusy) return;
		setDesignError(null);
		try {
			undoCompanionDesignApplication(lastUndo);
			setPetdex(loadSpritePackages());
			setSelectedPetId(companionArtId());
			setLastUndo(null);
		} catch (err) {
			console.error("[pet] undo design apply failed:", err);
			setDesignError(t(isStorageError(err) ? "settings.petStorageFull" : "settings.agentDesignApplyFailed"));
		}
	};

	const copyDesignPrompt = async (): Promise<void> => {
		try {
			await navigator.clipboard?.writeText(designPromptText);
			setPromptCopied(true);
		} catch {
			setPromptCopied(false);
		}
	};
	const importPetdex = async (): Promise<void> => {
		const electronAPI = (
			window as unknown as {
				electronAPI?: {
					importPetdex?(): Promise<
						(SpritePackage & { width?: number; height?: number }) | { error: string } | null
					>;
				};
			}
		).electronAPI;
		if (!electronAPI?.importPetdex) {
			// Browser/absent bridge — nothing to pick from yet.
			return;
		}
		setImporting(true);
		setImportError(null);
		try {
			const raw = await electronAPI.importPetdex();
			await applyImportedPet(raw);
		} finally {
			setImporting(false);
		}
	};
	const importCodexPet = async (): Promise<void> => {
		const electronAPI = (
			window as unknown as {
				electronAPI?: {
					importCodexPet?(): Promise<
						(SpritePackage & { width?: number; height?: number }) | { error: string } | null
					>;
				};
			}
		).electronAPI;
		if (!electronAPI?.importCodexPet) {
			// Browser/absent bridge — nothing to pick from yet.
			return;
		}
		setImporting(true);
		setImportError(null);
		try {
			const raw = await electronAPI.importCodexPet();
			await applyImportedPet(raw);
		} finally {
			setImporting(false);
		}
	};
	const applyImportedPet = async (
		raw: (SpritePackage & { width?: number; height?: number }) | { error: string } | null,
	): Promise<void> => {
		if (!raw) return;
		if ("error" in raw) {
			console.error("[pet] import failed:", raw.error);
			setImportError(t("settings.petImportFailed"));
			return;
		}
		// The main process cannot decode image dimensions — measure the
		// spritesheet here (SpriteSheetArt needs real frame size + the
		// per-row valid frame counts to skip empty padding columns).
		const img = new Image();
		img.src = raw.spritesheet;
		const { promise: decoded, resolve: resolveDecoded } = Promise.withResolvers<void>();
		img.onload = () => resolveDecoded();
		img.onerror = () => resolveDecoded();
		await decoded;
		const pkg = completeSpritePackage(raw, img);
		if (!pkg) {
			console.error("[pet] invalid spritesheet geometry");
			setImportError(t("settings.petImportFailed"));
			return;
		}
		const next = [...petdex.filter(p => p.id !== pkg.id), pkg];
		try {
			saveSpritePackages(next);
		} catch (err) {
			console.error("[pet] saving imported package failed:", err);
			setImportError(t(isStorageError(err) ? "settings.petStorageFull" : "settings.petImportFailed"));
			return;
		}
		setPetdex(next);
		setLastUndo(null);
		pickPet(pkg.id);
		setExpanded(true);
	};
	const removePet = (id: string): void => {
		const next = petdex.filter(p => p.id !== id);
		try {
			saveSpritePackages(next);
		} catch (err) {
			console.error("[pet] removing package failed:", err);
			setImportError(t("settings.petStorageFull"));
			return;
		}
		setPetdex(next);
		setLastUndo(null);
		if (selectedArtId === id) {
			pickPet(companionArtIdForFormat(style));
		}
	};
	// ── User SVG import (2026-09-20) ────────────────────────────────────
	// A single vector file becomes a one-frame companion: stored as a
	// petdex package with format "svg" (no 8×9 frame grid), so the grid,
	// the trigger, the composer and the desktop pet all render it through
	// the existing SpriteSheetArt path with the mood transform row intact.
	// Renderer-side on purpose — no main-process dialog hop; the file
	// never leaves this window.
	const svgInputRef = useRef<HTMLInputElement | null>(null);
	const importSvgPet = (): void => {
		const input = svgInputRef.current;
		if (!input) return;
		// Reset so picking the same file twice still fires onChange.
		input.value = "";
		input.click();
	};
	const importSvgSize = SVG_MAX_BYTES_SINGLE;
	const onSvgPicked = async (file: File): Promise<void> => {
		setImporting(true);
		setImportError(null);
		try {
			if (file.size > importSvgSize) {
				console.error("[pet] svg too large:", file.size);
				setImportError(t("settings.petSvgTooLarge"));
				return;
			}
			const text = await file.text();
			// Sanitize through the shared allowlist before the SVG can become a
			// data URL/package; active content or malformed XML is rejected with
			// a specific message rather than silently stored.
			const sanitized = sanitizeSvg(text, { maxBytes: importSvgSize });
			if (!sanitized.ok) {
				console.error("[pet] svg rejected:", sanitized.error, sanitized.detail);
				setImportError(t(svgSanitizeErrorMessage(sanitized.error)));
				return;
			}
			const dataUrl = svgDataUrl(sanitized.svg);
			// The sanitizer already resolved width/height (explicit numeric
			// attributes or the viewBox fallback) and normalized them onto the
			// root, so importing does not depend on an asynchronous Image decode.
			const width = sanitized.width;
			const height = sanitized.height;
			if (!width || !height) {
				console.error("[pet] svg has no resolvable size");
				setImportError(t("settings.petSvgBadDimensions"));
				return;
			}
			const pkg: SpritePackage = {
				id: `svg-${Date.now()}`,
				displayName: file.name.replace(/\.svg$/i, "") || "SVG",
				spritesheet: dataUrl,
				width,
				height,
				format: "svg",
				rows: [1],
				contentH: height,
				smooth: true,
				importedAt: Date.now(),
				provenance: { source: "user" },
			};
			const next = [...petdex.filter(p => p.id !== pkg.id), pkg];
			try {
				saveSpritePackages(next);
			} catch (err) {
				console.error("[pet] saving svg package failed:", err);
				setImportError(t(isStorageError(err) ? "settings.petStorageFull" : "settings.petImportFailed"));
				return;
			}
			setPetdex(next);
			setLastUndo(null);
			pickPet(pkg.id);
			setExpanded(true);
		} finally {
			setImporting(false);
		}
	};
	const isDesktopShell =
		typeof (window as unknown as { electronAPI?: { importPetdex?: unknown } }).electronAPI?.importPetdex ===
		"function";
	// Preset names/descriptions are i18n keys (English source strings,
	// localized via peer-client zh-CN); imported packages keep their own
	// pet.json text.
	// The hand-drawn sphere leads the preset grid (it is the default), then
	// the AI-generated sheet presets.
	const builtinSvgEntry: CompanionGridEntry = {
		id: BUILTIN_VECTOR_ART_ID,
		name: t("settings.builtinPet"),
		description: t("settings.builtinPetDescription"),
		mode: "vector",
		src: "",
		width: 0,
		height: 0,
		renderer: "note",
		source: "preset",
	};
	const presetEntries: CompanionGridEntry[] = [
		builtinSvgEntry,
		{
			id: BUILTIN_AORA_ART_ID,
			name: t("settings.aoraPet"),
			description: t("settings.aoraPetDescription"),
			mode: "vector",
			src: "",
			width: 0,
			height: 0,
			renderer: "aora",
			source: "preset",
		},
		...BUILTIN_SPRITE_PRESETS.map((p): CompanionGridEntry => ({
			id: p.id,
			name: t(p.displayName as TranslationKey),
			description: t(p.description as TranslationKey),
			mode: "sprite",
			src: p.spritesheetPath,
			width: p.width,
			height: p.height,
			rows: p.rows,
			contentH: p.contentH,
			smooth: p.smooth,
			source: "preset",
		})),
		...BUILTIN_PIXEL_ENTRIES,
	];
	const customPixelEntries: CompanionGridEntry[] = useMemo(
		() =>
			customPixelPets.map(p => {
				const compiled = compilePixelPetToSvgStates(p);
				return {
					id: p.id,
					name: p.name,
					description: p.description,
					mode: "pixel",
					src: compiled.spritesheet,
					width: p.width * 4,
					height: p.height * 4,
					format: "svgset",
					svgStates: compiled.svgStates,
					contentH: p.height * 4,
					smooth: false,
					pixelPet: p,
					pixelSource: "custom",
					source: "user",
				};
			}),
		[customPixelPets],
	);
	const userEntries: CompanionGridEntry[] = [
		...customPixelEntries,
		...petdex.map(p => ({
			id: p.id,
			name: p.displayName,
			description: p.description ?? "",
			mode: artFormatForPackage(p),
			src: p.spritesheet,
			width: p.width,
			height: p.height,
			format: p.format,
			rows: p.rows,
			atlas: p.atlas,
			states: p.states,
			svgStates: p.svgStates,
			contentH: p.contentH,
			smooth: p.smooth,
			provenance: p.provenance,
			source: "user" as const,
		})),
	];
	const userEntriesForStyle = userEntries.filter(e => e.mode === style);
	const presetEntriesForStyle = presetEntries.filter(e => e.mode === style);
	const allEntries = [...userEntries, ...presetEntries];
	const selectedEntry = allEntries.find(e => e.id === selectedArtId) ?? null;
	return (
		<>
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.petSectionDisplay")}</div>
				{enabled && selectedEntry && (
					<div className="gui-pet-studio" data-pet-studio="">
						<div className="gui-pet-studio__stage">
							<div className="gui-pet-studio__canvas" aria-hidden="true">
								{selectedEntry.mode === "vector" && selectedEntry.renderer === "aora" ? (
									<AoraAvatar size={52} still={false} />
								) : selectedEntry.mode === "vector" && selectedEntry.renderer === "note" ? (
									<BuiltinCompanionArt
										mood={STUDIO_MOODS.find(m => m.id === studioMood)?.sprite ?? "rest"}
										gloss={decor.gloss}
										accessory={decor.accessory}
										body={decor.body}
										bead={decor.bead}
										beadSize={decor.beadSize}
									/>
								) : selectedEntry.pixelPet ? (
									<AnimatedPixelPet pet={selectedEntry.pixelPet} state={studioMood} size={56} />
								) : (
									<SpriteSheetArt
										mood={STUDIO_MOODS.find(m => m.id === studioMood)?.sprite ?? "rest"}
										src={selectedEntry.src}
										width={selectedEntry.width}
										height={selectedEntry.height}
										format={selectedEntry.format}
										rows={selectedEntry.rows}
										atlas={selectedEntry.atlas}
										states={selectedEntry.states}
										svgStates={selectedEntry.svgStates}
										contentH={selectedEntry.contentH}
										smooth={selectedEntry.smooth}
									/>
								)}
							</div>
							<div className="gui-pet-studio__meta">
								<span className="gui-pet-studio__title">
									{selectedEntry.name}
									{selectedEntry.pixelSource === "musepi" && (
										<span className="gui-pet-source-badge">MusePi</span>
									)}
									{selectedEntry.pixelSource === "mit" && (
										<span className="gui-pet-source-badge gui-pet-source-badge--mit">MIT</span>
									)}
								</span>
								<span className="gui-pet-studio__desc">{selectedEntry.description}</span>
							</div>
						</div>
						<div className="gui-pet-studio__moods" role="group" aria-label="预览状态">
							{STUDIO_MOODS.map(m => (
								<button
									key={m.id}
									type="button"
									className={`gui-pixel-chip${studioMood === m.id ? " gui-pixel-chip--active" : ""}`}
									aria-pressed={studioMood === m.id}
									onClick={() => setStudioMood(m.id)}
								>
									{m.label}
								</button>
							))}
						</div>
					</div>
				)}
				<div className="gui-settings-group-card">
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("settings.showAgentCompanion")}</div>
							<div className="gui-settings-row-desc">{t("settings.showAgentCompanionDescription")}</div>
						</div>
						<Switch
							checked={enabled}
							ariaLabel={t("settings.showAgentCompanion")}
							onChange={next => {
								setEnabled(next);
								setPref("musepi-gui-pet", next ? "1" : "0");
							}}
						/>
					</div>
					{enabled && (
						<>
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">输入与工作流微反应</div>
									<div className="gui-settings-row-desc">
										输入标点（?/!）、发送、复制代码或任务完成时播放轻量短暂动作，不写入持久状态。
									</div>
								</div>
								<Switch
									checked={microReactions}
									ariaLabel="输入与工作流微反应"
									onChange={next => {
										setMicroReactions(next);
										setCompanionMicroReactionsEnabled(next);
									}}
								/>
							</div>
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">子代理迷你伴随</div>
									<div className="gui-settings-row-desc">
										主伙伴以外的额外指示：并发运行子代理时，在输入框边缘排开迷你像素分身（默认关闭）。
									</div>
								</div>
								<Switch
									checked={subagentMinis}
									ariaLabel="子代理迷你伴随"
									onChange={next => {
										setSubagentMinis(next);
										setCompanionSubagentMinisEnabled(next);
									}}
								/>
							</div>
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("settings.petSize")}</div>
									<div className="gui-settings-row-desc">{t("settings.petSizeDescription")}</div>
								</div>
								<div className="flex items-center gap-2">
									<input
										type="range"
										min={COMPANION_SCALE_MIN}
										max={COMPANION_SCALE_MAX}
										step={1}
										value={Math.round(sizeScale * 100)}
										className="gui-range"
										onChange={e => {
											const v = Number(e.target.value);
											setSizeScale(v / 100);
											setCompanionScale(v);
											commit();
										}}
										aria-label={t("settings.petSize")}
									/>
									<span className="w-10 text-right text-[12.5px] tabular-nums text-[var(--color-text-muted)]">
										{Math.round(sizeScale * 100)}%
									</span>
								</div>
							</div>
							{!isRemoteWebBrowser() && (
								<div className="gui-settings-row">
									<div>
										<div className="gui-settings-row-label">{t("settings.displayPosition")}</div>
										<div className="gui-settings-row-desc">{t("settings.displayPositionDescription")}</div>
									</div>
									<GuiSelect
										className="gui-input gui-pet-mode-select"
										value={mode}
										onChange={v => {
											const next = v as CompanionPlacement;
											setMode(next);
											setPref("musepi-gui-pet-mode", next);
										}}
										ariaLabel={t("settings.displayPosition")}
										options={[
											{ value: "input", label: t("settings.petDisplayInput") },
											{ value: "desktop", label: t("settings.petDisplayDesktop") },
											{ value: "both", label: t("settings.petDisplayBoth") },
										]}
									/>
								</div>
							)}
							{showsDesktop && (
								<>
									<div className="gui-settings-row gui-pet-capsule-row" data-pet-capsule-setting>
										<div>
											<div className="gui-settings-row-label">{t("settings.petCapsuleStyle")}</div>
											<div className="gui-settings-row-desc">{t("settings.petCapsuleStyleDescription")}</div>
										</div>
										<div className="gui-pet-capsule-control">
											<Segmented
												ariaLabel={t("settings.petCapsuleStyle")}
												value={capsuleStyle}
												options={companionCapsuleSegments()}
												onChange={pickCapsuleStyle}
											/>
										</div>
									</div>
									<div className="gui-settings-row">
										<div>
											<div className="gui-settings-row-label">{t("settings.dockScreenEdge")}</div>
											<div className="gui-settings-row-desc">{t("settings.dockScreenEdgeDescription")}</div>
										</div>
										<Switch
											checked={dock}
											ariaLabel={t("settings.dockScreenEdge")}
											onChange={next => {
												setDock(next);
												localStorage.setItem("musepi-gui-pet-dock", next ? "1" : "0");
												commit();
												const api = (
													window as unknown as {
														electronAPI?: { setPetDock?(v: boolean): Promise<unknown> };
													}
												).electronAPI;
												void api?.setPetDock?.(next);
											}}
										/>
									</div>
									<div className="gui-settings-row">
										<div>
											<div className="gui-settings-row-label">{t("settings.petClickPointChat")}</div>
											<div className="gui-settings-row-desc">
												{t("settings.petClickPointChatDescription")}
											</div>
										</div>
										<Switch
											checked={petClickPoint}
											ariaLabel={t("settings.petClickPointChat")}
											onChange={next => {
												setPetClickPoint(next);
												localStorage.setItem("musepi-gui-pet-click-point", next ? "1" : "0");
												commit();
											}}
										/>
									</div>
									<div className="gui-settings-row">
										<div>
											<div className="gui-settings-row-label">{t("settings.pointChatShortcut")}</div>
											<div className="gui-settings-row-desc">
												{t("settings.pointChatShortcutDescription")}
											</div>
										</div>
										<Switch
											checked={pointShortcut.enabled}
											ariaLabel={t("settings.pointChatShortcut")}
											onChange={next => updatePointShortcut({ enabled: next })}
										/>
									</div>
									<Reveal open={pointShortcut.enabled}>
										<div className="gui-settings-row">
											<div>
												<div className="gui-settings-row-label">{t("settings.pointChatShortcutKey")}</div>
												{pointShortcut.conflict && (
													<div className="gui-settings-row-desc" role="alert">
														{t("settings.pointChatShortcutConflict")}
													</div>
												)}
											</div>
											<GuiSelect
												className="gui-input gui-pet-mode-select"
												value={pointShortcut.accelerator}
												onChange={v => updatePointShortcut({ accelerator: v })}
												ariaLabel={t("settings.pointChatShortcutKey")}
												options={pointShortcut.presets.map(preset => ({
													value: preset,
													label: preset.replace("Control+", "Ctrl+"),
												}))}
											/>
										</div>
									</Reveal>
								</>
							)}
						</>
					)}
				</div>
				{enabled && showsDesktop && (
					<div
						className={`gui-pet-capsule-preview gui-pet-capsule-preview--${capsuleStyle}`}
						data-pet-capsule-preview
						data-capsule-style={capsuleStyle}
						data-agent-design-trial-preview={trialDesign?.id}
						data-agent-design-trial-state={trialDesign ? trialState : undefined}
					>
						<div className="gui-pet-capsule-preview__stage" aria-hidden="true">
							{capsuleStyle === "classic" ? (
								<div className="gui-pet-capsule-preview__classic">
									<span className="gui-pet-capsule-preview__art">
										{trialDesign ? (
											<SpriteSheetArt
												mood={previewMood}
												state={previewState}
												direction={trialState === "running_right" ? "right" : "left"}
												src={trialDesign.states.idle!}
												width={trialDesign.width}
												height={trialDesign.height}
												format="svgset"
												svgStates={trialDesign.states}
												contentH={trialDesign.height}
												smooth
											/>
										) : selectedEntry?.renderer === "aora" ? (
											<AoraAvatar size={42} still />
										) : selectedEntry &&
										  (selectedEntry.mode !== "vector" || selectedEntry.renderer !== "note") ? (
											<SpriteSheetArt
												mood="rest"
												src={selectedEntry.src}
												width={selectedEntry.width}
												height={selectedEntry.height}
												format={selectedEntry.format}
												rows={selectedEntry.rows}
												atlas={selectedEntry.atlas}
												states={selectedEntry.states}
												svgStates={selectedEntry.svgStates}
												contentH={selectedEntry.contentH}
												smooth={selectedEntry.smooth}
											/>
										) : (
											<BuiltinCompanionArt
												mood="rest"
												gloss={decor.gloss}
												accessory={decor.accessory}
												body={decor.body}
												bead={decor.bead}
												beadSize={decor.beadSize}
											/>
										)}
									</span>
									<span className="gui-pet-capsule-preview__bar">
										<i />
										<i />
										<i />
									</span>
								</div>
							) : (
								<CompanionCapsule
									kind={capsuleStyle}
									art={previewArt}
									name={trialDesign?.name ?? selectedEntry?.name ?? t("settings.builtinPet")}
									mood={previewMood}
									state={previewState}
									gloss={decor.gloss}
									accessory={decor.accessory}
									body={decor.body}
									bead={decor.bead}
									beadSize={decor.beadSize}
								/>
							)}
						</div>
						<div className="gui-pet-capsule-preview__meta">
							<span className="gui-pet-capsule-preview__label">{t("settings.petCapsulePreview")}</span>
							<span className="gui-pet-capsule-preview__hint">{t(CAPSULE_STYLE_HINT[capsuleStyle])}</span>
						</div>
					</div>
				)}
			</div>
			{enabled && <PetStageSettingsSection customPets={customPixelPets} />}
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.petSectionLook")}</div>
				{enabled && (
					<>
						<div className="gui-settings-group-card">
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("settings.petStyle")}</div>
									<div className="gui-settings-row-desc">{t("settings.petStyleDescription")}</div>
								</div>
								<Segmented
									ariaLabel={t("settings.petStyle")}
									value={style}
									options={companionStyleSegments()}
									onChange={mode => pickStyle(mode)}
								/>
							</div>
							{/* Appearance: header row with refresh +
							 * import, a trigger showing the selected pet, and an
							 * expandable preset grid grouped 预设 / 已导入. */}
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("settings.companionAppearance")}</div>
									<div className="gui-settings-row-desc">{t("settings.companionAppearanceDescription")}</div>
								</div>
								<div className="flex items-center gap-2">
									<div key={style} className="gui-pet-actions-swap">
										{style === "sprite" && (
											<>
												<Button
													variant="ghost"
													size="icon"
													aria-label={t("companion.petRefresh")}
													title={t("companion.petRefresh")}
													onClick={() => {
														setPetdex(loadSpritePackages());
														setSelectedPetId(companionArtId());
													}}
												>
													<Icon name="refresh" className="h-3.5 w-3.5" />
												</Button>
												<Button
													size="sm"
													leadingIcon="add"
													onClick={() => void importPetdex()}
													disabled={importing || !isDesktopShell}
													title={
														isDesktopShell
															? t("settings.importPetdex")
															: t("settings.desktopPetNeedsDesktop")
													}
												>
													{importing ? "…" : t("settings.importPetdex")}
												</Button>
												<Button
													size="sm"
													leadingIcon="download"
													onClick={() => void importCodexPet()}
													disabled={importing || !isDesktopShell}
													title={
														isDesktopShell
															? t("settings.importCodexSprite")
															: t("settings.desktopPetNeedsDesktop")
													}
												>
													{importing ? "…" : t("settings.importCodexSprite")}
												</Button>
											</>
										)}
										{style === "pixel" && (
											<>
												<Button
													size="sm"
													active={Boolean(editingPixelPet)}
													leadingIcon="edit"
													data-pixel-draw-toggle=""
													onClick={() => {
														if (editingPixelPet) {
															setEditingPixelPet(null);
														} else {
															openPixelEditor(createBlankPixelPet(16));
														}
													}}
												>
													绘制像素
												</Button>
												<Button
													size="sm"
													active={pixelImportOpen}
													leadingIcon="download"
													data-pixel-import-toggle=""
													onClick={() => {
														setEditingPixelPet(null);
														setPixelPasteError(null);
														setPixelImportOpen(v => !v);
													}}
												>
													导入 JSON
												</Button>
												<Button
													variant="primary"
													size="sm"
													leadingIcon="sparkling"
													data-pixel-session-create=""
													onClick={() => {
														const prompt = buildPixelPetDesignPrompt({ brief: "" });
														openNewChat();
														prefillComposer(prompt, {
															defer: true,
															selector: ".gui-composer-editor--welcome",
														});
													}}
												>
													用 MusePi 创建
												</Button>
											</>
										)}
										{style === "vector" && (
											<>
												{/* User SVG import — renderer-side file pick, no
												 * desktop-shell gate (a file input works everywhere). */}
												<Button
													size="sm"
													leadingIcon="file-add"
													onClick={importSvgPet}
													disabled={importing}
													title={t("settings.importSvg")}
												>
													{importing ? "…" : t("settings.importSvg")}
												</Button>
												<Button
													variant="primary"
													size="sm"
													leadingIcon="sparkling"
													data-vector-design-create=""
													onClick={() => {
														openNewChat();
														prefillComposer(designPromptText, {
															defer: true,
															selector: ".gui-composer-editor--welcome",
														});
													}}
												>
													用 MusePi 创建
												</Button>
											</>
										)}
									</div>
									<input
										ref={svgInputRef}
										type="file"
										accept=".svg,image/svg+xml"
										className="hidden"
										aria-hidden="true"
										tabIndex={-1}
										onChange={e => {
											const f = e.target.files?.[0];
											if (f) void onSvgPicked(f);
										}}
									/>
									<input
										ref={pixelJsonInputRef}
										type="file"
										accept=".json,application/json"
										className="hidden"
										aria-hidden="true"
										tabIndex={-1}
										onChange={e => {
											const f = e.target.files?.[0];
											if (f) void onPixelJsonFilePicked(f);
										}}
									/>
									<input
										ref={pixelRefImgInputRef}
										type="file"
										accept="image/png,image/jpeg,image/webp,image/gif"
										className="hidden"
										aria-hidden="true"
										tabIndex={-1}
										onChange={e => {
											const f = e.target.files?.[0];
											if (f) void onPixelRefImagePicked(f);
										}}
									/>
								</div>
								{importError && (
									<p className="gui-pet-import-error" role="alert">
										{importError}
									</p>
								)}
							</div>
						</div>
						<Reveal open={selectedEntry?.mode === "vector" && selectedEntry.renderer === "note"}>
							{selectedEntry?.mode === "vector" && selectedEntry.renderer === "note" && (
								<div className="gui-settings-group-card">
									<div className="gui-settings-row">
										<div>
											<div className="gui-settings-row-label">{t("settings.petBody")}</div>
											<div className="gui-settings-row-desc">{t("settings.petBodyDescription")}</div>
										</div>
										<span className="gui-pet-body-current">
											{t(`pet body ${decor.body}` as TranslationKey)}
										</span>
									</div>
									<div className="gui-pet-body-grid" role="radiogroup" aria-label={t("settings.petBody")}>
										{PET_BODY_IDS.map(id => {
											const label = t(`pet body ${id}` as TranslationKey);
											const on = decor.body === id;
											return (
												<button
													key={id}
													type="button"
													role="radio"
													aria-checked={on}
													aria-label={label}
													title={label}
													className={`gui-pet-body-tile${on ? " gui-pet-body-tile--on" : ""}`}
													onClick={() => {
														setDecor({ ...decor, body: id });
														setCompanionBody(id);
													}}
												>
													<CompanionArtBox size={40}>
														<BuiltinCompanionArt mood="rest" body={id} gloss={decor.gloss} tier="micro" />
													</CompanionArtBox>
												</button>
											);
										})}
									</div>
									<div className="gui-settings-row">
										<div>
											<div className="gui-settings-row-label">{t("settings.petBead")}</div>
											<div className="gui-settings-row-desc">{t("settings.petBeadDescription")}</div>
										</div>
										<Switch
											checked={decor.bead}
											ariaLabel={t("settings.petBead")}
											onChange={next => {
												setDecor({ ...decor, bead: next });
												setCompanionBead(next);
											}}
										/>
									</div>
									<Reveal open={decor.bead}>
										<div className="gui-settings-row">
											<div>
												<div className="gui-settings-row-label">{t("settings.petBeadSize")}</div>
												<div className="gui-settings-row-desc">{t("settings.petBeadSizeDescription")}</div>
											</div>
											<div className="flex items-center gap-2">
												<input
													type="range"
													min={BEAD_SIZE_MIN}
													max={BEAD_SIZE_MAX}
													step={1}
													value={decor.beadSize}
													className="gui-range"
													onChange={e => {
														const v = clampBeadSize(Number(e.target.value));
														setDecor({ ...decor, beadSize: v });
														setCompanionBeadSize(v);
													}}
													aria-label={t("settings.petBeadSize")}
												/>
												<span className="w-10 text-right text-[12.5px] tabular-nums text-[var(--color-text-muted)]">
													{decor.beadSize}px
												</span>
											</div>
										</div>
									</Reveal>
								</div>
							)}
						</Reveal>
						<Reveal open={style === "pixel" && pixelImportOpen}>
							<div className="gui-pixel-import-box" data-pixel-import-panel="">
								<div className="gui-pixel-import-box__head">
									<div className="gui-settings-row-label">导入像素宠物 JSON</div>
									<Button size="xs" leadingIcon="file-add" onClick={() => pixelJsonInputRef.current?.click()}>
										选择 .json 文件
									</Button>
								</div>
								<textarea
									className="gui-input min-h-[88px] w-full resize-y font-mono text-[11.5px]"
									value={pixelPasteText}
									onChange={e => {
										setPixelPasteText(e.target.value);
										setPixelPasteError(null);
									}}
									placeholder="粘贴像素宠物 JSON 或 MusePi 返回的 ```json 代码块"
									aria-label="粘贴像素宠物 JSON"
								/>
								{pixelPasteError && (
									<p className="gui-pet-import-error" role="alert">
										{pixelPasteError}
									</p>
								)}
								<div className="flex items-center justify-end gap-2">
									<Button
										size="sm"
										onClick={() => {
											setPixelImportOpen(false);
											setPixelPasteError(null);
										}}
									>
										取消
									</Button>
									<Button
										variant="primary"
										size="sm"
										disabled={pixelPasteText.trim().length === 0}
										onClick={() => {
											const parsed = parsePixelPetFromText(pixelPasteText);
											if (!parsed) {
												setPixelPasteError(
													"未识别出有效的像素宠物 JSON，请检查包含 palette 与 4 个等长 frames。",
												);
												return;
											}
											const next = upsertCustomPixelPet(parsed);
											setCustomPixelPets(next);
											setPixelPasteText("");
											setPixelPasteError(null);
											setPixelImportOpen(false);
											pickPet(parsed.id);
										}}
									>
										导入并应用
									</Button>
								</div>
							</div>
						</Reveal>
						<Reveal open={style === "pixel" && editingPixelPet !== null}>
							{lastEditingPixelPet && (
								<div className="gui-pixel-editor-shell">
									{!customPixelPets.some(item => item.id === lastEditingPixelPet.id) && (
										<div className="gui-pixel-editor__templates">
											<span className="gui-pixel-editor__templates-label">起稿方式</span>
											<div className="flex flex-wrap items-center gap-1.5">
												<button
													type="button"
													className="gui-pixel-chip"
													onClick={() => openPixelEditor(createBlankPixelPet(16))}
												>
													空白画布
												</button>
												<button
													type="button"
													className="gui-pixel-chip"
													onClick={() => {
														const current = findPixelPetById(selectedArtId) ?? BUILTIN_PIXEL_PETS[0]!;
														openPixelEditor(clonePixelPetAsCustom(current));
													}}
												>
													复制当前「{(findPixelPetById(selectedArtId) ?? BUILTIN_PIXEL_PETS[0]!).name}」
												</button>
												<button
													type="button"
													className="gui-pixel-chip"
													onClick={() => pixelRefImgInputRef.current?.click()}
												>
													从参考图生成
												</button>
											</div>
										</div>
									)}
									{pixelRefError && (
										<p className="gui-pet-import-error" role="alert">
											{pixelRefError}
										</p>
									)}
									<PixelPetEditor
										key={`${lastEditingPixelPet.id}-${editorSeedSeq}`}
										initialPet={lastEditingPixelPet}
										canDelete={Boolean(
											lastEditingPixelPet.custom &&
											customPixelPets.some(item => item.id === lastEditingPixelPet.id),
										)}
										onSave={saved => {
											const next = upsertCustomPixelPet(saved);
											setCustomPixelPets(next);
											setEditingPixelPet(null);
											pickPet(saved.id);
										}}
										onCancel={() => setEditingPixelPet(null)}
										onDelete={() => {
											const targetId = lastEditingPixelPet.id;
											const next = deleteCustomPixelPet(targetId);
											setCustomPixelPets(next);
											setEditingPixelPet(null);
											if (selectedArtId === targetId) {
												pickPet(BUILTIN_PIXEL_PETS[0]!.id);
											} else {
												commit();
											}
										}}
									/>
								</div>
							)}
						</Reveal>
						<button
							type="button"
							className="gui-pet-trigger"
							aria-expanded={expanded}
							onClick={() => setExpanded(v => !v)}
						>
							<span key={selectedEntry?.id ?? "builtin"} className="gui-pet-trigger__content">
								<span className="gui-pet-trigger__thumb">
									{selectedEntry && selectedEntry.renderer === "aora" ? (
										<AoraAvatar size={32} still />
									) : selectedEntry?.pixelPet ? (
										<AnimatedPixelPet pet={selectedEntry.pixelPet} state={studioMood} size={32} />
									) : selectedEntry &&
									  (selectedEntry.mode !== "vector" || selectedEntry.renderer !== "note") ? (
										<SpriteSheetArt
											mood="rest"
											src={selectedEntry.src}
											width={selectedEntry.width}
											height={selectedEntry.height}
											format={selectedEntry.format}
											rows={selectedEntry.rows}
											atlas={selectedEntry.atlas}
											states={selectedEntry.states}
											svgStates={selectedEntry.svgStates}
											contentH={selectedEntry.contentH}
											smooth={selectedEntry.smooth}
										/>
									) : (
										<BuiltinCompanionArt
											mood="rest"
											gloss={decor.gloss}
											accessory={decor.accessory}
											body={decor.body}
											bead={decor.bead}
											beadSize={decor.beadSize}
										/>
									)}
								</span>
								<span className="gui-pet-trigger__name">{selectedEntry?.name ?? t("settings.builtinPet")}</span>
							</span>
							<Icon
								name="arrow-down"
								className={`gui-pet-trigger__chevron${expanded ? " gui-pet-trigger__chevron--open" : ""}`}
							/>
						</button>
						<Reveal open={expanded}>
							<HeightMorph morphKey={style}>
								<div className="gui-pet-grid" role="radiogroup" aria-label={t("settings.companionAppearance")}>
									{userEntriesForStyle.length > 0 && (
										<div className="gui-pet-group-label">{t("settings.petImported")}</div>
									)}
									{userEntriesForStyle.map(entry => (
										<CompanionCard
											key={entry.id}
											entry={entry}
											selected={entry.id === selectedArtId}
											onSelect={() => pickPet(entry.id)}
											onEdit={entry.pixelPet ? () => openPixelEditor(entry.pixelPet!) : undefined}
											editLabel="编辑像素"
											onDelete={() => {
												if (entry.mode === "pixel") {
													const next = deleteCustomPixelPet(entry.id);
													setCustomPixelPets(next);
													if (selectedArtId === entry.id) {
														pickPet(BUILTIN_PIXEL_PETS[0]!.id);
													} else {
														commit();
													}
												} else {
													removePet(entry.id);
												}
											}}
										/>
									))}
									{presetEntriesForStyle.length > 0 && (
										<div className="gui-pet-group-label">{t("settings.petPresets")}</div>
									)}
									{presetEntriesForStyle.map(entry => (
										<CompanionCard
											key={entry.id}
											entry={entry}
											selected={entry.id === selectedArtId}
											onSelect={() => pickPet(entry.id)}
											onEdit={
												entry.pixelPet
													? () => openPixelEditor(clonePixelPetAsCustom(entry.pixelPet!))
													: undefined
											}
											editLabel="复制并编辑"
										/>
									))}
								</div>
							</HeightMorph>
						</Reveal>
						<Reveal open={style === "sprite"}>
							<CompanionMarket
								petdex={petdex}
								onInstalled={pkg => {
									const next = [...petdex.filter(p => p.id !== pkg.id), pkg];
									try {
										saveSpritePackages(next);
									} catch (err) {
										console.error("[pet] saving market package failed:", err);
										setImportError(
											t(isStorageError(err) ? "settings.petStorageFull" : "settings.petImportFailed"),
										);
										return;
									}
									setPetdex(next);
									setLastUndo(null);
									pickPet(pkg.id);
								}}
							/>
						</Reveal>
					</>
				)}
			</div>
			{enabled &&
				rpc &&
				!designsUnavailable &&
				(style === "vector" || designs.length > 0 || designErrors.length > 0 || lastUndo !== null) && (
					<div className="gui-settings-section" data-agent-design-section="">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div className="min-w-0">
								<div className="gui-settings-section-title">{t("settings.agentDesignSection")}</div>
								<div className="gui-settings-section-desc">{t("settings.agentDesignSectionDescription")}</div>
							</div>
							<div className="flex items-center gap-2">
								<Button
									variant="ghost"
									size="icon"
									aria-label={t("settings.agentDesignRefresh")}
									title={t("settings.agentDesignRefresh")}
									data-agent-design-refresh=""
									disabled={designsLoading}
									onClick={() => void refreshDesigns()}
								>
									<Icon name="refresh" className="h-3.5 w-3.5" />
								</Button>
								<Button size="sm" data-agent-design-open-prompt="" onClick={() => setPromptOpen(open => !open)}>
									{t("settings.agentDesignCustomPrompt")}
								</Button>
							</div>
						</div>
						<div className="gui-settings-row">
							<div className="gui-settings-row-desc">{t("settings.agentDesignSaveHint")}</div>
						</div>
						{lastUndo && (
							<div className="gui-settings-row" data-agent-design-undo-bar="">
								<div className="gui-settings-row-desc">
									{t("settings.agentDesignAppliedNotice", {
										name:
											designs.find(design => design.id === lastUndo.appliedDesignId)?.name ??
											lastUndo.appliedDesignId,
									})}
								</div>
								<Button
									size="sm"
									data-agent-design-undo=""
									disabled={designBusy !== null}
									onClick={() => void undoDesignApply()}
								>
									{t("settings.agentDesignUndo")}
								</Button>
							</div>
						)}
						{designError && (
							<div
								className="mt-2 text-[12.5px] text-[var(--color-danger)]"
								role="alert"
								data-agent-design-error=""
							>
								{designError}
							</div>
						)}
						{designErrors.length > 0 && (
							<div
								className="mt-2 text-[12.5px] text-[var(--color-danger)]"
								role="alert"
								data-agent-design-errors=""
							>
								{t("settings.agentDesignInvalidEntries", {
									count: designErrors.length,
									id: designErrors[0]!.id,
									detail: designErrors[0]!.error,
								})}
							</div>
						)}
						<Reveal open={promptOpen}>
							<div className="gui-settings-group-card mt-2" data-agent-design-prompt="">
								<div className="gui-settings-row">
									<textarea
										className="gui-input min-h-[64px] w-full resize-y text-[12.5px]"
										data-agent-design-brief=""
										placeholder={t("settings.agentDesignBriefPlaceholder")}
										aria-label={t("settings.agentDesignBriefLabel")}
										value={designBrief}
										onChange={e => setDesignBrief(e.target.value)}
									/>
								</div>
								<div className="flex flex-wrap items-center gap-2">
									<input
										type="text"
										className="gui-input min-w-[120px] flex-1"
										data-agent-design-name=""
										placeholder={t("settings.agentDesignNamePlaceholder")}
										value={designName}
										onChange={e => setDesignName(e.target.value)}
									/>
									<input
										type="text"
										className="gui-input min-w-[120px] flex-1"
										data-agent-design-style=""
										placeholder={t("settings.agentDesignStylePlaceholder")}
										value={designStyle}
										onChange={e => setDesignStyle(e.target.value)}
									/>
									<input
										type="text"
										className="gui-input min-w-[120px] flex-1"
										data-agent-design-palette=""
										placeholder={t("settings.agentDesignPalettePlaceholder")}
										value={designPalette}
										onChange={e => setDesignPalette(e.target.value)}
									/>
								</div>
								<textarea
									className="gui-input mt-2 min-h-[120px] w-full resize-y font-mono text-[11.5px]"
									data-agent-design-prompt-text=""
									readOnly
									value={designPromptText}
									aria-label={t("settings.agentDesignPromptHint")}
								/>
								<div className="mt-2 flex flex-wrap items-center justify-between gap-2">
									<span className="gui-settings-row-desc">{t("settings.agentDesignPromptHint")}</span>
									<Button
										variant="primary"
										size="sm"
										data-agent-design-copy=""
										onClick={() => void copyDesignPrompt()}
									>
										{promptCopied
											? t("settings.agentDesignPromptCopied")
											: t("settings.agentDesignCopyPrompt")}
									</Button>
								</div>
							</div>
						</Reveal>
						{designsLoading && designs.length === 0 ? (
							<div className="gui-settings-row">
								<div className="gui-settings-row-desc">{t("settings.agentDesignLoading")}</div>
							</div>
						) : designs.length === 0 ? (
							<div className="gui-settings-row">
								<div className="gui-settings-row-desc" data-agent-design-empty="">
									{t("settings.agentDesignEmpty")}
								</div>
							</div>
						) : (
							designs.map(design => {
								const trialActive = trialDesignId === design.id;
								const shownState: SvgSetState = trialActive ? trialState : "idle";
								const applied = selectedArtId === companionDesignPackageId(design.id);
								return (
									<div
										key={design.id}
										className="gui-github-card flex-wrap"
										data-agent-design={design.id}
										data-agent-design-trial={trialActive ? "true" : "false"}
										data-agent-design-preview-state={shownState}
									>
										<div
											aria-hidden="true"
											style={{
												display: "flex",
												alignItems: "center",
												justifyContent: "center",
												width: 72,
												height: 72,
												flexShrink: 0,
												marginRight: 12,
											}}
										>
											<SpriteSheetArt
												mood={svgSetPreviewMood(shownState)}
												state={SVG_SET_PREVIEW_STATE[shownState]}
												direction={shownState === "running_right" ? "right" : "left"}
												src={design.states.idle!}
												width={design.width}
												height={design.height}
												format="svgset"
												svgStates={design.states}
												contentH={design.height}
												smooth
											/>
										</div>
										<div className="min-w-0 flex-1">
											<div className="flex flex-wrap items-center gap-1.5">
												<span className="font-medium">{design.name}</span>
												<span className="gui-badge" data-agent-design-source="">
													{t("settings.agentDesignSource")}
												</span>
												{applied && (
													<span className="gui-badge" data-agent-design-applied="">
														{t("settings.agentDesignApplied")}
													</span>
												)}
											</div>
											{design.description && (
												<div className="text-[12px] text-[var(--color-text-muted)]">
													{design.description}
												</div>
											)}
											<div
												className="mt-2 flex flex-wrap items-center gap-1"
												role="group"
												aria-label={design.name}
											>
												{SVG_SET_STATES.filter(state => design.states[state]).map(state => (
													<Button
														key={state}
														size="xs"
														active={trialActive && shownState === state}
														aria-pressed={trialActive && shownState === state}
														data-agent-design-state={state}
														onClick={() => {
															setTrialDesignId(design.id);
															setTrialState(state);
															setDesignError(null);
														}}
													>
														{t(SVG_STATE_LABEL_KEY[state])}
													</Button>
												))}
											</div>
										</div>
										<div className="flex shrink-0 items-center justify-end gap-1.5">
											<Button
												variant="primary"
												size="sm"
												data-agent-design-apply={design.id}
												disabled={designBusy !== null}
												onClick={() => void applyDesign(design)}
											>
												{designBusy === design.id ? t("settings.loading") : t("settings.agentDesignApply")}
											</Button>
										</div>
									</div>
								);
							})
						)}
						{designsLoaded && designs.length === 0 && !designsLoading && designErrors.length === 0 && null}
					</div>
				)}
		</>
	);
}
