import { describe, expect, test } from "bun:test";
import {
	inspectArtifactBuffer,
	inspectArtifactText,
	inspectDxfText,
	inspectNgspiceCirText,
	inspectNgspiceRawText,
	inspectStepText,
	inspectStlBuffer,
	inspectTouchstoneText,
} from "./artifact-inspector";

type Vec3 = readonly [number, number, number];
type Tri = readonly [Vec3, Vec3, Vec3];

function cubeTriangles(size: number): Tri[] {
	const s = size;
	const p000: Vec3 = [0, 0, 0];
	const p100: Vec3 = [s, 0, 0];
	const p110: Vec3 = [s, s, 0];
	const p010: Vec3 = [0, s, 0];
	const p001: Vec3 = [0, 0, s];
	const p101: Vec3 = [s, 0, s];
	const p111: Vec3 = [s, s, s];
	const p011: Vec3 = [0, s, s];
	return [
		// -Z
		[p000, p010, p110],
		[p000, p110, p100],
		// +Z
		[p001, p101, p111],
		[p001, p111, p011],
		// -Y
		[p000, p100, p101],
		[p000, p101, p001],
		// +Y
		[p010, p011, p111],
		[p010, p111, p110],
		// -X
		[p000, p001, p011],
		[p000, p011, p010],
		// +X
		[p100, p110, p111],
		[p100, p111, p101],
	];
}

function buildBinaryStl(triangles: Tri[], headerText = "musepi-binary-cube"): Uint8Array {
	const buf = new ArrayBuffer(84 + triangles.length * 50);
	const bytes = new Uint8Array(buf);
	const view = new DataView(buf);
	const headerBytes = new TextEncoder().encode(headerText.slice(0, 80));
	bytes.set(headerBytes, 0);
	view.setUint32(80, triangles.length, true);
	let offset = 84;
	for (const tri of triangles) {
		// Leave normal zeroed to verify parser computes from vertex coordinates.
		offset += 12;
		for (const v of tri) {
			view.setFloat32(offset, v[0], true);
			view.setFloat32(offset + 4, v[1], true);
			view.setFloat32(offset + 8, v[2], true);
			offset += 12;
		}
		view.setUint16(offset, 0, true);
		offset += 2;
	}
	return bytes;
}

function buildAsciiStl(triangles: Tri[], name = "cube_ascii"): string {
	const lines = [`solid ${name}`];
	for (const tri of triangles) {
		lines.push("  facet normal 0 0 0");
		lines.push("    outer loop");
		for (const v of tri) {
			lines.push(`      vertex ${v[0]} ${v[1]} ${v[2]}`);
		}
		lines.push("    endloop");
		lines.push("  endfacet");
	}
	lines.push(`endsolid ${name}`);
	return lines.join("\n");
}

describe("artifact-inspector", () => {
	test("parses binary STL cube with exact triangle count, AABB, volume, area, and wireframe edges", () => {
		const size = 10;
		const binary = buildBinaryStl(cubeTriangles(size), "solid lookalike binary header");
		const result = inspectStlBuffer("cube.stl", binary);

		expect(result.kind).toBe("stl");
		expect(result.format).toBe("binary");
		expect(result.header).toBe("solid lookalike binary header");
		expect(result.triangleCount).toBe(12);
		expect(result.bounds).toEqual({
			min: [0, 0, 0],
			max: [10, 10, 10],
			size: [10, 10, 10],
		});
		expect(result.volume).toBeCloseTo(1000, 3);
		expect(result.surfaceArea).toBeCloseTo(600, 3);
		// 12 edges + 6 face diagonals = 18 unique edges for a triangulated cube.
		expect(result.totalUniqueEdges).toBe(18);
		expect(result.sampledSegments).toBe(false);
		expect(result.segments3d.length).toBe(18);
	});

	test("parses ASCII STL cube with exact geometry", () => {
		const ascii = buildAsciiStl(cubeTriangles(2), "unit_cube_2mm");
		const result = inspectArtifactBuffer("unit.stl", new TextEncoder().encode(ascii));

		expect(result.kind).toBe("stl");
		if (result.kind !== "stl") return;
		expect(result.format).toBe("ascii");
		expect(result.header).toBe("unit_cube_2mm");
		expect(result.triangleCount).toBe(12);
		expect(result.bounds).toEqual({
			min: [0, 0, 0],
			max: [2, 2, 2],
			size: [2, 2, 2],
		});
		expect(result.volume).toBeCloseTo(8, 5);
		expect(result.surfaceArea).toBeCloseTo(24, 5);
		expect(result.segments3d.length).toBe(18);
	});

	test("rejects corrupted/invalid STL content", () => {
		expect(() => inspectStlBuffer("bad.stl", new TextEncoder().encode("not an stl file"))).toThrow(
			/Invalid STL file/,
		);
	});

	test("parses STEP AP214 header, entity count, and PRODUCT names", () => {
		const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Mounting bracket'),'2;1');
FILE_NAME('bracket.step','2026-12-26T10:00:00',('Engineer'),('Org'),'OCCT','Build123d 0.8','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));
ENDSEC;
DATA;
#10 = APPLICATION_CONTEXT('core data for automotive mechanical design processes');
#20 = PRODUCT('Bracket_Main','Bracket Main','',(#10));
#30 = PRODUCT('Bob''s Spacer','Spacer','',(#10));
#40 = CARTESIAN_POINT('',(0.0,0.0,0.0));
ENDSEC;
END-ISO-10303-21;`;
		const result = inspectStepText("bracket.step", step);
		expect(result.kind).toBe("step");
		expect(result.schema).toBe("AP214");
		expect(result.entityCount).toBe(4);
		expect(result.productNames).toEqual(["Bracket_Main", "Bob's Spacer"]);
		expect(result.description).toBe("Mounting bracket");
		expect(result.originatingSystem).toBe("Build123d 0.8");
	});

	test("parses DXF layers, entity counts, bounds, and LINE/LWPOLYLINE segments", () => {
		const dxf = [
			"0",
			"SECTION",
			"2",
			"TABLES",
			"0",
			"TABLE",
			"2",
			"LAYER",
			"0",
			"LAYER",
			"2",
			"OUTLINE",
			"0",
			"LAYER",
			"2",
			"HOLES",
			"0",
			"ENDTAB",
			"0",
			"ENDSEC",
			"0",
			"SECTION",
			"2",
			"ENTITIES",
			"0",
			"LINE",
			"8",
			"OUTLINE",
			"10",
			"0",
			"20",
			"0",
			"11",
			"50",
			"21",
			"0",
			"0",
			"LWPOLYLINE",
			"8",
			"CUTOUT",
			"70",
			"1",
			"10",
			"10",
			"20",
			"10",
			"10",
			"20",
			"20",
			"10",
			"10",
			"20",
			"20",
			"30",
			"10",
			"10",
			"20",
			"30",
			"0",
			"CIRCLE",
			"8",
			"HOLES",
			"10",
			"40",
			"20",
			"20",
			"40",
			"5",
			"0",
			"ENDSEC",
			"0",
			"EOF",
		].join("\n");

		const result = inspectDxfText("plate.dxf", dxf);
		expect(result.kind).toBe("dxf");
		expect(result.layerNames).toEqual(["OUTLINE", "HOLES", "CUTOUT"]);
		expect(result.entityCounts).toEqual({ LINE: 1, LWPOLYLINE: 1, CIRCLE: 1 });
		expect(result.totalEntities).toBe(3);
		expect(result.bounds).toEqual({
			min: [0, 0],
			max: [50, 30],
			size: [50, 30],
		});
		// 1 LINE + 4 closed LWPOLYLINE edges = 5 segments.
		expect(result.totalSegments).toBe(5);
		expect(result.segments2d.length).toBe(5);
	});

	test("parses Touchstone .s2p options, ports, sweep range, and preview points", () => {
		const s2p = `! 2-port LPF measurement
# GHz S dB R 50
1.0  -18.5  -45.0   -0.4  -12.0   -0.4  -12.0  -18.2  -44.0
2.5  -12.0  -60.0   -1.8  -35.0   -1.8  -35.0  -11.9  -58.0
5.0   -2.1  -120.0  -24.0 -90.0  -24.0  -90.0  -2.0 -118.0`;

		const result = inspectTouchstoneText("filter.s2p", s2p);
		expect(result.kind).toBe("touchstone");
		expect(result.ports).toBe(2);
		expect(result.optionLine).toBe("# GHz S dB R 50");
		expect(result.optionLineExplicit).toBe(true);
		expect(result.frequencyUnit).toBe("GHz");
		expect(result.parameter).toBe("S");
		expect(result.dataFormat).toBe("dB");
		expect(result.referenceImpedanceOhms).toBe(50);
		expect(result.pointCount).toBe(3);
		expect(result.frequencyMin).toBe(1.0);
		expect(result.frequencyMax).toBe(5.0);
		expect(result.comments).toEqual(["2-port LPF measurement"]);
		expect(result.previewPoints.length).toBe(3);
		expect(result.previewPoints[0]?.s11).toEqual([-18.5, -45.0]);
		expect(result.previewPoints[0]?.s21).toEqual([-0.4, -12.0]);
	});

	test("parses Ngspice .raw ASCII header, variables, and preview values", () => {
		const raw = `Title: RC Low-Pass Filter
Date: Sat Dec 26 10:00:00 2026
Plotname: Transient Analysis
Flags: real
No. Variables: 3
No. Points: 2
Variables:
	0	time	time
	1	v(in)	voltage
	2	v(out)	voltage
Values:
 0	0.000000e+00
	5.000000e+00
	0.000000e+00
 1	1.000000e-03
	5.000000e+00
	3.160603e+00`;

		const result = inspectNgspiceRawText("rc.raw", raw);
		expect(result.kind).toBe("ngspice-raw");
		expect(result.format).toBe("ascii");
		expect(result.title).toBe("RC Low-Pass Filter");
		expect(result.plotname).toBe("Transient Analysis");
		expect(result.variableCount).toBe(3);
		expect(result.pointCount).toBe(2);
		expect(result.variables.map(v => v.name)).toEqual(["time", "v(in)", "v(out)"]);
		expect(result.previewPoints).toEqual([
			{ time: 0, "v(in)": 5, "v(out)": 0 },
			{ time: 0.001, "v(in)": 5, "v(out)": 3.160603 },
		]);
	});

	test("parses Ngspice .cir directives and elements", () => {
		const cir = `RC Low-Pass Netlist
* Comment line
V1 in 0 PULSE(0 5 0 1n 1n 1m 2m)
R1 in out 1k
C1 out 0 1u
.subckt buffer in out
+ params: gain=1
.ends buffer
.tran 10u 5m
.end`;

		const result = inspectNgspiceCirText("rc.cir", cir);
		expect(result.kind).toBe("ngspice-cir");
		expect(result.title).toBe("RC Low-Pass Netlist");
		expect(result.elementCount).toBe(3);
		expect(result.elementCounts).toEqual({ V: 1, R: 1, C: 1 });
		expect(result.subcircuits).toEqual(["buffer"]);
		expect(result.directives).toEqual([
			".subckt buffer in out params: gain=1",
			".ends buffer",
			".tran 10u 5m",
			".end",
		]);
	});

	test("throws on unsupported artifact extension", () => {
		expect(() => inspectArtifactText("notes.txt", "hello")).toThrow(/Unsupported CAD\/simulation artifact extension/);
	});
});
