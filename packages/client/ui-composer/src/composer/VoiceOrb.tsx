import { motionLevel } from "@musepi/client-core/src/lib/sfx";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { useEffect, useRef, useState } from "react";

export type VoiceOrbPhase =
	| "idle"
	| "recording"
	| "listening"
	| "downloading"
	| "transcribing"
	| "inserting"
	| "thinking"
	| "working"
	| "done"
	| "error";

interface OrbPalette {
	c1: [number, number, number];
	c2: [number, number, number];
	c3: [number, number, number];
	speed: number;
	distort: number;
	ring: number;
	glow: number;
}

const PALETTES: Record<VoiceOrbPhase, OrbPalette> = {
	idle: {
		c1: [0.56, 0.72, 0.59],
		c2: [0.83, 0.69, 0.52],
		c3: [0.24, 0.28, 0.25],
		speed: 0.55,
		distort: 0.14,
		ring: 0.18,
		glow: 0.55,
	},
	recording: {
		c1: [0.91, 0.64, 0.42],
		c2: [0.95, 0.84, 0.66],
		c3: [0.64, 0.42, 0.32],
		speed: 1.35,
		distort: 0.44,
		ring: 0.52,
		glow: 0.9,
	},
	listening: {
		c1: [0.91, 0.64, 0.42],
		c2: [0.95, 0.84, 0.66],
		c3: [0.64, 0.42, 0.32],
		speed: 1.35,
		distort: 0.44,
		ring: 0.52,
		glow: 0.9,
	},
	downloading: {
		c1: [0.55, 0.69, 0.88],
		c2: [0.76, 0.64, 0.88],
		c3: [0.36, 0.58, 0.62],
		speed: 1.5,
		distort: 0.22,
		ring: 0.48,
		glow: 0.75,
	},
	transcribing: {
		c1: [0.55, 0.69, 0.88],
		c2: [0.76, 0.64, 0.88],
		c3: [0.36, 0.58, 0.62],
		speed: 1.85,
		distort: 0.32,
		ring: 0.42,
		glow: 0.82,
	},
	inserting: {
		c1: [0.36, 0.75, 0.66],
		c2: [0.8, 0.92, 0.66],
		c3: [0.16, 0.42, 0.48],
		speed: 2.1,
		distort: 0.26,
		ring: 0.68,
		glow: 0.85,
	},
	thinking: {
		c1: [0.55, 0.69, 0.88],
		c2: [0.76, 0.64, 0.88],
		c3: [0.36, 0.58, 0.62],
		speed: 1.85,
		distort: 0.32,
		ring: 0.38,
		glow: 0.82,
	},
	working: {
		c1: [0.36, 0.75, 0.66],
		c2: [0.8, 0.92, 0.66],
		c3: [0.16, 0.42, 0.48],
		speed: 2.25,
		distort: 0.28,
		ring: 0.78,
		glow: 0.88,
	},
	done: {
		c1: [0.96, 0.8, 0.5],
		c2: [0.68, 0.88, 0.72],
		c3: [0.82, 0.58, 0.44],
		speed: 1.05,
		distort: 0.2,
		ring: 0.62,
		glow: 1.0,
	},
	error: {
		c1: [0.85, 0.42, 0.36],
		c2: [0.94, 0.64, 0.54],
		c3: [0.42, 0.18, 0.18],
		speed: 0.75,
		distort: 0.18,
		ring: 0.4,
		glow: 0.72,
	},
};

const VERTEX_SHADER = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
	v_uv = a_pos * 0.5 + 0.5;
	gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision highp float;
varying vec2 v_uv;
uniform float u_time;
uniform float u_distort;
uniform float u_energy;
uniform float u_ring;
uniform float u_glow;
uniform vec3 u_c1;
uniform vec3 u_c2;
uniform vec3 u_c3;

float hash(vec2 p) {
	return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	return mix(
		mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
		mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
		f.y
	);
}

float fbm(vec2 p) {
	float v = 0.0;
	float a = 0.5;
	mat2 r = mat2(0.8, 0.6, -0.6, 0.8);
	for (int i = 0; i < 3; i++) {
		v += a * noise(p);
		p = r * p * 2.02 + vec2(1.7, -1.2);
		a *= 0.5;
	}
	return v;
}

void main() {
	vec2 uv = (v_uv - 0.5) * 2.0;
	float r = length(uv);
	float ang = atan(uv.y, uv.x);
	float w = sin(ang * 3.0 + u_time * 1.4) * 0.5
		+ cos(ang * 5.0 - u_time * 1.8) * 0.3
		+ sin(ang * 2.0 + u_time * 0.8) * 0.2;
	float blobR = 0.56 + u_energy * 0.08 + w * (u_distort * (0.04 + u_energy * 0.09));
	float halo = exp(-max(r - blobR, 0.0) * 4.8) * (0.34 + u_energy * 0.26) * u_glow;
	vec2 nUv = uv / max(blobR, 0.001);
	float q = fbm(nUv * 1.6 + vec2(u_time * 0.28, -u_time * 0.22));
	float f = fbm(nUv * 2.1 + vec2(q * 1.7 - u_time * 0.32, q * 1.2 + u_time * 0.22));
	vec3 col = mix(u_c3, u_c1, smoothstep(0.18, 0.78, f));
	col = mix(col, u_c2, smoothstep(0.45, 0.92, q * 0.6 + f * 0.55));
	float z = sqrt(max(0.0, 1.0 - min(dot(nUv, nUv), 1.0)));
	float fres = pow(1.0 - z, 2.6);
	col += mix(u_c2, vec3(1.0, 0.98, 0.92), 0.45) * fres * (0.78 + u_ring * 0.5);
	float edge = smoothstep(blobR + 0.03, blobR - 0.02, r);
	vec3 ringCol = mix(u_c1, u_c2, 0.5 + 0.5 * cos(ang - u_time * 1.5));
	float ring = exp(-abs(r - (blobR + 0.08)) * 36.0) * u_ring * (0.55 + u_energy * 0.55);
	vec3 rgb = mix(u_c1 * halo + ringCol * ring, col, edge);
	rgb = rgb / (rgb + vec3(0.85)) * 1.45;
	gl_FragColor = vec4(rgb, clamp(edge + halo * 0.92 + ring * 0.8, 0.0, 1.0));
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
	const shader = gl.createShader(type);
	if (!shader) return null;
	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
		gl.deleteShader(shader);
		return null;
	}
	return shader;
}

/**
 * Shared WebGL fluid orb for both inline composer voice strip and the global
 * dictation capsule (`dictation.html`). Automatically respects motion
 * preferences, pauses while hidden, and degrades gracefully to a CSS orb when
 * WebGL is unavailable or context is lost.
 */
export function VoiceOrb({
	phase = "idle",
	level = 0,
	levelRef,
	size = 24,
	paused = false,
	className,
}: {
	phase?: VoiceOrbPhase;
	/** 0..1 level for prop-driven surfaces (e.g. global dictation HUD). */
	level?: number;
	/** Live 0..1 level ref for rAF-driven surfaces (inline composer strip). */
	levelRef?: RefObject<number>;
	size?: number;
	paused?: boolean;
	className?: string;
}): ReactNode {
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const phaseRef = useRef<VoiceOrbPhase>(phase);
	const levelPropRef = useRef<number>(level);
	const pausedRef = useRef<boolean>(paused);
	const [fallback, setFallback] = useState(false);

	phaseRef.current = phase;
	levelPropRef.current = level;
	pausedRef.current = paused;

	useEffect(() => {
		const motion = motionLevel();
		const reduced =
			motion === "off" ||
			(typeof window !== "undefined" &&
				typeof window.matchMedia === "function" &&
				window.matchMedia("(prefers-reduced-motion: reduce)").matches);
		if (reduced) {
			setFallback(true);
			return;
		}
		const canvas = canvasRef.current;
		if (!canvas) return;
		const gl = canvas.getContext("webgl", { alpha: true, antialias: true, premultipliedAlpha: false });
		if (!gl) {
			setFallback(true);
			return;
		}

		const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
		const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
		const program = gl.createProgram();
		if (!vs || !fs || !program) {
			setFallback(true);
			return;
		}
		gl.attachShader(program, vs);
		gl.attachShader(program, fs);
		gl.linkProgram(program);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
			setFallback(true);
			return;
		}
		// biome-ignore lint/correctness/useHookAtTopLevel: WebGLRenderingContext.useProgram, not a React hook
		gl.useProgram(program);

		const buffer = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
		const aPos = gl.getAttribLocation(program, "a_pos");
		gl.enableVertexAttribArray(aPos);
		gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

		const uniforms = {
			time: gl.getUniformLocation(program, "u_time"),
			distort: gl.getUniformLocation(program, "u_distort"),
			energy: gl.getUniformLocation(program, "u_energy"),
			ring: gl.getUniformLocation(program, "u_ring"),
			glow: gl.getUniformLocation(program, "u_glow"),
			c1: gl.getUniformLocation(program, "u_c1"),
			c2: gl.getUniformLocation(program, "u_c2"),
			c3: gl.getUniformLocation(program, "u_c3"),
		};

		const initial = PALETTES[phaseRef.current] ?? PALETTES.idle;
		const cur: OrbPalette = {
			c1: [...initial.c1],
			c2: [...initial.c2],
			c3: [...initial.c3],
			speed: initial.speed,
			distort: initial.distort,
			ring: initial.ring,
			glow: initial.glow,
		};
		let curEnergy = 0.2;
		let simTime = 0;
		let lastTs = performance.now();
		let raf = 0;
		let lost = false;

		const onContextLost = (event: Event): void => {
			event.preventDefault();
			lost = true;
			setFallback(true);
		};
		canvas.addEventListener("webglcontextlost", onContextLost);

		const dpr = Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, 2);
		const px = Math.max(1, Math.round(size * dpr));
		if (canvas.width !== px || canvas.height !== px) {
			canvas.width = px;
			canvas.height = px;
		}
		gl.viewport(0, 0, px, px);

		const frame = (ts: number): void => {
			if (lost) return;
			const dt = Math.min((ts - lastTs) / 1000, 0.05);
			lastTs = ts;

			const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
			if (!pausedRef.current && !hidden) {
				const target = PALETTES[phaseRef.current] ?? PALETTES.idle;
				const k = 1 - Math.exp(-dt * 5.0);
				for (let i = 0; i < 3; i++) {
					cur.c1[i] += (target.c1[i] - cur.c1[i]) * k;
					cur.c2[i] += (target.c2[i] - cur.c2[i]) * k;
					cur.c3[i] += (target.c3[i] - cur.c3[i]) * k;
				}
				cur.speed += (target.speed - cur.speed) * k;
				cur.distort += (target.distort - cur.distort) * k;
				cur.ring += (target.ring - cur.ring) * k;
				cur.glow += (target.glow - cur.glow) * k;

				const rawLevel = Math.min(1, Math.max(0, levelRef?.current ?? levelPropRef.current ?? 0));
				const targetEnergy =
					phaseRef.current === "idle" ? 0.14 + 0.06 * Math.sin(ts * 0.0014) : Math.max(0.18, rawLevel);
				curEnergy += (targetEnergy - curEnergy) * (1 - Math.exp(-dt * 10.0));
				simTime += dt * (motion === "reduced" ? cur.speed * 0.35 : cur.speed);

				gl.clearColor(0, 0, 0, 0);
				gl.clear(gl.COLOR_BUFFER_BIT);
				gl.enable(gl.BLEND);
				gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
				gl.uniform1f(uniforms.time, simTime);
				gl.uniform1f(uniforms.distort, cur.distort);
				gl.uniform1f(uniforms.energy, curEnergy);
				gl.uniform1f(uniforms.ring, cur.ring);
				gl.uniform1f(uniforms.glow, cur.glow);
				gl.uniform3fv(uniforms.c1, cur.c1);
				gl.uniform3fv(uniforms.c2, cur.c2);
				gl.uniform3fv(uniforms.c3, cur.c3);
				gl.drawArrays(gl.TRIANGLES, 0, 6);
			}
			raf = requestAnimationFrame(frame);
		};
		raf = requestAnimationFrame(frame);

		return () => {
			cancelAnimationFrame(raf);
			canvas.removeEventListener("webglcontextlost", onContextLost);
			gl.deleteBuffer(buffer);
			gl.deleteProgram(program);
			gl.deleteShader(vs);
			gl.deleteShader(fs);
		};
	}, [levelRef, size]);

	const style: CSSProperties = {
		width: size,
		height: size,
		display: "inline-flex",
		alignItems: "center",
		justifyContent: "center",
		flexShrink: 0,
	};

	const cssOrbColor =
		phase === "error"
			? "radial-gradient(circle at 35% 30%, #f9d5cc, #d97b66 58%, #5e2a26)"
			: phase === "recording" || phase === "listening"
				? "radial-gradient(circle at 35% 30%, #fff0d8, #d4a373 58%, #6d4732)"
				: phase === "transcribing" || phase === "thinking" || phase === "downloading"
					? "radial-gradient(circle at 35% 30%, #e7eef8, #8ea9cf 58%, #475b78)"
					: phase === "done"
						? "radial-gradient(circle at 35% 30%, #fff6df, #f2cc8f 58%, #a67c46)"
						: "radial-gradient(circle at 35% 30%, #f5e9d6, #8fb996 58%, #37433a)";

	return (
		<span
			className={`gui-voice-orb${className ? ` ${className}` : ""}`}
			data-phase={phase}
			style={style}
			aria-hidden="true"
		>
			{fallback ? (
				<span
					style={{
						width: "78%",
						height: "78%",
						borderRadius: "50%",
						background: cssOrbColor,
						boxShadow: "0 0 12px color-mix(in srgb, currentColor 28%, transparent)",
					}}
				/>
			) : (
				<canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block" }} />
			)}
		</span>
	);
}
