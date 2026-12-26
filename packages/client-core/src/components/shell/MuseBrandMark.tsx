import type { CSSProperties, ReactNode } from "react";
import { useId } from "react";

/**
 * Official MusePi mascot brand orb: the champagne-gold sphere with sculpted
 * pearl-ivory headphones, happy eyes, and smile.
 *
 * Pure inline vector SVG (zero external image fetches, zero broken links in
 * Android Capacitor / HarmonyOS ArkWeb / Web / gui-probe, and zero continuous
 * rAF). Gradient IDs are scoped per mount via `useId()` so multiple marks on
 * the same screen never collide.
 */

const FACE_EYES = [
	"94.46,77.38 98.87,78.08 103.02,79.73 106.69,82.26 109.65,85.59 111.73,89.53 112.83,93.86 112.81,98.32 111.87,102.68 110.65,106.98 109.40,111.28 108.15,115.57 106.90,119.86 105.63,124.15 104.35,128.44 103.06,132.72 101.76,136.99 100.47,141.27 99.17,145.55 97.76,149.79 95.55,153.66 92.18,156.57 88.13,158.42 83.75,159.29 79.29,159.27 74.89,158.49 70.68,157.00 66.81,154.78 63.51,151.78 61.12,148.02 60.02,143.71 60.58,139.30 61.95,135.04 63.28,130.77 64.59,126.50 65.90,122.22 67.19,117.94 68.46,113.66 69.73,109.37 70.99,105.08 72.24,100.79 73.48,96.49 74.68,92.18 76.21,87.99 78.64,84.25 81.87,81.17 85.73,78.94 90.01,77.66",
	"161.90,85.01 166.11,85.33 169.94,87.09 172.90,90.10 174.77,93.89 175.58,98.04 175.47,102.28 174.92,106.48 174.26,110.67 173.50,114.85 172.62,118.99 171.62,123.12 170.51,127.21 169.28,131.27 167.93,135.29 166.43,139.26 164.78,143.17 162.97,147.00 160.97,150.74 158.56,154.22 155.64,157.29 152.33,159.94 148.71,162.15 144.84,163.89 140.78,165.08 136.57,165.54 132.40,164.90 129.02,162.46 128.04,158.41 129.19,154.36 131.11,150.58 132.95,146.76 134.64,142.86 136.19,138.91 137.60,134.92 138.88,130.87 140.03,126.79 141.06,122.68 141.97,118.53 142.77,114.37 143.41,110.17 144.00,105.97 144.83,101.82 146.17,97.80 148.20,94.08 150.87,90.79 154.08,88.03 157.79,86.00",
] as const;

const ORB_C = 114.27;
const ORB_R = 114.27;
const SIDE = 32;
const TOP = 36;
const HP_BAND_R = 132;
const HP_PAD_R = 125.5;
const HP_CREASE_R = 127.5;
const HP_HI_R = 135.9;
const HP_BAND_DEG = 19;
const HP_BAND_RAD = (HP_BAND_DEG * Math.PI) / 180;
const HP_BX = +(HP_BAND_R * Math.cos(HP_BAND_RAD)).toFixed(2);
const HP_BY = +(-HP_BAND_R * Math.sin(HP_BAND_RAD)).toFixed(2);
const HP_PX = +(HP_PAD_R * Math.cos(HP_BAND_RAD)).toFixed(2);
const HP_PY = +(-HP_PAD_R * Math.sin(HP_BAND_RAD)).toFixed(2);
const HP_CX = +(HP_CREASE_R * Math.cos(HP_BAND_RAD)).toFixed(2);
const HP_CY = +(-HP_CREASE_R * Math.sin(HP_BAND_RAD)).toFixed(2);
const HP_HX1 = +(HP_HI_R * Math.cos((148 * Math.PI) / 180)).toFixed(2);
const HP_HY1 = +(-HP_HI_R * Math.sin((148 * Math.PI) / 180)).toFixed(2);
const HP_HX2 = +(HP_HI_R * Math.cos((62 * Math.PI) / 180)).toFixed(2);
const HP_HY2 = +(-HP_HI_R * Math.sin((62 * Math.PI) / 180)).toFixed(2);
const HP_CUP_X = 118.5;
const HP_CUP_Y = 5;

function HeadphoneYoke({ side, wearId }: { side: -1 | 1; wearId: string }): ReactNode {
	const dir = side === -1 ? 1 : -1;
	const cx1 = -HP_BX - 14.5 * Math.sin(HP_BAND_RAD);
	const cy1 = HP_BY + 14.5 * Math.cos(HP_BAND_RAD);
	return (
		<g transform={`scale(${dir} 1)`}>
			<path
				d={`M ${(cx1 + 4.0).toFixed(2)} ${(cy1 - 3).toFixed(2)} C ${(cx1 + 3.2).toFixed(2)} ${(cy1 + 6).toFixed(2)}, ${(-HP_CUP_X - 1.0).toFixed(2)} ${(HP_CUP_Y - 35).toFixed(2)}, ${(-HP_CUP_X + 0.5).toFixed(2)} ${(HP_CUP_Y - 26).toFixed(2)} L ${(-HP_CUP_X - 11.6).toFixed(2)} ${(HP_CUP_Y - 25).toFixed(2)} C ${(-HP_CUP_X - 11.0).toFixed(2)} ${(HP_CUP_Y - 34).toFixed(2)}, ${(cx1 - 4.8).toFixed(2)} ${(cy1 + 4).toFixed(2)}, ${(cx1 - 4.4).toFixed(2)} ${(cy1 - 4).toFixed(2)} Z`}
				fill={`url(#${wearId})`}
				stroke="rgba(92,74,52,0.34)"
				strokeWidth="1.25"
				strokeLinejoin="round"
			/>
			<g transform={`translate(${-HP_BX} ${HP_BY}) rotate(${HP_BAND_DEG})`}>
				<rect
					x={-8.4}
					y={-3}
					width={16.8}
					height={14.2}
					rx={3.2}
					fill={`url(#${wearId})`}
					stroke="rgba(92,74,52,0.36)"
					strokeWidth="1.3"
				/>
				<line x1={-8} y1={1.2} x2={8} y2={1.2} stroke="rgba(92,74,52,0.28)" strokeWidth="1.1" />
				<rect
					x={-6.6}
					y={10.4}
					width={13.2}
					height={4.4}
					rx={1.6}
					fill="#dcd3c3"
					stroke="rgba(92,74,52,0.32)"
					strokeWidth="1.1"
				/>
			</g>
		</g>
	);
}

function HeadphoneCup({
	side,
	wearId,
	plateId,
	padId,
}: {
	side: -1 | 1;
	wearId: string;
	plateId: string;
	padId: string;
}): ReactNode {
	const dir = side === -1 ? 1 : -1;
	return (
		<g transform={`scale(${dir} 1)`}>
			<path
				d="M -11.5 -27.5 C -18 -27, -21 -16.5, -21 0 C -21 16.5, -18 27, -11.5 27.5 Z"
				fill={`url(#${plateId})`}
				stroke="rgba(92,74,52,0.38)"
				strokeWidth="1.2"
			/>
			<path
				d="M 1.5 -34.5 C -7.5 -35, -14.8 -27.5, -15.6 0 C -14.8 27.5, -7.5 35, 1.5 34.5 C 4.2 22, 4.2 -22, 1.5 -34.5 Z"
				fill={`url(#${wearId})`}
				stroke="rgba(92,74,52,0.36)"
				strokeWidth="1.35"
			/>
			<path
				d="M -10 -30 C -13.5 -23, -14.8 -12, -14.8 0 C -14.8 12, -13.5 23, -10 30"
				fill="none"
				stroke="rgba(92,74,52,0.28)"
				strokeWidth="1.2"
				strokeLinecap="round"
			/>
			<path
				d="M -3.5 -30.5 C -8.6 -27.5, -11.4 -18, -11.8 -4"
				fill="none"
				stroke="#ffffff"
				strokeWidth="2.2"
				strokeLinecap="round"
				opacity="0.72"
			/>
			<path
				d="M 1.4 -33.6 C 3.8 -20, 3.8 20, 1.4 33.6"
				fill="none"
				stroke="rgba(78,60,38,0.42)"
				strokeWidth="2.1"
				strokeLinecap="round"
			/>
			<ellipse
				cx={6.2}
				cy={0}
				rx={8.0}
				ry={33.5}
				fill={`url(#${padId})`}
				stroke="rgba(92,74,52,0.3)"
				strokeWidth="1.25"
			/>
			<path
				d="M 4.5 -26 C 2.0 -18, 1.8 -8, 2.2 -1"
				fill="none"
				stroke="rgba(255,253,248,0.65)"
				strokeWidth="1.8"
				strokeLinecap="round"
			/>
		</g>
	);
}

export interface MuseBrandMarkProps {
	/** Rendered size in CSS pixels (default 32). */
	size?: number;
	/** "orb" renders the mascot headphones orb directly; "badge" frames it in the official dark S5 squircle tile. */
	variant?: "orb" | "badge";
	className?: string;
	style?: CSSProperties;
}

export function MuseBrandMark({ size = 32, variant = "orb", className, style }: MuseBrandMarkProps): ReactNode {
	const rawId = useId();
	const prefix = `mbm-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
	const shellId = `${prefix}-shell`;
	const wearId = `${prefix}-wear`;
	const plateId = `${prefix}-plate`;
	const padId = `${prefix}-pad`;
	const shadowId = `${prefix}-shadow`;
	const eyeId = `${prefix}-eye`;

	const svgSize = variant === "badge" ? Math.round(size * 0.78) : size;
	const badgeRadius = size >= 44 ? "var(--radius-2xl)" : size >= 28 ? "var(--radius-xl)" : "var(--radius-lg)";

	const orbSvg = (
		<svg
			width={svgSize}
			height={svgSize}
			viewBox="0 0 293 289"
			xmlns="http://www.w3.org/2000/svg"
			focusable="false"
			className="muse-brand-mark-svg"
			aria-hidden="true"
		>
			<defs>
				<radialGradient id={shellId} cx="0.34" cy="0.26" r="0.92">
					<stop offset="0" stopColor="var(--gui-pet-shell-a, oklch(89.07% 0.0798 79.84))" />
					<stop offset="0.5" stopColor="var(--gui-pet-shell-b, oklch(75.07% 0.1036 79.84))" />
					<stop offset="1" stopColor="var(--gui-pet-shell-c, oklch(41.29% 0.0907 79.84))" />
				</radialGradient>
				<linearGradient id={wearId} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" stopColor="#fffdf9" />
					<stop offset="0.52" stopColor="#ebe3d6" />
					<stop offset="1" stopColor="#c3b8a6" />
				</linearGradient>
				<linearGradient id={plateId} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" stopColor="#fffdf9" />
					<stop offset="0.65" stopColor="#e6ddd0" />
					<stop offset="1" stopColor="#c6bba8" />
				</linearGradient>
				<linearGradient id={padId} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" stopColor="#ece5d9" />
					<stop offset="0.5" stopColor="#d8cebe" />
					<stop offset="1" stopColor="#a59a88" />
				</linearGradient>
				<radialGradient id={shadowId} cx="0.5" cy="0.5" r="0.5">
					<stop offset="0" stopColor="rgba(48, 30, 8, 0.46)" />
					<stop offset="1" stopColor="rgba(48, 30, 8, 0)" />
				</radialGradient>
				<radialGradient id={eyeId} cx="0.5" cy="0.3" r="0.78">
					<stop offset="0" stopColor="#ffffff" />
					<stop offset="0.45" stopColor="#f4f6f9" />
					<stop offset="1" stopColor="#c9ced7" />
				</radialGradient>
			</defs>
			<g transform={`translate(${SIDE} ${TOP})`}>
				<circle cx={ORB_C} cy={ORB_C} r={ORB_R} fill={`url(#${shellId})`} />
				<ellipse
					cx={ORB_C - 34}
					cy={ORB_C - 57}
					rx="31"
					ry="14"
					transform={`rotate(-22 ${ORB_C - 34} ${ORB_C - 57})`}
					fill="rgba(255,250,234,0.22)"
				/>
				<g className="muse-brand-mark-eyes" fill={`url(#${eyeId})`}>
					<polygon points={FACE_EYES[0]} />
					<polygon points={FACE_EYES[1]} />
				</g>
				<path
					d="M99.36 171.45 Q113.71 178.10 129.17 174.82"
					fill="none"
					stroke="#f4f6f9"
					strokeWidth="9.19"
					strokeLinecap="round"
				/>
				<g transform={`translate(${ORB_C} ${ORB_C})`}>
					<ellipse
						cx={-ORB_R + 6}
						cy={HP_CUP_Y + 2}
						rx={12}
						ry={34}
						transform={`rotate(-5 ${-ORB_R + 6} ${HP_CUP_Y + 2})`}
						fill={`url(#${shadowId})`}
					/>
					<ellipse
						cx={ORB_R - 6}
						cy={HP_CUP_Y + 2}
						rx={12}
						ry={34}
						transform={`rotate(5 ${ORB_R - 6} ${HP_CUP_Y + 2})`}
						fill={`url(#${shadowId})`}
					/>
					<path
						d={`M ${-HP_BX} ${HP_BY} A ${HP_BAND_R} ${HP_BAND_R} 0 0 1 ${HP_BX} ${HP_BY}`}
						fill="none"
						stroke="rgba(92,74,52,0.36)"
						strokeWidth="16.4"
						strokeLinecap="butt"
					/>
					<path
						d={`M ${-HP_BX} ${HP_BY} A ${HP_BAND_R} ${HP_BAND_R} 0 0 1 ${HP_BX} ${HP_BY}`}
						fill="none"
						stroke={`url(#${wearId})`}
						strokeWidth="13.8"
						strokeLinecap="butt"
					/>
					<path
						d={`M ${-HP_PX} ${HP_PY} A ${HP_PAD_R} ${HP_PAD_R} 0 0 1 ${HP_PX} ${HP_PY}`}
						fill="none"
						stroke="#aba08f"
						strokeWidth="4.2"
						strokeLinecap="butt"
					/>
					<path
						d={`M ${-HP_CX} ${HP_CY} A ${HP_CREASE_R} ${HP_CREASE_R} 0 0 1 ${HP_CX} ${HP_CY}`}
						fill="none"
						stroke="rgba(80,64,44,0.32)"
						strokeWidth="1.0"
						strokeLinecap="round"
					/>
					<path
						d={`M ${HP_HX1} ${HP_HY1} A ${HP_HI_R} ${HP_HI_R} 0 0 1 ${HP_HX2} ${HP_HY2}`}
						fill="none"
						stroke="rgba(255,255,255,0.88)"
						strokeWidth="2.6"
						strokeLinecap="round"
					/>
					<HeadphoneYoke side={-1} wearId={wearId} />
					<HeadphoneYoke side={1} wearId={wearId} />
					<g transform={`translate(${-HP_CUP_X} ${HP_CUP_Y}) rotate(-5)`}>
						<HeadphoneCup side={-1} wearId={wearId} plateId={plateId} padId={padId} />
					</g>
					<g transform={`translate(${HP_CUP_X} ${HP_CUP_Y}) rotate(5)`}>
						<HeadphoneCup side={1} wearId={wearId} plateId={plateId} padId={padId} />
					</g>
				</g>
			</g>
		</svg>
	);

	const rootStyle: CSSProperties =
		variant === "badge"
			? {
					width: size,
					height: size,
					borderRadius: badgeRadius,
					display: "inline-flex",
					alignItems: "center",
					justifyContent: "center",
					flexShrink: 0,
					background: "linear-gradient(155deg, #23212e 0%, #15141c 100%)",
					border: "1px solid color-mix(in oklab, var(--accent) 26%, oklch(1 0 0 / 12%))",
					boxShadow: "inset 0 1px 0 oklch(1 0 0 / 14%), 0 4px 12px oklch(0 0 0 / 22%)",
					overflow: "hidden",
					...style,
				}
			: {
					width: size,
					height: size,
					display: "inline-flex",
					alignItems: "center",
					justifyContent: "center",
					flexShrink: 0,
					...style,
				};

	return (
		<span
			className={`muse-brand-mark muse-brand-mark--${variant}${className ? ` ${className}` : ""}`}
			data-brand-mark={variant}
			style={rootStyle}
			aria-hidden="true"
		>
			{orbSvg}
		</span>
	);
}
