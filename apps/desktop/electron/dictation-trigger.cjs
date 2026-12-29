"use strict";
/**
 * Shortcut trigger state machine for global dictation, driven by the
 * native monitor's physical press/release events. Pure timing logic —
 * the main process applies the returned actions (start/stop recording)
 * and owns the pending-lock timer.
 *
 * Modes (mirroring the reference four):
 * - "toggle": clean press-and-release toggles (used when a modifier-only or
 *   sided-modifier chord runs through the native monitor).
 * - "hold": press starts, release stops.
 * - "doubleTap": two quick taps (each press <300ms, gap <350ms) start
 *   hands-free recording on the second tap; the next press stops.
 * - "holdOrDoubleTap": press starts immediately; a quick release waits
 *   briefly — a second quick tap within the gap locks hands-free
 *   recording, otherwise the pending stop fires on timeout. A release
 *   after a long hold stops at once. While locked, the next press stops.
 *
 * A tap is a press released within TAP_MS; the lock gap between one
 * tap's release and the next press is GAP_MS.
 */

const TAP_MS = 300;
const GAP_MS = 350;

class DictationTriggerMachine {
	constructor(mode) {
		this.mode = mode;
		this.reset();
	}

	reset() {
		this.state = "idle"; // idle | pressing | recording | pendingLock | candidate | locked
		this.pressAt = 0;
		this.lastTapReleaseAt = -Infinity;
	}

	/** Returns "start" | "stop" | "lock" | "pending" | "toggle" | "cancel" | null. */
	handle(event, now) {
		if (event === "press") return this.#press(now);
		if (event === "release") return this.#release(now);
		if (event === "cancel") return this.#cancel();
		return null;
	}

	/** Advances the pending-lock deadline; returns "stop" when it lapses. */
	handleTimeout(now) {
		if (this.mode !== "holdOrDoubleTap" || this.state !== "pendingLock") return null;
		if (now - this.lastTapReleaseAt < GAP_MS) return null;
		this.state = "idle";
		return "stop";
	}

	#cancel() {
		switch (this.mode) {
			case "toggle":
				this.state = "idle";
				return null;
			case "hold": {
				const wasRecording = this.state === "recording";
				this.state = "idle";
				return wasRecording ? "cancel" : null;
			}
			case "doubleTap":
				if (this.state === "pressing") {
					this.state = "idle";
					this.lastTapReleaseAt = -Infinity;
				}
				return null;
			case "holdOrDoubleTap":
				if (this.state === "recording" || this.state === "candidate" || this.state === "pendingLock") {
					this.state = "idle";
					this.lastTapReleaseAt = -Infinity;
					return "cancel";
				}
				return null;
			default:
				return null;
		}
	}

	#press(now) {
		switch (this.mode) {
			case "toggle":
				if (this.state === "idle") this.state = "pressing";
				return null;
			case "hold":
				if (this.state !== "idle") return null;
				this.state = "recording";
				this.pressAt = now;
				return "start";
			case "doubleTap":
				if (this.state === "locked") {
					this.state = "idle";
					return "stop";
				}
				if (this.state === "idle") {
					if (now - this.lastTapReleaseAt <= GAP_MS) {
						this.state = "locked";
						return "start";
					}
					this.state = "pressing";
					this.pressAt = now;
				}
				return null;
			case "holdOrDoubleTap":
				if (this.state === "idle") {
					this.state = "recording";
					this.pressAt = now;
					return "start";
				}
				if (this.state === "pendingLock") {
					this.state = "candidate";
					this.pressAt = now;
					return null;
				}
				if (this.state === "locked") {
					this.state = "idle";
					return "stop";
				}
				return null;
			default:
				return null;
		}
	}

	#release(now) {
		switch (this.mode) {
			case "toggle":
				if (this.state !== "pressing") return null;
				this.state = "idle";
				return "toggle";
			case "hold":
				if (this.state !== "recording") return null;
				this.state = "idle";
				return "stop";
			case "doubleTap":
				if (this.state === "pressing") {
					if (now - this.pressAt <= TAP_MS) this.lastTapReleaseAt = now;
					this.state = "idle";
				}
				return null;
			case "holdOrDoubleTap": {
				if (this.state === "recording") {
					if (now - this.pressAt <= TAP_MS) {
						this.state = "pendingLock";
						this.lastTapReleaseAt = now;
						return "pending";
					}
					this.state = "idle";
					return "stop";
				}
				if (this.state === "candidate") {
					if (now - this.pressAt <= TAP_MS) {
						this.state = "locked";
						return "lock";
					}
					this.state = "idle";
					return "stop";
				}
				return null;
			}
			default:
				return null;
		}
	}
}

module.exports = { DictationTriggerMachine, TAP_MS, GAP_MS };
