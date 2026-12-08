/**
 * Compile-time exhaustiveness: reaching here means a union gained a member and a
 * switch was not updated. Kept local rather than depending on dsh's values package for
 * one function.
 */
export function assertNever(value: never, context?: string): never {
	throw new Error(`Unexpected value${context === undefined ? "" : ` in ${context}`}: ${String(value)}`);
}
