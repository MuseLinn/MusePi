/**
 * A plugin publishes a service the CORDIS way, from inside the fiber it runs under.
 *
 * dsh plugins are `class Foo extends Service` with `static inject` and
 * `super(ctx, 'name')`. That was impossible here because the entry received a facade
 * instead of the real context — the fiber existed, the context was never handed over.
 *
 * Two different claims are pinned, and only the second one is useful:
 *   1. the entry sees a genuine `Context`;
 *   2. a service published through that context is READABLE through it.
 *
 * **`get()` returns a proxy, not the instance.** That is Cordis's design — a service is
 * handed over wrapped in the access a fiber is allowed, so identity comparison fails while
 * behaviour is preserved. Asserting `toBe` here was my mistake, not a bug: the test now
 * checks what a consumer can actually observe.
 */
import { describe, expect, test } from "bun:test";
import { Context, Service } from "@deepseek-ai/cordis";

/** A service in the exact shape dsh uses. */
class ProbeService extends Service {
	static inject = [] as const;

	readonly marker = "published";

	greet(): string {
		return "hello from the service";
	}

	constructor(ctx: Context) {
		super(ctx, "probe-service");
	}
}

describe("cordis-native service publishing", () => {
	test("a Service subclass is readable by name through the context it was built from", () => {
		const app = new Context();
		new ProbeService(app);

		const resolved = app.get("probe-service") as ProbeService | undefined;
		expect(resolved).toBeDefined();
		// Behaviour, not identity: the proxy keeps the method and the field.
		expect(resolved?.marker).toBe("published");
		expect(resolved?.greet()).toBe("hello from the service");
	});

	test("a fiber's context reaches a service its entry publishes", async () => {
		// This is the shape the host uses: open a fiber, take its scope context, hand it to
		// the entry, let the entry publish.
		const app = new Context();
		let scopeContext: Context | undefined;
		let published = false;

		const fiber = app.inject({}, async scope => {
			scopeContext = scope as Context;
			new ProbeService(scope as Context);
			published = true;
		});
		await fiber;

		expect(scopeContext).toBeInstanceOf(Context);
		expect(published).toBe(true);
		const resolved = (scopeContext as Context).get("probe-service") as ProbeService | undefined;
		expect(resolved?.marker).toBe("published");
	});

	test("a service that was never published reads as undefined, not as an error", () => {
		// The consumer's fallback path: a plugin can unload, so absence is normal.
		const app = new Context();
		expect(app.get("never-provided")).toBeUndefined();
	});
});
