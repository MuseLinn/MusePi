import { afterEach, describe, expect, test, vi } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LiveActivitySnapshot } from "../src/lib/live-activity";
import { mirrorLiveActivity, onNativeApprovalAction } from "../src/lib/shell-bridge";

const ANDROID_ROOT = join(import.meta.dir, "../../../apps/mobile/android/app/src/main");

function setWindowGlobals(values: Record<string, unknown>): () => void {
	const prevWindow = (globalThis as Record<string, unknown>).window;
	const prevDocument = (globalThis as Record<string, unknown>).document;
	const listeners = new Map<string, Set<EventListener>>();
	const docListeners = new Map<string, Set<EventListener>>();
	const win = {
		addEventListener: (name: string, fn: EventListener) => {
			if (!listeners.has(name)) listeners.set(name, new Set());
			listeners.get(name)?.add(fn);
		},
		removeEventListener: (name: string, fn: EventListener) => {
			listeners.get(name)?.delete(fn);
		},
		dispatchEvent: (ev: Event) => {
			for (const fn of listeners.get(ev.type) ?? []) fn(ev);
			return true;
		},
		...values,
	};
	const doc = {
		hidden: false,
		addEventListener: (name: string, fn: EventListener) => {
			if (!docListeners.has(name)) docListeners.set(name, new Set());
			docListeners.get(name)?.add(fn);
		},
		removeEventListener: (name: string, fn: EventListener) => {
			docListeners.get(name)?.delete(fn);
		},
	};
	(globalThis as Record<string, unknown>).window = win;
	(globalThis as Record<string, unknown>).document = doc;
	return () => {
		(globalThis as Record<string, unknown>).window = prevWindow;
		(globalThis as Record<string, unknown>).document = prevDocument;
	};
}

describe("live-activity shell bridge routing", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test("forwards phase as 4th argument to HarmonyOS setLiveView and payload to Android MuseLiveActivity.update", () => {
		const setLiveView = vi.fn();
		const update = vi.fn(async () => {});
		const restore = setWindowGlobals({
			harmonyNative: { setLiveView },
			Capacitor: {
				Plugins: {
					MuseLiveActivity: { update },
				},
			},
		});
		try {
			const snap: LiveActivitySnapshot = {
				phase: "approval",
				active: true,
				title: "Deploy",
				detail: "bash",
				stepCount: 2,
				approval: {
					requestId: "req-99",
					tool: "bash",
					prompt: "git push",
					approveLabel: "Approve",
					denyLabel: "Deny",
				},
			};
			mirrorLiveActivity(snap);
			expect(setLiveView).toHaveBeenCalledWith(
				true,
				"Deploy",
				"bash",
				"approval",
				JSON.stringify({ requestId: "req-99", approveLabel: "Approve", denyLabel: "Deny" }),
			);
			expect(update).toHaveBeenCalledWith({
				active: true,
				phase: "approval",
				title: "Deploy",
				detail: "bash",
				progress: 0,
				approvalRequestId: "req-99",
				approveLabel: "Approve",
				denyLabel: "Deny",
			});
		} finally {
			restore();
		}
	});

	test("drains queued approval actions on mount and warm musepi:approval-action events", async () => {
		const queue: Array<{ requestId: string; approve: boolean }> = [{ requestId: "cold-1", approve: true }];
		const consumePendingAction = vi.fn(async () => ({ action: queue.shift() ?? null }));
		const restore = setWindowGlobals({
			Capacitor: {
				Plugins: {
					MuseLiveActivity: { consumePendingAction },
				},
			},
		});
		const received: Array<{ requestId: string; approve: boolean }> = [];
		const off = onNativeApprovalAction((requestId, approve) => {
			received.push({ requestId, approve });
		});
		try {
			await new Promise(resolve => setTimeout(resolve, 10));
			expect(received).toEqual([{ requestId: "cold-1", approve: true }]);

			queue.push({ requestId: "warm-2", approve: false });
			window.dispatchEvent(new Event("musepi:approval-action"));
			await new Promise(resolve => setTimeout(resolve, 10));
			expect(received).toEqual([
				{ requestId: "cold-1", approve: true },
				{ requestId: "warm-2", approve: false },
			]);
		} finally {
			off();
			restore();
		}
	});

	test("drains HarmonyOS consumePendingApprovalAction without a Capacitor plugin", async () => {
		const queue: Array<{ requestId: string; approve: boolean }> = [{ requestId: "harmony-1", approve: false }];
		const consumePendingApprovalAction = vi.fn(() => {
			const next = queue.shift();
			return next ? JSON.stringify(next) : "";
		});
		const restore = setWindowGlobals({
			harmonyNative: { consumePendingApprovalAction },
		});
		const received: Array<{ requestId: string; approve: boolean }> = [];
		const off = onNativeApprovalAction((requestId, approve) => {
			received.push({ requestId, approve });
		});
		try {
			await new Promise(resolve => setTimeout(resolve, 10));
			expect(received).toEqual([{ requestId: "harmony-1", approve: false }]);
		} finally {
			off();
			restore();
		}
	});
});

describe("Android Live Updates native contract", () => {
	test("registers LiveActivityPlugin, receiver, and Android 16 promoted ongoing permission", () => {
		const plugin = readFileSync(join(ANDROID_ROOT, "java/com/musepi/mobile/LiveActivityPlugin.java"), "utf8");
		const receiver = readFileSync(
			join(ANDROID_ROOT, "java/com/musepi/mobile/LiveActivityActionReceiver.java"),
			"utf8",
		);
		const activity = readFileSync(join(ANDROID_ROOT, "java/com/musepi/mobile/MainActivity.java"), "utf8");
		const manifest = readFileSync(join(ANDROID_ROOT, "AndroidManifest.xml"), "utf8");

		expect(plugin).toContain('@CapacitorPlugin(name = "MuseLiveActivity")');
		expect(plugin).toContain("setRequestPromotedOngoing(true)");
		expect(plugin).toContain("setShortCriticalText(");
		expect(plugin).toContain("musepi:approval-action");
		expect(receiver).toContain("LiveActivityPlugin.enqueueApprovalAction(");
		expect(activity).toContain("registerPlugin(LiveActivityPlugin.class);");
		expect(manifest).toContain('android:name=".LiveActivityActionReceiver"');
		expect(manifest).toContain("android.permission.POST_PROMOTED_NOTIFICATIONS");
	});
});
