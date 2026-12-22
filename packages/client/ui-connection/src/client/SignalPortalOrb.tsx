import { motionLevel } from "@musepi/client-core/src/lib/sfx";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { useEffect, useRef, useState } from "react";

export type SignalPortalMode = "lan" | "cloudflared" | "tailscale" | "cpolar" | "other";
export type SignalPortalState = "idle" | "starting" | "live" | "degraded" | "error";

export interface PortalPointerState {
	/** Normalized -1..1 horizontal offset relative to stage center. */
	x: number;
	/** Normalized -1..1 vertical offset relative to stage center. */
	y: number;
	/** Whether pointer is actively hovering over the portal stage. */
	active: boolean;
}

interface PortalPalette {
	c1: [number, number, number];
	c2: [number, number, number];
	c3: [number, number, number];
	speed: number;
	distort: number;
	ring: number;
	glow: number;
}

const MODE_IDLE_PALETTES: Record<SignalPortalMode, PortalPalette> = {
	// Iridescent cyan-mint + prism violet + deep ocean
	lan: {
		c1: [0.22, 0.84, 0.78],
		c2: [0.58, 0.44, 0.98],
		c3: [0.1, 0.24, 0.42],
		speed: 0.9,
		distort: 0.28,
		ring: 0.52,
		glow: 0.86,
	},
	// Sky azure + warm sunset coral + deep indigo
	cloudflared: {
		c1: [0.28, 0.72, 0.98],
		c2: [0.98, 0.56, 0.34],
		c3: [0.16, 0.18, 0.44],
		speed: 1.0,
		distort: 0.3,
		ring: 0.56,
		glow: 0.88,
	},
	// Electric iris + aqua emerald + midnight sapphire
	tailscale: {
		c1: [0.64, 0.52, 0.98],
		c2: [0.26, 0.86, 0.68],
		c3: [0.13, 0.19, 0.44],
		speed: 0.95,
		distort: 0.28,
		ring: 0.54,
		glow: 0.86,
	},
	// Solar coral + warm amber gold + deep ember
	cpolar: {
		c1: [0.98, 0.56, 0.24],
		c2: [0.98, 0.78, 0.32],
		c3: [0.3, 0.16, 0.14],
		speed: 0.96,
		distort: 0.29,
		ring: 0.55,
		glow: 0.88,
	},
	// Prism rose-violet + sky blue + deep plum
	other: {
		c1: [0.88, 0.46, 0.82],
		c2: [0.36, 0.74, 0.98],
		c3: [0.2, 0.16, 0.38],
		speed: 0.92,
		distort: 0.28,
		ring: 0.5,
		glow: 0.84,
	},
};

const STATE_PALETTES: Record<Exclude<SignalPortalState, "idle">, PortalPalette> = {
	starting: {
		c1: [0.32, 0.78, 0.98],
		c2: [0.76, 0.46, 0.98],
		c3: [0.14, 0.24, 0.52],
		speed: 2.15,
		distort: 0.44,
		ring: 0.84,
		glow: 0.98,
	},
	live: {
		c1: [0.22, 0.86, 0.66],
		c2: [0.36, 0.76, 0.98],
		c3: [0.1, 0.34, 0.34],
		speed: 1.15,
		distort: 0.25,
		ring: 0.7,
		glow: 0.94,
	},
	degraded: {
		c1: [0.96, 0.66, 0.24],
		c2: [0.94, 0.44, 0.48],
		c3: [0.34, 0.16, 0.18],
		speed: 0.82,
		distort: 0.22,
		ring: 0.48,
		glow: 0.78,
	},
	error: {
		c1: [0.96, 0.62, 0.22],
		c2: [0.94, 0.38, 0.44],
		c3: [0.34, 0.14, 0.18],
		speed: 0.78,
		distort: 0.2,
		ring: 0.46,
		glow: 0.78,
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

/**
 * Single-pass interactive spatial-distortion WebGL fragment shader:
 * - Organic fBM fluid prism sphere with 3D Fresnel glass rim + specular highlight
 * - Magnetic gravitational-lens warp driven by smooth-damped cursor (`u_pointer`, `u_hover`)
 * - Expanding chromatic-aberration shockwave ripple (`u_ripple`) on click / route switch
 */
const FRAGMENT_SHADER = `
precision highp float;
varying vec2 v_uv;
uniform float u_time;
uniform float u_distort;
uniform float u_energy;
uniform float u_ring;
uniform float u_glow;
uniform vec2 u_pointer;
uniform float u_hover;
uniform float u_ripple;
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
		p = r * p * 2.04 + vec2(1.6, -1.3);
		a *= 0.5;
	}
	return v;
}

vec3 samplePlasma(vec2 nUv, float t) {
	float q = fbm(nUv * 1.55 + vec2(t * 0.26, -t * 0.20));
	float f = fbm(nUv * 2.05 + vec2(q * 1.65 - t * 0.28, q * 1.25 + t * 0.20));
	vec3 col = mix(u_c3, u_c1, smoothstep(0.16, 0.76, f));
	col = mix(col, u_c2, smoothstep(0.42, 0.90, q * 0.62 + f * 0.52));
	return col;
}

void main() {
	vec2 uv = (v_uv - 0.5) * 2.0;

	// Gravitational spatial warp toward the cursor + expanding shockwave ripple
	vec2 toPtr = uv - u_pointer * 0.55;
	float ptrDist = length(toPtr);
	float grav = exp(-ptrDist * ptrDist * 2.6) * u_hover * 0.13;
	vec2 warpedUv = uv - normalize(toPtr + vec2(1e-4)) * grav * ptrDist;

	float rRaw = length(warpedUv);
	float rippleRadius = u_ripple * 1.25;
	float rippleFade = (1.0 - u_ripple) * smoothstep(0.0, 0.06, u_ripple);
	float rippleWave = exp(-pow((rRaw - rippleRadius) * 11.0, 2.0)) * rippleFade;
	warpedUv += normalize(warpedUv + vec2(1e-4)) * rippleWave * 0.075;

	float r = length(warpedUv);
	float ang = atan(warpedUv.y, warpedUv.x);

	float w = sin(ang * 3.0 + u_time * 1.25) * 0.48
		+ cos(ang * 5.0 - u_time * 1.65) * 0.32
		+ sin(ang * 2.0 + u_time * 0.75) * 0.2;
	float blobR = 0.48 + u_energy * 0.11 + u_hover * 0.03 + w * (u_distort * (0.045 + u_energy * 0.11));
	float halo = exp(-max(r - blobR, 0.0) * 3.8) * (0.36 + u_energy * 0.34 + u_hover * 0.14) * u_glow;

	vec2 nUv = warpedUv / max(blobR, 0.001);
	// Subtle chromatic dispersion along the spatial warp & shockwave wavefront
	float chroma = (rippleWave * 0.06 + u_hover * 0.018);
	vec2 chromaDir = normalize(nUv + vec2(1e-4));
	vec3 col;
	col.r = samplePlasma(nUv + chromaDir * chroma, u_time).r;
	col.g = samplePlasma(nUv, u_time).g;
	col.b = samplePlasma(nUv - chromaDir * chroma, u_time).b;

	// 3D crystalline sphere shading: luminous inner caustics + Fresnel prism rim + specular
	float z = sqrt(max(0.0, 1.0 - min(dot(nUv, nUv), 1.0)));
	float fres = pow(1.0 - z, 1.85);
	float coreGlow = pow(z, 1.6) * (0.26 + u_energy * 0.24);
	vec3 prismRim = mix(u_c1, u_c2, 0.5 + 0.5 * sin(ang * 2.0 + u_time * 0.95));
	col += mix(u_c1, u_c2, 0.5) * coreGlow;
	col += mix(prismRim, vec3(1.0, 0.98, 0.96), 0.42) * fres * (0.92 + u_ring * 0.46 + u_hover * 0.24);

	vec2 specCenter = vec2(-0.32, 0.36) + u_pointer * 0.22 * u_hover;
	float specDist = length(nUv - specCenter);
	float spec = exp(-specDist * specDist * 14.0) * (0.72 + u_hover * 0.22);
	float specRim = exp(-pow(length(nUv - vec2(0.32, -0.34)) * 2.8, 2.0)) * 0.22;
	col += vec3(1.0, 0.99, 0.98) * spec + prismRim * specRim;

	float edge = smoothstep(blobR + 0.026, blobR - 0.016, r);
	vec3 ringCol = mix(u_c1, u_c2, 0.5 + 0.5 * cos(ang - u_time * 1.4));
	float ring = exp(-abs(r - (blobR + 0.092)) * 25.0) * u_ring * (0.68 + u_energy * 0.65);

	// Luminous chromatic shockwave ring in outer space
	vec3 shockCol = mix(u_c1, u_c2, 0.5 + 0.5 * sin(ang * 3.0 + u_time * 2.0));
	vec3 outer = mix(u_c1, u_c2, 0.48) * halo * 1.18 + ringCol * ring + shockCol * rippleWave * 1.05;

	vec3 rgb = mix(outer, col, edge);
	rgb = rgb / (rgb + vec3(0.62)) * 1.32;
	float alpha = clamp(edge + halo * 0.9 + ring * 0.85 + rippleWave * 0.78, 0.0, 1.0);
	gl_FragColor = vec4(rgb, alpha);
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

function resolvePalette(mode: SignalPortalMode, state: SignalPortalState): PortalPalette {
	if (state !== "idle") return STATE_PALETTES[state];
	return MODE_IDLE_PALETTES[mode] ?? MODE_IDLE_PALETTES.lan;
}

function shouldUseCssFallback(): boolean {
	if (typeof window === "undefined" || typeof WebGLRenderingContext === "undefined") return true;
	if (motionLevel() === "off") return true;
	if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
		return true;
	}
	return false;
}

/**
 * Interactive 3D-feel WebGL spatial-distortion prism orb for the Signal Portal.
 * Stays continuously mounted across state changes so palette, fluid energy,
 * pointer gravitational-warp, and chromatic shockwave ripples transition
 * seamlessly at 60fps with zero abrupt snaps.
 */
export function SignalPortalOrb({
	mode = "lan",
	state = "idle",
	size = 112,
	pointerRef,
	pulseNonce = 0,
}: {
	mode?: SignalPortalMode;
	state?: SignalPortalState;
	size?: number;
	pointerRef?: RefObject<PortalPointerState>;
	pulseNonce?: number;
}): ReactNode {
	const shellRef = useRef<HTMLDivElement | null>(null);
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const modeRef = useRef<SignalPortalMode>(mode);
	const stateRef = useRef<SignalPortalState>(state);
	const rippleRef = useRef<number>(1);
	const [fallback, setFallback] = useState(shouldUseCssFallback);

	modeRef.current = mode;
	stateRef.current = state;

	// Fire a chromatic shockwave ripple whenever pulseNonce increments (click, route switch, state shift).
	useEffect(() => {
		if (pulseNonce > 0) rippleRef.current = 0.001;
	}, [pulseNonce]);

	useEffect(() => {
		if (fallback) return;
		const motion = motionLevel();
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
			pointer: gl.getUniformLocation(program, "u_pointer"),
			hover: gl.getUniformLocation(program, "u_hover"),
			ripple: gl.getUniformLocation(program, "u_ripple"),
			c1: gl.getUniformLocation(program, "u_c1"),
			c2: gl.getUniformLocation(program, "u_c2"),
			c3: gl.getUniformLocation(program, "u_c3"),
		};

		const initial = resolvePalette(modeRef.current, stateRef.current);
		const cur: PortalPalette = {
			c1: [...initial.c1],
			c2: [...initial.c2],
			c3: [...initial.c3],
			speed: initial.speed,
			distort: initial.distort,
			ring: initial.ring,
			glow: initial.glow,
		};
		let curEnergy = 0.22;
		let curHover = 0;
		let curPtrX = 0;
		let curPtrY = 0;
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
			if (!hidden) {
				const st = stateRef.current;
				const target = resolvePalette(modeRef.current, st);
				// Continuous exponential smoothing across mode/state changes (~380ms settle).
				const k = 1 - Math.exp(-dt * 4.4);
				for (let i = 0; i < 3; i++) {
					cur.c1[i] += (target.c1[i] - cur.c1[i]) * k;
					cur.c2[i] += (target.c2[i] - cur.c2[i]) * k;
					cur.c3[i] += (target.c3[i] - cur.c3[i]) * k;
				}
				cur.speed += (target.speed - cur.speed) * k;
				cur.distort += (target.distort - cur.distort) * k;
				cur.ring += (target.ring - cur.ring) * k;
				cur.glow += (target.glow - cur.glow) * k;

				const ptr = pointerRef?.current;
				const targetHover = ptr?.active ? 1 : 0;
				const targetPtrX = ptr?.active ? Math.max(-1, Math.min(1, ptr.x)) : 0;
				const targetPtrY = ptr?.active ? Math.max(-1, Math.min(1, -ptr.y)) : 0;
				const pk = 1 - Math.exp(-dt * 8.5);
				curHover += (targetHover - curHover) * pk;
				curPtrX += (targetPtrX - curPtrX) * pk;
				curPtrY += (targetPtrY - curPtrY) * pk;

				// Advance expanding chromatic shockwave ripple
				if (rippleRef.current < 1) {
					rippleRef.current = Math.min(1, rippleRef.current + dt * 1.35);
				}

				// Apply subtle 3D parallax tilt directly on the orbital ring container (zero React renders)
				if (shellRef.current) {
					shellRef.current.style.setProperty("--portal-tilt-x", `${(curPtrY * 14 * curHover).toFixed(2)}deg`);
					shellRef.current.style.setProperty("--portal-tilt-y", `${(curPtrX * 14 * curHover).toFixed(2)}deg`);
				}

				const targetEnergy =
					st === "starting"
						? 0.44 + 0.14 * Math.sin(ts * 0.006)
						: st === "live"
							? 0.3 + 0.07 * Math.sin(ts * 0.0024)
							: st === "error" || st === "degraded"
								? 0.18 + 0.06 * Math.sin(ts * 0.003)
								: 0.2 + 0.065 * Math.sin(ts * 0.0018);
				curEnergy += (targetEnergy - curEnergy) * (1 - Math.exp(-dt * 6.5));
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
				gl.uniform2f(uniforms.pointer, curPtrX, curPtrY);
				gl.uniform1f(uniforms.hover, curHover);
				gl.uniform1f(uniforms.ripple, rippleRef.current);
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
	}, [fallback, pointerRef, size]);

	const cssSphereBg =
		state === "error" || state === "degraded"
			? "radial-gradient(circle at 32% 28%, #fde68a 0%, #f59e0b 38%, #e11d48 72%, #3b1219 100%)"
			: state === "live"
				? "radial-gradient(circle at 32% 28%, #d1fae5 0%, #34d399 36%, #38bdf8 72%, #0f2e3a 100%)"
				: mode === "cloudflared"
					? "radial-gradient(circle at 32% 28%, #e0f2fe 0%, #38bdf8 36%, #fb923c 72%, #1e1b4b 100%)"
					: mode === "tailscale"
						? "radial-gradient(circle at 32% 28%, #ede9fe 0%, #8b5cf6 38%, #34d399 74%, #172554 100%)"
						: "radial-gradient(circle at 32% 28%, #ccfbf1 0%, #2dd4bf 36%, #8b5cf6 74%, #0f2942 100%)";

	const style: CSSProperties = {
		width: size,
		height: size,
	};

	return (
		<div
			ref={shellRef}
			className="gui-portal-orb-shell"
			data-mode={mode}
			data-state={state}
			style={style}
			aria-hidden="true"
		>
			<div className="gui-portal-tilt-rig">
				<span className="gui-portal-orbit-3d gui-portal-orbit-3d--a">
					<span className="gui-portal-comet" />
				</span>
				<span className="gui-portal-orbit-3d gui-portal-orbit-3d--b">
					<span className="gui-portal-comet gui-portal-comet--b" />
				</span>
			</div>
			{fallback ? (
				<span className="gui-portal-sphere-fallback" style={{ background: cssSphereBg }} />
			) : (
				<canvas ref={canvasRef} className="gui-portal-sphere-canvas" style={{ width: size, height: size }} />
			)}
		</div>
	);
}
