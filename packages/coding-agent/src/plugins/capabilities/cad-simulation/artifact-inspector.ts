import { extname } from "node:path";

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type Segment2D = readonly [Vec2, Vec2];
export type Segment3D = readonly [Vec3, Vec3];

export interface Bounds3D {
	min: Vec3;
	max: Vec3;
	size: Vec3;
}

export interface Bounds2D {
	min: Vec2;
	max: Vec2;
	size: Vec2;
}

export interface StlInspection {
	kind: "stl";
	filePath: string;
	format: "binary" | "ascii";
	header: string;
	triangleCount: number;
	bounds: Bounds3D | null;
	signedVolume: number;
	volume: number;
	surfaceArea: number;
	totalUniqueEdges: number | null;
	sampledSegments: boolean;
	segments3d: Segment3D[];
}

export interface StepInspection {
	kind: "step";
	filePath: string;
	schema: string | null;
	rawSchemas: string[];
	entityCount: number;
	productNames: string[];
	description: string | null;
	originatingSystem: string | null;
}

export interface DxfInspection {
	kind: "dxf";
	filePath: string;
	layerNames: string[];
	entityCounts: Record<string, number>;
	totalEntities: number;
	bounds: Bounds2D | null;
	totalSegments: number;
	sampledSegments: boolean;
	segments2d: Segment2D[];
}

export interface TouchstonePreviewPoint {
	frequency: number;
	s11: readonly [number, number] | null;
	s21: readonly [number, number] | null;
}

export interface TouchstoneInspection {
	kind: "touchstone";
	filePath: string;
	ports: number;
	optionLine: string;
	optionLineExplicit: boolean;
	frequencyUnit: string;
	parameter: string;
	dataFormat: string;
	referenceImpedanceOhms: number;
	pointCount: number;
	frequencyMin: number | null;
	frequencyMax: number | null;
	comments: string[];
	previewPoints: TouchstonePreviewPoint[];
}

export interface NgspiceVariable {
	index: number;
	name: string;
	unit: string;
}

export interface NgspiceRawInspection {
	kind: "ngspice-raw";
	filePath: string;
	format: "ascii" | "binary" | "unknown";
	title: string | null;
	date: string | null;
	plotname: string | null;
	flags: string | null;
	variableCount: number;
	pointCount: number;
	variables: NgspiceVariable[];
	previewPoints: Array<Record<string, number>>;
}

export interface NgspiceCirInspection {
	kind: "ngspice-cir";
	filePath: string;
	title: string | null;
	directives: string[];
	elementCount: number;
	elementCounts: Record<string, number>;
	subcircuits: string[];
}

export type ArtifactInspection =
	| StlInspection
	| StepInspection
	| DxfInspection
	| TouchstoneInspection
	| NgspiceRawInspection
	| NgspiceCirInspection;

export interface InspectOptions {
	maxSegments?: number;
}

const DEFAULT_MAX_SEGMENTS = 12_000;
const MAX_WAVEFORM_PREVIEW = 128;
const MAX_EXACT_DEDUP_TRIANGLES = 6_000;

function cross3(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot3(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function len3(v: Vec3): number {
	return Math.hypot(v[0], v[1], v[2]);
}

function vertexKey(v: Vec3): string {
	const quantize = (n: number) => {
		const rounded = Math.round(n * 10_000);
		return Object.is(rounded, -0) ? 0 : rounded;
	};
	return `${quantize(v[0])},${quantize(v[1])},${quantize(v[2])}`;
}

function edgeKey(a: Vec3, b: Vec3): string {
	const ka = vertexKey(a);
	const kb = vertexKey(b);
	return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

function strideSample<T>(items: T[], limit: number): { items: T[]; sampled: boolean } {
	if (items.length <= limit) return { items, sampled: false };
	if (limit <= 0) return { items: [], sampled: items.length > 0 };
	const result: T[] = [];
	const step = items.length / limit;
	for (let i = 0; i < limit; i += 1) {
		result.push(items[Math.min(items.length - 1, Math.floor(i * step))]!);
	}
	return { items: result, sampled: true };
}

class MeshAccumulator {
	triangleCount = 0;
	signedVolume = 0;
	surfaceArea = 0;
	private minX = Infinity;
	private minY = Infinity;
	private minZ = Infinity;
	private maxX = -Infinity;
	private maxY = -Infinity;
	private maxZ = -Infinity;
	private readonly uniqueEdges = new Map<string, Segment3D>();
	private readonly fallbackSegments: Segment3D[] = [];
	private dedupDisabled = false;
	private readonly maxSegments: number;
	private readonly triStride: number;

	constructor(maxSegments: number, estimatedTriangles?: number) {
		this.maxSegments = maxSegments;
		if (estimatedTriangles && estimatedTriangles > MAX_EXACT_DEDUP_TRIANGLES) {
			this.dedupDisabled = true;
			this.triStride = Math.max(1, Math.ceil((estimatedTriangles * 3) / Math.max(1, maxSegments)));
		} else {
			this.triStride = 1;
		}
	}

	addTriangle(v0: Vec3, v1: Vec3, v2: Vec3): void {
		const idx = this.triangleCount;
		this.triangleCount += 1;
		for (const v of [v0, v1, v2]) {
			if (v[0] < this.minX) this.minX = v[0];
			if (v[1] < this.minY) this.minY = v[1];
			if (v[2] < this.minZ) this.minZ = v[2];
			if (v[0] > this.maxX) this.maxX = v[0];
			if (v[1] > this.maxY) this.maxY = v[1];
			if (v[2] > this.maxZ) this.maxZ = v[2];
		}
		this.signedVolume += dot3(v0, cross3(v1, v2)) / 6;
		this.surfaceArea += 0.5 * len3(cross3(sub3(v1, v0), sub3(v2, v0)));

		const edges: Segment3D[] = [
			[v0, v1],
			[v1, v2],
			[v2, v0],
		];
		if (!this.dedupDisabled && this.triangleCount > MAX_EXACT_DEDUP_TRIANGLES) {
			this.dedupDisabled = true;
			for (const seg of this.uniqueEdges.values()) {
				if (this.fallbackSegments.length >= this.maxSegments) break;
				this.fallbackSegments.push(seg);
			}
			this.uniqueEdges.clear();
		}

		if (this.dedupDisabled) {
			if (idx % this.triStride === 0 && this.fallbackSegments.length < this.maxSegments) {
				for (const edge of edges) {
					if (this.fallbackSegments.length >= this.maxSegments) break;
					this.fallbackSegments.push(edge);
				}
			}
		} else {
			for (const edge of edges) {
				const key = edgeKey(edge[0], edge[1]);
				if (!this.uniqueEdges.has(key)) {
					this.uniqueEdges.set(key, edge);
				}
			}
		}
	}

	finalize(filePath: string, format: "binary" | "ascii", header: string): StlInspection {
		const bounds: Bounds3D | null =
			this.triangleCount > 0
				? {
						min: [this.minX, this.minY, this.minZ],
						max: [this.maxX, this.maxY, this.maxZ],
						size: [this.maxX - this.minX, this.maxY - this.minY, this.maxZ - this.minZ],
					}
				: null;

		if (this.dedupDisabled) {
			return {
				kind: "stl",
				filePath,
				format,
				header,
				triangleCount: this.triangleCount,
				bounds,
				signedVolume: this.signedVolume,
				volume: Math.abs(this.signedVolume),
				surfaceArea: this.surfaceArea,
				totalUniqueEdges: null,
				sampledSegments: true,
				segments3d: this.fallbackSegments,
			};
		}

		const allEdges = Array.from(this.uniqueEdges.values());
		const sampled = strideSample(allEdges, this.maxSegments);
		return {
			kind: "stl",
			filePath,
			format,
			header,
			triangleCount: this.triangleCount,
			bounds,
			signedVolume: this.signedVolume,
			volume: Math.abs(this.signedVolume),
			surfaceArea: this.surfaceArea,
			totalUniqueEdges: allEdges.length,
			sampledSegments: sampled.sampled,
			segments3d: sampled.items,
		};
	}
}

export function inspectStlBuffer(filePath: string, bytes: Uint8Array, options: InspectOptions = {}): StlInspection {
	const maxSegments = options.maxSegments ?? DEFAULT_MAX_SEGMENTS;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

	// Binary STL size check runs first because binary headers may legally start with "solid".
	if (bytes.byteLength >= 84) {
		const triangleCount = view.getUint32(80, true);
		const expectedBytes = 84 + triangleCount * 50;
		if (expectedBytes === bytes.byteLength) {
			const header = new TextDecoder("ascii", { fatal: false })
				.decode(bytes.subarray(0, 80))
				.replaceAll("\0", "")
				.trim();
			const acc = new MeshAccumulator(maxSegments, triangleCount);
			let offset = 84;
			for (let i = 0; i < triangleCount; i += 1) {
				// Skip facet normal (12 bytes) and compute geometry strictly from vertices.
				offset += 12;
				const v0: Vec3 = [
					view.getFloat32(offset, true),
					view.getFloat32(offset + 4, true),
					view.getFloat32(offset + 8, true),
				];
				offset += 12;
				const v1: Vec3 = [
					view.getFloat32(offset, true),
					view.getFloat32(offset + 4, true),
					view.getFloat32(offset + 8, true),
				];
				offset += 12;
				const v2: Vec3 = [
					view.getFloat32(offset, true),
					view.getFloat32(offset + 4, true),
					view.getFloat32(offset + 8, true),
				];
				offset += 14; // 12 bytes vertex + 2 bytes attribute byte count
				if (![...v0, ...v1, ...v2].every(Number.isFinite)) {
					throw new Error(`Invalid non-finite vertex in binary STL at triangle ${i}`);
				}
				acc.addTriangle(v0, v1, v2);
			}
			return acc.finalize(filePath, "binary", header);
		}
	}

	const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(/^\uFEFF/, "");
	const trimmedStart = text.trimStart();
	if (/^solid\b/i.test(trimmedStart) && /\b(?:facet|endsolid)\b/i.test(text)) {
		const headerMatch = trimmedStart.match(/^solid[ \t]*([^\r\n]*)/i);
		const solidName = headerMatch?.[1]?.trim() ?? "";
		const acc = new MeshAccumulator(maxSegments);
		const vertexPattern =
			/vertex\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/gi;
		const tri: Vec3[] = [];
		for (const match of text.matchAll(vertexPattern)) {
			const v: Vec3 = [Number(match[1]), Number(match[2]), Number(match[3])];
			if (!v.every(Number.isFinite)) {
				throw new Error("Invalid non-finite vertex in ASCII STL");
			}
			tri.push(v);
			if (tri.length === 3) {
				acc.addTriangle(tri[0]!, tri[1]!, tri[2]!);
				tri.length = 0;
			}
		}
		if (tri.length !== 0) {
			throw new Error(`Truncated ASCII STL facet (${tri.length} trailing vertices)`);
		}
		return acc.finalize(filePath, "ascii", solidName);
	}

	throw new Error("Invalid STL file: expected valid binary STL length or ASCII solid/facet content");
}

function decodeStepString(raw: string): string {
	return raw.replaceAll("''", "'").trim();
}

export function inspectStepText(filePath: string, text: string): StepInspection {
	const rawSchemas: string[] = [];
	const schemaMatch = text.match(/FILE_SCHEMA\s*\(\s*\(([^)]*)\)\s*\)/is);
	if (schemaMatch?.[1]) {
		for (const match of schemaMatch[1].matchAll(/'((?:''|[^'])*)'/g)) {
			const value = decodeStepString(match[1] ?? "");
			if (value) rawSchemas.push(value);
		}
	}

	const schemaUpper = rawSchemas.join(" ").toUpperCase();
	let schema: string | null = null;
	if (schemaUpper.includes("AP242") || schemaUpper.includes("MANAGED_MODEL_BASED_3D_ENGINEERING")) {
		schema = "AP242";
	} else if (schemaUpper.includes("AP214") || schemaUpper.includes("AUTOMOTIVE_DESIGN")) {
		schema = "AP214";
	} else if (schemaUpper.includes("AP203") || schemaUpper.includes("CONFIG_CONTROL_DESIGN")) {
		schema = "AP203";
	} else if (rawSchemas.length > 0) {
		schema = rawSchemas[0]!;
	}

	const entityMatches = text.match(/^\s*#\d+\s*=/gm);
	const entityCount = entityMatches ? entityMatches.length : 0;

	const productNames: string[] = [];
	const seenProducts = new Set<string>();
	for (const match of text.matchAll(/\bPRODUCT\s*\(\s*'((?:''|[^'])*)'/gi)) {
		const name = decodeStepString(match[1] ?? "");
		if (name && !seenProducts.has(name)) {
			seenProducts.add(name);
			productNames.push(name);
		}
	}

	let description: string | null = null;
	const descMatch = text.match(/FILE_DESCRIPTION\s*\(\s*\(\s*'((?:''|[^'])*)'/is);
	if (descMatch?.[1]) {
		const decoded = decodeStepString(descMatch[1]);
		if (decoded) description = decoded;
	}

	let originatingSystem: string | null = null;
	const fileNameMatch = text.match(/FILE_NAME\s*\(([\s\S]*?)\)\s*;/i);
	if (fileNameMatch?.[1]) {
		const quoted = Array.from(fileNameMatch[1].matchAll(/'((?:''|[^'])*)'/g)).map(m => decodeStepString(m[1] ?? ""));
		if (quoted.length >= 6 && quoted[5]) {
			originatingSystem = quoted[5];
		}
	}

	return {
		kind: "step",
		filePath,
		schema,
		rawSchemas,
		entityCount,
		productNames,
		description,
		originatingSystem,
	};
}

export function inspectDxfText(filePath: string, text: string, options: InspectOptions = {}): DxfInspection {
	const maxSegments = options.maxSegments ?? DEFAULT_MAX_SEGMENTS;
	const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
	const pairs: Array<{ code: number; value: string }> = [];
	for (let i = 0; i + 1 < lines.length; i += 2) {
		const code = Number.parseInt(lines[i]!.trim(), 10);
		if (!Number.isFinite(code)) continue;
		pairs.push({ code, value: lines[i + 1]!.trim() });
	}

	const layerSet = new Set<string>();
	const entityCounts: Record<string, number> = {};
	const segments: Segment2D[] = [];
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;

	const includePoint = (x: number, y: number) => {
		if (!Number.isFinite(x) || !Number.isFinite(y)) return;
		if (x < minX) minX = x;
		if (y < minY) minY = y;
		if (x > maxX) maxX = x;
		if (y > maxY) maxY = y;
	};

	let section: string | null = null;
	let inLayerTable = false;
	let currentTableLayer = false;

	let currentEntity: {
		type: string;
		data: Map<number, number[]>;
		strings: Map<number, string>;
		polyVertices: Vec2[];
	} | null = null;
	let activePolyline: { closed: boolean; vertices: Vec2[] } | null = null;

	const flushEntity = () => {
		if (!currentEntity) return;
		const { type, data, strings, polyVertices } = currentEntity;
		currentEntity = null;

		const layer = strings.get(8);
		if (layer) layerSet.add(layer);

		if (type === "VERTEX" && activePolyline) {
			const x = data.get(10)?.[0];
			const y = data.get(20)?.[0];
			if (x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y)) {
				activePolyline.vertices.push([x, y]);
				includePoint(x, y);
			}
			return;
		}
		if (type === "SEQEND") {
			if (activePolyline) {
				const verts = activePolyline.vertices;
				for (let i = 0; i + 1 < verts.length; i += 1) {
					segments.push([verts[i]!, verts[i + 1]!]);
				}
				if (activePolyline.closed && verts.length > 2) {
					segments.push([verts[verts.length - 1]!, verts[0]!]);
				}
				activePolyline = null;
			}
			return;
		}

		entityCounts[type] = (entityCounts[type] ?? 0) + 1;

		if (type === "LINE") {
			const x1 = data.get(10)?.[0];
			const y1 = data.get(20)?.[0];
			const x2 = data.get(11)?.[0];
			const y2 = data.get(21)?.[0];
			if (
				x1 !== undefined &&
				y1 !== undefined &&
				x2 !== undefined &&
				y2 !== undefined &&
				[x1, y1, x2, y2].every(Number.isFinite)
			) {
				includePoint(x1, y1);
				includePoint(x2, y2);
				segments.push([
					[x1, y1],
					[x2, y2],
				]);
			}
		} else if (type === "LWPOLYLINE") {
			const closed = ((data.get(70)?.[0] ?? 0) & 1) === 1;
			for (const v of polyVertices) includePoint(v[0], v[1]);
			for (let i = 0; i + 1 < polyVertices.length; i += 1) {
				segments.push([polyVertices[i]!, polyVertices[i + 1]!]);
			}
			if (closed && polyVertices.length > 2) {
				segments.push([polyVertices[polyVertices.length - 1]!, polyVertices[0]!]);
			}
		} else if (type === "POLYLINE") {
			const closed = ((data.get(70)?.[0] ?? 0) & 1) === 1;
			activePolyline = { closed, vertices: [] };
		} else if (type === "CIRCLE" || type === "ARC") {
			const cx = data.get(10)?.[0];
			const cy = data.get(20)?.[0];
			const r = data.get(40)?.[0];
			if (cx !== undefined && cy !== undefined && r !== undefined && [cx, cy, r].every(Number.isFinite) && r >= 0) {
				includePoint(cx - r, cy - r);
				includePoint(cx + r, cy + r);
			}
		} else {
			const x = data.get(10)?.[0];
			const y = data.get(20)?.[0];
			if (x !== undefined && y !== undefined) includePoint(x, y);
		}
	};

	for (let i = 0; i < pairs.length; i += 1) {
		const { code, value } = pairs[i]!;
		if (code === 0 && value === "SECTION") {
			flushEntity();
			const next = pairs[i + 1];
			if (next && next.code === 2) {
				section = next.value.toUpperCase();
				i += 1;
			}
			continue;
		}
		if (code === 0 && value === "ENDSEC") {
			flushEntity();
			section = null;
			inLayerTable = false;
			currentTableLayer = false;
			continue;
		}

		if (section === "TABLES") {
			if (code === 0 && value === "TABLE") {
				const next = pairs[i + 1];
				inLayerTable = Boolean(next && next.code === 2 && next.value.toUpperCase() === "LAYER");
				currentTableLayer = false;
				if (next && next.code === 2) i += 1;
				continue;
			}
			if (code === 0 && value === "ENDTAB") {
				inLayerTable = false;
				currentTableLayer = false;
				continue;
			}
			if (inLayerTable) {
				if (code === 0) {
					currentTableLayer = value.toUpperCase() === "LAYER";
				} else if (currentTableLayer && code === 2 && value) {
					layerSet.add(value);
				}
			}
			continue;
		}

		if (section === "ENTITIES") {
			if (code === 0) {
				flushEntity();
				currentEntity = {
					type: value.toUpperCase(),
					data: new Map(),
					strings: new Map(),
					polyVertices: [],
				};
				continue;
			}
			if (!currentEntity) continue;
			if (code === 8) {
				currentEntity.strings.set(8, value);
			} else if (currentEntity.type === "LWPOLYLINE" && (code === 10 || code === 20)) {
				const num = Number(value);
				if (Number.isFinite(num)) {
					if (code === 10) {
						currentEntity.polyVertices.push([num, NaN]);
					} else {
						const last = currentEntity.polyVertices[currentEntity.polyVertices.length - 1];
						if (last && Number.isNaN(last[1])) {
							currentEntity.polyVertices[currentEntity.polyVertices.length - 1] = [last[0], num];
						}
					}
				}
			} else if (code === 10 || code === 20 || code === 11 || code === 21 || code === 40 || code === 70) {
				const num = Number(value);
				if (Number.isFinite(num)) {
					const list = currentEntity.data.get(code) ?? [];
					list.push(num);
					currentEntity.data.set(code, list);
				}
			}
		}
	}
	flushEntity();

	const totalEntities = Object.values(entityCounts).reduce((sum, count) => sum + count, 0);
	const validBounds = Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(maxX) && Number.isFinite(maxY);
	const bounds: Bounds2D | null = validBounds
		? {
				min: [minX, minY],
				max: [maxX, maxY],
				size: [maxX - minX, maxY - minY],
			}
		: null;
	const cleanSegments = segments.filter(
		([a, b]) => Number.isFinite(a[0]) && Number.isFinite(a[1]) && Number.isFinite(b[0]) && Number.isFinite(b[1]),
	);
	const sampled = strideSample(cleanSegments, maxSegments);

	return {
		kind: "dxf",
		filePath,
		layerNames: Array.from(layerSet),
		entityCounts,
		totalEntities,
		bounds,
		totalSegments: cleanSegments.length,
		sampledSegments: sampled.sampled,
		segments2d: sampled.items,
	};
}

export function inspectTouchstoneText(filePath: string, text: string): TouchstoneInspection {
	const extMatch = extname(filePath)
		.toLowerCase()
		.match(/^\.s(\d+)p$/);
	if (!extMatch) {
		throw new Error(`Unsupported Touchstone extension for ${filePath}`);
	}
	const ports = Number.parseInt(extMatch[1]!, 10);
	if (!Number.isInteger(ports) || ports < 1) {
		throw new Error(`Invalid Touchstone port count for ${filePath}`);
	}

	let optionLine = "# GHz S MA R 50";
	let optionLineExplicit = false;
	const comments: string[] = [];
	const values: number[] = [];

	for (const rawLine of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
		const trimmed = rawLine.trim();
		if (!trimmed) continue;
		if (trimmed.startsWith("!")) {
			const comment = trimmed.slice(1).trim();
			if (comment && comments.length < 16) comments.push(comment);
			continue;
		}
		if (trimmed.startsWith("#")) {
			if (!optionLineExplicit) {
				optionLine = trimmed.replace(/\s+/g, " ");
				optionLineExplicit = true;
			}
			continue;
		}
		// Strip inline trailing comments introduced by `!`.
		const dataPart = trimmed.split("!")[0]!.trim();
		if (!dataPart) continue;
		for (const token of dataPart.split(/\s+/)) {
			const num = Number(token);
			if (!Number.isFinite(num)) {
				throw new Error(`Invalid numeric token in Touchstone file: ${token}`);
			}
			values.push(num);
		}
	}

	const tokens = optionLine.slice(1).trim().split(/\s+/).filter(Boolean);
	let frequencyUnit = "GHz";
	let parameter = "S";
	let dataFormat = "MA";
	let referenceImpedanceOhms = 50;
	for (let i = 0; i < tokens.length; i += 1) {
		const tok = tokens[i]!.toUpperCase();
		if (tok === "HZ" || tok === "KHZ" || tok === "MHZ" || tok === "GHZ") {
			frequencyUnit = tok === "GHZ" ? "GHz" : tok === "MHZ" ? "MHz" : tok === "KHZ" ? "kHz" : "Hz";
		} else if (tok === "S" || tok === "Y" || tok === "Z" || tok === "H" || tok === "G") {
			parameter = tok;
		} else if (tok === "DB" || tok === "MA" || tok === "RI") {
			dataFormat = tok === "DB" ? "dB" : tok;
		} else if (tok === "R" && tokens[i + 1]) {
			const impedance = Number(tokens[i + 1]);
			if (Number.isFinite(impedance)) {
				referenceImpedanceOhms = impedance;
				i += 1;
			}
		}
	}

	const valuesPerPoint = 1 + 2 * ports * ports;
	const pointCount = Math.floor(values.length / valuesPerPoint);
	let frequencyMin: number | null = null;
	let frequencyMax: number | null = null;
	const rawPoints: TouchstonePreviewPoint[] = [];

	for (let p = 0; p < pointCount; p += 1) {
		const base = p * valuesPerPoint;
		const freq = values[base]!;
		if (frequencyMin === null || freq < frequencyMin) frequencyMin = freq;
		if (frequencyMax === null || freq > frequencyMax) frequencyMax = freq;
		const s11: readonly [number, number] = [values[base + 1]!, values[base + 2]!];
		const s21: readonly [number, number] | null = ports >= 2 ? [values[base + 5]!, values[base + 6]!] : null;
		rawPoints.push({ frequency: freq, s11, s21 });
	}

	return {
		kind: "touchstone",
		filePath,
		ports,
		optionLine,
		optionLineExplicit,
		frequencyUnit,
		parameter,
		dataFormat,
		referenceImpedanceOhms,
		pointCount,
		frequencyMin,
		frequencyMax,
		comments,
		previewPoints: strideSample(rawPoints, MAX_WAVEFORM_PREVIEW).items,
	};
}

function parseSpiceValue(token: string): number {
	// Ngspice complex ASCII values are formatted as `real,imag`.
	const first = token.split(",")[0]!;
	return Number(first);
}

export function inspectNgspiceRawText(filePath: string, text: string): NgspiceRawInspection {
	const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
	let title: string | null = null;
	let date: string | null = null;
	let plotname: string | null = null;
	let flags: string | null = null;
	let variableCount = 0;
	let pointCount = 0;
	let format: "ascii" | "binary" | "unknown" = "unknown";
	const variables: NgspiceVariable[] = [];
	const previewPoints: Array<Record<string, number>> = [];

	let mode: "header" | "variables" | "values" = "header";
	let currentValues: number[] = [];

	const flushPoint = () => {
		if (currentValues.length === 0) return;
		if (previewPoints.length < MAX_WAVEFORM_PREVIEW) {
			const record: Record<string, number> = {};
			for (let i = 0; i < variables.length && i < currentValues.length; i += 1) {
				record[variables[i]!.name] = currentValues[i]!;
			}
			previewPoints.push(record);
		}
		currentValues = [];
	};

	for (const rawLine of lines) {
		const trimmed = rawLine.trim();
		if (!trimmed) continue;

		if (mode === "header") {
			if (trimmed === "Variables:") {
				mode = "variables";
				continue;
			}
			const sep = trimmed.indexOf(":");
			if (sep > 0) {
				const key = trimmed.slice(0, sep).trim().toLowerCase();
				const val = trimmed.slice(sep + 1).trim();
				if (key === "title") title = val || null;
				else if (key === "date") date = val || null;
				else if (key === "plotname") plotname = val || null;
				else if (key === "flags") flags = val || null;
				else if (key === "no. variables") {
					const n = Number.parseInt(val, 10);
					if (Number.isInteger(n) && n >= 0) variableCount = n;
				} else if (key === "no. points") {
					const n = Number.parseInt(val, 10);
					if (Number.isInteger(n) && n >= 0) pointCount = n;
				}
			}
			continue;
		}

		if (mode === "variables") {
			if (trimmed === "Values:") {
				format = "ascii";
				mode = "values";
				continue;
			}
			if (trimmed === "Binary:") {
				format = "binary";
				break;
			}
			const match = trimmed.match(/^(\d+)\s+(\S+)\s+(\S+)/);
			if (match) {
				variables.push({
					index: Number.parseInt(match[1]!, 10),
					name: match[2]!,
					unit: match[3]!,
				});
			}
			continue;
		}

		if (mode === "values") {
			const parts = trimmed.split(/\s+/);
			// Point start line format: `<index>\t<firstValue>`
			if (parts.length >= 2 && /^\d+$/.test(parts[0]!)) {
				flushPoint();
				for (const tok of parts.slice(1)) {
					const val = parseSpiceValue(tok);
					if (Number.isFinite(val)) currentValues.push(val);
				}
			} else {
				const val = parseSpiceValue(parts[0]!);
				if (Number.isFinite(val)) currentValues.push(val);
			}
			if (previewPoints.length >= MAX_WAVEFORM_PREVIEW && currentValues.length === 0) {
				break;
			}
		}
	}
	flushPoint();

	return {
		kind: "ngspice-raw",
		filePath,
		format,
		title,
		date,
		plotname,
		flags,
		variableCount: variableCount || variables.length,
		pointCount,
		variables,
		previewPoints,
	};
}

export function inspectNgspiceCirText(filePath: string, text: string): NgspiceCirInspection {
	const rawLines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
	let title: string | null = null;
	const logicalLines: string[] = [];

	for (let i = 0; i < rawLines.length; i += 1) {
		const trimmed = rawLines[i]!.trim();
		if (i === 0 && trimmed && !trimmed.startsWith("*") && !trimmed.startsWith(".")) {
			title = trimmed;
			continue;
		}
		if (!trimmed || trimmed.startsWith("*")) continue;
		if (trimmed.startsWith("+") && logicalLines.length > 0) {
			logicalLines[logicalLines.length - 1] = `${logicalLines[logicalLines.length - 1]} ${trimmed.slice(1).trim()}`;
			continue;
		}
		logicalLines.push(trimmed);
	}

	const directives: string[] = [];
	const elementCounts: Record<string, number> = {};
	const subcircuits: string[] = [];
	let elementCount = 0;

	for (const line of logicalLines) {
		if (line.startsWith(".")) {
			directives.push(line);
			const subMatch = line.match(/^\.subckt\s+(\S+)/i);
			if (subMatch?.[1]) subcircuits.push(subMatch[1]);
			continue;
		}
		const prefix = line[0]?.toUpperCase() ?? "";
		if (/^[A-Z]$/.test(prefix)) {
			elementCount += 1;
			elementCounts[prefix] = (elementCounts[prefix] ?? 0) + 1;
		}
	}

	return {
		kind: "ngspice-cir",
		filePath,
		title,
		directives,
		elementCount,
		elementCounts,
		subcircuits,
	};
}

export function inspectArtifactBuffer(
	filePath: string,
	bytes: Uint8Array,
	options: InspectOptions = {},
): ArtifactInspection {
	const ext = extname(filePath).toLowerCase();
	if (ext === ".stl") {
		return inspectStlBuffer(filePath, bytes, options);
	}
	const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
	return inspectArtifactText(filePath, text, options);
}

export function inspectArtifactText(filePath: string, text: string, options: InspectOptions = {}): ArtifactInspection {
	const ext = extname(filePath).toLowerCase();
	if (ext === ".step" || ext === ".stp") {
		return inspectStepText(filePath, text);
	}
	if (ext === ".dxf") {
		return inspectDxfText(filePath, text, options);
	}
	if (/^\.s\d+p$/.test(ext)) {
		return inspectTouchstoneText(filePath, text);
	}
	if (ext === ".raw") {
		return inspectNgspiceRawText(filePath, text);
	}
	if (ext === ".cir" || ext === ".sp" || ext === ".spice" || ext === ".net") {
		return inspectNgspiceCirText(filePath, text);
	}
	if (ext === ".stl") {
		return inspectStlBuffer(filePath, new TextEncoder().encode(text), options);
	}
	throw new Error(
		`Unsupported CAD/simulation artifact extension "${ext || "(none)"}". Supported: .stl, .step/.stp, .dxf, .s1p/.s2p (.sNp), .raw, .cir`,
	);
}
