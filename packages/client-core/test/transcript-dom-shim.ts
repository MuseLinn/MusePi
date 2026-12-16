class TestHTMLElement {}

const globals = globalThis as typeof globalThis & {
	customElements?: CustomElementRegistry;
	HTMLElement?: typeof HTMLElement;
};
globals.HTMLElement ??= TestHTMLElement as unknown as typeof HTMLElement;
// @pierre/diffs guards its registration on `typeof HTMLElement` and then
// reads the `customElements` global directly — with only the fake element
// above installed, its module evaluation throws ReferenceError. A registry
// that reports nothing defined and accepts no definitions keeps the import
// side-effect inert in this DOM-less shim.
globals.customElements ??= {
	get: () => undefined,
	define: () => {},
	whenDefined: () => Promise.resolve(),
} as unknown as CustomElementRegistry;
