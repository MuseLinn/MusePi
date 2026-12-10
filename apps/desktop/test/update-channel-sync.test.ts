import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import { dispatchSettingsChanged } from "@musepi/client-ui-settings-form";
import type { RpcClient } from "../src/lib/rpc";
import { syncUpdateChannel } from "../src/lib/update-channel";

/**
 * The desktop updater cannot read daemon settings, so the shell mirrors
 * `update.channel` into it. A mirror that only pushes once would leave a
 * channel switch invisible until the next launch; one that never unsubscribes
 * would keep pushing after the session is replaced. The shell bridge is
 * injected: happy-dom's `window` is shared by every file in a worker, so a
 * test must not install a global `electronAPI` to observe this.
 */

function fakeRpc(initial: string): { rpc: RpcClient; set: (channel: string) => void } {
	let channel = initial;
	const rpc = {
		request: async () => ({ "update.channel": channel }),
	} as unknown as RpcClient;
	return { rpc, set: next => (channel = next) };
}

describe("update channel mirror", () => {
	it("pushes the stored channel on start and again after a commit", async () => {
		const pushed: string[] = [];
		const { rpc, set } = fakeRpc("beta");

		const stop = syncUpdateChannel(rpc, channel => pushed.push(channel));
		await Bun.sleep(0);
		expect(pushed).toEqual(["beta"]);

		set("stable");
		dispatchSettingsChanged("update.channel");
		await Bun.sleep(0);
		expect(pushed).toEqual(["beta", "stable"]);

		stop();
	});

	it("stops pushing once unsubscribed", async () => {
		const pushed: string[] = [];
		const { rpc } = fakeRpc("stable");

		syncUpdateChannel(rpc, channel => pushed.push(channel))();
		await Bun.sleep(0);
		const before = pushed.length;
		dispatchSettingsChanged("update.channel");
		await Bun.sleep(0);
		expect(pushed.length).toBe(before);
	});
});

describe("update auto-restart mirror", () => {
	it("pushes the stored policy and follows its commits", async () => {
		const pushed: boolean[] = [];
		let autoRestart: unknown = false;
		const rpc = {
			request: async () => ({ "update.channel": "stable", "update.autoRestart": autoRestart }),
		} as unknown as RpcClient;

		const stop = syncUpdateChannel(
			rpc,
			() => {},
			enabled => pushed.push(enabled),
		);
		await Bun.sleep(0);
		expect(pushed).toEqual([false]);

		autoRestart = true;
		dispatchSettingsChanged("update.autoRestart");
		await Bun.sleep(0);
		expect(pushed).toEqual([false, true]);

		stop();
	});

	it("treats a missing preference as enabled", async () => {
		const pushed: boolean[] = [];
		const rpc = { request: async () => ({}) } as unknown as RpcClient;
		const stop = syncUpdateChannel(
			rpc,
			() => {},
			enabled => pushed.push(enabled),
		);
		await Bun.sleep(0);
		expect(pushed).toEqual([true]);
		stop();
	});
});
