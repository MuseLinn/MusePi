/**
 * The schema surface a Track A plugin uses to declare `Config`.
 *
 * `Config` is a Standard Schema: the host validates the
 * effective config through it, fills its defaults, and derives the management
 * form from `toJsonSchema()`. Re-exported here so a plugin package imports one
 * specifier rather than reaching into the host's schema dependency.
 */

import type { ZodLikeSchema } from "@musepi/musepi-type/zod";
import type { ConfigFieldDesc, ConfigFieldPreset } from "@musepi/pi-wire";

export type { ZodLikeSchema } from "@musepi/musepi-type/zod";
export { z } from "@musepi/musepi-type/zod";

/** A live config value: a field the host updates in place after a config write. */
export interface Volatile<T> {
	get(): T;
}

/** Optional UI presentation metadata attached to a `Config` field schema. */
export interface ConfigFieldUiMeta {
	type?: ConfigFieldDesc["type"];
	label?: string;
	placeholder?: string;
	secret?: boolean;
	advanced?: boolean;
	pathKind?: ConfigFieldDesc["pathKind"];
	presets?: readonly ConfigFieldPreset[];
}

const VOLATILE_SCHEMA = Symbol.for("musepi.pluginConfig.volatileSchema");
const VOLATILE_REF = Symbol.for("musepi.pluginConfig.volatileRef");
const FIELD_META_SCHEMA = Symbol.for("musepi.pluginConfig.fieldMeta");

/**
 * Mark one `Config` field volatile: the host returns a
 * ref and updates it in place on a config write instead of remounting the
 * plugin. The schema still validates the plain value; wrapping happens at
 * mount, so `toJsonSchema()` and the generated form do not change.
 */
export function volatile<T>(schema: ZodLikeSchema<T>): ZodLikeSchema<Volatile<T>> {
	Object.defineProperty(schema, VOLATILE_SCHEMA, { value: true, enumerable: false });
	return schema as unknown as ZodLikeSchema<Volatile<T>>;
}

/** Attach non-enumerable UI form hints onto a `Config` field schema (projected into `config.json`). */
export function fieldMeta<T>(schema: ZodLikeSchema<T>, meta: ConfigFieldUiMeta): ZodLikeSchema<T> {
	const existing = getFieldMeta(schema);
	const merged: ConfigFieldUiMeta = existing ? { ...existing, ...meta } : { ...meta };
	Object.defineProperty(schema, FIELD_META_SCHEMA, { value: merged, enumerable: false, configurable: true });
	return schema;
}

/** Read UI form metadata previously attached via {@link fieldMeta}, {@link pathField}, or {@link secretField}. */
export function getFieldMeta(schema: unknown): ConfigFieldUiMeta | undefined {
	if ((typeof schema !== "object" && typeof schema !== "function") || schema === null) return undefined;
	const value = (schema as Record<PropertyKey, unknown>)[FIELD_META_SCHEMA];
	return typeof value === "object" && value !== null ? (value as ConfigFieldUiMeta) : undefined;
}

/** Declare a string config field as a path picker (`executable` / `file` / `directory`). */
export function pathField<T>(
	schema: ZodLikeSchema<T>,
	opts: {
		kind: NonNullable<ConfigFieldDesc["pathKind"]>;
		label?: string;
		placeholder?: string;
		advanced?: boolean;
	},
): ZodLikeSchema<T> {
	return fieldMeta(schema, {
		type: "path",
		pathKind: opts.kind,
		...(opts.label ? { label: opts.label } : {}),
		...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
		...(opts.advanced !== undefined ? { advanced: opts.advanced } : {}),
	});
}

/** Declare a string config field as a masked secret input. */
export function secretField<T>(
	schema: ZodLikeSchema<T>,
	opts: {
		label?: string;
		placeholder?: string;
		advanced?: boolean;
	} = {},
): ZodLikeSchema<T> {
	return fieldMeta(schema, {
		secret: true,
		...(opts.label ? { label: opts.label } : {}),
		...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
		...(opts.advanced !== undefined ? { advanced: opts.advanced } : {}),
	});
}

/** Whether a `Config` field schema was marked through {@link volatile}. */
export function isVolatileSchema(schema: unknown): boolean {
	return (
		(typeof schema === "object" || typeof schema === "function") &&
		schema !== null &&
		(schema as Record<PropertyKey, unknown>)[VOLATILE_SCHEMA] === true
	);
}

/** Whether a mounted config value is a live ref. */
export function isVolatileRef(value: unknown): value is Volatile<unknown> & { set(next: unknown): void } {
	return typeof value === "object" && value !== null && (value as Record<PropertyKey, unknown>)[VOLATILE_REF] === true;
}

/** Wrap one validated value in a live ref the host can update in place. */
export function makeVolatileRef<T>(value: T): Volatile<T> {
	let current = value;
	const ref = { get: (): T => current } as Volatile<T> & { set(next: T): void };
	Object.defineProperty(ref, VOLATILE_REF, { value: true, enumerable: false });
	Object.defineProperty(ref, "set", {
		value: (next: T): void => {
			current = next;
		},
		enumerable: false,
	});
	return ref;
}
